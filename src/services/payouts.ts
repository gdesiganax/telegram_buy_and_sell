import type { MediaOrder, Prisma, Withdrawal } from "@prisma/client";
import { env } from "../config/env";
import { bot } from "../bot/bot";
import { audit } from "../lib/audit";
import { log } from "../lib/logger";
import { formatNaira } from "../lib/money";
import { prisma } from "../lib/prisma";
import { escapeHtml } from "../lib/text";
import { ModerationError, notifyAdmins } from "./moderation";
import * as paystack from "./paystack";

const dm = (tgId: string, html: string) => bot.api.sendMessage(tgId, html, { parse_mode: "HTML" }).catch(() => undefined);

const OWNED: ("PAID" | "DELIVERED")[] = ["PAID", "DELIVERED"];

async function titleOf(shortCode: string) {
  return (await prisma.mediaListing.findUnique({ where: { shortCode }, select: { title: true } }))?.title ?? shortCode;
}

async function getOrder(reference: string) {
  const order = await prisma.mediaOrder.findUnique({ where: { reference } });
  if (!order) throw new ModerationError("Order not found.", 404);
  return order;
}

// ---------------------------------------------------------------------------
// Seller balance
// ---------------------------------------------------------------------------

/** Orders whose earnings the seller can withdraw now: paid, not yet withdrawn, no open dispute. */
async function availableOrdersWhere(sellerTgId: string): Promise<Prisma.MediaOrderWhereInput> {
  const disputed = await prisma.dispute.findMany({ where: { status: "OPEN" }, select: { orderReference: true } });
  return {
    sellerTgId,
    status: { in: OWNED },
    payoutStatus: "PENDING",
    withdrawalId: null,
    ...(disputed.length ? { reference: { notIn: disputed.map((d) => d.orderReference) } } : {}),
  };
}

export async function getWallet(sellerTgId: string) {
  const [available, onHold, inWithdrawal, withdrawn, withdrawals, user] = await Promise.all([
    availableOrdersWhere(sellerTgId).then((where) => prisma.mediaOrder.aggregate({ where, _sum: { amountKobo: true }, _count: true })),
    prisma.dispute
      .findMany({ where: { status: "OPEN" }, select: { orderReference: true } })
      .then((d) =>
        prisma.mediaOrder.aggregate({
          where: { sellerTgId, status: { in: OWNED }, payoutStatus: "PENDING", reference: { in: d.map((x) => x.orderReference) } },
          _sum: { amountKobo: true },
        }),
      ),
    prisma.withdrawal.aggregate({ where: { sellerTgId, status: { in: ["REQUESTED", "PROCESSING"] } }, _sum: { amountKobo: true } }),
    prisma.withdrawal.aggregate({ where: { sellerTgId, status: "PAID" }, _sum: { amountKobo: true } }),
    prisma.withdrawal.findMany({ where: { sellerTgId }, orderBy: { id: "desc" }, take: 20 }),
    prisma.user.findUnique({ where: { tgId: sellerTgId } }),
  ]);
  return {
    availableKobo: available._sum?.amountKobo ?? 0,
    availableSales: available._count,
    onHoldKobo: onHold._sum.amountKobo ?? 0,
    pendingWithdrawalKobo: inWithdrawal._sum.amountKobo ?? 0,
    withdrawnKobo: withdrawn._sum.amountKobo ?? 0,
    minWithdrawalKobo: env.MIN_WITHDRAWAL_KOBO,
    bank: user?.accountNumber && user.bankCode ? { bankName: user.bankName, accountNumber: user.accountNumber, accountName: user.accountName, bankCode: user.bankCode } : null,
    withdrawals: withdrawals.map(publicWithdrawal),
  };
}

export function publicWithdrawal(w: Withdrawal) {
  return {
    id: w.id,
    amountKobo: w.amountKobo,
    orderCount: w.orderCount,
    status: w.status,
    bankName: w.bankName,
    accountNumber: w.accountNumber,
    accountName: w.accountName,
    method: w.method,
    note: w.note,
    failureReason: w.failureReason,
    createdAt: w.createdAt,
    approvedAt: w.approvedAt,
  };
}

// ---------------------------------------------------------------------------
// Seller actions
// ---------------------------------------------------------------------------

