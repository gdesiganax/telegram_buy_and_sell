import "dotenv/config";
import { z } from "zod";

const emptyToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

/** Keys pasted into a dashboard often pick up spaces, quotes or line breaks. */
const cleanKey = (v: unknown) => (typeof v === "string" ? v.trim().replace(/^["']|["']$/g, "").trim() : v);

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(["development", "production"]).default("development"),
  DATABASE_URL: z
    .string()
    .min(1, "DATABASE_URL is required")
    .refine((v) => v.startsWith("mysql://"), "DATABASE_URL must be a mysql:// connection string"),
  BOT_TOKEN: z.string().regex(/^\d+:[\w-]{30,}$/, "BOT_TOKEN does not look like a Telegram bot token"),
  WEBHOOK_URL: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .url("WEBHOOK_URL must be a full https URL")
      .transform((v) => v.replace(/\/+$/, ""))
      .optional(),
  ),
  MEDIA_STORAGE_CHANNEL_ID: z
    .string()
    .regex(/^-100\d+$/, "MEDIA_STORAGE_CHANNEL_ID must be a channel id like -1001234567890"),
  MINIAPP_SHORT_NAME: z.preprocess(emptyToUndefined, z.string().regex(/^[\w]{3,64}$/).optional()),
  PAYSTACK_SECRET_KEY: z.preprocess(cleanKey, z.string().regex(/^sk_(test|live)_[A-Za-z0-9]+$/, "PAYSTACK_SECRET_KEY must look like sk_live_… (copy it again from Paystack, with nothing around it)")),
  PAYSTACK_PUBLIC_KEY: z.preprocess(cleanKey, z.string().regex(/^pk_(test|live)_[A-Za-z0-9]+$/, "PAYSTACK_PUBLIC_KEY must look like pk_live_… (copy it again from Paystack, with nothing around it)")),
  // Telegram user id of the owner. Only this account can open the admin section until it assigns other admins.
  SUPER_ADMIN_TG_ID: z.preprocess(emptyToUndefined, z.string().regex(/^\d{3,20}$/, "SUPER_ADMIN_TG_ID must be a numeric Telegram user id").optional()),
  PLATFORM_FEE_PERCENT: z.coerce.number().min(0).max(50).default(5),
  MIN_PLATFORM_FEE_KOBO: z.coerce.number().int().min(0).default(10000),
  // Smallest balance a seller can withdraw (kobo). Default ₦500.
  MIN_WITHDRAWAL_KOBO: z.coerce.number().int().min(100).default(50000),
  // Hours between "want to sell?" reminders in each group. 0 turns them off.
  SELL_REMINDER_HOURS: z.coerce.number().min(0).max(168).default(2),
  // Minutes between automatic reposts of each live post in its group. 0 turns auto-repost off.
  REPOST_INTERVAL_MINUTES: z.coerce.number().int().min(0).max(10080).default(60),
});

// On Render, fall back to the service's public URL if WEBHOOK_URL is not set explicitly.
const parsed = EnvSchema.safeParse({
  ...process.env,
  WEBHOOK_URL: process.env.WEBHOOK_URL?.trim() || process.env.RENDER_EXTERNAL_URL,
});

if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
  // eslint-disable-next-line no-console
  console.error(`Invalid environment configuration:\n${issues}`);
  process.exit(1);
}

const data = parsed.data;

if (process.env.RENDER === "true" && data.NODE_ENV !== "production") {
  console.warn("Running on Render without NODE_ENV=production: using webhook mode anyway. Set NODE_ENV=production in Render's environment.");
}

if ((data.NODE_ENV === "production" || process.env.RENDER === "true") && !data.WEBHOOK_URL) {
  console.error("Invalid environment configuration:\n  - WEBHOOK_URL: required when NODE_ENV=production");
  process.exit(1);
}

if (!data.SUPER_ADMIN_TG_ID) {
  console.warn("SUPER_ADMIN_TG_ID is not set: the admin section is disabled. Send /id to the bot to get your Telegram id.");
}

export const env = {
  ...data,
  // Render always runs the live bot (webhook mode), even if NODE_ENV was left out of its settings.
  isProduction: data.NODE_ENV === "production" || process.env.RENDER === "true",
};

export type Env = typeof env;
