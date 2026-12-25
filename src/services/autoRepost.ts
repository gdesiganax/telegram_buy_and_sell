import type { MediaListing } from "@prisma/client";
import { GrammyError } from "grammy";
import { bot } from "../bot/bot";
import { env } from "../config/env";
import { log } from "../lib/logger";
import { prisma } from "../lib/prisma";
import { listingCaption, unlockKeyboard } from "./listings";
import { isBanned } from "./moderation";
import { displayName } from "./users";

/**
 * Keeps live posts visible: every REPOST_INTERVAL_MINUTES each ACTIVE post is posted again at the bottom of
 * its group (same locked preview, price and buttons), then the old copy is deleted.
 *
 * Reposts go out one at a time: at most one per group per minute, alternating between sellers, and silently
 * (no notification sound), so a busy group isn't flooded.
 */

const TICK_MS = 60_000;
const GAP_MS = 1_500; // between reposts in different groups
const lastSellerInGroup = new Map<string, string>();

function isGone(err: unknown) {
  return (
    err instanceof GrammyError &&
    (err.error_code === 403 || /chat not found|bot was kicked|not a member|group chat was deleted|not enough rights/i.test(err.description))
  );
}

/** Repost one listing. Returns true if a new post went up. */
export async function repostListing(l: MediaListing): Promise<boolean> {
  const now = new Date();
  const seller = await prisma.user.findUnique({ where: { tgId: l.sellerTgId } });
  if (isBanned(seller)) {
    await prisma.mediaListing.update({ where: { id: l.id }, data: { lastRepostedAt: now } });
    return false;
  }

  const opts = {
    caption: listingCaption(l, seller ? displayName(seller) : "seller"),
    parse_mode: "HTML" as const,
    reply_markup: unlockKeyboard(l.shortCode, l.priceKobo),
    disable_notification: true,
  };

  let newMessageId: number;
  let previewFileId = l.previewFileId;
  try {
    if (previewFileId) {
      const msg = await bot.api.sendPhoto(l.groupChatId, previewFileId, opts);
      newMessageId = msg.message_id;
    } else if (l.groupMessageId) {
      // Posts from before auto-repost: copy the existing post (keeps its preview), then remember the file id.
      const copy = await bot.api.copyMessage(l.groupChatId, l.groupChatId, l.groupMessageId, opts);
      newMessageId = copy.message_id;
      previewFileId = null;
    } else {
      await prisma.mediaListing.update({ where: { id: l.id }, data: { lastRepostedAt: now } });
      return false;
    }
  } catch (err) {
    // Try again next interval, not every minute.
    await prisma.mediaListing.update({ where: { id: l.id }, data: { lastRepostedAt: now } }).catch(() => undefined);
    if (isGone(err)) log.warn("auto-repost: bot can't post in group", { shortCode: l.shortCode, groupChatId: l.groupChatId, err: String(err) });
    else log.warn("auto-repost failed", { shortCode: l.shortCode, err: String(err) });
    return false;
  }

  // Only switch over if the post is still live (it may have been paused or removed meanwhile).
  const updated = await prisma.mediaListing.updateMany({
    where: { id: l.id, status: "ACTIVE" },
    data: { groupMessageId: newMessageId, lastRepostedAt: now, ...(previewFileId ? { previewFileId } : {}) },
  });
  if (updated.count === 0) {
    await bot.api.deleteMessage(l.groupChatId, newMessageId).catch(() => undefined);
    return false;
  }
  if (l.groupMessageId) await bot.api.deleteMessage(l.groupChatId, l.groupMessageId).catch(() => undefined);
  lastSellerInGroup.set(l.groupChatId, l.sellerTgId);
  return true;
}

/** Pick at most one due post per group, preferring a different seller from the one reposted last there. */
function pickOnePerGroup(due: MediaListing[]): MediaListing[] {
  const byGroup = new Map<string, MediaListing[]>();
  for (const l of due) byGroup.set(l.groupChatId, [...(byGroup.get(l.groupChatId) ?? []), l]);
  const picks: MediaListing[] = [];
  for (const [group, list] of byGroup) {
    const last = lastSellerInGroup.get(group);
    picks.push(list.find((l) => l.sellerTgId !== last) ?? list[0]!);
  }
  return picks;
}

export async function runAutoRepostOnce(intervalMs: number): Promise<number> {
  const cutoff = new Date(Date.now() - intervalMs);
  const groups = (await prisma.groupConfig.findMany({ select: { groupChatId: true } })).map((g) => g.groupChatId);
  if (groups.length === 0) return 0;
  const due = await prisma.mediaListing.findMany({
    where: {
      status: "ACTIVE",
      groupChatId: { in: groups },
      OR: [{ lastRepostedAt: { lt: cutoff } }, { lastRepostedAt: null, createdAt: { lt: cutoff } }],
    },
    orderBy: [{ lastRepostedAt: "asc" }, { createdAt: "asc" }],
    take: 500,
  });
  let done = 0;
  for (const l of pickOnePerGroup(due)) {
    if (await repostListing(l)) done++;
    await new Promise((r) => setTimeout(r, GAP_MS));
  }
  return done;
}

/** Starts the auto-repost job. Returns the timer, or null if REPOST_INTERVAL_MINUTES=0. */
export function startAutoRepost(): NodeJS.Timeout | null {
  const minutes = env.REPOST_INTERVAL_MINUTES;
  if (!minutes) {
    log.info("auto-repost disabled (REPOST_INTERVAL_MINUTES=0)");
    return null;
  }
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runAutoRepostOnce(minutes * 60_000);
    } catch (err) {
      log.error("auto-repost job failed", { err: String(err) });
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref();
  log.info(`auto-repost every ${minutes} min`);
  return timer;
}
