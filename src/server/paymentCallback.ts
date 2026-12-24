import type { Request, Response } from "express";
import { bot } from "../bot/bot";
import { log } from "../lib/logger";
import { escapeHtml } from "../lib/text";
import { confirmPaymentByReference, type ConfirmResult } from "../services/orders";

/**
 * GET /payment/callback?reference=...
 * Paystack sends the buyer here after checkout (outside Telegram). We confirm the payment with Paystack
 * right away (so delivery doesn't wait for the webhook) and show a page that leads back to Telegram.
 */
export async function paymentCallbackHandler(req: Request, res: Response) {
  const reference = typeof req.query.reference === "string" ? req.query.reference : typeof req.query.trxref === "string" ? req.query.trxref : "";
  let result: ConfirmResult = "unknown";
  if (/^[\w-]{6,64}$/.test(reference)) {
    try {
      result = await confirmPaymentByReference(reference);
    } catch (err) {
      log.warn("payment callback verification failed", { reference, err: String(err) });
    }
  }

  const botLink = `https://t.me/${bot.botInfo.username ?? ""}`;
  const view = {
    paid: { icon: "✅", title: "Payment successful", body: "Your file is being sent to your Telegram chat with the bot." },
    pending: { icon: "⏳", title: "Payment processing", body: "We're waiting for confirmation from your bank. Your file will arrive in Telegram automatically once it's confirmed." },
    failed: { icon: "❌", title: "Payment failed", body: "No money was taken for this attempt. Go back to Telegram and try again." },
    unknown: { icon: "ℹ️", title: "Return to Telegram", body: "If you completed the payment, your file will arrive in your chat with the bot shortly." },
  }[result];

  res.setHeader("Cache-Control", "no-store");
  res.type("html").send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(view.title)}</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f1f1f4;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#111}
  .card{background:#fff;border-radius:20px;padding:32px 24px;max-width:360px;margin:16px;text-align:center;box-shadow:0 2px 12px rgba(0,0,0,.06)}
  .icon{font-size:48px} h1{font-size:20px;margin:12px 0 8px} p{color:#555;line-height:1.45;margin:0 0 24px}
  a{display:block;background:#2481cc;color:#fff;text-decoration:none;padding:14px;border-radius:12px;font-weight:600}
  small{display:block;margin-top:16px;color:#999}
  @media (prefers-color-scheme:dark){body{background:#0e1621;color:#f5f5f5}.card{background:#17212b}p{color:#aab}}
</style></head>
<body><div class="card"><div class="icon">${view.icon}</div><h1>${escapeHtml(view.title)}</h1><p>${escapeHtml(view.body)}</p>
<a href="${escapeHtml(botLink)}">Open Telegram</a>${reference ? `<small>Reference: ${escapeHtml(reference)}</small>` : ""}</div></body></html>`);
}
