import type { MediaOrder, User } from "@prisma/client";
import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import { env } from "../config/env";
import { audit } from "../lib/audit";
import { SHORT_CODE_RE } from "../lib/ids";
import { log } from "../lib/logger";
import { MAX_PRICE_KOBO, MIN_PRICE_KOBO, computeFees } from "../lib/money";
import { prisma } from "../lib/prisma";
import { ListingError, MAX_FILES_PER_POST, createListing, isGroupMember, mediaCounts } from "../services/listings";
import { ModerationError, REPORT_REASONS, isAdminUser, isBanned, isSuperAdmin, reportListing } from "../services/moderation";
import { OWNED_STATUSES, confirmPaymentByReference, findOwnedOrder, sendMediaTo, startPurchase } from "../services/orders";
import { cancelWithdrawal, getWallet, openDispute, publicWithdrawal, requestWithdrawal } from "../services/payouts";
import * as paystack from "../services/paystack";
import { displayName, upsertUser } from "../services/users";
import { requireTelegramAuth } from "./auth";

/** Per file. */
export const MAX_UPLOAD_BYTES = 18 * 1024 * 1024;
/** Whole upload (all files of one post). Everything is held in memory, so keep this well under the instance's RAM. */
export const MAX_TOTAL_UPLOAD_BYTES = 60 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(), // never touch the (ephemeral) disk
  limits: { fileSize: MAX_UPLOAD_BYTES, files: MAX_FILES_PER_POST, fields: 10 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith("image/") || file.mimetype.startsWith("video/")) cb(null, true);
    else cb(new HttpError(415, "Only image and video files are accepted."));
  },
});

/** Reject oversized uploads before multer buffers them in memory. */
function checkUploadSize(req: Request, _res: Response, next: NextFunction) {
  const length = Number(req.header("content-length"));
  if (!Number.isFinite(length) || length <= 0) return next(new HttpError(411, "Upload size missing. Please try again."));
  // Small allowance for the form fields and multipart boundaries.
  if (length > MAX_TOTAL_UPLOAD_BYTES + 256 * 1024) {
    return next(new HttpError(413, `All files together must be under ${MAX_TOTAL_UPLOAD_BYTES / 1024 / 1024} MB.`));
  }
  next();
}

const countsOf = (l: { photoCount: number; videoCount: number; mediaType: "PHOTO" | "VIDEO" }) => {
  const { photos, videos } = mediaCounts(l);
  return { photoCount: photos, videoCount: videos, itemCount: photos + videos };
};

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      appUser?: User;
    }
  }
}

/** Tiny fixed-window limiter, per user + bucket. Good enough for a single instance. */
const hits = new Map<string, { n: number; reset: number }>();
export function rateLimit(bucket: string, max: number, windowMs: number) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const key = `${bucket}:${req.tgUser?.id ?? req.ip}`;
    const now = Date.now();
    const h = hits.get(key);
    if (!h || h.reset < now) hits.set(key, { n: 1, reset: now + windowMs });
    else if (++h.n > max) return next(new HttpError(429, "Too many requests, please slow down."));
    next();
  };
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
}, 60_000).unref();

/** Loads (and refreshes) the caller's User row. Banned users may only call GET /me. */
async function loadUser(req: Request, _res: Response, next: NextFunction) {
  const user = await upsertUser(req.tgUser!);
  req.appUser = user;
  if (isBanned(user) && !(req.method === "GET" && req.path === "/me")) {
    return next(new HttpError(403, "Your account has been banned from this service."));
  }
  next();
}

const me = (req: Request) => req.appUser!;

export function publicOrder(o: MediaOrder) {
  return {
    reference: o.reference,
    shortCode: o.mediaShortCode,
    amountKobo: o.amountKobo,
    feeKobo: o.feeKobo,
    totalKobo: o.totalKobo,
    status: o.status,
    authorizationUrl: o.status === "PENDING" ? o.authorizationUrl : null,
    refundStatus: o.refundStatus,
    refundAmountKobo: o.refundAmountKobo,
    createdAt: o.createdAt,
    paidAt: o.paidAt,
  };
}

