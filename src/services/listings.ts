import type { MediaListing, MediaType } from "@prisma/client";
import { InlineKeyboard, InputFile, InputMediaBuilder } from "grammy";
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

/** Gradient card with a play badge (no lock), for videos without a thumbnail. */
function videoCardSvg(w: number, h: number): Buffer {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#1e293b"/><stop offset="1" stop-color="#4f46e5"/>
    </linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <rect x="${w / 2 - 60}" y="${h - 150}" width="120" height="84" rx="20" fill="rgba(255,255,255,0.16)"/>
    <path d="M ${w / 2 - 16} ${h - 130} L ${w / 2 + 24} ${h - 108} L ${w / 2 - 16} ${h - 86} Z" fill="white"/>
  </svg>`);
}

/** Generic "locked video" card used when Telegram gives no thumbnail. */
export async function lockedVideoCard(): Promise<Buffer> {
  const w = 1280;
  const h = 720;
  const card = await sharp(videoCardSvg(w, h)).png().toBuffer();
  return sharp(card)
    .composite([{ input: lockOverlaySvg(w, h), top: 0, left: 0 }])
    .jpeg({ quality: 80 })
    .toBuffer();
}

/** Tile source for a collage: image bytes, or null for "video without thumbnail". */
type TileSource = Buffer | null;

/**
 * Locked preview for a post with several files: up to 4 blurred tiles with one padlock on top,
 * so the group can tell it's a bundle. A single file uses the normal blurred preview.
 */
export async function collagePreview(sources: TileSource[]): Promise<Buffer> {
  const tiles = sources.slice(0, 4);
  if (tiles.length === 1) return tiles[0] ? blurredPreview(tiles[0]) : lockedVideoCard();
  const W = 720;
  const H = tiles.length === 2 ? 400 : 720;
  const g = 6; // gap
  const half = (W - g) / 2;
  const cells: [number, number, number, number][] =
    tiles.length === 2
      ? [[0, 0, half, H], [half + g, 0, half, H]]
      : tiles.length === 3
        ? [[0, 0, half, H], [half + g, 0, half, (H - g) / 2], [half + g, (H + g) / 2, half, (H - g) / 2]]
        : [[0, 0, half, (H - g) / 2], [half + g, 0, half, (H - g) / 2], [0, (H + g) / 2, half, (H - g) / 2], [half + g, (H + g) / 2, half, (H - g) / 2]];

  const layers = await Promise.all(
    tiles.map(async (src, i) => {
      const [left, top, w, h] = cells[i]!.map(Math.round) as [number, number, number, number];
      let img: Buffer;
      try {
        img = src
          ? await sharp(src, { failOn: "none", animated: false }).rotate().resize(w, h, { fit: "cover" }).blur(28).jpeg().toBuffer()
          : await sharp(videoCardSvg(w, h)).jpeg().toBuffer();
      } catch {
        img = await sharp(videoCardSvg(w, h)).jpeg().toBuffer();
      }
      return { input: img, left, top };
    }),
  );
  return sharp({ create: { width: W, height: H, channels: 3, background: "#0f172a" } })
    .composite([...layers, { input: lockOverlaySvg(W, H), left: 0, top: 0 }])
    .jpeg({ quality: 72 })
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
// Items of a post
// ---------------------------------------------------------------------------

export const MAX_FILES_PER_POST = 10; // Telegram albums hold at most 10 items

export interface ListingItem {
  mediaType: MediaType;
  fileId: string;
  thumbFileId: string | null;
}

/** All files of a post, in order. Posts created before multi-upload fall back to the listing's own file. */
export async function itemsOf(listing: Pick<MediaListing, "id" | "mediaType" | "fileId" | "thumbFileId">): Promise<ListingItem[]> {
  const items = await prisma.mediaItem.findMany({
    where: { listingId: listing.id },
    orderBy: { position: "asc" },
    select: { mediaType: true, fileId: true, thumbFileId: true },
  });
  return items.length ? items : [{ mediaType: listing.mediaType, fileId: listing.fileId, thumbFileId: listing.thumbFileId }];
}

/** Counts for display; old rows without counts are one file of `mediaType`. */
export function mediaCounts(l: { photoCount: number; videoCount: number; mediaType: MediaType }) {
  if (l.photoCount + l.videoCount > 0) return { photos: l.photoCount, videos: l.videoCount };
  return l.mediaType === "PHOTO" ? { photos: 1, videos: 0 } : { photos: 0, videos: 1 };
}

/** e.g. "📷 3 photos · 🎬 1 video" or "📷 Photo". */
export function mediaSummary(l: { photoCount: number; videoCount: number; mediaType: MediaType }) {
  const { photos, videos } = mediaCounts(l);
  if (photos + videos === 1) return photos ? "📷 Photo" : "🎬 Video";
  const parts: string[] = [];
  if (photos) parts.push(`📷 ${photos} photo${photos === 1 ? "" : "s"}`);
  if (videos) parts.push(`🎬 ${videos} video${videos === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

// ---------------------------------------------------------------------------
// Listing creation
// ---------------------------------------------------------------------------

export function listingCaption(
  l: { title: string; description: string | null; priceKobo: number; mediaType: MediaType; photoCount: number; videoCount: number },
  sellerName: string,
) {
  const fees = computeFees(l.priceKobo);
  const { photos, videos } = mediaCounts(l);
  const many = photos + videos > 1;
  return (
    `🔒 <b>${escapeHtml(truncate(l.title, 120))}</b>\n` +
    (l.description ? `${escapeHtml(truncate(l.description, 600))}\n` : "") +
    `\n💰 Price: <b>${formatNaira(l.priceKobo)}</b>${many ? " for all" : ""} <i>(+ ${formatNaira(fees.feeKobo)} service fee)</i>\n` +
    `${mediaSummary(l)} · by ${escapeHtml(sellerName)}\n\n` +
    (many
      ? `Tap the button below to unlock all ${photos + videos}. The originals are sent to you privately.`
      : `Tap the button below to unlock. The original is sent to you privately.`)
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

export interface UploadedFile {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
}

export interface CreateListingInput {
  sellerTgId: string;
  sellerName: string;
  groupChatId: string;
  title: string;
  description: string | null;
  priceKobo: number;
  files: UploadedFile[];
}

interface StoredItem {
  mediaType: MediaType;
  fileId: string;
  thumbFileId: string | null;
  storageMessageId: number;
  sizeBytes: number;
  /** Image bytes for the locked preview: the photo itself, or the video's thumbnail if Telegram made one. */
  previewThumbFileId: string | null;
  photoBuffer: Buffer | null;
}

/** Bot API uploads are capped per request, so big batches are split into several albums. */
const MAX_ALBUM_UPLOAD_BYTES = 45 * 1024 * 1024;

function fromMessage(msg: Message, mediaType: MediaType, sizeBytes: number, photoBuffer: Buffer | null): StoredItem {
  if (mediaType === "PHOTO" && "photo" in msg && msg.photo) {
    const sizes = msg.photo;
    return {
      mediaType,
      fileId: sizes[sizes.length - 1]!.file_id, // largest size
      // Small copy for the admin uploads list (~320px).
      thumbFileId: (sizes.find((p) => Math.max(p.width, p.height) >= 320) ?? sizes[sizes.length - 1]!).file_id,
      storageMessageId: msg.message_id,
      sizeBytes,
      previewThumbFileId: null,
      photoBuffer,
    };
  }
  if ("video" in msg && msg.video) {
    return {
      mediaType: "VIDEO",
      fileId: msg.video.file_id,
      thumbFileId: msg.video.thumbnail?.file_id ?? null,
      storageMessageId: msg.message_id,
      sizeBytes,
      previewThumbFileId: msg.video.thumbnail?.file_id ?? null,
      photoBuffer: null,
    };
  }
  throw new Error("Telegram did not return the stored media");
}

/** Store the originals in the private storage channel (Telegram cloud). Nothing touches the disk. */
async function storeFiles(files: UploadedFile[], storageCaption: string): Promise<StoredItem[]> {
  const prepared = await Promise.all(
    files.map(async (f) => {
      const mediaType: MediaType = f.mimetype.startsWith("video/") ? "VIDEO" : "PHOTO";
      const upload = mediaType === "PHOTO" ? await photoForTelegram(f.buffer) : f.buffer;
      return { f, mediaType, upload };
    }),
  );

  // Split into albums of ≤10 items and ≤45 MB per request.
  const batches: (typeof prepared)[] = [];
  let current: typeof prepared = [];
  let bytes = 0;
  for (const p of prepared) {
    if (current.length && (current.length === MAX_FILES_PER_POST || bytes + p.upload.length > MAX_ALBUM_UPLOAD_BYTES)) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(p);
    bytes += p.upload.length;
  }
  if (current.length) batches.push(current);

  const stored: StoredItem[] = [];
  for (const [bi, batch] of batches.entries()) {
    const caption = bi === 0 ? storageCaption : undefined;
    if (batch.length === 1) {
      const { f, mediaType, upload } = batch[0]!;
      const file = new InputFile(upload, f.originalname);
      const msg =
        mediaType === "PHOTO"
          ? await bot.api.sendPhoto(env.MEDIA_STORAGE_CHANNEL_ID, file, { caption, protect_content: true })
          : await bot.api.sendVideo(env.MEDIA_STORAGE_CHANNEL_ID, file, { caption, protect_content: true, supports_streaming: true });
      stored.push(fromMessage(msg, mediaType, f.buffer.length, mediaType === "PHOTO" ? f.buffer : null));
      continue;
    }
    const media = batch.map(({ f, mediaType, upload }, i) => {
      const file = new InputFile(upload, f.originalname);
      const opts = i === 0 && caption ? { caption } : {};
      return mediaType === "PHOTO" ? InputMediaBuilder.photo(file, opts) : InputMediaBuilder.video(file, { ...opts, supports_streaming: true });
    });
    const msgs = await bot.api.sendMediaGroup(env.MEDIA_STORAGE_CHANNEL_ID, media, { protect_content: true });
    if (msgs.length !== batch.length) throw new Error("Telegram stored a different number of files than were sent");
    msgs.forEach((msg, i) => {
      const { f, mediaType } = batch[i]!;
      stored.push(fromMessage(msg, mediaType, f.buffer.length, mediaType === "PHOTO" ? f.buffer : null));
    });
  }
  return stored;
}

/** An upload problem with a message the seller can act on (instead of a generic 500). */
export class ListingError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const STORAGE_CHANNEL_HELP =
  "The bot can't save files to the storage channel (MEDIA_STORAGE_CHANNEL_ID). " +
  "Add the bot to that private channel as an administrator with 'Post Messages', and check the id (it looks like -1001234567890).";

/** Start-up check: can the bot post in the storage channel? Logs and DMs the admins if not. */
export async function checkStorageChannel(): Promise<boolean> {
  try {
    const chat = await bot.api.getChat(env.MEDIA_STORAGE_CHANNEL_ID);
    const me = await bot.api.getChatMember(env.MEDIA_STORAGE_CHANNEL_ID, bot.botInfo.id);
    const canPost = me.status === "creator" || (me.status === "administrator" && me.can_post_messages !== false);
    if (chat.type === "channel" && !canPost) throw new Error("the bot is not an administrator with 'Post Messages'");
    log.info("storage channel ok", { title: "title" in chat ? chat.title : undefined });
    return true;
  } catch (err) {
    log.error(`storage channel problem: ${String(err)}. ${STORAGE_CHANNEL_HELP}`);
    const { notifyAdmins } = await import("./moderation");
    await notifyAdmins(`⚠️ Uploads are failing.\n\n${STORAGE_CHANNEL_HELP}\n\nTelegram said: ${escapeHtml(String(err))}`).catch(() => undefined);
    return false;
  }
}

export async function createListing(input: CreateListingInput) {
  if (input.files.length === 0) throw new Error("no files");
  if (input.files.length > MAX_FILES_PER_POST) throw new Error("too many files");
  const shortCode = newShortCode();
  const storageCaption = `#listing ${shortCode}\nseller:${input.sellerTgId} group:${input.groupChatId}\nfiles:${input.files.length}`;

  // 1) Originals → private storage channel.
  let items: StoredItem[];
  try {
    items = await storeFiles(input.files, storageCaption);
  } catch (err) {
    log.error("storing upload failed", { err: String(err) });
    if (/chat not found|not enough rights|have no rights|bot is not a member|forbidden|need administrator/i.test(String(err))) {
      void checkStorageChannel(); // tells the admins what to fix
      throw new ListingError(503, "Uploads are temporarily unavailable. The admins have been notified, please try again later.");
    }
    if (/too big|too large|request entity/i.test(String(err))) throw new ListingError(413, "Telegram rejected a file as too large. Try a smaller file.");
    throw new ListingError(502, "Couldn't save your files to Telegram. Please try again.");
  }
  const photoCount = items.filter((i) => i.mediaType === "PHOTO").length;
  const videoCount = items.length - photoCount;
  const cover = items[0]!;

  // 2) Locked preview: blurred image, or a collage of up to 4 tiles for a bundle.
  let preview: Buffer;
  try {
    const sources = await Promise.all(
      items.slice(0, 4).map(async (it) => {
        if (it.photoBuffer) return it.photoBuffer;
        if (it.previewThumbFileId) return downloadTelegramFile(it.previewThumbFileId).catch(() => null);
        return null;
      }),
    );
    preview = await collagePreview(sources);
  } catch (err) {
    log.warn("preview generation failed, using locked card", { err: String(err) });
    preview = await lockedVideoCard();
  }

  // 3) Post the preview to the group with the unlock button.
  const caption = listingCaption(
    { title: input.title, description: input.description, priceKobo: input.priceKobo, mediaType: cover.mediaType, photoCount, videoCount },
    input.sellerName,
  );
  let groupMsg: Message.PhotoMessage;
  try {
    groupMsg = await bot.api.sendPhoto(input.groupChatId, new InputFile(preview, "locked.jpg"), {
      caption,
      parse_mode: "HTML",
      reply_markup: unlockKeyboard(shortCode, input.priceKobo),
    });
  } catch (err) {
    log.error("posting to group failed", { groupChatId: input.groupChatId, err: String(err) });
    throw new ListingError(
      409,
      "The bot couldn't post in that group. A group admin needs to let the bot send messages and photos (or make it an admin), then try again.",
    );
  }

  // 4) Persist the post and all its files.
  const listing = await prisma.mediaListing.create({
    data: {
      shortCode,
      sellerTgId: input.sellerTgId,
      groupChatId: input.groupChatId,
      title: input.title,
      description: input.description,
      priceKobo: input.priceKobo,
      fileId: cover.fileId,
      mediaType: cover.mediaType,
      thumbFileId: cover.thumbFileId,
      storageMessageId: cover.storageMessageId,
      groupMessageId: groupMsg.message_id,
      previewFileId: groupMsg.photo[groupMsg.photo.length - 1]?.file_id ?? null,
      lastRepostedAt: new Date(),
      ownershipConfirmedAt: new Date(),
      photoCount,
      videoCount,
      items: {
        create: items.map((it, position) => ({
          position,
          mediaType: it.mediaType,
          fileId: it.fileId,
          thumbFileId: it.thumbFileId,
          storageMessageId: it.storageMessageId,
          sizeBytes: it.sizeBytes,
        })),
      },
    },
  });
  await audit("LISTING_CREATED", {
    actorTgId: input.sellerTgId,
    entityId: shortCode,
    metadata: {
      groupChatId: input.groupChatId,
      priceKobo: input.priceKobo,
      photos: photoCount,
      videos: videoCount,
      size: input.files.reduce((n, f) => n + f.buffer.length, 0),
    },
  });
  return listing;
}