/** Seller asks to withdraw their whole available balance to the bank account on file. */
export async function requestWithdrawal(sellerTgId: string) {
  const seller = await prisma.user.findUnique({ where: { tgId: sellerTgId } });
  if (!seller?.accountNumber || !seller.bankCode || !seller.accountName) {
    throw new ModerationError("Add your bank account first.", 409);
  }
  const open = await prisma.withdrawal.findFirst({ where: { sellerTgId, status: { in: ["REQUESTED", "PROCESSING"] } } });
  if (open) throw new ModerationError("You already have a withdrawal in progress. Wait for it to be paid, or cancel it.", 409);

  const where = await availableOrdersWhere(sellerTgId);
  const withdrawal = await prisma.$transaction(async (tx) => {
    const orders = await tx.mediaOrder.findMany({ where, select: { id: true, amountKobo: true } });
    const amount = orders.reduce((s, o) => s + o.amountKobo, 0);
    if (amount < env.MIN_WITHDRAWAL_KOBO) {
      throw new ModerationError(`The minimum withdrawal is ${formatNaira(env.MIN_WITHDRAWAL_KOBO)}. Your available balance is ${formatNaira(amount)}.`, 409);
    }
    const w = await tx.withdrawal.create({
      data: {
        sellerTgId,
        amountKobo: amount,
        orderCount: orders.length,
        bankCode: seller.bankCode!,
        bankName: seller.bankName,
        accountNumber: seller.accountNumber!,
        accountName: seller.accountName!,
      },
    });
    const claimed = await tx.mediaOrder.updateMany({
      where: { id: { in: orders.map((o) => o.id) }, payoutStatus: "PENDING", withdrawalId: null },
      data: { payoutStatus: "PROCESSING", withdrawalId: w.id },
    });
    if (claimed.count !== orders.length) throw new ModerationError("Your balance changed. Please try again.", 409);
    return w;
  });

  await audit("WITHDRAWAL_REQUESTED", { actorTgId: sellerTgId, entityId: String(withdrawal.id), metadata: { amountKobo: withdrawal.amountKobo } });
  await notifyAdmins(
    `💸 <b>Withdrawal request #${withdrawal.id}</b>\n${escapeHtml(seller.username ? "@" + seller.username : seller.firstName ?? sellerTgId)} wants <b>${formatNaira(withdrawal.amountKobo)}</b> (${withdrawal.orderCount} sale(s)).\n` +
      `🏦 ${escapeHtml(withdrawal.accountName)} · ${escapeHtml(withdrawal.bankName ?? "")} · ${withdrawal.accountNumber}\n\nApprove it in the admin section.`,
  );
  return withdrawal;
}

/** Put a withdrawal's sales back into the seller's balance. */
async function releaseOrders(withdrawalId: number) {
  await prisma.mediaOrder.updateMany({
    where: { withdrawalId, payoutStatus: "PROCESSING" },
    data: { payoutStatus: "PENDING", withdrawalId: null },
  });
}

export async function cancelWithdrawal(sellerTgId: string, withdrawalId: number) {
  const res = await prisma.withdrawal.updateMany({
    where: { id: withdrawalId, sellerTgId, status: "REQUESTED" },
    data: { status: "REJECTED", failureReason: "Cancelled by seller" },
  });
  if (res.count === 0) throw new ModerationError("Only a withdrawal that hasn't been processed yet can be cancelled.", 409);
  await releaseOrders(withdrawalId);
  await audit("WITHDRAWAL_CANCELLED", { actorTgId: sellerTgId, entityId: String(withdrawalId) });
}

// ---------------------------------------------------------------------------
// Admin actions
// ---------------------------------------------------------------------------

export type PayoutMethodInput = "PAYSTACK" | "MANUAL";

async function getRequested(withdrawalId: number) {
  const w = await prisma.withdrawal.findUnique({ where: { id: withdrawalId } });
  if (!w) throw new ModerationError("Withdrawal not found.", 404);
  if (w.status !== "REQUESTED") throw new ModerationError(`This withdrawal is already ${w.status.toLowerCase()}.`, 409);
  if (w.orderCount === 0 || w.amountKobo <= 0) throw new ModerationError("This withdrawal has no sales left in it.", 409);
  return w;
}

