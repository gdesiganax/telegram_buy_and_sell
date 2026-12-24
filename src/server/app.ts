import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { webhookCallback } from "grammy";
import { env } from "../config/env";
import { bot } from "../bot/bot";
import { prisma } from "../lib/prisma";
import { adminRouter } from "./adminApi";
import { adminMediaHandler } from "./adminMedia";
import { apiErrorHandler, miniappRouter } from "./miniappApi";
import { paymentCallbackHandler } from "./paymentCallback";
import { paystackWebhookRouter } from "./paystackWebhook";

export const TELEGRAM_WEBHOOK_PATH = "/api/telegram/webhook";
/** Secret Telegram echoes in X-Telegram-Bot-Api-Secret-Token; derived from the bot token. */
export const TELEGRAM_WEBHOOK_SECRET = createHash("sha256").update("tg-webhook:" + env.BOT_TOKEN).digest("hex").slice(0, 48);

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1); // Render terminates TLS in front of us

  // Basic security headers. The Mini App is framed by Telegram Web, so no X-Frame-Options here.
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });

  app.get("/healthz", async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  // Paystack needs the raw body: mount BEFORE express.json().
  app.use("/api/webhooks/paystack", paystackWebhookRouter());

  app.use(express.json({ limit: "1mb" }));

  if (env.isProduction) {
    app.post(
      TELEGRAM_WEBHOOK_PATH,
      webhookCallback(bot, "express", {
        secretToken: TELEGRAM_WEBHOOK_SECRET,
        // Payment setup can take a few seconds; answer Telegram and keep working instead of failing.
        onTimeout: "return",
        timeoutMilliseconds: 9_000,
      }),
    );
  }

  app.use("/api/miniapp", miniappRouter());
  app.use("/api/admin", adminRouter());
  // Signed, short-lived links used by the admin uploads viewer (see adminMedia.ts).
  app.get("/api/admin-media/:code/:kind", adminMediaHandler);

  // Paystack redirects the buyer here after checkout.
  app.get("/payment/callback", paymentCallbackHandler);
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "not found" });
  });
  app.use("/api", apiErrorHandler);

  // Mini App static build (single service: API + frontend on one URL).
  // Look next to the compiled server (dist/server -> ../../miniapp/dist) and in the working directory,
  // so it works whatever folder the process is started from.
  const distDir =
    [path.resolve(__dirname, "..", "..", "miniapp", "dist"), path.resolve(process.cwd(), "miniapp", "dist")].find((d) =>
      fs.existsSync(path.join(d, "index.html")),
    ) ?? path.resolve(process.cwd(), "miniapp", "dist");
  if (fs.existsSync(path.join(distDir, "index.html"))) {
    app.use(
      express.static(distDir, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        },
      }),
    );
    const indexHtml = path.join(distDir, "index.html");
    app.use((req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") return next();
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(indexHtml);
    });
  } else {
    app.get("/", (_req, res) => {
      res
        .type("text")
        .send("Mini App build not found. Set the Render Build Command to `npm install --include=dev && npm run build` (it builds the server and the Mini App), then redeploy.");
    });
  }

  return app;
}
