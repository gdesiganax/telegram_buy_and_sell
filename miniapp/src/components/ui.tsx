import type { ButtonHTMLAttributes, ReactNode } from "react";
import { haptic } from "../lib/telegram";

export function Page({ title, subtitle, children }: { title?: string; subtitle?: string; children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4 pt-4 pb-10">
      {title && (
        <header className="px-1">
          <h1 className="text-xl font-semibold">{title}</h1>
          {subtitle && <p className="mt-0.5 text-sm text-hint">{subtitle}</p>}
        </header>
      )}
      {children}
    </div>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-2xl bg-section p-4 shadow-[0_1px_2px_rgba(0,0,0,0.06)] ${className}`}>{children}</section>;
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  loading?: boolean;
  full?: boolean;
};

export function Button({ variant = "primary", loading, full, className = "", children, disabled, onClick, ...rest }: ButtonProps) {
  const styles = {
    primary: "bg-primary text-on-primary",
    secondary: "bg-bg2 text-fg",
    ghost: "bg-transparent text-link",
    danger: "bg-transparent text-danger",
  }[variant];
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      onClick={(e) => {
        haptic.tap();
        onClick?.(e);
      }}
      className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-[15px] font-semibold transition active:scale-[0.98] disabled:opacity-50 ${
        full ? "w-full" : ""
      } ${styles} ${className}`}
    >
      {loading && <Spinner small />}
      {children}
    </button>
  );
}

export function Spinner({ small }: { small?: boolean }) {
  return (
    <span
      aria-label="Loading"
      className={`inline-block animate-spin rounded-full border-2 border-current border-t-transparent ${small ? "h-4 w-4" : "h-7 w-7 text-hint"}`}
    />
  );
}

export function CenterSpinner() {
  return (
    <div className="flex justify-center py-16">
      <Spinner />
    </div>
  );
}

export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Card className="text-center">
      <p className="text-sm text-danger">{message}</p>
      {onRetry && (
        <Button variant="ghost" className="mt-2" onClick={onRetry}>
          Try again
        </Button>
      )}
    </Card>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="px-1 text-[13px] font-medium uppercase tracking-wide text-subtitle">{label}</span>
      {children}
      {hint && <span className="px-1 text-xs text-hint">{hint}</span>}
    </label>
  );
}

export const inputClass =
  "w-full rounded-xl bg-bg2 px-3.5 py-3 text-[15px] outline-none ring-primary/60 placeholder:text-hint focus:ring-2 disabled:opacity-60";

export function Row({ label, value, strong }: { label: string; value: ReactNode; strong?: boolean }) {
  return (
    <div className={`flex items-center justify-between py-1.5 text-[15px] ${strong ? "font-semibold" : ""}`}>
      <span className={strong ? "" : "text-hint"}>{label}</span>
      <span>{value}</span>
    </div>
  );
}

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "good" | "warn" | "bad" | "info" }) {
  const t = {
    neutral: "bg-bg2 text-hint",
    good: "bg-emerald-500/15 text-emerald-600",
    warn: "bg-amber-500/15 text-amber-600",
    bad: "bg-red-500/15 text-red-600",
    info: "bg-sky-500/15 text-sky-600",
  }[tone];
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${t}`}>{children}</span>;
}
