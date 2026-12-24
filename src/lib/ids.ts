import { randomBytes } from "node:crypto";

const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz"; // no look-alikes

function randomString(length: number, alphabet = ALPHABET): string {
  const bytes = randomBytes(length * 2);
  let out = "";
  for (let i = 0; i < bytes.length && out.length < length; i++) {
    const b = bytes[i]!;
    // rejection sampling keeps the distribution uniform
    if (b < Math.floor(256 / alphabet.length) * alphabet.length) out += alphabet[b % alphabet.length];
  }
  return out.length === length ? out : randomString(length, alphabet);
}

/** 8-char public code for a listing (used in callback data and deep links). */
export const newShortCode = () => randomString(8);

/** Order reference, Paystack-safe (alphanumeric, '-' and '_'). */
export const newOrderReference = () => `ord_${Date.now().toString(36)}_${randomString(10, "abcdefghijkmnpqrstuvwxyz23456789")}`;

/** Transfer reference: Paystack requires lowercase a-z, 0-9, '-' or '_' and 16-50 chars. Deterministic per order => idempotent retries. */
export const payoutReferenceFor = (orderReference: string) => `payout_${orderReference}`.toLowerCase().slice(0, 50);

export const SHORT_CODE_RE = /^[2-9A-HJ-NP-Za-km-z]{8}$/;
