import { GrammyError, InlineKeyboard, type Context } from "grammy";
import type { User } from "@prisma/client";
import { bot } from "./bot";
import { miniAppUrl, startAppLink, startLink } from "./links";
import { audit } from "../lib/audit";
import { SHORT_CODE_RE } from "../lib/ids";
import { log } from "../lib/logger";
import { formatNaira } from "../lib/money";
import { prisma } from "../lib/prisma";
import { escapeHtml, truncate } from "../lib/text";
import { isGroupAdmin } from "../services/listings";
import { isAdminUser, isBanned, reportListing } from "../services/moderation";
import { paymentInstructions, sendMediaTo, startPurchase } from "../services/orders";
import { MINI_APP_SETUP_HELP, groupLinksOpenMiniApp, launcherKeyboard } from "../services/groupButtons";
import { SELL_PITCH } from "../services/groupReminders";
import { getWallet } from "../services/payouts";
import { upsertUser } from "../services/users";

const isGroupChat = (ctx: Context) => ctx.chat?.type === "group" || ctx.chat?.type === "supergroup";

function isForbidden(err: unknown) {
  return err instanceof GrammyError && (err.error_code === 403 || /chat not found|bot can't initiate/i.test(err.description));
}

// ---------------------------------------------------------------------------
// Menus
// ---------------------------------------------------------------------------

function mainMenu(user: User) {
  const kb = new InlineKeyboard();
  const home = miniAppUrl();
  const wallet = miniAppUrl({ screen: "withdraw" });
  const admin = miniAppUrl({ screen: "admin" });
  if (home) kb.webApp("📱 Open Mini App", home).row();
  if (wallet) kb.webApp("💰 Balance & Withdraw", wallet).row();
  if (home) kb.webApp("🧾 My Purchases / Sales", home);
  else kb.text("🧾 My Purchases / Sales", "menu:history");
  if (admin && isAdminUser(user)) kb.row().webApp("🛡 Admin", admin);
  return kb;
}

async function sendWelcome(ctx: Context, user: User) {
  const wallet = await getWallet(user.tgId);
  const balanceLine = `💰 Balance: <b>${formatNaira(wallet.availableKobo)}</b>${wallet.pendingWithdrawalKobo ? ` · withdrawing ${formatNaira(wallet.pendingWithdrawalKobo)}` : ""}`;
  await ctx.reply(
    `👋 Hi ${escapeHtml(user.firstName ?? "there")}!\n\n` +
      `Sell your photos and videos in your Telegram groups. Buyers see a blurred preview, pay with Paystack, ` +
      `and the original is delivered privately here. Your earnings collect in your balance and you withdraw to your bank whenever you like.\n\n${balanceLine}`,
    { parse_mode: "HTML", reply_markup: mainMenu(user) },
  );
}

// ---------------------------------------------------------------------------
// Unlock / purchase flow
// ---------------------------------------------------------------------------

/** Runs the purchase flow, talking to the buyer in their DM (chatId = buyer tgId). */
async function runUnlockFlow(user: User, shortCode: string) {
  const chatId = user.tgId;
  if (!SHORT_CODE_RE.test(shortCode)) {
    await bot.api.sendMessage(chatId, "That link is not valid.");
    return;
  }
  const result = await startPurchase(user, shortCode);
  switch (result.kind) {
    case "unavailable":
      await bot.api.sendMessage(chatId, `😕 ${result.reason}`);
      return;
    case "owned":
      await sendMediaTo(chatId, result.listing);
      await audit("MEDIA_REDELIVERED", { actorTgId: user.tgId, entityId: shortCode });
      return;
    case "pending": {
      const { text, reply_markup } = paymentInstructions(result.listing, result.order);
      await bot.api.sendMessage(chatId, text, { parse_mode: "HTML", reply_markup });
      return;
    }
  }
}

async function sendPaymentError(chatId: string, err: unknown) {
  log.error("unlock flow failed", { err: String(err) });
  await bot.api
    .sendMessage(chatId, "⚠️ We couldn't set up your payment right now. Please try again in a minute.")
    .catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Group launcher
// ---------------------------------------------------------------------------

async function postLauncher(groupChatId: string, title: string | undefined) {
  const kb = launcherKeyboard(groupChatId);
  const msg = await bot.api.sendMessage(
    groupChatId,
    `📸 <b>Sell photos & videos${title ? ` in ${escapeHtml(title)}` : ""}</b>\n\n` +
      `${SELL_PITCH}\n\nTap below to start.`,
    { parse_mode: "HTML", reply_markup: kb },
  );
  try {
    await bot.api.pinChatMessage(groupChatId, msg.message_id, { disable_notification: true });
  } catch {
    // Bot is not an admin with pin rights: the launcher still works unpinned.
  }
  return msg.message_id;
}

async function registerGroup(groupChatId: string, title: string | undefined, addedByTgId: string) {
  const previous = await prisma.groupConfig.findUnique({ where: { groupChatId } });
  if (previous?.launcherMessageId) {
    await bot.api.deleteMessage(groupChatId, previous.launcherMessageId).catch(() => undefined);
  }
  const launcherMessageId = await postLauncher(groupChatId, title);
  await prisma.groupConfig.upsert({
    where: { groupChatId },
    create: { groupChatId, title: title ?? null, addedByTgId, launcherMessageId, lastReminderAt: new Date() },
    update: { title: title ?? null, launcherMessageId, lastReminderAt: new Date() },
  });
  await audit("GROUP_REGISTERED", { actorTgId: addedByTgId, entityId: groupChatId, metadata: { title } });
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerHandlers() {
  // Banned users can't use the bot. Only commands and button presses are checked, to keep DB load low.
  bot.use(async (ctx, next) => {
    const isCommand = Boolean(ctx.message?.text?.startsWith("/"));
    if (!ctx.from || ctx.from.is_bot || (!ctx.callbackQuery && !isCommand)) return next();
    const user = await prisma.user.findUnique({ where: { tgId: String(ctx.from.id) } });
    if (!isBanned(user)) return next();
    if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: "⛔ Your account has been banned from this service.", show_alert: true });
    else if (ctx.chat?.type === "private") await ctx.reply("⛔ Your account has been banned from this service.");
  });

  bot.command("id", async (ctx) => {
    if (!ctx.from) return;
    await ctx.reply(`Your Telegram id is <code>${ctx.from.id}</code>`, { parse_mode: "HTML" });
  });

  bot.command("admin", async (ctx) => {
    if (ctx.chat.type !== "private" || !ctx.from) return;
    const user = await upsertUser(ctx.from);
    const url = miniAppUrl({ screen: "admin" });
    if (!isAdminUser(user)) {
      await ctx.reply("This command is for admins only.");
      return;
    }
    if (!url) {
      await ctx.reply("Set WEBHOOK_URL to a public https URL to open the admin section.");
      return;
    }
    await ctx.reply("🛡 Admin section", { reply_markup: new InlineKeyboard().webApp("🛡 Open Admin", url) });
  });

  // 🚩 Report (pressed under a group post)
  bot.callbackQuery(/^report_media:([\w]+)$/, async (ctx) => {
    const user = await upsertUser(ctx.from);
    try {
      const created = await reportListing(user.tgId, ctx.match[1]!, "Reported from group");
      await ctx.answerCallbackQuery({
        text: created ? "Thanks. The admins will review this item." : "You've already reported this item.",
        show_alert: true,
      });
    } catch {
      await ctx.answerCallbackQuery({ text: "This item no longer exists." });
    }
  });

  // /start [payload] (private chat)
  bot.command("start", async (ctx) => {
    if (ctx.chat.type !== "private" || !ctx.from) {
      await ctx.reply("Tap below to open the app.", {
        reply_markup: new InlineKeyboard().url("📱 Open Mini App", startAppLink("home")),
      });
      return;
    }
    const user = await upsertUser(ctx.from);
    const payload = ctx.match.trim();

    if (payload.startsWith("unlock_")) {
      try {
        await runUnlockFlow(user, payload.slice("unlock_".length));
      } catch (err) {
        await sendPaymentError(user.tgId, err);
      }
      return;
    }

    if (payload.startsWith("sell_")) {
      const groupChatId = payload.slice("sell_".length);
      const url = miniAppUrl({ screen: "sell", group: groupChatId });
      if (url) {
        await ctx.reply("📸 Ready to sell? Open the Mini App to upload your photo or video.", {
          reply_markup: new InlineKeyboard().webApp("📸 Sell Photo / Video", url),
        });
        return;
      }
    }

    await sendWelcome(ctx, user);
  });

  bot.command("help", async (ctx) => {
    await ctx.reply(
      "<b>How it works</b>\n" +
        "1. Add me to your group and run /setup (admins).\n" +
        "2. Tap “📸 Sell Photo / Video” in the group, upload and set a price. No bank details needed.\n" +
        "3. Each sale adds to your balance. Add your bank account when you want to withdraw.\n" +
        "4. Buyers tap “🔓 Unlock & Pay”, pay with Paystack and get the file in DM.\n\n" +
        "Only sell photos and videos you created and own. Stolen content is removed and the seller banned.\n\n" +
        "Commands: /start · /purchases · /sales · /id · /setup (in groups)",
      { parse_mode: "HTML" },
    );
  });

  bot.command(["purchases", "sales"], async (ctx) => {
    if (ctx.chat.type !== "private" || !ctx.from) return;
    await sendHistory(ctx, String(ctx.from.id));
  });

  bot.callbackQuery("menu:history", async (ctx) => {
    await ctx.answerCallbackQuery();
    await sendHistory(ctx, String(ctx.from.id));
  });

  bot.callbackQuery(/^redeliver:([\w]+)$/, async (ctx) => {
    const user = await upsertUser(ctx.from);
    await ctx.answerCallbackQuery({ text: "Sending…" });
    try {
      await runUnlockFlow(user, ctx.match[1]!);
    } catch (err) {
      await sendPaymentError(user.tgId, err);
    }
  });

  // 🔓 Unlock & Pay (pressed under a group post)
  bot.callbackQuery(/^unlock_media:([\w]+)$/, async (ctx) => {
    const shortCode = ctx.match[1]!;
    const user = await upsertUser(ctx.from);

    // Probe the DM first: users who never started the bot can't be messaged.
    try {
      await bot.api.sendMessage(user.tgId, "⏳ Preparing your checkout…");
    } catch (err) {
      if (!isForbidden(err)) throw err;
      const deepLink = startLink(`unlock_${shortCode}`);
      // (Posts created after the Mini App update use startapp URL buttons and never reach this handler.)
      // Telegram opens t.me/<bot>?start=... links passed to answerCallbackQuery directly.
      await ctx.answerCallbackQuery({ url: deepLink }).catch(() => ctx.answerCallbackQuery());
      if (ctx.chat && isGroupChat(ctx)) {
        const name = ctx.from.username ? "@" + ctx.from.username : escapeHtml(ctx.from.first_name);
        const hint = await ctx
          .reply(`${name}, start a private chat with me to unlock this item 👇`, {
            parse_mode: "HTML",
            reply_parameters: ctx.callbackQuery.message ? { message_id: ctx.callbackQuery.message.message_id, allow_sending_without_reply: true } : undefined,
            reply_markup: new InlineKeyboard().url("🔓 Continue in private chat", deepLink),
          })
          .catch(() => null);
        if (hint) setTimeout(() => bot.api.deleteMessage(hint.chat.id, hint.message_id).catch(() => undefined), 120_000).unref();
      }
      return;
    }

    await ctx.answerCallbackQuery({ text: "📩 Check your private chat with me to complete the purchase." });
    try {
      await runUnlockFlow(user, shortCode);
    } catch (err) {
      await sendPaymentError(user.tgId, err);
    }
  });

  // Bot added to / removed from a group
  bot.on("my_chat_member", async (ctx) => {
    const chat = ctx.myChatMember.chat;
    if (chat.type !== "group" && chat.type !== "supergroup") return;
    const was = ctx.myChatMember.old_chat_member.status;
    const now = ctx.myChatMember.new_chat_member.status;
    const groupChatId = String(chat.id);
    const wasIn = was === "member" || was === "administrator";
    const isIn = now === "member" || now === "administrator";

    if (!wasIn && isIn) {
      await registerGroup(groupChatId, chat.title, String(ctx.myChatMember.from.id));
    } else if (wasIn && !isIn) {
      await prisma.groupConfig.deleteMany({ where: { groupChatId } });
      await audit("GROUP_REMOVED", { actorTgId: String(ctx.myChatMember.from.id), entityId: groupChatId });
    } else if (was === "member" && now === "administrator") {
      // Promoted: try pinning the existing launcher.
      const cfg = await prisma.groupConfig.findUnique({ where: { groupChatId } });
      if (cfg?.launcherMessageId) {
        await bot.api.pinChatMessage(groupChatId, cfg.launcherMessageId, { disable_notification: true }).catch(() => undefined);
      }
    }
  });

  // /setup (group admins)
  bot.command("setup", async (ctx) => {
    if (!isGroupChat(ctx) || !ctx.from) {
      await ctx.reply("Run /setup inside the group you want to sell in.");
      return;
    }
    const groupChatId = String(ctx.chat.id);
    const isAdmin = ctx.from.id === 1087968824 /* anonymous admin */ || (await isGroupAdmin(groupChatId, String(ctx.from.id)));
    if (!isAdmin) {
      await ctx.reply("Only group admins can run /setup.");
      return;
    }
    await registerGroup(groupChatId, "title" in ctx.chat ? ctx.chat.title : undefined, String(ctx.from.id));
    if (!groupLinksOpenMiniApp()) {
      await bot.api.sendMessage(ctx.from.id, `⚠️ ${MINI_APP_SETUP_HELP}`).catch(() => undefined);
    }
  });

  // /sell in a group: quick link to the Mini App
  bot.command("sell", async (ctx) => {
    if (!isGroupChat(ctx)) {
      const url = miniAppUrl({ screen: "sell" });
      await ctx.reply("Open the Mini App to sell a photo or video.", {
        reply_markup: url ? new InlineKeyboard().webApp("📸 Sell Photo / Video", url) : undefined,
      });
      return;
    }
    const groupChatId = String(ctx.chat.id);
    const cfg = await prisma.groupConfig.findUnique({ where: { groupChatId } });
    if (!cfg) {
      await ctx.reply("This group isn't set up yet. An admin needs to run /setup.");
      return;
    }
    await ctx.reply("📸 Sell a photo or video in this group:", {
      reply_markup: launcherKeyboard(groupChatId),
    });
  });

  // Group upgraded to supergroup: its chat id changes.
  bot.on("message:migrate_to_chat_id", async (ctx) => {
    const oldId = String(ctx.chat.id);
    const newId = String(ctx.message.migrate_to_chat_id);
    await prisma.$transaction([
      prisma.groupConfig.updateMany({ where: { groupChatId: oldId }, data: { groupChatId: newId } }),
      prisma.mediaListing.updateMany({ where: { groupChatId: oldId }, data: { groupChatId: newId } }),
    ]);
    await audit("GROUP_MIGRATED", { entityId: newId, metadata: { from: oldId } });
  });

  bot.catch((err) => {
    log.error("bot handler error", { update: err.ctx.update.update_id, err: String(err.error) });
  });
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

async function sendHistory(ctx: Context, tgId: string) {
  const [purchases, listings, earned] = await Promise.all([
    prisma.mediaOrder.findMany({
      where: { buyerTgId: tgId, status: { in: ["PAID", "DELIVERED"] } },
      orderBy: { paidAt: "desc" },
      take: 10,
    }),
    prisma.mediaListing.findMany({
      where: { sellerTgId: tgId, status: { not: "DELETED" } },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
    prisma.mediaOrder.aggregate({
      where: { sellerTgId: tgId, status: { in: ["PAID", "DELIVERED"] } },
      _sum: { amountKobo: true },
      _count: true,
    }),
  ]);

  const titles = new Map(
    (
      await prisma.mediaListing.findMany({
        where: { shortCode: { in: purchases.map((p) => p.mediaShortCode) } },
        select: { shortCode: true, title: true },
      })
    ).map((l) => [l.shortCode, l.title]),
  );

  let text = "🧾 <b>My Purchases</b>\n";
  text += purchases.length
    ? purchases.map((p) => `• ${escapeHtml(truncate(titles.get(p.mediaShortCode) ?? p.mediaShortCode, 40))} · ${formatNaira(p.totalKobo)}`).join("\n")
    : "<i>No purchases yet.</i>";
  text += `\n\n💼 <b>My Sales</b>: ${earned._count} sale(s) · ${formatNaira(earned._sum.amountKobo ?? 0)} earned\n`;
  text += listings.length
    ? listings
        .map((l) => `• ${escapeHtml(truncate(l.title, 40))} · ${formatNaira(l.priceKobo)} · ${l.salesCount} sold${l.status === "PAUSED" ? " · ⏸" : ""}`)
        .join("\n")
    : "<i>No listings yet.</i>";

  const kb = new InlineKeyboard();
  purchases.slice(0, 5).forEach((p) => {
    const label = `📥 ${truncate(titles.get(p.mediaShortCode) ?? p.mediaShortCode, 28)}`;
    const itemUrl = miniAppUrl({ screen: "checkout", code: p.mediaShortCode });
    if (itemUrl) kb.webApp(label, itemUrl).row();
    else kb.text(label, `redeliver:${p.mediaShortCode}`).row();
  });
  const url = miniAppUrl();
  if (url) kb.webApp("📱 Open Mini App", url);

  await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb });
}
