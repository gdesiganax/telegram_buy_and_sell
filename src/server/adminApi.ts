import { Prisma, type User } from "@prisma/client";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { env } from "../config/env";
import { prisma } from "../lib/prisma";
import { banUser, isAdminUser, isBanned, isSuperAdmin, restoreListing, setRole, takeDownListing, unbanUser } from "../services/moderation";
import { OWNED_STATUSES, confirmPaymentByReference, sendMediaTo } from "../services/orders";
import { payWithdrawal, publicWithdrawal, refundOrder, rejectWithdrawal, resolveDispute } from "../services/payouts";
import { displayName, upsertUser } from "../services/users";
import { requireTelegramAuth } from "./auth";
import { signedMediaUrl } from "./adminMedia";
import { mediaCounts } from "../services/listings";
import { HttpError, rateLimit } from "./miniappApi";

/** Only the owner (SUPER_ADMIN_TG_ID) and admins the owner promoted get past this. */
async function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  const user = await upsertUser(req.tgUser!);
  if (!isAdminUser(user)) return next(new HttpError(403, "Admins only."));
  req.appUser = user;
  next();
}

const actor = (req: Request) => req.appUser!.tgId;
const take = (v: unknown, def = 50) => Math.min(Math.max(Number(v) || def, 1), 200);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

async function userMap(tgIds: string[]) {
  const ids = [...new Set(tgIds.filter(Boolean))];
  const users = ids.length ? await prisma.user.findMany({ where: { tgId: { in: ids } } }) : [];
  return new Map(users.map((u) => [u.tgId, u]));
}

function userBrief(u: User | undefined, tgId: string) {
  return {
    tgId,
    name: u ? displayName(u) : tgId,
    username: u?.username ?? null,
    banned: isBanned(u),
    isAdmin: isAdminUser(u),
  };
}

