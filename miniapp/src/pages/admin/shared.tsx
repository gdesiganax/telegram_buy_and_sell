import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ApiError, apiGet } from "../../lib/api";
import { haptic, WebApp } from "../../lib/telegram";
import { inputClass } from "../../components/ui";

export interface UserBrief {
  tgId: string;
  name: string;
  username: string | null;
  banned: boolean;
  isAdmin: boolean;
}

/** Fetch JSON and expose reload; refetches when `path` changes. */
export function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await apiGet<T>(path));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, loading, reload };
}

/** Run an admin action with haptics and an alert on failure. Returns true on success. */
export async function act(fn: () => Promise<unknown>, success?: string): Promise<boolean> {
  try {
    await fn();
    haptic.success();
    if (success) WebApp.showAlert(success);
    return true;
  } catch (e) {
    haptic.error();
    WebApp.showAlert((e as Error).message);
    return false;
  }
}

export const confirm = (message: string) => new Promise<boolean>((resolve) => WebApp.showConfirm(message, resolve));

export function isStatus(e: unknown, status: number) {
  return e instanceof ApiError && e.status === status;
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="-mx-4 overflow-x-auto px-4">
      <div className="flex w-max gap-1.5">
        {options.map((o) => (
          <button
            key={o.value}
            onClick={() => {
              haptic.select();
              onChange(o.value);
            }}
            className={`rounded-full px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition ${
              value === o.value ? "bg-primary text-on-primary" : "bg-section text-hint"
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => onChange(draft.trim()), 400);
    return () => clearTimeout(t);
  }, [draft, onChange]);
  return <input className={`${inputClass} !bg-section`} placeholder={placeholder} value={draft} onChange={(e) => setDraft(e.target.value)} />;
}

export function Who({ label, user }: { label: string; user: UserBrief }) {
  return (
    <span className="text-sm">
      <span className="text-hint">{label} </span>
      <span className={user.banned ? "text-danger line-through" : ""}>{user.name}</span>
      <span className="text-hint"> · {user.tgId}</span>
      {user.banned && <span className="ml-1 text-xs text-danger">banned</span>}
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-10 text-center text-sm text-hint">{children}</p>;
}

export const fmtDate = (d: string | null) =>
  d ? new Date(d).toLocaleString("en-NG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
