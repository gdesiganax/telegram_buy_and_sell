import { Prisma, type MediaListing, type MediaOrder, type User } from "@prisma/client";
import { InlineKeyboard, InputMediaBuilder } from "grammy";
import { env } from "../config/env";
import { MAX_FILES_PER_POST, itemsOf, mediaCounts, mediaSummary } from "./listings";
import { bot } from "../bot/bot";
import { miniAppUrl } from "../bot/links";
import { audit } from "../lib/audit";
import { newOrderReference } from "../lib/ids";
import { log } from "../lib/logger";
import { computeFees, formatNaira } from "../lib/money";
import { prisma } from "../lib/prisma";
import { escapeHtml } from "../lib/text";
import { isBanned } from "./moderation";
import * as paystack from "./paystack";

// ---------------------------------------------------------------------------
// Purchase flow (shared by the bot callback, /start unlock_ and the Mini App)
// ---------------------------------------------------------------------------

/** Orders that grant access to the media. */
export const OWNED_STATUSES = ["PAID", "DELIVERED"] as const;

function customerEmailFor(tgId: string): string {
  let domain = "example.com";
  try {
    if (env.WEBHOOK_URL) domain = new URL(env.WEBHOOK_URL).hostname;
  } catch {
    /* keep default */
  }
  return `tg${tgId}@${domain}`;
}

export function paymentCallbackUrl(): string | undefined {
  return env.WEBHOOK_URL ? `${env.WEBHOOK_URL}/payment/callback` : undefined;
}

export type PurchaseResult =
  | { kind: "owned"; listing: MediaListing; order: MediaOrder | null }
  | { kind: "pending"; listing: MediaListing; order: MediaOrder }
  | { kind: "unavailable"; reason: string };

export async function findOwnedOrder(buyerTgId: string, shortCode: string) {
  return prisma.mediaOrder.findFirst({
    where: { buyerTgId, mediaShortCode: shortCode, status: { in: [...OWNED_STATUSES] } },
    orderBy: { createdAt: "desc" },
  });
}

/**
 * Returns the buyer's access state for a listing. When they don't own it yet, returns a pending
 * order with a Paystack Checkout link (reused while the price is unchanged).
 */
export async function startPurchase(buyer: User, shortCode: string): Promise<PurchaseResult> {
  if (isBanned(buyer)) return { kind: "unavailable", reason: "Your account has been banned from this service." };

  const listing = await prisma.mediaListing.findUnique({ where: { shortCode } });
  if (!listing || listing.status === "DELETED" || listing.status === "REMOVED") {
    return { kind: "unavailable", reason: "This item is no longer available." };
  }

  // Sellers always have access to their own media.
  if (listing.sellerTgId === buyer.tgId) return { kind: "owned", listing, order: null };

  const owned = await findOwnedOrder(buyer.tgId, shortCode);
  if (owned) return { kind: "owned", listing, order: owned };

  if (listing.status !== "ACTIVE") return { kind: "unavailable", reason: "The seller has paused sales of this item." };
  const seller = await prisma.user.findUnique({ where: { tgId: listing.sellerTgId } });
  if (isBanned(seller)) return { kind: "unavailable", reason: "This item is no longer available." };

  const fees = computeFees(listing.priceKobo);
  const existing = await prisma.mediaOrder.findFirst({
    where: { buyerTgId: buyer.tgId, mediaShortCode: shortCode, status: "PENDING" },
    orderBy: { createdAt: "desc" },
  });
  if (existing?.authorizationUrl && existing.totalKobo === fees.totalKobo) {
    return { kind: "pending", listing, order: existing };
  }
  if (existing) {
    // Price changed (or checkout never initialised): retire the old checkout.
    // If the buyer still pays the old link, the payment is accepted (see applyConfirmedCharge).
    await prisma.mediaOrder.updateMany({ where: { id: existing.id, status: "PENDING" }, data: { status: "FAILED" } });
  }

  const order = await prisma.mediaOrder.create({
    data: {
      reference: newOrderReference(),
      mediaShortCode: shortCode,
      buyerTgId: buyer.tgId,
      sellerTgId: listing.sellerTgId,
      amountKobo: fees.priceKobo,
      feeKobo: fees.feeKobo,
      totalKobo: fees.totalKobo,
    },
  });

  try {
    const checkout = await paystack.initializeTransaction({
      email: customerEmailFor(buyer.tgId),
      amountKobo: order.totalKobo,
      reference: order.reference,
      callbackUrl: paymentCallbackUrl(),
      metadata: {
        orderReference: order.reference,
        shortCode,
        buyerTgId: buyer.tgId,
        custom_fields: [{ display_name: "Item", variable_name: "item", value: listing.title.slice(0, 100) }],
      },
    });
    const updated = await prisma.mediaOrder.update({
      where: { id: order.id },
      data: { authorizationUrl: checkout.authorizationUrl, paystackAccessCode: checkout.accessCode },
    });
    await audit("ORDER_CREATED", { actorTgId: buyer.tgId, entityId: order.reference, metadata: { shortCode, totalKobo: order.totalKobo } });
    return { kind: "pending", listing, order: updated };
  } catch (err) {
    await prisma.mediaOrder.update({ where: { id: order.id }, data: { status: "FAILED" } });
    throw err;
  }
}

