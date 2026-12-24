import { Bot } from "grammy";
import { env } from "../config/env";

/**
 * Single shared Bot instance. Handlers are attached in ./handlers.ts; services use `bot.api`
 * to send messages from HTTP routes and webhooks.
 */
export const bot = new Bot(env.BOT_TOKEN);