async function markWithdrawalPaid(w: Withdrawal, adminTgId: string | null, method: PayoutMethodInput) {
  const res = await prisma.withdrawal.updateMany({ where: { id: w.id, status: { in: ["REQUESTED", "PROCESSING"] } }, data: { status: "PAID" } });
  if (res.count === 0) return;
  await prisma.mediaOrder.updateMany({
    where: { withdrawalId: w.id },
    data: { payoutStatus: "TRANSFERRED", payoutMethod: method, payoutApprovedBy: adminTgId ?? w.approvedByTgId, payoutApprovedAt: new Date() },
  });
  await audit("WITHDRAWAL_PAID", { actorTgId: adminTgId, entityId: String(w.id), metadata: { amountKobo: w.amountKobo, method } });
  await dm(w.sellerTgId, `💸 Your withdrawal of <b>${formatNaira(w.amountKobo)}</b> has been paid to ${escapeHtml(w.accountName)} · ${escapeHtml(w.bankName ?? "")} · ${w.accountNumber}.`);
}

async function failWithdrawal(w: Withdrawal, status: "FAILED" | "REJECTED", reason: string, actorTgId: string | null) {
  const res = await prisma.withdrawal.updateMany({
    where: { id: w.id, status: { in: ["REQUESTED", "PROCESSING"] } },
    data: { status, failureReason: reason.slice(0, 500) },
  });
  if (res.count === 0) return;
  await releaseOrders(w.id);
  await audit(status === "FAILED" ? "WITHDRAWAL_FAILED" : "WITHDRAWAL_REJECTED", { actorTgId, entityId: String(w.id), metadata: { reason } });
  await dm(
    w.sellerTgId,
    `⚠️ Your withdrawal of ${formatNaira(w.amountKobo)} was ${status === "FAILED" ? "not completed" : "declined"}: ${escapeHtml(reason)}\n` +
      `The money is back in your balance. Check your bank details in the Mini App and withdraw again.`,
  );
}

/**
 * Pay a withdrawal request.
 *  - PAYSTACK: one Paystack Transfer for the whole amount, from your Paystack balance.
 *  - MANUAL:   you paid the seller yourself (e.g. from your bank app); just records it.
 */
export async function payWithdrawal(adminTgId: string, withdrawalId: number, method: PayoutMethodInput, note?: string) {
  const w = await getRequested(withdrawalId);

  if (method === "MANUAL") {
    await prisma.withdrawal.update({
      where: { id: w.id },
      data: { method: "MANUAL", approvedByTgId: adminTgId, approvedAt: new Date(), note: note?.slice(0, 500) ?? null },
    });
    await markWithdrawalPaid(w, adminTgId, "MANUAL");
    return { status: "PAID" as const };
  }

  const recipient = await paystack.createTransferRecipient({
    name: w.accountName,
    accountNumber: w.accountNumber,
    bankCode: w.bankCode,
    tgId: w.sellerTgId,
  });
  const reference = `withdrawal_${w.id}_${Date.now().toString(36)}`;
  const claimed = await prisma.withdrawal.updateMany({
    where: { id: w.id, status: "REQUESTED" },
    data: { status: "PROCESSING", method: "PAYSTACK", payoutReference: reference, approvedByTgId: adminTgId, approvedAt: new Date(), note: note?.slice(0, 500) ?? null },
  });
  if (claimed.count === 0) throw new ModerationError("This withdrawal was changed by someone else. Refresh and try again.", 409);

  try {
    const transfer = await paystack.initiateTransfer({
      amountKobo: w.amountKobo,
      recipientCode: recipient.recipientCode,
      reference,
      reason: `Withdrawal #${w.id}`,
    });
    await audit("WITHDRAWAL_TRANSFER_SENT", { actorTgId: adminTgId, entityId: String(w.id), metadata: { reference, status: transfer.status, transferCode: transfer.transfer_code } });
    if (transfer.status === "success") {
      await markWithdrawalPaid({ ...w, approvedByTgId: adminTgId }, adminTgId, "PAYSTACK");
      return { status: "PAID" as const };
    }
    if (transfer.status === "otp") {
      return { status: "PROCESSING" as const, warning: "Paystack is asking for an OTP. Turn off OTP for transfers in your Paystack settings, or finalise it in the dashboard." };
    }
    return { status: "PROCESSING" as const };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/duplicate/i.test(message)) return { status: "PROCESSING" as const };
    // Nothing was sent: put the request back so it can be retried or paid manually.
    await prisma.withdrawal.update({ where: { id: w.id }, data: { status: "REQUESTED", method: null, payoutReference: null } });
    await audit("WITHDRAWAL_TRANSFER_ERROR", { actorTgId: adminTgId, entityId: String(w.id), metadata: { message } });
    throw new ModerationError(`Paystack refused the transfer: ${message}. You can retry, or pay manually and mark it as paid.`, 502);
  }
}

