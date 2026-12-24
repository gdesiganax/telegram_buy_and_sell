import { createHmac, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { env } from "../config/env";

export interface TelegramWebAppUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_premium?: boolean;
  photo_url?: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      tgUser?: TelegramWebAppUser;
      tgStartParam?: string;
    }
  }
}

/** initData older than this is rejected (replay protection). */
const MAX_AGE_SECONDS = 24 * 60 * 60;

const secretKey = createHmac("sha256", "WebAppData").update(env.BOT_TOKEN).digest();

export type InitDataResult =
  | { ok: true; user: TelegramWebAppUser; startParam?: string; authDate: number }
  | { ok: false; reason: string };

/**
 * Validates Telegram Mini App initData:
 *   secret = HMAC_SHA256(key="WebAppData", msg=BOT_TOKEN)
 *   hash   = hex(HMAC_SHA256(key=secret, msg=data_check_string))
 * where data_check_string is every field except `hash`, sorted by key, as "key=value" joined by "\n".
 */
export function validateInitData(initData: string, nowSeconds = Math.floor(Date.now() / 1000)): InitDataResult {
  if (!initData) return { ok: false, reason: "missing initData" };
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) return { ok: false, reason: "missing hash" };

  const pairs: string[] = [];
  for (const [key, value] of params.entries()) {
    if (key !== "hash") pairs.push(`${key}=${value}`);
  }
  pairs.sort();
  const computed = createHmac("sha256", secretKey).update(pairs.join("\n")).digest();
  const provided = Buffer.from(hash, "hex");
  if (provided.length !== computed.length || !timingSafeEqual(provided, computed)) {
    return { ok: false, reason: "bad signature" };
  }

  const authDate = Number(params.get("auth_date"));
  if (!Number.isFinite(authDate) || nowSeconds - authDate > MAX_AGE_SECONDS) return { ok: false, reason: "initData expired" };

  const rawUser = params.get("user");
  if (!rawUser) return { ok: false, reason: "no user in initData" };
  let user: TelegramWebAppUser;
  try {
    user = JSON.parse(rawUser) as TelegramWebAppUser;
  } catch {
    return { ok: false, reason: "malformed user" };
  }
  if (!user || typeof user.id !== "number") return { ok: false, reason: "malformed user" };

  return { ok: true, user, startParam: params.get("start_param") ?? undefined, authDate };
}

export function requireTelegramAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.header("X-Telegram-Init-Data") ?? "";
  const result = validateInitData(header);
  if (!result.ok) {
    res.status(401).json({ error: "unauthorized", reason: result.reason });
    return;
  }
  req.tgUser = result.user;
  req.tgStartParam = result.startParam;
  next();
}