/** Telegram message (HTML) with the checkout link for a pending order. */
export function paymentInstructions(listing: MediaListing, order: MediaOrder) {
  const text =
    `🔒 <b>${escapeHtml(listing.title)}</b>\n\n` +
    `Price ${formatNaira(order.amountKobo)} + service fee ${formatNaira(order.feeKobo)}\n` +
    `<b>Total: ${formatNaira(order.totalKobo)}</b>\n\n` +
    `Tap <b>Open checkout</b> to pay securely with Paystack (card, bank transfer or USSD). ` +
    `Your file is sent here automatically as soon as the payment is confirmed.\n\n` +
    `Reference: <code>${order.reference}</code>`;

  const kb = new InlineKeyboard();
  const url = miniAppUrl({ screen: "checkout", code: listing.shortCode });
  if (url) kb.webApp(`🔓 Open checkout · ${formatNaira(order.totalKobo)}`, url);
  else if (order.authorizationUrl) kb.url(`💳 Pay ${formatNaira(order.totalKobo)}`, order.authorizationUrl);
  return { text, reply_markup: kb };
}

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

export function deliveryCaption(listing: MediaListing): string {
  const { photos, videos } = mediaCounts(listing);
  const many = photos + videos > 1;
  return (
    `✅ <b>${escapeHtml(listing.title)}</b>${many ? ` · ${mediaSummary(listing)}` : ""}\n` +
    `Unlocked via @${escapeHtml(bot.botInfo.username ?? "")}. Forwarding and saving are disabled for ${many ? "these files" : "this file"}.`
  );
}

/** Send the original file(s) to a user: one message, or one album for a bundle. Throws if Telegram refuses. */
export async function sendMediaTo(chatId: string, listing: MediaListing, caption = deliveryCaption(listing)) {
  const items = await itemsOf(listing);
  if (items.length === 1) {
    const it = items[0]!;
    const opts = { protect_content: true, caption, parse_mode: "HTML" as const };
    if (it.mediaType === "PHOTO") await bot.api.sendPhoto(chatId, it.fileId, opts);
    else await bot.api.sendVideo(chatId, it.fileId, { ...opts, supports_streaming: true });
    return;
  }
  // Albums hold up to 10 items (a post never has more); caption goes on the first one.
  for (let start = 0; start < items.length; start += MAX_FILES_PER_POST) {
    const media = items.slice(start, start + MAX_FILES_PER_POST).map((it, i) => {
      const opts = start === 0 && i === 0 ? { caption, parse_mode: "HTML" as const } : {};
      return it.mediaType === "PHOTO" ? InputMediaBuilder.photo(it.fileId, opts) : InputMediaBuilder.video(it.fileId, { ...opts, supports_streaming: true });
    });
    if (media.length === 1) {
      const it = items[start]!;
      if (it.mediaType === "PHOTO") await bot.api.sendPhoto(chatId, it.fileId, { protect_content: true });
      else await bot.api.sendVideo(chatId, it.fileId, { protect_content: true, supports_streaming: true });
    } else {
      await bot.api.sendMediaGroup(chatId, media, { protect_content: true });
    }
  }
}

