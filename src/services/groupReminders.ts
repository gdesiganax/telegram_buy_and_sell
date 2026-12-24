import { GrammyError, InlineKeyboard } from "grammy";
import { bot } from "../bot/bot";
import { startAppLink } from "../bot/links";
import { env } from "../config/env";
import { log } from "../lib/logger";
import { prisma } from "../lib/prisma";

const CHECK_EVERY_MS = 5 * 60_000;
const MAX_PER_TICK = 25;

export const SELL_PITCH =
  "Post a locked photo or video with a price. Members see a blurred preview and unlock it after payment (card, transfer or USSD). " +
  "You get paid straight to your bank account.";

function reminderText() {
  return `📸 <b>Got photos or videos people would pay for?</b>\n\n${SELL_PITCH}\n\nTap below to start selling.`;
}

/** The bot is no longer in the chat: stop tracking the group. */
function isGone(err: unknown) {
  return (
    err instanceof GrammyError &&
    (err.error_code === 403 || /chat not found|bot was kicked|not a member|group chat was deleted/i.test(err.description))
  );
}

async function remindGroup(groupChatId: string, previousMessageId: number | null) {
  // Replace the last reminder so the group never fills up with them.
  if (previousMessageId) await bot.api.deleteMessage(groupChatId, previousMessageId).catch(() => undefined);
  try {
    const msg = await bot.api.sendMessage(groupChatId, reminderText(), {
      parse_mode: "HTML",
      disable_notification: true,
      reply_markup: new InlineKeyboard().url("📸 Sell Photo / Video", startAppLink(`sell_${groupChatId}`)),
    });
    await prisma.groupConfig.update({ where: { groupChatId }, data: { reminderMessageId: msg.message_id, lastReminderAt: new Date() } });
  } catch (err) {
    if (isGone(err)) {
      await prisma.groupConfig.deleteMany({ where: { groupChatId } });
      log.info("group reminder: bot no longer in group, removed it", { groupChatId });
      return;
    }
    // Can't post right now (e.g. bot muted): try again next interval instead of every few minutes.
    await prisma.groupConfig.update({ where: { groupChatId }, data: { reminderMessageId: null, lastReminderAt: new Date() } }).catch(() => undefined);
    log.warn("group reminder failed", { groupChatId, err: String(err) });
  }
}

/** Every SELL_REMINDER_HOURS, posts a "want to sell?" reminder in each registered group. Returns the timer, or null if disabled. */
export function startGroupReminders(): NodeJS.Timeout | null {
  const hours = env.SELL_REMINDER_HOURS;
  if (!hours) {
    log.info("group sell reminders disabled (SELL_REMINDER_HOURS=0)");
    return null;
  }
  const intervalMs = hours * 60 * 60_000;
  let running = false;

  const run = async () => {
    if (running) return;
    running = true;
    try {
      const cutoff = new Date(Date.now() - intervalMs);
      const due = await prisma.groupConfig.findMany({
        where: {
          OR: [
            { lastReminderAt: { lt: cutoff } },
            // Never reminded yet: wait one interval after the group was added (the launcher was just posted).
            { lastReminderAt: null, createdAt: { lt: cutoff } },
          ],
        },
        select: { groupChatId: true, reminderMessageId: true },
        orderBy: { lastReminderAt: "asc" },
        take: MAX_PER_TICK,
      });
      for (const g of due) {
        await remindGroup(g.groupChatId, g.reminderMessageId);
        await new Promise((r) => setTimeout(r, 1500)); // stay well under Telegram's rate limits
      }
    } catch (err) {
      log.error("group reminder job failed", { err: String(err) });
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void run(), CHECK_EVERY_MS);
  timer.unref();
  setTimeout(() => void run(), 30_000).unref();
  log.info(`group sell reminders every ${hours}h`);
  return timer;
}
