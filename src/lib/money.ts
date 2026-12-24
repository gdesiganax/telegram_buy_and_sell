import { env } from "../config/env";

/** Smallest / largest listing price we accept (kobo). ₦100 – ₦1,000,000. */
export const MIN_PRICE_KOBO = 10_000;
export const MAX_PRICE_KOBO = 100_000_000;

export interface FeeBreakdown {
  priceKobo: number; // what the seller receives
  feeKobo: number; // platform fee, paid by the buyer on top of the price
  totalKobo: number; // what the buyer transfers
}

export function computeFees(priceKobo: number): FeeBreakdown {
  const pct = Math.round((priceKobo * env.PLATFORM_FEE_PERCENT) / 100);
  const feeKobo = Math.max(pct, env.MIN_PLATFORM_FEE_KOBO);
  return { priceKobo, feeKobo, totalKobo: priceKobo + feeKobo };
}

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