export function miniappRouter(): Router {
  const r = Router();
  r.use(requireTelegramAuth);
  r.use(loadUser);

  // --------------------------------------------------------------- profile
  r.get("/me", async (req, res) => {
    const user = me(req);
    const requestedGroup = typeof req.query.group === "string" ? req.query.group : undefined;

    // Groups the user can sell into: groups they added, groups they sold in before,
    // and the group they launched the Mini App from (membership verified).
    const soldIn = await prisma.mediaListing.findMany({
      where: { sellerTgId: user.tgId },
      distinct: ["groupChatId"],
      select: { groupChatId: true },
      take: 50,
    });
    const candidateIds = new Set(soldIn.map((s) => s.groupChatId));
    if (requestedGroup && /^-\d+$/.test(requestedGroup)) candidateIds.add(requestedGroup);
    const groups = await prisma.groupConfig.findMany({
      where: { OR: [{ addedByTgId: user.tgId }, { groupChatId: { in: [...candidateIds] } }] },
      orderBy: { createdAt: "desc" },
    });
    const visible = [];
    for (const g of groups) {
      if (g.groupChatId === requestedGroup && g.addedByTgId !== user.tgId && !(await isGroupMember(g.groupChatId, user.tgId))) continue;
      visible.push({ groupChatId: g.groupChatId, title: g.title ?? "Untitled group" });
    }

    res.json({
      user: {
        tgId: user.tgId,
        username: user.username,
        firstName: user.firstName,
        isAdmin: isAdminUser(user),
        isSuperAdmin: isSuperAdmin(user.tgId),
        banned: isBanned(user),
        banReason: isBanned(user) ? user.banReason : null,
      },
      payout: {
        hasPayoutBank: Boolean(user.accountNumber && user.bankCode),
        accountName: user.accountName,
        accountNumber: user.accountNumber,
        bankCode: user.bankCode,
        bankName: user.bankName,
      },
      groups: visible,
      fees: {
        percent: env.PLATFORM_FEE_PERCENT,
        minFeeKobo: env.MIN_PLATFORM_FEE_KOBO,
        minPriceKobo: MIN_PRICE_KOBO,
        maxPriceKobo: MAX_PRICE_KOBO,
      },
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxTotalUploadBytes: MAX_TOTAL_UPLOAD_BYTES,
      maxFiles: MAX_FILES_PER_POST,
      reportReasons: REPORT_REASONS,
    });
  });

  // --------------------------------------------------------------- banks
  r.get("/banks", async (_req, res) => {
    const banks = await paystack.listNigerianBanks();
    res.json({ banks: banks.map((b) => ({ name: b.name, code: b.code })) });
  });

  const BankQuery = z.object({
    bankCode: z.string().trim().regex(/^[\w-]{2,16}$/, "Choose a bank"),
    accountNumber: z.string().trim().regex(/^\d{10}$/, "Account number must be 10 digits"),
  });

  r.get("/bank/resolve", rateLimit("resolve", 20, 60_000), async (req, res) => {
    const q = BankQuery.parse(req.query);
    try {
      res.json(await paystack.resolveAccount(q.accountNumber, q.bankCode));
    } catch {
      throw new HttpError(422, "Could not verify this account. Check the bank and number.");
    }
  });

  r.post("/bank", rateLimit("bank", 6, 60_000), async (req, res) => {
    const body = BankQuery.parse(req.body);
    const user = me(req);
    let resolved: { accountNumber: string; accountName: string };
    try {
      resolved = await paystack.resolveAccount(body.accountNumber, body.bankCode);
    } catch {
      throw new HttpError(422, "Could not verify this account. Check the bank and number.");
    }
    // Transfer recipients are only needed for Paystack payouts; if your account can't create them yet,
    // the bank details are still saved and admins can pay manually.
    let recipientCode: string | null = null;
    let bankName: string | null = null;
    try {
      const recipient = await paystack.createTransferRecipient({
        name: resolved.accountName,
        accountNumber: resolved.accountNumber,
        bankCode: body.bankCode,
        tgId: user.tgId,
      });
      recipientCode = recipient.recipientCode;
      bankName = recipient.bankName ?? null;
    } catch (err) {
      log.warn("transfer recipient not created; saving bank details only", { err: String(err) });
    }
    bankName ??= (await paystack.listNigerianBanks().catch(() => [])).find((b) => b.code === body.bankCode)?.name ?? null;
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        bankCode: body.bankCode,
        bankName,
        accountNumber: resolved.accountNumber,
        accountName: resolved.accountName,
        transferRecipientCode: recipientCode,
      },
    });
    // A withdrawal still waiting for an admin goes to the new account.
    await prisma.withdrawal.updateMany({
      where: { sellerTgId: user.tgId, status: "REQUESTED" },
      data: { bankCode: body.bankCode, bankName, accountNumber: resolved.accountNumber, accountName: resolved.accountName },
    });
    await audit("PAYOUT_BANK_SET", { actorTgId: user.tgId, entityId: recipientCode, metadata: { bankCode: body.bankCode } });
    res.json({
      hasPayoutBank: true,
      accountName: updated.accountName,
      accountNumber: updated.accountNumber,
      bankCode: updated.bankCode,
      bankName: updated.bankName,
    });
  });

  // --------------------------------------------------------------- balance & withdrawals
  r.get("/wallet", async (req, res) => {
    res.json(await getWallet(me(req).tgId));
  });

  r.post("/withdrawals", rateLimit("withdraw", 10, 60 * 60_000), async (req, res) => {
    const w = await requestWithdrawal(me(req).tgId);
    res.status(201).json({ withdrawal: publicWithdrawal(w) });
  });

  r.post("/withdrawals/:id/cancel", async (req, res) => {
    await cancelWithdrawal(me(req).tgId, Number(req.params.id));
    res.json({ ok: true });
  });

  // --------------------------------------------------------------- selling
  r.post("/media", rateLimit("media", 10, 10 * 60_000), checkUploadSize, upload.any(), async (req, res) => {
    // "files" (several) or "file" (one, older clients).
    const files = ((req.files as Express.Multer.File[] | undefined) ?? []).filter((f) => f.fieldname === "files" || f.fieldname === "file");
    if (files.length === 0) throw new HttpError(400, "Attach at least one photo or video.");
    if (files.length > MAX_FILES_PER_POST) throw new HttpError(400, `You can post up to ${MAX_FILES_PER_POST} files at once.`);
    if (files.reduce((n, f) => n + f.size, 0) > MAX_TOTAL_UPLOAD_BYTES) {
      throw new HttpError(413, `All files together must be under ${MAX_TOTAL_UPLOAD_BYTES / 1024 / 1024} MB.`);
    }
    const Body = z.object({
      title: z.string().trim().min(2, "Title is too short").max(120),
      description: z
        .string()
        .trim()
        .max(600)
        .optional()
        .transform((v) => (v ? v : null)),
      priceNaira: z.coerce.number().positive("Enter a price"),
      groupChatId: z.string().regex(/^-\d+$/, "Choose a group"),
      ownershipConfirmed: z.literal("true", { errorMap: () => ({ message: "Confirm that these photos or videos are your own." }) }),
    });
    const body = Body.parse(req.body);
    const priceKobo = Math.round(body.priceNaira * 100);
    if (priceKobo < MIN_PRICE_KOBO || priceKobo > MAX_PRICE_KOBO) {
      throw new HttpError(400, `Price must be between ₦${MIN_PRICE_KOBO / 100} and ₦${(MAX_PRICE_KOBO / 100).toLocaleString()}.`);
    }

    const seller = me(req); // no bank account needed to sell: it's only asked for at withdrawal time

    const group = await prisma.groupConfig.findUnique({ where: { groupChatId: body.groupChatId } });
    if (!group) throw new HttpError(404, "That group isn't connected. Ask an admin to add the bot and run /setup.");
    if (!(await isGroupMember(body.groupChatId, seller.tgId))) throw new HttpError(403, "You must be a member of that group to sell there.");

    const listing = await createListing({
      sellerTgId: seller.tgId,
      sellerName: displayName(seller),
      groupChatId: body.groupChatId,
      title: body.title,
      description: body.description,
      priceKobo,
      files: files.map((f) => ({ buffer: f.buffer, originalname: f.originalname || "upload", mimetype: f.mimetype })),
    });

    res.status(201).json({
      shortCode: listing.shortCode,
      mediaType: listing.mediaType,
      ...countsOf(listing),
      priceKobo: listing.priceKobo,
      fees: computeFees(listing.priceKobo),
    });
  });

  r.get("/listings", async (req, res) => {
    const tgId = me(req).tgId;
    const listings = await prisma.mediaListing.findMany({
      where: { sellerTgId: tgId, status: { not: "DELETED" } },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    const groups = new Map(
      (await prisma.groupConfig.findMany({ where: { groupChatId: { in: [...new Set(listings.map((l) => l.groupChatId))] } } })).map((g) => [
        g.groupChatId,
        g.title,
      ]),
    );
    const earnings = await prisma.mediaOrder.groupBy({
      by: ["mediaShortCode"],
      where: { sellerTgId: tgId, status: { in: [...OWNED_STATUSES] } },
      _sum: { amountKobo: true },
    });
    const paidOut = await prisma.mediaOrder.groupBy({
      by: ["mediaShortCode"],
      where: { sellerTgId: tgId, status: { in: [...OWNED_STATUSES] }, payoutStatus: "TRANSFERRED" },
      _sum: { amountKobo: true },
    });
    const earned = new Map(earnings.map((e) => [e.mediaShortCode, e._sum.amountKobo ?? 0]));
    const paid = new Map(paidOut.map((e) => [e.mediaShortCode, e._sum.amountKobo ?? 0]));
    res.json({
      listings: listings.map((l) => ({
        shortCode: l.shortCode,
        title: l.title,
        description: l.description,
        priceKobo: l.priceKobo,
        mediaType: l.mediaType,
        ...countsOf(l),
        status: l.status,
        removedReason: l.status === "REMOVED" ? l.removedReason : null,
        salesCount: l.salesCount,
        earnedKobo: earned.get(l.shortCode) ?? 0,
        paidOutKobo: paid.get(l.shortCode) ?? 0,
        groupTitle: groups.get(l.groupChatId) ?? null,
        createdAt: l.createdAt,
      })),
    });
  });

  r.patch("/listings/:shortCode", async (req, res) => {
    const { status } = z.object({ status: z.enum(["ACTIVE", "PAUSED", "DELETED"]) }).parse(req.body);
    const shortCode = String(req.params.shortCode);
    const updated = await prisma.mediaListing.updateMany({
      where: { shortCode, sellerTgId: me(req).tgId, status: { in: ["ACTIVE", "PAUSED"] } },
      data: { status },
    });
    if (updated.count === 0) throw new HttpError(404, "Listing not found or removed by the admins.");
    await audit("LISTING_STATUS", { actorTgId: me(req).tgId, entityId: shortCode, metadata: { status } });
    res.json({ ok: true, status });
  });

  // --------------------------------------------------------------- buying
  r.get("/purchases", async (req, res) => {
    const orders = await prisma.mediaOrder.findMany({
      where: { buyerTgId: me(req).tgId, status: { in: [...OWNED_STATUSES, "REFUNDED"] } },
      orderBy: { paidAt: "desc" },
      take: 100,
    });
    const listings = new Map(
      (await prisma.mediaListing.findMany({ where: { shortCode: { in: orders.map((o) => o.mediaShortCode) } } })).map((l) => [l.shortCode, l]),
    );
    const disputes = await prisma.dispute.findMany({
      where: { orderReference: { in: orders.map((o) => o.reference) } },
      orderBy: { createdAt: "desc" },
    });
    const latestDispute = new Map<string, (typeof disputes)[number]>();
    for (const d of disputes) if (!latestDispute.has(d.orderReference)) latestDispute.set(d.orderReference, d);
    res.json({
      purchases: orders.map((o) => {
        const d = latestDispute.get(o.reference);
        return {
          ...publicOrder(o),
          title: listings.get(o.mediaShortCode)?.title ?? "Removed item",
          mediaType: listings.get(o.mediaShortCode)?.mediaType ?? null,
          dispute: d ? { status: d.status, reason: d.reason, resolutionNote: d.resolutionNote, createdAt: d.createdAt } : null,
        };
      }),
    });
  });

  /** Item details + the caller's access state (used by the checkout screen). */
  r.get("/items/:shortCode", async (req, res) => {
    const shortCode = String(req.params.shortCode);
    if (!SHORT_CODE_RE.test(shortCode)) throw new HttpError(404, "Item not found.");
    const listing = await prisma.mediaListing.findUnique({ where: { shortCode } });
    if (!listing || listing.status === "DELETED" || listing.status === "REMOVED") throw new HttpError(404, "This item is no longer available.");
    const tgId = me(req).tgId;
    const owned = listing.sellerTgId === tgId || Boolean(await findOwnedOrder(tgId, shortCode));
    const pending = await prisma.mediaOrder.findFirst({
      where: { buyerTgId: tgId, mediaShortCode: shortCode, status: "PENDING" },
      orderBy: { createdAt: "desc" },
    });
    const seller = await prisma.user.findUnique({ where: { tgId: listing.sellerTgId } });
    res.json({
      item: {
        shortCode,
        title: listing.title,
        description: listing.description,
        mediaType: listing.mediaType,
        ...countsOf(listing),
        status: listing.status,
        priceKobo: listing.priceKobo,
        fees: computeFees(listing.priceKobo),
        seller: seller ? displayName(seller) : null,
        salesCount: listing.salesCount,
        isMine: listing.sellerTgId === tgId,
      },
      owned,
      order: pending ? publicOrder(pending) : null,
    });
  });

  /** Create (or fetch) the pending order with its Paystack Checkout link. */
  r.post("/orders/:shortCode", rateLimit("order", 20, 60_000), async (req, res) => {
    const shortCode = String(req.params.shortCode);
    if (!SHORT_CODE_RE.test(shortCode)) throw new HttpError(404, "Item not found.");
    let result;
    try {
      result = await startPurchase(me(req), shortCode);
    } catch (err) {
      if (err instanceof paystack.PaystackError) {
        // 401 = our key is wrong: not something the buyer can fix by retrying. Admins get the details at start-up.
        if (err.httpStatus === 401) throw new HttpError(503, "Payments are not set up correctly yet. The admins have been notified, please try again later.");
        throw new HttpError(502, `Payment provider is unavailable right now (${err.message}). Please try again shortly.`);
      }
      throw err;
    }
    if (result.kind === "unavailable") throw new HttpError(410, result.reason);
    if (result.kind === "owned") {
      res.json({ owned: true, order: result.order ? publicOrder(result.order) : null });
      return;
    }
    res.json({ owned: false, order: publicOrder(result.order) });
  });

  /** Poll an order's status. */
  r.get("/orders/status/:reference", async (req, res) => {
    const order = await prisma.mediaOrder.findUnique({ where: { reference: String(req.params.reference) } });
    if (!order || order.buyerTgId !== me(req).tgId) throw new HttpError(404, "Order not found.");
    res.json({ order: publicOrder(order) });
  });

  /** "I've paid": ask Paystack directly instead of waiting for the webhook. */
  r.post("/orders/verify/:reference", rateLimit("verify", 12, 60_000), async (req, res) => {
    const reference = String(req.params.reference);
    const order = await prisma.mediaOrder.findUnique({ where: { reference } });
    if (!order || order.buyerTgId !== me(req).tgId) throw new HttpError(404, "Order not found.");
    const result = order.status === "PENDING" || order.status === "FAILED" ? await confirmPaymentByReference(reference) : "paid";
    const fresh = await prisma.mediaOrder.findUnique({ where: { reference } });
    res.json({ result, order: publicOrder(fresh!) });
  });

  /** Re-send a purchased file to the buyer's DM. */
  r.post("/purchases/:shortCode/deliver", rateLimit("deliver", 10, 60_000), async (req, res) => {
    const shortCode = String(req.params.shortCode);
    const listing = await prisma.mediaListing.findUnique({ where: { shortCode } });
    if (!listing) throw new HttpError(404, "Item not found.");
    const tgId = me(req).tgId;
    if (listing.sellerTgId !== tgId && !(await findOwnedOrder(tgId, shortCode))) throw new HttpError(403, "You don't have access to this item.");
    try {
      await sendMediaTo(tgId, listing);
    } catch {
      throw new HttpError(409, "Start a chat with the bot first so it can send you the file.");
    }
    await audit("MEDIA_REDELIVERED", { actorTgId: tgId, entityId: shortCode });
    res.json({ ok: true });
  });

  /** Buyer opens a dispute; the seller payout is held until an admin resolves it. */
  r.post("/purchases/:reference/dispute", rateLimit("dispute", 5, 60 * 60_000), async (req, res) => {
    const { reason } = z.object({ reason: z.string().trim().min(10, "Describe the problem (at least 10 characters).").max(1000) }).parse(req.body);
    const dispute = await openDispute(me(req).tgId, String(req.params.reference), reason);
    res.status(201).json({ ok: true, id: dispute.id });
  });

  /** Report a listing (e.g. not the seller's own content). */
  r.post("/items/:shortCode/report", rateLimit("report", 10, 60 * 60_000), async (req, res) => {
    const { reason } = z.object({ reason: z.string().trim().min(3).max(500) }).parse(req.body);
    const created = await reportListing(me(req).tgId, String(req.params.shortCode), reason);
    res.json({ ok: true, alreadyReported: !created });
  });

  return r;
}

/** Converts thrown errors into JSON responses for the API. */
export function apiErrorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: err.issues[0]?.message ?? "Invalid request" });
    return;
  }
  if (err instanceof multer.MulterError) {
    const status = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    const message =
      err.code === "LIMIT_FILE_SIZE"
        ? `Each file must be under ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`
        : err.code === "LIMIT_FILE_COUNT"
          ? `You can post up to ${MAX_FILES_PER_POST} files at once.`
          : err.message;
    res.status(status).json({ error: message });
    return;
  }
  if (err instanceof HttpError || err instanceof ModerationError || err instanceof ListingError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  // eslint-disable-next-line no-console
  console.error("[api] unhandled error", err);
  res.status(500).json({ error: "Something went wrong. Please try again." });
}