export function adminRouter(): Router {
  const r = Router();
  r.use(requireTelegramAuth);
  r.use(requireAdmin);
  r.use(rateLimit("admin", 240, 60_000));

  // ------------------------------------------------------------------ overview
  r.get("/overview", async (_req, res) => {
    const owned = { status: { in: [...OWNED_STATUSES] } } satisfies Prisma.MediaOrderWhereInput;
    const [sales, awaiting, paidOut, refunds, openDisputes, openReports, users, banned, activeListings, todayOrders, recent] = await Promise.all([
      prisma.mediaOrder.aggregate({ where: owned, _sum: { totalKobo: true, feeKobo: true, amountKobo: true }, _count: true }),
      prisma.withdrawal.aggregate({ where: { status: "REQUESTED" }, _sum: { amountKobo: true }, _count: true }),
      prisma.withdrawal.aggregate({ where: { status: "PAID" }, _sum: { amountKobo: true }, _count: true }),
      prisma.mediaOrder.aggregate({ where: { status: "REFUNDED" }, _sum: { refundAmountKobo: true }, _count: true }),
      prisma.dispute.count({ where: { status: "OPEN" } }),
      prisma.report.count({ where: { status: "OPEN" } }),
      prisma.user.count(),
      prisma.user.count({ where: { bannedAt: { not: null } } }),
      prisma.mediaListing.count({ where: { status: "ACTIVE" } }),
      prisma.mediaOrder.count({ where: { ...owned, paidAt: { gte: new Date(new Date().setHours(0, 0, 0, 0)) } } }),
      prisma.auditEvent.findMany({ orderBy: { id: "desc" }, take: 30 }),
    ]);
    const newUploads = await prisma.mediaListing.count({ where: { reviewedAt: null, status: { in: ["ACTIVE", "PAUSED"] } } });
    const balances = await prisma.mediaOrder.aggregate({ where: { ...owned, payoutStatus: "PENDING" }, _sum: { amountKobo: true } });
    const names = await userMap(recent.map((e) => e.actorTgId ?? ""));
    res.json({
      stats: {
        salesCount: sales._count,
        grossKobo: sales._sum.totalKobo ?? 0,
        feesKobo: sales._sum.feeKobo ?? 0,
        sellerEarningsKobo: sales._sum.amountKobo ?? 0,
        awaitingPayoutCount: awaiting._count, // withdrawal requests waiting for an admin
        awaitingPayoutKobo: awaiting._sum.amountKobo ?? 0,
        sellerBalancesKobo: balances._sum.amountKobo ?? 0, // earned but not yet requested
        paidOutCount: paidOut._count,
        paidOutKobo: paidOut._sum.amountKobo ?? 0,
        refundsCount: refunds._count,
        refundsKobo: refunds._sum.refundAmountKobo ?? 0,
        openDisputes,
        openReports,
        newUploads,
        users,
        banned,
        activeListings,
        todayOrders,
      },
      activity: recent.map((e) => ({
        id: e.id,
        type: e.type,
        actor: e.actorTgId ? userBrief(names.get(e.actorTgId), e.actorTgId).name : null,
        entityId: e.entityId,
        createdAt: e.createdAt,
      })),
    });
  });

  // ------------------------------------------------------------------ orders & payouts
  r.get("/orders", async (req, res) => {
    const view = str(req.query.view) || "paid";
    const q = str(req.query.q);
    const where: Prisma.MediaOrderWhereInput = {};
    if (view === "paid") Object.assign(where, { status: { in: [...OWNED_STATUSES] } });
    else if (view === "pending") Object.assign(where, { status: "PENDING" });
    else if (view === "refunded") Object.assign(where, { status: "REFUNDED" });
    else if (view === "all") Object.assign(where, { status: { not: "FAILED" } });
    if (q) {
      where.OR = [{ reference: { contains: q } }, { mediaShortCode: q }, { buyerTgId: q }, { sellerTgId: q }];
    }
    const orders = await prisma.mediaOrder.findMany({ where, orderBy: { id: "desc" }, take: take(req.query.limit) });

    const [names, listings, disputes] = await Promise.all([
      userMap(orders.flatMap((o) => [o.buyerTgId, o.sellerTgId])),
      prisma.mediaListing.findMany({ where: { shortCode: { in: orders.map((o) => o.mediaShortCode) } }, select: { shortCode: true, title: true, mediaType: true, status: true } }),
      prisma.dispute.findMany({ where: { orderReference: { in: orders.map((o) => o.reference) }, status: "OPEN" }, select: { orderReference: true } }),
    ]);
    const listingMap = new Map(listings.map((l) => [l.shortCode, l]));
    const disputed = new Set(disputes.map((d) => d.orderReference));

    res.json({
      orders: orders.map((o) => {
        const seller = names.get(o.sellerTgId);
        return {
          reference: o.reference,
          shortCode: o.mediaShortCode,
          title: listingMap.get(o.mediaShortCode)?.title ?? "Removed item",
          mediaType: listingMap.get(o.mediaShortCode)?.mediaType ?? null,
          listingStatus: listingMap.get(o.mediaShortCode)?.status ?? null,
          buyer: userBrief(names.get(o.buyerTgId), o.buyerTgId),
          seller: {
            ...userBrief(seller, o.sellerTgId),
            bank: seller?.accountNumber ? { bankName: seller.bankName, accountNumber: seller.accountNumber, accountName: seller.accountName } : null,
          },
          amountKobo: o.amountKobo,
          feeKobo: o.feeKobo,
          totalKobo: o.totalKobo,
          status: o.status,
          paymentChannel: o.paymentChannel,
          payoutStatus: o.payoutStatus,
          payoutMethod: o.payoutMethod,
          payoutNote: o.payoutNote,
          payoutApprovedAt: o.payoutApprovedAt,
          withdrawalId: o.withdrawalId,
          refundStatus: o.refundStatus,
          refundAmountKobo: o.refundAmountKobo,
          refundReason: o.refundReason,
          hasOpenDispute: disputed.has(o.reference),
          createdAt: o.createdAt,
          paidAt: o.paidAt,
          deliveredAt: o.deliveredAt,
        };
      }),
    });
  });

  // ------------------------------------------------------------------ withdrawals
  r.get("/withdrawals", async (req, res) => {
    const status = str(req.query.status) || "REQUESTED";
    const list = await prisma.withdrawal.findMany({
      where: status === "ALL" ? {} : { status: status as "REQUESTED" | "PROCESSING" | "PAID" | "FAILED" | "REJECTED" },
      orderBy: { id: status === "REQUESTED" ? "asc" : "desc" },
      take: take(req.query.limit),
    });
    const names = await userMap(list.flatMap((w) => [w.sellerTgId, w.approvedByTgId ?? ""]));
    res.json({
      withdrawals: list.map((w) => ({
        ...publicWithdrawal(w),
        seller: userBrief(names.get(w.sellerTgId), w.sellerTgId),
        approvedBy: w.approvedByTgId ? userBrief(names.get(w.approvedByTgId), w.approvedByTgId).name : null,
        payoutReference: w.payoutReference,
      })),
    });
  });

  /** The sales included in a withdrawal. */
  r.get("/withdrawals/:id/orders", async (req, res) => {
    const orders = await prisma.mediaOrder.findMany({ where: { withdrawalId: Number(req.params.id) }, orderBy: { id: "asc" } });
    const titles = new Map(
      (await prisma.mediaListing.findMany({ where: { shortCode: { in: orders.map((o) => o.mediaShortCode) } }, select: { shortCode: true, title: true } })).map((l) => [l.shortCode, l.title]),
    );
    const names = await userMap(orders.map((o) => o.buyerTgId));
    res.json({
      orders: orders.map((o) => ({
        reference: o.reference,
        title: titles.get(o.mediaShortCode) ?? "Removed item",
        amountKobo: o.amountKobo,
        buyer: userBrief(names.get(o.buyerTgId), o.buyerTgId),
        paidAt: o.paidAt,
      })),
    });
  });

  r.post("/withdrawals/:id/pay", async (req, res) => {
    const body = z.object({ method: z.enum(["PAYSTACK", "MANUAL"]), note: z.string().max(500).optional() }).parse(req.body);
    res.json(await payWithdrawal(actor(req), Number(req.params.id), body.method, body.note));
  });

  r.post("/withdrawals/:id/reject", async (req, res) => {
    const { reason } = z.object({ reason: z.string().trim().min(3, "Give a reason").max(500) }).parse(req.body);
    await rejectWithdrawal(actor(req), Number(req.params.id), reason);
    res.json({ ok: true });
  });

  r.post("/orders/:reference/refund", async (req, res) => {
    const body = z
      .object({ reason: z.string().trim().min(3, "Give a reason").max(500), amountKobo: z.number().int().positive().optional(), force: z.boolean().optional() })
      .parse(req.body);
    res.json(await refundOrder(actor(req), String(req.params.reference), body));
  });

  /** Re-check an unpaid order with Paystack (e.g. the buyer says they paid). */
  r.post("/orders/:reference/verify", async (req, res) => {
    const reference = String(req.params.reference);
    const exists = await prisma.mediaOrder.findUnique({ where: { reference } });
    if (!exists) throw new HttpError(404, "Order not found.");
    res.json({ result: await confirmPaymentByReference(reference) });
  });

  // ------------------------------------------------------------------ disputes
  r.get("/disputes", async (req, res) => {
    const status = str(req.query.status) || "OPEN";
    const disputes = await prisma.dispute.findMany({
      where: status === "ALL" ? {} : { status: status as "OPEN" | "REFUNDED" | "REJECTED" },
      orderBy: { id: status === "OPEN" ? "asc" : "desc" },
      take: take(req.query.limit),
    });
    const orders = await prisma.mediaOrder.findMany({ where: { reference: { in: disputes.map((d) => d.orderReference) } } });
    const orderMap = new Map(orders.map((o) => [o.reference, o]));
    const listings = await prisma.mediaListing.findMany({ where: { shortCode: { in: orders.map((o) => o.mediaShortCode) } }, select: { shortCode: true, title: true } });
    const titles = new Map(listings.map((l) => [l.shortCode, l.title]));
    const names = await userMap(orders.flatMap((o) => [o.buyerTgId, o.sellerTgId]).concat(disputes.map((d) => d.resolvedByTgId ?? "")));
    res.json({
      disputes: disputes.map((d) => {
        const o = orderMap.get(d.orderReference);
        return {
          id: d.id,
          status: d.status,
          source: d.source,
          reason: d.reason,
          resolutionNote: d.resolutionNote,
          resolvedBy: d.resolvedByTgId ? userBrief(names.get(d.resolvedByTgId), d.resolvedByTgId).name : null,
          createdAt: d.createdAt,
          resolvedAt: d.resolvedAt,
          order: o
            ? {
                reference: o.reference,
                shortCode: o.mediaShortCode,
                title: titles.get(o.mediaShortCode) ?? "Removed item",
                totalKobo: o.totalKobo,
                amountKobo: o.amountKobo,
                status: o.status,
                payoutStatus: o.payoutStatus,
                buyer: userBrief(names.get(o.buyerTgId), o.buyerTgId),
                seller: userBrief(names.get(o.sellerTgId), o.sellerTgId),
                paidAt: o.paidAt,
              }
            : null,
        };
      }),
    });
  });

  r.post("/disputes/:id/resolve", async (req, res) => {
    const body = z.object({ action: z.enum(["refund", "reject"]), note: z.string().trim().max(1000).default(""), force: z.boolean().optional() }).parse(req.body);
    await resolveDispute(actor(req), Number(req.params.id), body.action, body.note, { force: body.force });
    res.json({ ok: true });
  });

  // ------------------------------------------------------------------ listings & reports
  r.get("/listings", async (req, res) => {
    const filter = str(req.query.filter) || "new";
    const q = str(req.query.q);
    const where: Prisma.MediaListingWhereInput = {};
    if (filter === "reported") {
      const reported = await prisma.report.groupBy({ by: ["shortCode"], where: { status: "OPEN" } });
      where.shortCode = { in: reported.map((r) => r.shortCode) };
    } else if (filter === "new") {
      Object.assign(where, { reviewedAt: null, status: { in: ["ACTIVE", "PAUSED"] } });
    } else if (filter === "live") where.status = { in: ["ACTIVE", "PAUSED"] };
    else if (filter === "active") where.status = "ACTIVE";
    else if (filter === "removed") where.status = "REMOVED";
    if (q) where.OR = [{ shortCode: q }, { title: { contains: q } }, { sellerTgId: q }];

    if (filter === "all") where.status = { not: "DELETED" };
    const listings = await prisma.mediaListing.findMany({ where, orderBy: { id: "desc" }, take: take(req.query.limit) });
    const codes = listings.map((l) => l.shortCode);
    const [reports, names, groups, allItems] = await Promise.all([
      prisma.report.findMany({ where: { shortCode: { in: codes }, status: "OPEN" }, orderBy: { id: "desc" } }),
      userMap(listings.map((l) => l.sellerTgId)),
      prisma.groupConfig.findMany({ where: { groupChatId: { in: listings.map((l) => l.groupChatId) } }, select: { groupChatId: true, title: true } }),
      prisma.mediaItem.findMany({
        where: { listingId: { in: listings.map((l) => l.id) } },
        orderBy: { position: "asc" },
        select: { listingId: true, mediaType: true, thumbFileId: true },
      }),
    ]);
    const itemsByListing = new Map<number, typeof allItems>();
    for (const it of allItems) itemsByListing.set(it.listingId, [...(itemsByListing.get(it.listingId) ?? []), it]);
    const groupTitles = new Map(groups.map((g) => [g.groupChatId, g.title]));
    res.json({
      listings: listings.map((l) => {
        const lr = reports.filter((r) => r.shortCode === l.shortCode);
        return {
          shortCode: l.shortCode,
          title: l.title,
          description: l.description,
          mediaType: l.mediaType,
          priceKobo: l.priceKobo,
          status: l.status,
          salesCount: l.salesCount,
          removedReason: l.removedReason,
          groupTitle: groupTitles.get(l.groupChatId) ?? l.groupChatId,
          seller: userBrief(names.get(l.sellerTgId), l.sellerTgId),
          ownershipConfirmed: Boolean(l.ownershipConfirmedAt),
          openReports: lr.length,
          reportReasons: [...new Set(lr.map((r) => r.reason))].slice(0, 5),
          reportIds: lr.map((r) => r.id),
          reviewed: Boolean(l.reviewedAt),
          reviewedAt: l.reviewedAt,
          thumbUrl: l.thumbFileId || l.mediaType === "PHOTO" ? signedMediaUrl(l.shortCode, "thumb") : null,
          mediaUrl: signedMediaUrl(l.shortCode, "full"),
          photoCount: mediaCounts(l).photos,
          videoCount: mediaCounts(l).videos,
          // Every file of the post, for the viewer. Old single-file posts have no item rows: use the cover.
          items: (itemsByListing.get(l.id) ?? [{ mediaType: l.mediaType, thumbFileId: l.thumbFileId }]).map((it, i) => ({
            mediaType: it.mediaType,
            thumbUrl: it.thumbFileId || it.mediaType === "PHOTO" ? signedMediaUrl(l.shortCode, "thumb", i) : null,
            mediaUrl: signedMediaUrl(l.shortCode, "full", i),
          })),
          createdAt: l.createdAt,
        };
      }),
    });
  });

  /** Send the original file to the admin's DM so they can judge it. */
  r.post("/listings/:shortCode/preview", async (req, res) => {
    const listing = await prisma.mediaListing.findUnique({ where: { shortCode: String(req.params.shortCode) } });
    if (!listing) throw new HttpError(404, "Listing not found.");
    try {
      await sendMediaTo(actor(req), listing, `🛡 Admin preview · <code>${listing.shortCode}</code>`);
    } catch {
      throw new HttpError(409, "Start a private chat with the bot first so it can send you the file.");
    }
    res.json({ ok: true });
  });

  /** Silent review: the seller is never told. */
  r.post("/listings/review", async (req, res) => {
    const { shortCodes } = z.object({ shortCodes: z.array(z.string()).min(1).max(200) }).parse(req.body);
    const n = await prisma.mediaListing.updateMany({
      where: { shortCode: { in: shortCodes }, reviewedAt: null },
      data: { reviewedAt: new Date(), reviewedByTgId: actor(req) },
    });
    res.json({ ok: true, reviewed: n.count });
  });

  r.post("/listings/:shortCode/takedown", async (req, res) => {
    const { reason } = z.object({ reason: z.string().trim().min(3, "Write a message to the seller").max(500) }).parse(req.body);
    await takeDownListing(actor(req), String(req.params.shortCode), reason);
    res.json({ ok: true });
  });

  r.post("/listings/:shortCode/restore", async (req, res) => {
    await restoreListing(actor(req), String(req.params.shortCode));
    res.json({ ok: true });
  });

  r.post("/reports/dismiss", async (req, res) => {
    const { shortCode } = z.object({ shortCode: z.string() }).parse(req.body);
    const n = await prisma.report.updateMany({
      where: { shortCode, status: "OPEN" },
      data: { status: "DISMISSED", resolvedByTgId: actor(req), resolvedAt: new Date() },
    });
    res.json({ ok: true, dismissed: n.count });
  });

  // ------------------------------------------------------------------ users
  r.get("/users", async (req, res) => {
    const filter = str(req.query.filter) || "all";
    const q = str(req.query.q).replace(/^@/, "");
    const where: Prisma.UserWhereInput = {};
    if (filter === "banned") where.bannedAt = { not: null };
    else if (filter === "admins") where.AND = [{ OR: [{ role: "ADMIN" }, ...(env.SUPER_ADMIN_TG_ID ? [{ tgId: env.SUPER_ADMIN_TG_ID }] : [])] }];
    else if (filter === "sellers") where.accountNumber = { not: null };
    if (q) where.OR = [{ tgId: q }, { username: { contains: q } }, { firstName: { contains: q } }, { lastName: { contains: q } }];
    const users = await prisma.user.findMany({ where, orderBy: { id: "desc" }, take: take(req.query.limit) });

    const ids = users.map((u) => u.tgId);
    const [sold, bought, listings] = await Promise.all([
      prisma.mediaOrder.groupBy({ by: ["sellerTgId"], where: { sellerTgId: { in: ids }, status: { in: [...OWNED_STATUSES] } }, _count: true, _sum: { amountKobo: true } }),
      prisma.mediaOrder.groupBy({ by: ["buyerTgId"], where: { buyerTgId: { in: ids }, status: { in: [...OWNED_STATUSES] } }, _count: true }),
      prisma.mediaListing.groupBy({ by: ["sellerTgId"], where: { sellerTgId: { in: ids }, status: { in: ["ACTIVE", "PAUSED", "REMOVED"] } }, _count: true }),
    ]);
    const soldMap = new Map(sold.map((s) => [s.sellerTgId, s]));
    const boughtMap = new Map(bought.map((b) => [b.buyerTgId, b._count]));
    const listingMap = new Map(listings.map((l) => [l.sellerTgId, l._count]));
    const removed = await prisma.mediaListing.groupBy({ by: ["sellerTgId"], where: { sellerTgId: { in: ids }, status: "REMOVED" }, _count: true });
    const removedMap = new Map(removed.map((l) => [l.sellerTgId, l._count]));

    res.json({
      users: users.map((u) => ({
        ...userBrief(u, u.tgId),
        firstName: u.firstName,
        lastName: u.lastName,
        isSuperAdmin: isSuperAdmin(u.tgId),
        role: isSuperAdmin(u.tgId) ? "OWNER" : u.role,
        banReason: u.banReason,
        bannedAt: u.bannedAt,
        bank: u.accountNumber ? { bankName: u.bankName, accountNumber: u.accountNumber, accountName: u.accountName } : null,
        salesCount: soldMap.get(u.tgId)?._count ?? 0,
        earnedKobo: soldMap.get(u.tgId)?._sum.amountKobo ?? 0,
        purchasesCount: boughtMap.get(u.tgId) ?? 0,
        listingsCount: listingMap.get(u.tgId) ?? 0,
        removedListings: removedMap.get(u.tgId) ?? 0,
        createdAt: u.createdAt,
      })),
    });
  });

  r.post("/users/:tgId/ban", async (req, res) => {
    const body = z.object({ reason: z.string().trim().min(3, "Give a reason").max(500), removeListings: z.boolean().default(true) }).parse(req.body);
    res.json(await banUser(actor(req), String(req.params.tgId), body.reason, body.removeListings));
  });

  r.post("/users/:tgId/unban", async (req, res) => {
    await unbanUser(actor(req), String(req.params.tgId));
    res.json({ ok: true });
  });

  /** Owner only: make someone an admin or remove admin access. */
  r.post("/users/:tgId/role", async (req, res) => {
    const { role } = z.object({ role: z.enum(["USER", "ADMIN"]) }).parse(req.body);
    const u = await setRole(actor(req), String(req.params.tgId), role);
    res.json({ ok: true, role: u.role });
  });

  return r;
}
