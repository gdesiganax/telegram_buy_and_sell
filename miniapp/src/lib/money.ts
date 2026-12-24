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
