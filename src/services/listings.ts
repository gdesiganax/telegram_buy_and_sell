import type { MediaType } from "@prisma/client";
import { InlineKeyboard, InputFile } from "grammy";
import { startAppLink } from "../bot/links";
import type { Message } from "grammy/types";
import sharp from "sharp";
import { env } from "../config/env";
import { bot } from "../bot/bot";
import { audit } from "../lib/audit";
import { newShortCode } from "../lib/ids";
import { log } from "../lib/logger";
import { computeFees, formatNaira } from "../lib/money";
import { prisma } from "../lib/prisma";
import { escapeHtml, truncate } from "../lib/text";

/** Bot API limit for photos sent with sendPhoto. Larger images are re-encoded in memory. */
const TELEGRAM_PHOTO_LIMIT = 10 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Preview images (all in memory)
// ---------------------------------------------------------------------------

/** A padlock drawn with shapes only (no fonts needed on the server). */
function lockOverlaySvg(width: number, height: number): Buffer {
  const s = Math.round(Math.min(width, height) * 0.28);
  const x = Math.round((width - s) / 2);
  const y = Math.round((height - s) / 2);
  const bodyY = y + s * 0.42;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <rect width="100%" height="100%" fill="rgba(0,0,0,0.25)"/>
      <circle cx="${width / 2}" cy="${height / 2}" r="${s * 0.75}" fill="rgba(0,0,0,0.45)"/>
      <path d="M ${x + s * 0.28} ${bodyY} V ${y + s * 0.28} a ${s * 0.22} ${s * 0.22} 0 0 1 ${s * 0.44} 0 V ${bodyY}"
            fill="none" stroke="white" stroke-width="${s * 0.09}" stroke-linecap="round"/>
      <rect x="${x + s * 0.14}" y="${bodyY}" width="${s * 0.72}" height="${s * 0.52}" rx="${s * 0.08}" fill="white"/>
      <circle cx="${width / 2}" cy="${bodyY + s * 0.22}" r="${s * 0.07}" fill="rgba(0,0,0,0.7)"/>
    </svg>`,
  );
}

export async function blurredPreview(input: Buffer): Promise<Buffer> {
  const base = sharp(input, { failOn: "none", animated: false })
    .rotate()
    .resize({ width: 720, height: 720, fit: "inside", withoutEnlargement: true })
    .blur(35);
  const { data, info } = await base.toBuffer({ resolveWithObject: true });
  return sharp(data)
    .composite([{ input: lockOverlaySvg(info.width, info.height) }])
    .jpeg({ quality: 72 })
    .toBuffer();
}

/** Generic "locked video" card used when Telegram gives no thumbnail. */
export async function lockedVideoCard(): Promise<Buffer> {
  const w = 1280;
  const h = 720;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#1e293b"/><stop offset="1" stop-color="#4f46e5"/>
    </linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <rect x="${w / 2 - 60}" y="${h - 150}" width="120" height="84" rx="20" fill="rgba(255,255,255,0.16)"/>
    <path d="M ${w / 2 - 16} ${h - 130} L ${w / 2 + 24} ${h - 108} L ${w / 2 - 16} ${h - 86} Z" fill="white"/>
  </svg>`;
  const card = await sharp(Buffer.from(svg)).png().toBuffer();
  return sharp(card)
    .composite([{ input: lockOverlaySvg(w, h), top: 0, left: 0 }])
    .jpeg({ quality: 80 })
    .toBuffer();
}

