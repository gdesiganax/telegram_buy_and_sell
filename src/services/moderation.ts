import type { InlineKeyboard } from "grammy";
import type { User, UserRole } from "@prisma/client";
import { env } from "../config/env";
import { bot } from "../bot/bot";
import { audit } from "../lib/audit";
import { log } from "../lib/logger";
import { prisma } from "../lib/prisma";
import { escapeHtml } from "../lib/text";

export class ModerationError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

export const isSuperAdmin = (tgId: string) => Boolean(env.SUPER_ADMIN_TG_ID) && env.SUPER_ADMIN_TG_ID === tgId;

/** The super admin (owner) is always an admin; others only if the owner promoted them and they are not banned. */
export function isAdminUser(user: Pick<User, "tgId" | "role" | "bannedAt"> | null | undefined): boolean {
  if (!user) return false;
  if (isSuperAdmin(user.tgId)) return true;
  return user.role === "ADMIN" && !user.bannedAt;
}

export async function isAdmin(tgId: string): Promise<boolean> {
  if (isSuperAdmin(tgId)) return true;
  return isAdminUser(await prisma.user.findUnique({ where: { tgId } }));
}

export function isBanned(user: Pick<User, "tgId" | "bannedAt"> | null | undefined): boolean {
  if (!user) return false;
  if (isSuperAdmin(user.tgId)) return false; // the owner can never be locked out
  return Boolean(user.bannedAt);
}

export async function adminTgIds(): Promise<string[]> {
  const admins = await prisma.user.findMany({ where: { role: "ADMIN", bannedAt: null }, select: { tgId: true } });
  const ids = new Set(admins.map((a) => a.tgId));
  if (env.SUPER_ADMIN_TG_ID) ids.add(env.SUPER_ADMIN_TG_ID);
  return [...ids];
}

/** DM every admin (best effort; admins who never started the bot are skipped). */
export async function notifyAdmins(html: string, reply_markup?: InlineKeyboard) {
  for (const id of await adminTgIds()) {
    await bot.api.sendMessage(id, html, { parse_mode: "HTML", reply_markup }).catch(() => undefined);
  }
}

export async function setRole(actorTgId: string, targetTgId: string, role: UserRole) {
  if (!isSuperAdmin(actorTgId)) throw new ModerationError("Only the owner can change admin roles.", 403);
  if (isSuperAdmin(targetTgId)) throw new ModerationError("The owner's role cannot be changed.");
  const target = await prisma.user.findUnique({ where: { tgId: targetTgId } });
  if (!target) throw new ModerationError("User not found. They must open the bot at least once.", 404);
  if (role === "ADMIN" && target.bannedAt) throw new ModerationError("Unban this user before making them an admin.");
  const updated = await prisma.user.update({ where: { tgId: targetTgId }, data: { role } });
  await audit(role === "ADMIN" ? "ADMIN_GRANTED" : "ADMIN_REVOKED", { actorTgId, entityId: targetTgId });
  await bot.api
    .sendMessage(
      targetTgId,
      role === "ADMIN" ? "🛡 You have been made an admin. Open the Mini App and tap “Admin”, or send /admin." : "Your admin access has been removed.",
    )
    .catch(() => undefined);
  return updated;
}

// ---------------------------------------------------------------------------
// Listings
// ---------------------------------------------------------------------------

/** Remove the group post, or if Telegram won't let us delete it, replace its caption and drop the buttons. */
async function retractGroupPost(groupChatId: string, messageId: number | null, note: string) {
  if (!messageId) return;
  try {
    await bot.api.deleteMessage(groupChatId, messageId);
  } catch {
    await bot.api
      .editMessageCaption(groupChatId, messageId, { caption: note, reply_markup: { inline_keyboard: [] } })
      .catch((err) => log.warn("could not retract group post", { groupChatId, messageId, err: String(err) }));
  }
}

export async function takeDownListing(actorTgId: string, shortCode: string, reason: string, opts: { notifySeller?: boolean } = {}) {
  const listing = await prisma.mediaListing.findUnique({ where: { shortCode } });
  if (!listing) throw new ModerationError("Listing not found.", 404);
  if (listing.status === "REMOVED") return listing;
  const updated = await prisma.mediaListing.update({
    where: { shortCode },
    data: { status: "REMOVED", removedReason: reason, removedByTgId: actorTgId, reviewedAt: new Date(), reviewedByTgId: actorTgId },
  });
  await retractGroupPost(listing.groupChatId, listing.groupMessageId, "⛔ This item was removed by the admins.");
  await prisma.report.updateMany({
    where: { shortCode, status: "OPEN" },
    data: { status: "ACTIONED", resolvedByTgId: actorTgId, resolvedAt: new Date() },
  });
  await audit("LISTING_REMOVED", { actorTgId, entityId: shortCode, metadata: { reason } });
  if (opts.notifySeller !== false) {
    await bot.api
      .sendMessage(
        listing.sellerTgId,
        `⛔ Your post “${escapeHtml(listing.title)}” has been removed.\n\n${escapeHtml(reason)}`,
        { parse_mode: "HTML" },
      )
      .catch(() => undefined);
  }
  return updated;
}

