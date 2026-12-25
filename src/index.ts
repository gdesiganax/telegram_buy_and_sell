import { env } from "./config/env";
import { bot } from "./bot/bot";
import { registerHandlers } from "./bot/handlers";
import { log } from "./lib/logger";
import { prisma } from "./lib/prisma";
import { TELEGRAM_WEBHOOK_PATH, TELEGRAM_WEBHOOK_SECRET, createApp } from "./server/app";
import { checkMiniAppLinks, refreshGroupButtons } from "./services/groupButtons";
import { checkStorageChannel } from "./services/listings";
import { notifyAdmins } from "./services/moderation";
import { checkSecretKey } from "./services/paystack";
import { escapeHtml } from "./lib/text";
import { startAutoRepost } from "./services/autoRepost";
import { startGroupReminders } from "./services/groupReminders";
import { startBackgroundJobs } from "./services/orders";

const ALLOWED_UPDATES = ["message", "callback_query", "my_chat_member"] as const;

async function configureBotProfile() {
  await bot.api.setMyCommands([
    { command: "start", description: "Main menu" },
    { command: "purchases", description: "My purchases & sales" },
    { command: "sell", description: "Sell a photo or video" },
    { command: "help", description: "How it works" },
    { command: "id", description: "Show my Telegram id" },
  ]);
  await bot.api.setMyCommands(
    [
      { command: "setup", description: "Connect this group (admins)" },
      { command: "sell", description: "Sell a photo or video here" },
    ],
    { scope: { type: "all_group_chats" } },
  );
  if (env.WEBHOOK_URL) {
    // Menu button in private chats opens the Mini App.
    await bot.api.setChatMenuButton({ menu_button: { type: "web_app", text: "Open", web_app: { url: `${env.WEBHOOK_URL}/` } } });
  }
}

async function main() {
  await prisma.$connect();
  registerHandlers();
  await bot.init(); // loads bot.botInfo (username used in deep links)
  log.info(`bot @${bot.botInfo.username} initialised`, { mode: env.NODE_ENV });

  await configureBotProfile().catch((err) => log.warn("could not set bot commands/menu", { err: String(err) }));

  const app = createApp();
  const server = app.listen(env.PORT, () => log.info(`HTTP server listening on :${env.PORT}`));
  server.requestTimeout = 120_000; // allow slow mobile uploads

  if (env.isProduction) {
    await bot.api.setWebhook(`${env.WEBHOOK_URL}${TELEGRAM_WEBHOOK_PATH}`, {
      secret_token: TELEGRAM_WEBHOOK_SECRET,
      allowed_updates: [...ALLOWED_UPDATES],
      drop_pending_updates: false,
      max_connections: 40,
    });
    log.info("telegram webhook set");
  } else {
    // bot.start() removes any webhook and long-polls. Don't let a local dev run take the live bot away from
    // the deployed server: if a webhook to another host is set, skip polling unless FORCE_POLLING=true.
    const hook = await bot.api.getWebhookInfo().catch(() => null);
    if (hook?.url && process.env.FORCE_POLLING !== "true") {
      log.error(
        `This bot is live on ${new URL(hook.url).host} (webhook set). Not starting long polling, so the deployed bot keeps working. ` +
          "Use a separate test bot token for local development, or set FORCE_POLLING=true to take over.",
      );
      return;
    }
    void bot.start({
      allowed_updates: [...ALLOWED_UPDATES],
      onStart: () => log.info("bot long polling started (development)"),
    });
  }

  const sweeper = startBackgroundJobs();
  const reminders = startGroupReminders();
  const reposts = startAutoRepost();

  void checkStorageChannel();
  void checkPaystack();

  // Make sure group buttons open the Mini App, and update the buttons on older group messages.
  void checkMiniAppLinks().then((ok) => {
    if (ok) refreshGroupButtons().catch((err) => log.error("refreshing group buttons failed", { err: String(err) }));
  });

  const shutdown = async (signal: string) => {
    log.info(`received ${signal}, shutting down`);
    clearInterval(sweeper);
    if (reminders) clearInterval(reminders);
    if (reposts) clearInterval(reposts);
    if (!env.isProduction) await bot.stop().catch(() => undefined);
    server.close();
    await prisma.$disconnect().catch(() => undefined);
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}

/** Warn (log + DM admins) if Paystack rejects the secret key: checkout can't work without it. */
async function checkPaystack() {
  const res = await checkSecretKey();
  const mode = env.PAYSTACK_SECRET_KEY.startsWith("sk_live_") ? "live" : "test";
  if (res.ok) {
    log.info(`paystack key ok (${mode} mode)`);
    return;
  }
  const help =
    `Paystack rejected PAYSTACK_SECRET_KEY (${mode} key): ${res.reason}. Checkout is failing for buyers.\n` +
    "Fix: Paystack Dashboard → Settings → API Keys & Webhooks → copy the Secret Key again (make sure the dashboard is in the same Live/Test mode), " +
    "paste it into PAYSTACK_SECRET_KEY on Render and redeploy. If the key was regenerated, the old one stops working.";
  log.error(help.replace(/\n/g, " "));
  await notifyAdmins(`⚠️ ${escapeHtml(help)}`).catch(() => undefined);
}

process.on("unhandledRejection", (reason) => log.error("unhandled rejection", { reason: String(reason) }));

main().catch((err) => {
  log.error("fatal startup error", err);
  process.exit(1);
});
