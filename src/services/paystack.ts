import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../config/env";
import { log } from "../lib/logger";

const BASE_URL = "https://api.paystack.co";

export class PaystackError extends Error {
  constructor(
    message: string,
    public readonly httpStatus: number,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = "PaystackError";
  }
}

interface PaystackEnvelope<T> {
  status: boolean;
  message: string;
  data: T;
  meta?: { next?: string | null };
}

async function request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<PaystackEnvelope<T>> {
  const res = await fetch(BASE_URL + path, {
    method,
    headers: {
      Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  let json: PaystackEnvelope<T> | undefined;
  try {
    json = (await res.json()) as PaystackEnvelope<T>;
  } catch {
    /* non-JSON */
  }
  if (!res.ok || !json || json.status !== true) {
    const message = json?.message || `Paystack ${method} ${path} failed with HTTP ${res.status}`;
    log.warn("paystack request failed", { method, path: path.split("?")[0], status: res.status, message });
    throw new PaystackError(message, res.status, json);
  }
  return json;
}

// ---------- Health ----------

/**
 * Start-up check that Paystack accepts the secret key (read-only call). Without a working key every
 * checkout fails with "Payment provider is unavailable".
 */
export async function checkSecretKey(): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    await request("GET", "/transaction?perPage=1");
    return { ok: true };
  } catch (err) {
    if (err instanceof PaystackError) return { ok: false, reason: `${err.message} (HTTP ${err.httpStatus})` };
    return { ok: false, reason: String(err) };
  }
}

// ---------- Banks ----------

export interface Bank {
  name: string;
  code: string;
  slug: string;
  active: boolean;
}

let bankCache: { at: number; banks: Bank[] } | null = null;
const BANK_CACHE_MS = 12 * 60 * 60 * 1000;

export async function listNigerianBanks(): Promise<Bank[]> {
  if (bankCache && Date.now() - bankCache.at < BANK_CACHE_MS) return bankCache.banks;
  const all: Bank[] = [];
  let next: string | null | undefined;
  for (let page = 0; page < 20; page++) {
    const qs = new URLSearchParams({ country: "nigeria", currency: "NGN", perPage: "100", use_cursor: "true" });
    if (next) qs.set("next", next);
    const res = await request<Array<Bank & { is_deleted?: boolean }>>("GET", `/bank?${qs}`);
    all.push(...res.data.filter((b) => b.active && !b.is_deleted).map(({ name, code, slug, active }) => ({ name, code, slug, active })));
    next = res.meta?.next;
    if (!next) break;
  }
  // de-duplicate by code (Paystack sometimes lists aliases) and sort by name
  const unique = [...new Map(all.map((b) => [b.code, b])).values()].sort((a, b) => a.name.localeCompare(b.name));
  bankCache = { at: Date.now(), banks: unique };
  return unique;
}

export async function resolveAccount(accountNumber: string, bankCode: string) {
  const qs = new URLSearchParams({ account_number: accountNumber, bank_code: bankCode });
  const res = await request<{ account_number: string; account_name: string; bank_id: number }>("GET", `/bank/resolve?${qs}`);
  return { accountNumber: res.data.account_number, accountName: res.data.account_name };
}

export async function createTransferRecipient(input: { name: string; accountNumber: string; bankCode: string; tgId: string }) {
  const res = await request<{ recipient_code: string; details: { bank_name: string } }>("POST", "/transferrecipient", {
    type: "nuban",
    name: input.name,
    account_number: input.accountNumber,
    bank_code: input.bankCode,
    currency: "NGN",
    metadata: { tgId: input.tgId },
  });
  return { recipientCode: res.data.recipient_code, bankName: res.data.details?.bank_name };
}

// ---------- Checkout (standard Paystack transactions) ----------

export interface InitializedTransaction {
  authorizationUrl: string;
  accessCode: string;
  reference: string;
}

/**
 * Starts a Paystack Checkout. The buyer pays by card, bank transfer or USSD on Paystack's page,
 * and the money settles into the merchant's own Paystack account.
 */
export async function initializeTransaction(input: {
  email: string;
  amountKobo: number;
  reference: string;
  callbackUrl?: string;
  metadata: Record<string, unknown>;
}): Promise<InitializedTransaction> {
  const res = await request<{ authorization_url: string; access_code: string; reference: string }>("POST", "/transaction/initialize", {
    email: input.email,
    amount: input.amountKobo,
    currency: "NGN",
    reference: input.reference,
    callback_url: input.callbackUrl,
    metadata: input.metadata,
  });
  return { authorizationUrl: res.data.authorization_url, accessCode: res.data.access_code, reference: res.data.reference };
}

// ---------- Refunds ----------

export async function createRefund(input: { reference: string; amountKobo?: number; customerNote?: string; merchantNote?: string }) {
  const res = await request<{ id: number; status: string; amount: number }>("POST", "/refund", {
    transaction: input.reference,
    ...(input.amountKobo ? { amount: input.amountKobo } : {}),
    currency: "NGN",
    customer_note: input.customerNote?.slice(0, 200),
    merchant_note: input.merchantNote?.slice(0, 200),
  });
  return res.data;
}

// ---------- Transactions & Transfers ----------

export interface VerifiedTransaction {
  status: string; // "success" | "failed" | "abandoned" | ...
  reference: string;
  amount: number; // kobo
  currency: string;
  channel: string;
  paid_at: string | null;
  customer: { customer_code: string; email: string };
  metadata?: unknown;
  gateway_response?: string;
}

export async function verifyTransaction(reference: string): Promise<VerifiedTransaction> {
  const res = await request<VerifiedTransaction>("GET", `/transaction/verify/${encodeURIComponent(reference)}`);
  return res.data;
}

export async function initiateTransfer(input: { amountKobo: number; recipientCode: string; reference: string; reason: string }) {
  const res = await request<{ status: string; transfer_code: string; reference: string }>("POST", "/transfer", {
    source: "balance",
    amount: input.amountKobo,
    recipient: input.recipientCode,
    reference: input.reference,
    reason: input.reason.slice(0, 100),
    currency: "NGN",
  });
  return res.data;
}

// ---------- Webhook signature ----------

export function verifyPaystackSignature(rawBody: Buffer, signature: string | undefined): boolean {
  if (!signature) return false;
  const expected = createHmac("sha512", env.PAYSTACK_SECRET_KEY).update(rawBody).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}
