import WebApp from "@twa-dev/sdk";

export { WebApp };

export const isInsideTelegram = () => Boolean(WebApp.initData);

/** Map Telegram theme params to CSS variables used by Tailwind (see index.css). */
export function applyTheme() {
  const p = WebApp.themeParams;
  const root = document.documentElement;
  const set = (name: string, value: string | undefined) => {
    if (value) root.style.setProperty(name, value);
  };
  set("--app-bg", p.bg_color);
  set("--app-secondary-bg", p.secondary_bg_color);
  set("--app-section-bg", p.section_bg_color ?? p.bg_color);
  set("--app-text", p.text_color);
  set("--app-hint", p.hint_color);
  set("--app-link", p.link_color);
  set("--app-button", p.button_color);
  set("--app-button-text", p.button_text_color);
  set("--app-accent", p.accent_text_color ?? p.link_color);
  set("--app-destructive", p.destructive_text_color);
  set("--app-subtitle", p.subtitle_text_color ?? p.hint_color);
  root.dataset.scheme = WebApp.colorScheme;
  try {
    if (p.secondary_bg_color) WebApp.setBackgroundColor(p.secondary_bg_color as `#${string}`);
    if (p.secondary_bg_color) WebApp.setHeaderColor(p.secondary_bg_color as `#${string}`);
  } catch {
    /* older clients */
  }
}

export function initTelegram() {
  applyTheme();
  WebApp.onEvent("themeChanged", applyTheme);
  WebApp.ready();
  WebApp.expand();
  try {
    WebApp.disableVerticalSwipes?.();
  } catch {
    /* not supported on older clients */
  }
}

export const haptic = {
  success: () => safe(() => WebApp.HapticFeedback.notificationOccurred("success")),
  error: () => safe(() => WebApp.HapticFeedback.notificationOccurred("error")),
  warning: () => safe(() => WebApp.HapticFeedback.notificationOccurred("warning")),
  tap: () => safe(() => WebApp.HapticFeedback.impactOccurred("light")),
  select: () => safe(() => WebApp.HapticFeedback.selectionChanged()),
};

function safe(fn: () => void) {
  try {
    fn();
  } catch {
    /* haptics unavailable (e.g. desktop or browser) */
  }
}

export type InitialRoute =
  | { name: "home" }
  | { name: "bank"; returnTo?: "withdraw" }
  | { name: "withdraw" }
  | { name: "admin" }
  | { name: "sell"; groupChatId?: string }
  | { name: "checkout"; shortCode: string; report?: boolean };

/** Decide the first screen from `startapp` (t.me links) or `?screen=` (web_app buttons). */
export function initialRoute(): InitialRoute {
  const start = WebApp.initDataUnsafe?.start_param ?? "";
  if (start.startsWith("sell_")) return { name: "sell", groupChatId: start.slice(5) };
  if (start.startsWith("unlock_")) return { name: "checkout", shortCode: start.slice(7) };
  if (start.startsWith("report_")) return { name: "checkout", shortCode: start.slice(7), report: true };

  const q = new URLSearchParams(window.location.search);
  const screen = q.get("screen");
  if (screen === "bank") return { name: "bank" };
  if (screen === "admin") return { name: "admin" };
  if (screen === "withdraw") return { name: "withdraw" };
  if (screen === "sell") return { name: "sell", groupChatId: q.get("group") ?? undefined };
  if (screen === "checkout" && q.get("code")) return { name: "checkout", shortCode: q.get("code")! };
  return { name: "home" };
}