export async function rejectWithdrawal(adminTgId: string, withdrawalId: number, reason: string) {
  const w = await getRequested(withdrawalId).catch(async (e) => {
    // Allow rejecting an empty request too.
    const x = await prisma.withdrawal.findUnique({ where: { id: withdrawalId } });
    if (x?.status === "REQUESTED") return x;
    throw e;
  });
  await failWithdrawal(w, "REJECTED", reason, adminTgId);
}

// ---------------------------------------------------------------------------
// Paystack transfer webhooks
// ---------------------------------------------------------------------------

export async function markPayoutTransferred(payoutReference: string) {
  const w = await prisma.withdrawal.findUnique({ where: { payoutReference } });
  if (w) return markWithdrawalPaid(w, null, "PAYSTACK");

  // Legacy per-order payouts (created before withdrawals existed).
  const order = await prisma.mediaOrder.findUnique({ where: { payoutReference } });
  if (!order) return;
  await prisma.mediaOrder.updateMany({ where: { id: order.id, payoutStatus: { in: ["PENDING", "PROCESSING"] } }, data: { payoutStatus: "TRANSFERRED" } });
}

export async function markPayoutFailed(payoutReference: string, reason: string) {
  const w = await prisma.withdrawal.findUnique({ where: { payoutReference } });
  if (w) {
    await failWithdrawal(w, "FAILED", reason, null);
    await notifyAdmins(`⚠️ <b>Withdrawal #${w.id} failed</b> (${formatNaira(w.amountKobo)}): ${escapeHtml(reason)}. The money went back to the seller's balance.`);
    return;
  }
  const order = await prisma.mediaOrder.findUnique({ where: { payoutReference } });
  if (!order) return;
  await prisma.mediaOrder.updateMany({ where: { id: order.id, payoutStatus: { in: ["PROCESSING", "TRANSFERRED"] } }, data: { payoutStatus: "PENDING", payoutReference: null } });
  await notifyAdmins(`⚠️ <b>Payout failed</b> for order <code>${order.reference}</code>: ${escapeHtml(reason)}. It is back in the seller's balance.`);
}

// ---------------------------------------------------------------------------
// Pulling a sale out of an unpaid withdrawal (refund / dispute)
// ---------------------------------------------------------------------------

/**
 * If the order is in a withdrawal that hasn't been sent yet, remove it from that withdrawal.
 * Returns false if the withdrawal is already being paid (the order can't be detached).
 */
async function detachFromWithdrawal(order: MediaOrder): Promise<boolean> {
  if (!order.withdrawalId) return true;
  const w = await prisma.withdrawal.findUnique({ where: { id: order.withdrawalId } });
  if (!w || w.status === "FAILED" || w.status === "REJECTED") return true;
  if (w.status !== "REQUESTED") return false;
  await prisma.$transaction([
    prisma.mediaOrder.update({ where: { id: order.id }, data: { withdrawalId: null, payoutStatus: "PENDING" } }),
    prisma.withdrawal.update({ where: { id: w.id }, data: { amountKobo: { decrement: order.amountKobo }, orderCount: { decrement: 1 } } }),
  ]);
  const updated = await prisma.withdrawal.findUnique({ where: { id: w.id } });
  if (updated && updated.orderCount <= 0) {
    await prisma.withdrawal.update({ where: { id: w.id }, data: { status: "REJECTED", failureReason: "All sales in it were disputed or refunded" } });
  }
  await dm(
    w.sellerTgId,
    `ℹ️ ${formatNaira(order.amountKobo)} from “${escapeHtml(await titleOf(order.mediaShortCode))}” was removed from your withdrawal #${w.id} because the buyer raised a problem. ` +
      (updated && updated.orderCount > 0 ? `Your withdrawal is now ${formatNaira(updated.amountKobo)}.` : `That withdrawal is now empty and was closed.`),
  );
  return true;
}

