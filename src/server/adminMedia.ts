import { createHmac, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import type { Request, Response } from "express";
import { env } from "../config/env";
import { bot } from "../bot/bot";
import { log } from "../lib/logger";
import { prisma } from "../lib/prisma";
import { itemsOf } from "../services/listings";

/**
 * Lets the admin section show uploaded photos/videos inside the Mini App.
 *
 * <img>/<video> tags can't send the Telegram auth header, so the admin listings API hands out
 * short-lived signed URLs (HMAC, 1 hour). This route checks the signature, then streams the file from
 * Telegram's servers (Range requests pass through, so videos can seek). The bot token never reaches
 * the browser, and nothing is written to disk.
 */

export type MediaKind = "thumb" | "full";
const TTL_SECONDS = 60 * 60;
const secret = createHmac("sha256", "admin-media").update(env.BOT_TOKEN).digest();

const sign = (code: string, kind: MediaKind, exp: number, index: number) =>
  createHmac("sha256", secret).update(`${code}.${kind}.${exp}.${index}`).digest("hex").slice(0, 40);

/** `index` is the file's position in the post (0 = cover). */
export function signedMediaUrl(code: string, kind: MediaKind, index = 0): string {
  const exp = Math.floor(Date.now() / 1000) + TTL_SECONDS;
  return `/api/admin-media/${code}/${kind}?i=${index}&exp=${exp}&sig=${sign(code, kind, exp, index)}`;
}

function validSignature(code: string, kind: MediaKind, exp: number, index: number, sig: string) {
  if (!Number.isFinite(exp) || exp < Date.now() / 1000) return false;
  if (!Number.isInteger(index) || index < 0 || index > 50) return false;
  const expected = Buffer.from(sign(code, kind, exp, index));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Telegram file paths stay valid for at least an hour: cache them briefly to save getFile calls. */
const pathCache = new Map<string, { path: string; at: number }>();
async function filePath(fileId: string): Promise<string> {
  const hit = pathCache.get(fileId);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.path;
  const file = await bot.api.getFile(fileId);
  if (!file.file_path) throw new Error("no file_path");
  if (pathCache.size > 500) pathCache.clear();
  pathCache.set(fileId, { path: file.file_path, at: Date.now() });
  return file.file_path;
}

const TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
};

export async function adminMediaHandler(req: Request, res: Response) {
  const code = String(req.params.code);
  const kind = String(req.params.kind) as MediaKind;
  const index = Number(req.query.i ?? 0);
  if ((kind !== "thumb" && kind !== "full") || !validSignature(code, kind, Number(req.query.exp), index, String(req.query.sig ?? ""))) {
    res.sendStatus(403);
    return;
  }
  const listing = await prisma.mediaListing.findUnique({ where: { shortCode: code } });
  const item = listing ? (await itemsOf(listing))[index] : undefined;
  const fileId = !item ? null : kind === "full" ? item.fileId : (item.thumbFileId ?? (item.mediaType === "PHOTO" ? item.fileId : null));
  if (!fileId) {
    res.sendStatus(404);
    return;
  }

  try {
    const path = await filePath(fileId);
    const range = req.header("range");
    const upstream = await fetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${path}`, {
      headers: range ? { Range: range } : {},
      signal: AbortSignal.timeout(60_000),
    });
    if (!upstream.ok || !upstream.body) {
      res.sendStatus(upstream.status === 404 ? 404 : 502);
      return;
    }
    const ext = path.split(".").pop()?.toLowerCase() ?? "";
    res.status(upstream.status);
    res.setHeader("Content-Type", TYPES[ext] ?? (item!.mediaType === "VIDEO" && kind === "full" ? "video/mp4" : "image/jpeg"));
    for (const h of ["content-length", "content-range", "accept-ranges"]) {
      const v = upstream.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    res.setHeader("Cache-Control", "private, max-age=3600");
    Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream).pipe(res);
  } catch (err) {
    log.warn("admin media proxy failed", { code, kind, err: String(err) });
    if (!res.headersSent) res.sendStatus(502);
  }
}
