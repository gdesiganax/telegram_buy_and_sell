import { GrammyError, InlineKeyboard } from "grammy";
import { bot } from "../bot/bot";
import { startAppLink } from "../bot/links";
import { env } from "../config/env";
import { audit } from "../lib/audit";
import { log } from "../lib/logger";
import { prisma } from "../lib/prisma";
import { unlockKeyboard } from "./listings";
import { notifyAdmins } from "./moderation";

/**
 * Group buttons can't be `web_app` buttons (Telegram only allows those in private chats), so they are
 * t.me links with `startapp`. Telegram opens the Mini App from those links only if the bot has one set up
 * in BotFather: either a Main Mini App (t.me/<bot>?startapp=…) or a named one (MINIAPP_SHORT_NAME,
 * t.me/<bot>/<name>?startapp=…). Without that, the link just opens the bot chat.
 */

export function launcherKeyboard(groupChatId: string) {
  return new InlineKeyboard().url("📸 Sell Photo / Video", startAppLink(`sell_${groupChatId}`));
}

/** True if group links will open the Mini App. */
export function groupLinksOpenMiniApp(): boolean {
  if (env.MINIAPP_SHORT_NAME) return true;
  return Boolean((bot.botInfo as { has_main_web_app?: boolean }).has_main_web_app);
}

export const MINI_APP_SETUP_HELP =
  "Group buttons open the bot chat instead of the Mini App because no Mini App is set up in BotFather.\n" +
  "Fix (pick one):\n" +
  "1) BotFather → your bot → Bot Settings → Configure Mini App → Enable Mini App, URL = your Render URL. Then restart the service.\n" +
  "2) Or send /newapp to BotFather with the same URL, pick a short name, and set MINIAPP_SHORT_NAME to it on Render.";

/** Warn loudly (log + DM the admins) if group buttons can't open the Mini App. */
export async function checkMiniAppLinks(): Promise<boolean> {
  if (groupLinksOpenMiniApp()) {
    log.info(env.MINIAPP_SHORT_NAME ? `group buttons open Mini App "${env.MINIAPP_SHORT_NAME}"` : "group buttons open the Main Mini App");
    return true;
  }
  log.error(MINI_APP_SETUP_HELP.replace(/\n/g, " "));
  if (env.isProduction) await notifyAdmins(`⚠️ ${MINI_APP_SETUP_HELP}`).catch(() => undefined);
  return false;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Edit one message's buttons. Returns false if the message is gone or can't be edited. */
async function editButtons(chatId: string, messageId: number, reply_markup: InlineKeyboard): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await bot.api.editMessageReplyMarkup(chatId, messageId, { reply_markup });
      return true;
    } catch (err) {
      if (err instanceof GrammyError) {
        if (/not modified/i.test(err.description)) return true;
        const wait = err.parameters?.retry_after;
        if (err.error_code === 429 && wait) {
          await sleep((wait + 1) * 1000);
          continue;
        }
      }
      return false;
    }
  }
  return false;
}

/**
 * Bring the buttons on existing group messages (pinned launchers and posts) up to date, so older ones open
 * the Mini App too. Runs in the background after start-up, only when the link format has changed since the
 * last run (e.g. after setting MINIAPP_SHORT_NAME, or the first deploy of this version).
 */
export async function refreshGroupButtons(): Promise<void> {
  const linkBase = startAppLink("");
  const last = await prisma.auditEvent.findFirst({ where: { type: "GROUP_BUTTONS_REFRESHED" }, orderBy: { id: "desc" } });
  if ((last?.metadata as { linkBase?: string } | null)?.linkBase === linkBase) return;

  const [groups, listings] = await Promise.all([
    prisma.groupConfig.findMany({ where: { launcherMessageId: { not: null } }, select: { groupChatId: true, launcherMessageId: true } }),
    prisma.mediaListing.findMany({
      where: { status: { in: ["ACTIVE", "PAUSED"] }, groupMessageId: { not: null } },
      select: { shortCode: true, groupChatId: true, groupMessageId: true, priceKobo: true },
      orderBy: { id: "desc" },
    }),
  ]);
  log.info("updating group buttons to open the Mini App", { launchers: groups.length, posts: listings.length });

  let updated = 0;
  let failed = 0;
  // Telegram allows ~20 edits a minute per group: space them out.
  for (const g of groups) {
    (await editButtons(g.groupChatId, g.launcherMessageId!, launcherKeyboard(g.groupChatId))) ? updated++ : failed++;
    await sleep(3100);
  }
  for (const l of listings) {
    (await editButtons(l.groupChatId, l.groupMessageId!, unlockKeyboard(l.shortCode, l.priceKobo))) ? updated++ : failed++;
    await sleep(3100);
  }
  await audit("GROUP_BUTTONS_REFRESHED", { metadata: { linkBase, updated, failed } });
  log.info("group buttons updated", { updated, failed });
}