// ---------------------------------------------------------------------------
// Refunds
// ---------------------------------------------------------------------------

export async function refundOrder(adminTgId: string, reference: string, opts: { reason: string; amountKobo?: number; force?: boolean }) {
  let order = await getOrder(reference);
  if (order.status !== "PAID" && order.status !== "DELIVERED") throw new ModerationError("Only paid orders can be refunded.", 409);

  if (order.payoutStatus === "PROCESSING") {
    const detached = await detachFromWithdrawal(order);
    if (!detached) throw new ModerationError("The seller's withdrawal containing this sale is being paid right now. Wait for it to finish first.", 409);
    order = await getOrder(reference);
  }
  if (order.payoutStatus === "TRANSFERRED" && !opts.force) {
    throw new ModerationError("The seller has already withdrawn this money. Refunding now means the platform covers the loss. Confirm to continue.", 428);
  }
  const amountKobo = opts.amountKobo ?? order.totalKobo;
  if (amountKobo <= 0 || amountKobo > order.totalKobo) throw new ModerationError("Refund amount must be between ₦0.01 and the order total.");

  const previous = { status: order.status, payoutStatus: order.payoutStatus };
  const claimed = await prisma.mediaOrder.updateMany({
    where: { id: order.id, status: { in: OWNED }, payoutStatus: { not: "PROCESSING" } },
    data: {
      status: "REFUNDED",
      refundStatus: "PENDING",
      refundAmountKobo: amountKobo,
      refundReason: opts.reason.slice(0, 500),
      refundedByTgId: adminTgId,
      refundedAt: new Date(),
      ...(order.payoutStatus === "TRANSFERRED" ? {} : { payoutStatus: "CANCELLED" as const }),
    },
  });
  if (claimed.count === 0) throw new ModerationError("Order was changed by someone else. Refresh and try again.", 409);

  try {
    const refund = await paystack.createRefund({
      reference: order.paystackReference ?? order.reference,
      amountKobo: amountKobo === order.totalKobo ? undefined : amountKobo,
      customerNote: "Refund for your purchase",
      merchantNote: `Order ${order.reference}: ${opts.reason}`,
    });
    if (refund.status === "processed") await prisma.mediaOrder.update({ where: { id: order.id }, data: { refundStatus: "PROCESSED" } });
  } catch (err) {
    await prisma.mediaOrder.update({
      where: { id: order.id },
      data: { status: previous.status, payoutStatus: previous.payoutStatus, refundStatus: "FAILED" },
    });
    const message = err instanceof Error ? err.message : String(err);
    await audit("REFUND_ERROR", { actorTgId: adminTgId, entityId: reference, metadata: { message } });
    throw new ModerationError(`Paystack refused the refund: ${message}`, 502);
  }

  await prisma.mediaListing.updateMany({ where: { shortCode: order.mediaShortCode, salesCount: { gt: 0 } }, data: { salesCount: { decrement: 1 } } });
  await prisma.dispute.updateMany({
    where: { orderReference: reference, status: "OPEN" },
    data: { status: "REFUNDED", resolvedByTgId: adminTgId, resolvedAt: new Date(), resolutionNote: opts.reason.slice(0, 1000) },
  });
  await audit("ORDER_REFUNDED", { actorTgId: adminTgId, entityId: reference, metadata: { amountKobo, reason: opts.reason, sellerAlreadyPaid: previous.payoutStatus === "TRANSFERRED" } });

  const title = escapeHtml(await titleOf(order.mediaShortCode));
  await dm(order.buyerTgId, `↩️ You've been refunded <b>${formatNaira(amountKobo)}</b> for “${title}”. Refunds can take a few business days to reach your account.`);
  if (previous.payoutStatus !== "TRANSFERRED") {
    await dm(order.sellerTgId, `↩️ The sale of “${title}” was refunded to the buyer by the admins, so ${formatNaira(order.amountKobo)} was removed from your balance.`);
  }
  return { refundStatus: "PENDING" as const };
}