export async function restoreListing(actorTgId: string, shortCode: string) {
  const listing = await prisma.mediaListing.findUnique({ where: { shortCode } });
  if (!listing || listing.status !== "REMOVED") throw new ModerationError("Only removed listings can be restored.");
  const seller = await prisma.user.findUnique({ where: { tgId: listing.sellerTgId } });
  if (isBanned(seller)) throw new ModerationError("Unban the seller first.");
  // The group post was retracted, so restore as PAUSED: existing buyers keep access, the seller can resume.
  const updated = await prisma.mediaListing.update({
    where: { shortCode },
    data: { status: "PAUSED", removedReason: null, removedByTgId: null },
  });
  await audit("LISTING_RESTORED", { actorTgId, entityId: shortCode });
  return updated;
}

// ---------------------------------------------------------------------------
// Bans
// ---------------------------------------------------------------------------

export async function banUser(actorTgId: string, targetTgId: string, reason: string, removeListings: boolean) {
  if (isSuperAdmin(targetTgId)) throw new ModerationError("The owner cannot be banned.");
  if (actorTgId === targetTgId) throw new ModerationError("You cannot ban yourself.");
  const target = await prisma.user.findUnique({ where: { tgId: targetTgId } });
  if (!target) throw new ModerationError("User not found.", 404);
  if (target.role === "ADMIN" && !isSuperAdmin(actorTgId)) throw new ModerationError("Only the owner can ban an admin.", 403);

  await prisma.user.update({
    where: { tgId: targetTgId },
    data: { bannedAt: new Date(), banReason: reason, bannedByTgId: actorTgId, role: "USER" },
  });

  let removed = 0;
  if (removeListings) {
    const listings = await prisma.mediaListing.findMany({
      where: { sellerTgId: targetTgId, status: { in: ["ACTIVE", "PAUSED"] } },
      select: { shortCode: true },
    });
    for (const l of listings) {
      await takeDownListing(actorTgId, l.shortCode, `Seller banned: ${reason}`, { notifySeller: false }).catch(() => undefined);
      removed++;
    }
  }

  await audit("USER_BANNED", { actorTgId, entityId: targetTgId, metadata: { reason, removedListings: removed } });
  await bot.api
    .sendMessage(targetTgId, `⛔ Your account has been banned from this service.\nReason: ${escapeHtml(reason)}`, { parse_mode: "HTML" })
    .catch(() => undefined);
  return { removedListings: removed };
}

export async function unbanUser(actorTgId: string, targetTgId: string) {
  const target = await prisma.user.findUnique({ where: { tgId: targetTgId } });
  if (!target) throw new ModerationError("User not found.", 404);
  await prisma.user.update({ where: { tgId: targetTgId }, data: { bannedAt: null, banReason: null, bannedByTgId: null } });
  await audit("USER_UNBANNED", { actorTgId, entityId: targetTgId });
  await bot.api.sendMessage(targetTgId, "✅ Your account has been reinstated.").catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

export const REPORT_REASONS = ["Not the seller's own content", "Stolen / copyrighted", "Inappropriate or illegal", "Scam / misleading", "Other"] as const;

/** Returns false if this user already reported this listing. */
export async function reportListing(reporterTgId: string, shortCode: string, reason: string): Promise<boolean> {
  const listing = await prisma.mediaListing.findUnique({ where: { shortCode } });
  if (!listing) throw new ModerationError("Item not found.", 404);
  const existing = await prisma.report.findUnique({ where: { shortCode_reporterTgId: { shortCode, reporterTgId } } });
  if (existing) return false;
  await prisma.report.create({ data: { shortCode, reporterTgId, reason: reason.slice(0, 500) } });
  await audit("LISTING_REPORTED", { actorTgId: reporterTgId, entityId: shortCode, metadata: { reason } });
  const openCount = await prisma.report.count({ where: { shortCode, status: "OPEN" } });
  // Alert on the first report and every 5th after that, to avoid flooding admins.
  if (openCount === 1 || openCount % 5 === 0) {
    await notifyAdmins(
      `🚩 <b>Listing reported</b> (${openCount} open)\n“${escapeHtml(listing.title)}” · <code>${shortCode}</code>\nReason: ${escapeHtml(reason)}\n\nReview it in the admin section.`,
    );
  }
  return true;
}