async function downloadTelegramFile(fileId: string): Promise<Buffer> {
  const file = await bot.api.getFile(fileId);
  if (!file.file_path) throw new Error("Telegram returned no file_path");
  const res = await fetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${file.file_path}`, {
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Telegram file download failed: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function photoForTelegram(buffer: Buffer): Promise<Buffer> {
  if (buffer.length <= TELEGRAM_PHOTO_LIMIT) return buffer;
  // Re-encode oversized images in memory so sendPhoto accepts them.
  return sharp(buffer, { failOn: "none" })
    .rotate()
    .resize({ width: 4096, height: 4096, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
}

// ---------------------------------------------------------------------------
// Group membership
// ---------------------------------------------------------------------------

export async function isGroupMember(groupChatId: string, tgId: string): Promise<boolean> {
  try {
    const m = await bot.api.getChatMember(groupChatId, Number(tgId));
    if (m.status === "creator" || m.status === "administrator" || m.status === "member") return true;
    if (m.status === "restricted") return m.is_member;
    return false;
  } catch {
    return false;
  }
}

export async function isGroupAdmin(groupChatId: string, tgId: string): Promise<boolean> {
  try {
    const m = await bot.api.getChatMember(groupChatId, Number(tgId));
    return m.status === "creator" || m.status === "administrator";
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Listing creation
// ---------------------------------------------------------------------------

export function listingCaption(l: { title: string; description: string | null; priceKobo: number; mediaType: MediaType }, sellerName: string) {
  const fees = computeFees(l.priceKobo);
  const kind = l.mediaType === "PHOTO" ? "📷 Photo" : "🎬 Video";
  return (
    `🔒 <b>${escapeHtml(truncate(l.title, 120))}</b>\n` +
    (l.description ? `${escapeHtml(truncate(l.description, 600))}\n` : "") +
    `\n💰 Price: <b>${formatNaira(l.priceKobo)}</b> <i>(+ ${formatNaira(fees.feeKobo)} service fee)</i>\n` +
    `${kind} · by ${escapeHtml(sellerName)}\n\n` +
    `Tap the button below to unlock. The original is sent to you privately.`
  );
}

export function unlockKeyboard(shortCode: string, priceKobo: number) {
  // URL buttons with startapp links open the Mini App straight from the group
  // (web_app buttons are not allowed in groups).
  return new InlineKeyboard()
    .url(`🔓 Unlock & Pay ${formatNaira(priceKobo)}`, startAppLink(`unlock_${shortCode}`))
    .row()
    .url("🚩 Report", startAppLink(`report_${shortCode}`));
}

export interface CreateListingInput {
  sellerTgId: string;
  sellerName: string;
  groupChatId: string;
  title: string;
  description: string | null;
  priceKobo: number;
  file: { buffer: Buffer; originalname: string; mimetype: string };
}

export async function createListing(input: CreateListingInput) {
  const mediaType: MediaType = input.file.mimetype.startsWith("video/") ? "VIDEO" : "PHOTO";
  const shortCode = newShortCode();
  const storageCaption = `#listing ${shortCode}\nseller:${input.sellerTgId} group:${input.groupChatId}`;

  // 1) Store the original in the private storage channel (Telegram cloud). Nothing touches the disk.
  let stored: Message.PhotoMessage | Message.VideoMessage;
  let previewSource: Buffer | null = null;
  if (mediaType === "PHOTO") {
    const photoBuffer = await photoForTelegram(input.file.buffer);
    stored = await bot.api.sendPhoto(env.MEDIA_STORAGE_CHANNEL_ID, new InputFile(photoBuffer, input.file.originalname), {
      caption: storageCaption,
      protect_content: true,
    });
    previewSource = input.file.buffer;
  } else {
    stored = await bot.api.sendVideo(env.MEDIA_STORAGE_CHANNEL_ID, new InputFile(input.file.buffer, input.file.originalname), {
      caption: storageCaption,
      protect_content: true,
      supports_streaming: true,
    });
  }

  const fileId =
    "photo" in stored && stored.photo
      ? stored.photo[stored.photo.length - 1]!.file_id // largest size
      : (stored as Message.VideoMessage).video.file_id;

  // Small copy for the admin uploads list: a ~320px photo size, or the video's thumbnail.
  const thumbFileId =
    "photo" in stored && stored.photo
      ? (stored.photo.find((p) => Math.max(p.width, p.height) >= 320) ?? stored.photo[stored.photo.length - 1]!).file_id
      : ((stored as Message.VideoMessage).video.thumbnail?.file_id ?? null);

  // 2) Build a locked preview.
  let preview: Buffer;
  try {
    if (previewSource) {
      preview = await blurredPreview(previewSource);
    } else {
      const thumb = (stored as Message.VideoMessage).video.thumbnail;
      preview = thumb ? await blurredPreview(await downloadTelegramFile(thumb.file_id)) : await lockedVideoCard();
    }
  } catch (err) {
    log.warn("preview generation failed, using locked card", { err: String(err) });
    preview = await lockedVideoCard();
  }

  // 3) Post the preview to the group with the unlock button.
  const caption = listingCaption({ title: input.title, description: input.description, priceKobo: input.priceKobo, mediaType }, input.sellerName);
  const groupMsg = await bot.api.sendPhoto(input.groupChatId, new InputFile(preview, "locked.jpg"), {
    caption,
    parse_mode: "HTML",
    reply_markup: unlockKeyboard(shortCode, input.priceKobo),
  });

  // 4) Persist.
  const listing = await prisma.mediaListing.create({
    data: {
      shortCode,
      sellerTgId: input.sellerTgId,
      groupChatId: input.groupChatId,
      title: input.title,
      description: input.description,
      priceKobo: input.priceKobo,
      fileId,
      mediaType,
      groupMessageId: groupMsg.message_id,
      storageMessageId: stored.message_id,
      ownershipConfirmedAt: new Date(),
      thumbFileId,
    },
  });
  await audit("LISTING_CREATED", {
    actorTgId: input.sellerTgId,
    entityId: shortCode,
    metadata: { groupChatId: input.groupChatId, priceKobo: input.priceKobo, mediaType, size: input.file.buffer.length },
  });
  return listing;
}
