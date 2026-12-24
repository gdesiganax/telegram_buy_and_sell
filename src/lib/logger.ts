/* Minimal structured logger (JSON lines in production, readable in development). */
type Level = "debug" | "info" | "warn" | "error";

const isProd = process.env.NODE_ENV === "production";

function serialize(meta: unknown): unknown {
  if (meta instanceof Error) return { name: meta.name, message: meta.message, stack: meta.stack };
  return meta;
}

function write(level: Level, msg: string, meta?: unknown) {
  if (level === "debug" && isProd) return;
  const line = isProd
    ? JSON.stringify({ t: new Date().toISOString(), level, msg, ...(meta !== undefined ? { meta: serialize(meta) } : {}) })
    : `[${level}] ${msg}${meta !== undefined ? " " + JSON.stringify(serialize(meta)) : ""}`;
  (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(line);
}

export const log = {
  debug: (m: string, meta?: unknown) => write("debug", m, meta),
  info: (m: string, meta?: unknown) => write("info", m, meta),
  warn: (m: string, meta?: unknown) => write("warn", m, meta),
  error: (m: string, meta?: unknown) => write("error", m, meta),
};
