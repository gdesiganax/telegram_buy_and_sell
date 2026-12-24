import type { Fees } from "./api";

export function formatNaira(kobo: number): string {
  const naira = kobo / 100;
  return (
    "₦" +
    naira.toLocaleString("en-NG", {
      minimumFractionDigits: Number.isInteger(naira) ? 0 : 2,
      maximumFractionDigits: 2,
    })
  );
}

/** Mirrors the backend fee rule: fee = max(price × percent, minimum). Buyer pays price + fee. */
export function breakdown(priceKobo: number, fees: Fees) {
  const feeKobo = Math.max(Math.round((priceKobo * fees.percent) / 100), fees.minFeeKobo);
  return { priceKobo, feeKobo, totalKobo: priceKobo + feeKobo, sellerNetKobo: priceKobo };
}

export function nairaToKobo(input: string): number | null {
  const cleaned = input.replace(/[,\s₦]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** What a post contains, e.g. "3 photos · 1 video". Single files: "Photo" / "Video". */
export function mediaSummary(x: { photoCount?: number; videoCount?: number; mediaType: "PHOTO" | "VIDEO" | null }): string {
  const photos = x.photoCount ?? 0;
  const videos = x.videoCount ?? 0;
  if (photos + videos <= 1) return (photos ? "PHOTO" : videos ? "VIDEO" : x.mediaType) === "VIDEO" ? "Video" : "Photo";
  const parts: string[] = [];
  if (photos) parts.push(`${photos} photo${photos === 1 ? "" : "s"}`);
  if (videos) parts.push(`${videos} video${videos === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

/** Icon for a post: 🗂 for a bundle, else 📷 / 🎬. */
export function mediaIcon(x: { photoCount?: number; videoCount?: number; mediaType: "PHOTO" | "VIDEO" | null }): string {
  if ((x.photoCount ?? 0) + (x.videoCount ?? 0) > 1) return "🗂";
  return x.mediaType === "VIDEO" ? "🎬" : "📷";
}