/** Paystack refund.* webhook. */
export async function applyRefundEvent(transactionReference: string, status: "processed" | "failed" | "pending") {
  const order = await prisma.mediaOrder.findFirst({ where: { OR: [{ paystackReference: transactionReference }, { reference: transactionReference }] } });
  if (!order || order.status !== "REFUNDED") return;
  if (status === "processed") {
    await prisma.mediaOrder.update({ where: { id: order.id }, data: { refundStatus: "PROCESSED" } });
    await audit("REFUND_PROCESSED", { entityId: order.reference });
  } else if (status === "failed") {
    await prisma.mediaOrder.update({ where: { id: order.id }, data: { refundStatus: "FAILED" } });
    await audit("REFUND_FAILED", { entityId: order.reference });
    await notifyAdmins(`⚠️ <b>Refund failed</b> for order <code>${order.reference}</code>. Check the Paystack dashboard.`);
  }
}

// ---------------------------------------------------------------------------
// Disputes
// ---------------------------------------------------------------------------

export async function openDispute(buyerTgId: string, reference: string, reason: string) {
  const order = await getOrder(reference);
  if (order.buyerTgId !== buyerTgId) throw new ModerationError("Order not found.", 404);
  if (order.status !== "PAID" && order.status !== "DELIVERED") throw new ModerationError("Only paid orders can be disputed.", 409);
  const open = await prisma.dispute.findFirst({ where: { orderReference: reference, status: "OPEN" } });
  if (open) throw new ModerationError("You already have an open dispute for this order.", 409);
  const dispute = await prisma.dispute.create({ data: { orderReference: reference, openedByTgId: buyerTgId, reason: reason.slice(0, 1000) } });
  // Hold the money: take the sale out of an unpaid withdrawal.
  if (order.payoutStatus === "PROCESSING") await detachFromWithdrawal(order);
  await audit("DISPUTE_OPENED", { actorTgId: buyerTgId, entityId: reference, metadata: { disputeId: dispute.id } });
  await notifyAdmins(
    `⚖️ <b>New dispute</b> on order <code>${reference}</code> (${formatNaira(order.totalKobo)})\n“${escapeHtml(await titleOf(order.mediaShortCode))}”\n` +
      `Reason: ${escapeHtml(reason)}\n\nThe seller can't withdraw this sale until you resolve it.`,
  );
  return dispute;
}

/** Paystack chargeback (charge.dispute.create): record it so admins see it and the money is held. */
export async function recordChargeback(transactionReference: string, reason: string) {
  const order = await prisma.mediaOrder.findFirst({ where: { OR: [{ paystackReference: transactionReference }, { reference: transactionReference }] } });
  if (!order) return;
  const open = await prisma.dispute.findFirst({ where: { orderReference: order.reference, status: "OPEN" } });
  if (open) return;
  await prisma.dispute.create({
    data: { orderReference: order.reference, openedByTgId: order.buyerTgId, reason: `Paystack chargeback: ${reason}`.slice(0, 1000), source: "PAYSTACK" },
  });
  if (order.payoutStatus === "PROCESSING") await detachFromWithdrawal(order);
  await audit("CHARGEBACK_OPENED", { entityId: order.reference, metadata: { reason } });
  await notifyAdmins(`⚖️ <b>Paystack chargeback</b> on order <code>${order.reference}</code>. Respond in the Paystack dashboard; the seller can't withdraw this sale meanwhile.`);
}

export async function resolveDispute(adminTgId: string, disputeId: number, action: "refund" | "reject", note: string, opts: { force?: boolean } = {}) {
  const dispute = await prisma.dispute.findUnique({ where: { id: disputeId } });
  if (!dispute || dispute.status !== "OPEN") throw new ModerationError("Dispute not found or already resolved.", 404);

  if (action === "refund") {
    await refundOrder(adminTgId, dispute.orderReference, { reason: note || "Dispute resolved in buyer's favour", force: opts.force });
    return;
  }
  await prisma.dispute.update({
    where: { id: disputeId },
    data: { status: "REJECTED", resolvedByTgId: adminTgId, resolvedAt: new Date(), resolutionNote: note.slice(0, 1000) },
  });
  await audit("DISPUTE_REJECTED", { actorTgId: adminTgId, entityId: dispute.orderReference, metadata: { disputeId, note } });
  await dm(
    dispute.openedByTgId,
    `⚖️ Your dispute on order <code>${dispute.orderReference}</code> was reviewed and closed without a refund.${note ? `\nNote from the admins: ${escapeHtml(note)}` : ""}`,
  );
  log.info("dispute rejected", { disputeId });
}