const inFlight = new Set<string>();
const retryAfter = new Map<string, number>();

async function deliverOrder(order: MediaOrder): Promise<boolean> {
  const listing = await prisma.mediaListing.findUnique({ where: { shortCode: order.mediaShortCode } });
  if (!listing) {
    log.error("paid order for missing listing", { reference: order.reference });
    return false;
  }
  try {
    await sendMediaTo(order.buyerTgId, listing);
  } catch (err) {
    log.warn("delivery failed, will retry", { reference: order.reference, err: String(err) });
    await audit("DELIVERY_FAILED", { actorTgId: order.buyerTgId, entityId: order.reference, metadata: { err: String(err) } });
    retryAfter.set(`deliver:${order.id}`, Date.now() + 5 * 60_000);
    return false;
  }
  const res = await prisma.mediaOrder.updateMany({
    where: { id: order.id, status: "PAID" },
    data: { status: "DELIVERED", deliveredAt: new Date() },
  });
  if (res.count === 0) return true;
  await audit("ORDER_DELIVERED", { actorTgId: order.buyerTgId, entityId: order.reference });

  // Tell the seller. Payouts are released by an admin.
  await bot.api
    .sendMessage(
      order.sellerTgId,
      `🎉 <b>New sale!</b> “${escapeHtml(listing.title)}” was just unlocked.\n` +
        `<b>${formatNaira(order.amountKobo)}</b> was added to your balance. Open the Mini App and tap <b>Withdraw</b> whenever you want your money.`,
      { parse_mode: "HTML" },
    )
    .catch(() => undefined);
  return true;
}

/** Deliver media after payment. Safe to call repeatedly. */
export async function fulfilOrder(orderId: number): Promise<void> {
  const key = `order:${orderId}`;
  if (inFlight.has(key)) return;
  const wait = retryAfter.get(`deliver:${orderId}`);
  if (wait && wait > Date.now()) return;
  inFlight.add(key);
  try {
    const order = await prisma.mediaOrder.findUnique({ where: { id: orderId } });
    if (order?.status === "PAID") await deliverOrder(order);
  } catch (err) {
    log.error("fulfilOrder failed", { orderId, err: String(err) });
  } finally {
    inFlight.delete(key);
  }
}

// ---------------------------------------------------------------------------
// Payment confirmation
// ---------------------------------------------------------------------------

/**
 * Apply a charge already verified with Paystack (status=success). Returns the order id to deliver,
 * or null if nothing new happened.
 */
