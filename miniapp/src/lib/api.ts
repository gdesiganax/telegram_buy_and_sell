import { WebApp } from "./telegram";

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

function headers(extra: Record<string, string> = {}) {
  return { "X-Telegram-Init-Data": WebApp.initData, ...extra };
}

async function parse<T>(res: Response): Promise<T> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    const msg = (body as { error?: string } | null)?.error ?? `Request failed (${res.status})`;
    throw new ApiError(msg, res.status);
  }
  return body as T;
}

/** Paths starting with "/admin/" go to /api/admin, everything else to /api/miniapp. */
const url = (path: string) => (path.startsWith("/admin/") ? `/api${path}` : `/api/miniapp${path}`);

export async function apiGet<T>(path: string): Promise<T> {
  return parse<T>(await fetch(url(path), { headers: headers() }));
}

export async function apiSend<T>(method: "POST" | "PATCH", path: string, body?: unknown): Promise<T> {
  return parse<T>(
    await fetch(url(path), {
      method,
      headers: headers({ "Content-Type": "application/json" }),
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

/** multipart upload with progress (fetch has no upload progress events). */
export function apiUpload<T>(path: string, form: FormData, onProgress: (fraction: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/miniapp${path}`);
    xhr.setRequestHeader("X-Telegram-Init-Data", WebApp.initData);
    xhr.timeout = 180_000;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as T);
      else reject(new ApiError((body as { error?: string } | null)?.error ?? `Upload failed (${xhr.status})`, xhr.status));
    };
    xhr.onerror = () => reject(new ApiError("Network error, check your connection.", 0));
    xhr.ontimeout = () => reject(new ApiError("Upload timed out.", 0));
    xhr.send(form);
  });
}

// ---------- Types shared with the backend responses ----------

export interface Fees {
  percent: number;
  minFeeKobo: number;
  minPriceKobo: number;
  maxPriceKobo: number;
}

export interface Payout {
  hasPayoutBank: boolean;
  accountName: string | null;
  accountNumber: string | null;
  bankCode: string | null;
  bankName: string | null;
}

export interface Me {
  user: {
    tgId: string;
    username: string | null;
    firstName: string | null;
    isAdmin: boolean;
    isSuperAdmin: boolean;
    banned: boolean;
    banReason: string | null;
  };
  reportReasons: string[];
  payout: Payout;
  groups: { groupChatId: string; title: string }[];
  fees: Fees;
  maxUploadBytes: number;
  maxTotalUploadBytes: number;
  maxFiles: number;
}

export interface Listing {
  shortCode: string;
  title: string;
  description: string | null;
  priceKobo: number;
  mediaType: "PHOTO" | "VIDEO";
  photoCount: number;
  videoCount: number;
  itemCount: number;
  status: "ACTIVE" | "PAUSED" | "DELETED" | "REMOVED";
  removedReason: string | null;
  salesCount: number;
  earnedKobo: number;
  paidOutKobo: number;
  groupTitle: string | null;
  createdAt: string;
}

export interface Order {
  reference: string;
  shortCode: string;
  amountKobo: number;
  feeKobo: number;
  totalKobo: number;
  status: "PENDING" | "PAID" | "DELIVERED" | "FAILED" | "REFUNDED";
  authorizationUrl: string | null;
  refundStatus: "PENDING" | "PROCESSED" | "FAILED" | null;
  refundAmountKobo: number | null;
  createdAt: string;
  paidAt: string | null;
}

export interface Purchase extends Order {
  title: string;
  mediaType: "PHOTO" | "VIDEO" | null;
  dispute: { status: "OPEN" | "REFUNDED" | "REJECTED"; reason: string; resolutionNote: string | null; createdAt: string } | null;
}

export interface Item {
  shortCode: string;
  title: string;
  description: string | null;
  mediaType: "PHOTO" | "VIDEO";
  photoCount: number;
  videoCount: number;
  itemCount: number;
  status: string;
  priceKobo: number;
  fees: { priceKobo: number; feeKobo: number; totalKobo: number };
  seller: string | null;
  salesCount: number;
  isMine: boolean;
}

export interface Withdrawal {
  id: number;
  amountKobo: number;
  orderCount: number;
  status: "REQUESTED" | "PROCESSING" | "PAID" | "FAILED" | "REJECTED";
  bankName: string | null;
  accountNumber: string;
  accountName: string;
  method: "PAYSTACK" | "MANUAL" | null;
  note: string | null;
  failureReason: string | null;
  createdAt: string;
  approvedAt: string | null;
}

export interface Wallet {
  availableKobo: number;
  availableSales: number;
  onHoldKobo: number;
  pendingWithdrawalKobo: number;
  withdrawnKobo: number;
  minWithdrawalKobo: number;
  bank: { bankName: string | null; accountNumber: string; accountName: string | null; bankCode: string } | null;
  withdrawals: Withdrawal[];
}
