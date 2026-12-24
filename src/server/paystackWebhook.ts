import express, { Router } from "express";
import { log } from "../lib/logger";
import { confirmPaymentByReference } from "../services/orders";
import { applyRefundEvent, markPayoutFailed, markPayoutTransferred, recordChargeback } from "../services/payouts";
import { verifyPaystackSignature } from "../services/paystack";

interface PaystackEvent {
  event: string;
  data: {
    reference?: string;
    reason?: string;
    category?: string;
    status?: string;
    transaction_reference?: string;
    transaction?: { reference?: string };
  };
}

/**
 * POST /api/webhooks/paystack
 * Mounted with express.raw() so the HMAC-SHA512 signature is computed over the exact bytes Paystack sent.
 * Charges are re-verified with Paystack's API before anything is released. If processing throws we answer
 * 500 and Paystack retries.
 */
export function paystackWebhookRouter(): Router {
  const r = Router();
  r.post("/", express.raw({ type: "*/*", limit: "1mb" }), async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
    if (!verifyPaystackSignature(raw, req.header("x-paystack-signature"))) {
      log.warn("paystack webhook: bad signature", { ip: req.ip });
      res.sendStatus(401);
      return;
    }

    let evt: PaystackEvent;
    try {
      evt = JSON.parse(raw.toString("utf8")) as PaystackEvent;
    } catch {
      res.sendStatus(400);
      return;
    }

    const txRef = evt.data?.transaction_reference ?? evt.data?.transaction?.reference;
    try {
      switch (evt.event) {
        case "charge.success":
          if (evt.data.reference) await confirmPaymentByReference(evt.data.reference);
          break;
        case "transfer.success":
          if (evt.data.reference) await markPayoutTransferred(evt.data.reference);
          break;
        case "transfer.failed":
        case "transfer.reversed":
          if (evt.data.reference) await markPayoutFailed(evt.data.reference, evt.data.reason || evt.event.replace("transfer.", ""));
          break;
        case "refund.processed":
          if (txRef) await applyRefundEvent(txRef, "processed");
          break;
        case "refund.failed":
          if (txRef) await applyRefundEvent(txRef, "failed");
          break;
        case "charge.dispute.create":
          if (txRef) await recordChargeback(txRef, evt.data.reason || evt.data.category || "chargeback");
          break;
        default:
          log.debug("paystack webhook ignored", { event: evt.event });
      }
    } catch (err) {
      log.error("paystack webhook processing failed", { event: evt.event, err: String(err) });
      res.sendStatus(500);
      return;
    }
    res.sendStatus(200);
  });
  return r;
}
