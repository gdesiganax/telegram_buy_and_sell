import { env } from "../config/env";
import { bot } from "./bot";

export function botUsername(): string {
  return bot.botInfo.username ?? "";
}

/** Deep link that opens the bot DM with /start <payload>. */
export function startLink(payload: string): string {
  return `https://t.me/${botUsername()}?start=${encodeURIComponent(payload)}`;
}

/**
 * Deep link that opens the Mini App directly with a start_param.
 * Works from groups (where web_app buttons are not allowed).
 */
export function startAppLink(param: string): string {
  const p = encodeURIComponent(param);
  return env.MINIAPP_SHORT_NAME
    ? `https://t.me/${botUsername()}/${env.MINIAPP_SHORT_NAME}?startapp=${p}`
    : `https://t.me/${botUsername()}?startapp=${p}`;
}

/** URL for `web_app` buttons (private chats only). Null if no public URL is configured. */
export function miniAppUrl(query: Record<string, string> = {}): string | null {
  if (!env.WEBHOOK_URL) return null;
  const qs = new URLSearchParams(query).toString();
  return `${env.WEBHOOK_URL}/${qs ? "?" + qs : ""}`;
}