async function applyConfirmedCharge(tx: paystack.VerifiedTransaction): Promise<number | null> {
  const order = await prisma.mediaOrder.findUnique({ where: { reference: tx.reference } });
  if (!order) {
    await audit("PAYMENT_UNMATCHED", { entityId: tx.reference, metadata: { amount: tx.amount } });
    return null;
  }
  if (order.status === "PAID") return order.id; // not delivered yet: let the caller retry delivery
  // A retired (FAILED) checkout that still gets paid is honoured.
  if (order.status !== "PENDING" && order.status !== "FAILED") return null;

  if (tx.currency !== "NGN" || tx.amount < order.totalKobo) {
    await audit("PAYMENT_UNDERPAID", { actorTgId: order.buyerTgId, entityId: order.reference, metadata: { amount: tx.amount, currency: tx.currency } });
    await notifyUnderpaid(order, tx.amount);
    return null;
  }

  try {
    const claimed = await prisma.$transaction(async (db) => {
      const res = await db.mediaOrder.updateMany({
        where: { id: order.id, status: { in: ["PENDING", "FAILED"] } },
        data: {
          status: "PAID",
          paidAt: tx.paid_at ? new Date(tx.paid_at) : new Date(),
          paystackReference: tx.reference,
          paymentChannel: tx.channel?.slice(0, 32),
        },
      });
      if (res.count === 0) return false;
      await db.mediaListing.update({ where: { shortCode: order.mediaShortCode }, data: { salesCount: { increment: 1 } } });
      return true;
    });
    if (!claimed) return null;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return null;
    throw err;
  }

  await audit("ORDER_PAID", {
    actorTgId: order.buyerTgId,
    entityId: order.reference,
    metadata: { amount: tx.amount, channel: tx.channel, overpaidKobo: tx.amount - order.totalKobo },
  });

  // If the buyer also has another pending checkout for the same item, retire it.
  await prisma.mediaOrder.updateMany({
    where: { buyerTgId: order.buyerTgId, mediaShortCode: order.mediaShortCode, status: "PENDING", id: { not: order.id } },
    data: { status: "FAILED" },
  });
  return order.id;
}

async function notifyUnderpaid(order: MediaOrder, amount: number) {
  await bot.api
    .sendMessage(
      order.buyerTgId,
      `We received ${formatNaira(amount)} for order <code>${order.reference}</code>, which is less than the total of ${formatNaira(order.totalKobo)}. ` +
        `An admin will review it. Please contact support if you need help.`,
      { parse_mode: "HTML" },
    )
    .catch(() => undefined);
}

export type ConfirmResult = "paid" | "pending" | "failed" | "unknown";

/**
 * Check a reference with Paystack and apply it. Used by the webhook, the payment callback page,
 * the Mini App "I've paid" button, admins and the reconcile job. Idempotent.
 */
export async function confirmPaymentByReference(reference: string): Promise<ConfirmResult> {
  let tx: paystack.VerifiedTransaction;
  try {
    tx = await paystack.verifyTransaction(reference);
  } catch (err) {
    if (err instanceof paystack.PaystackError && err.httpStatus === 400) return "unknown"; // checkout not opened yet
    throw err;
  }
  if (tx.status !== "success") return tx.status === "failed" || tx.status === "reversed" ? "failed" : "pending";
  const orderId = await applyConfirmedCharge(tx);
  if (orderId !== null) setImmediate(() => void fulfilOrder(orderId));
  return "paid";
}

// ---------------------------------------------------------------------------
// Background jobs
// ---------------------------------------------------------------------------

/**
 * Every 2 minutes: retry deliveries that failed. Every 6 minutes: re-check recent unpaid checkouts with
 * Paystack, in case a webhook was missed.
 */
export function startBackgroundJobs(intervalMs = 2 * 60_000) {
  let tick = 0;
  const run = async () => {
    tick++;
    try {
      const stale = new Date(Date.now() - 60_000);
      const paid = await prisma.mediaOrder.findMany({
        where: { status: "PAID", paidAt: { lt: stale } },
        select: { id: true },
        take: 50,
        orderBy: { paidAt: "asc" },
      });
      for (const o of paid) await fulfilOrder(o.id);

      if (tick % 3 === 1) {
        const pending = await prisma.mediaOrder.findMany({
          where: {
            status: "PENDING",
            authorizationUrl: { not: null },
            createdAt: { gt: new Date(Date.now() - 60 * 60_000), lt: new Date(Date.now() - 3 * 60_000) },
          },
          select: { reference: true },
          take: 15,
          orderBy: { createdAt: "desc" },
        });
        for (const o of pending) await confirmPaymentByReference(o.reference).catch(() => undefined);
      }
    } catch (err) {
      log.error("background job failed", { err: String(err) });
    }
  };
  const timer = setInterval(run, intervalMs);
  timer.unref();
  setTimeout(run, 15_000).unref();
  return timer;
}
