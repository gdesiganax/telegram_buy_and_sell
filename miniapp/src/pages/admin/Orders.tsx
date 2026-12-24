import { useState } from "react";
import { PromptSheet } from "../../components/Sheet";
import { Badge, Button, Card, CenterSpinner, ErrorNote } from "../../components/ui";
import { apiSend } from "../../lib/api";
import { formatNaira } from "../../lib/money";
import { WebApp } from "../../lib/telegram";
import { act, confirm, Empty, fmtDate, isStatus, SearchBox, Segmented, useLoad, Who, type UserBrief } from "./shared";

type View = "paid" | "pending" | "refunded" | "all";

interface AdminOrder {
  reference: string;
  shortCode: string;
  title: string;
  mediaType: "PHOTO" | "VIDEO" | null;
  buyer: UserBrief;
  seller: UserBrief;
  amountKobo: number;
  feeKobo: number;
  totalKobo: number;
  status: string;
  paymentChannel: string | null;
  payoutStatus: string;
  withdrawalId: number | null;
  refundStatus: string | null;
  refundAmountKobo: number | null;
  refundReason: string | null;
  hasOpenDispute: boolean;
  createdAt: string;
  paidAt: string | null;
}

/** Seller-side state of a paid order's earnings, in plain words. */
function earningsLabel(o: AdminOrder): { text: string; tone: "warn" | "info" | "good" | "neutral" } {
  if (o.status === "REFUNDED") return { text: "No earnings (refunded)", tone: "neutral" };
  if (o.hasOpenDispute) return { text: "On hold (dispute)", tone: "warn" };
  if (o.payoutStatus === "TRANSFERRED") return { text: "Withdrawn by seller", tone: "good" };
  if (o.payoutStatus === "PROCESSING") return { text: `In withdrawal #${o.withdrawalId ?? "?"}`, tone: "info" };
  return { text: "In seller's balance", tone: "neutral" };
}

/** Refund, asking for confirmation if the seller already withdrew the money. */
async function refundWithConfirm(reference: string, reason: string) {
  try {
    await apiSend("POST", `/admin/orders/${reference}/refund`, { reason });
  } catch (e) {
    if (!isStatus(e, 428)) throw e;
    if (!(await confirm((e as Error).message))) throw new Error("Refund cancelled.");
    await apiSend("POST", `/admin/orders/${reference}/refund`, { reason, force: true });
  }
}

export default function Orders() {
  const [view, setView] = useState<View>("paid");
  const [q, setQ] = useState("");
  const { data, error, loading, reload } = useLoad<{ orders: AdminOrder[] }>(`/admin/orders?view=${view}&q=${encodeURIComponent(q)}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [refundFor, setRefundFor] = useState<AdminOrder | null>(null);

  const verify = async (o: AdminOrder) => {
    setBusy(o.reference);
    await act(async () => {
      const r = await apiSend<{ result: string }>("POST", `/admin/orders/${o.reference}/verify`);
      WebApp.showAlert(r.result === "paid" ? "Payment confirmed. The file is being delivered." : `Paystack status: ${r.result}.`);
    });
    setBusy(null);
    void reload();
  };

  return (
    <div className="flex flex-col gap-3">
      <Segmented<View>
        value={view}
        onChange={setView}
        options={[
          { value: "paid", label: "Paid" },
          { value: "pending", label: "Unpaid" },
          { value: "refunded", label: "Refunded" },
          { value: "all", label: "All" },
        ]}
      />
      <SearchBox value={q} onChange={setQ} placeholder="Search reference, item code or Telegram id" />
      {error && <ErrorNote message={error} onRetry={reload} />}
      {loading && !data && <CenterSpinner />}
      {data && data.orders.length === 0 && <Empty>No orders here.</Empty>}

      {data?.orders.map((o) => {
        const paid = o.status === "DELIVERED" || o.status === "PAID";
        const earn = earningsLabel(o);
        return (
          <Card key={o.reference}>
            <div className="flex items-start justify-between gap-2">
              <p className="font-semibold">
                {o.mediaType === "VIDEO" ? "🎬" : "📷"} {o.title}
              </p>
              <p className="shrink-0 font-semibold">{formatNaira(o.totalKobo)}</p>
            </div>
            <p className="font-mono text-xs text-hint">
              {o.reference} · {fmtDate(o.paidAt ?? o.createdAt)}
              {o.paymentChannel ? ` · ${o.paymentChannel}` : ""}
            </p>
            <div className="mt-2 flex flex-col gap-0.5">
              <Who label="Buyer" user={o.buyer} />
              <Who label="Seller" user={o.seller} />
              <p className="text-sm">
                <span className="text-hint">Seller earns </span>
                {formatNaira(o.amountKobo)}
                <span className="text-hint"> · fee {formatNaira(o.feeKobo)}</span>
              </p>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Badge tone={o.status === "REFUNDED" ? "bad" : o.status === "PENDING" ? "neutral" : "good"}>{o.status}</Badge>
              {paid && <Badge tone={earn.tone}>{earn.text}</Badge>}
              {o.refundStatus && <Badge tone="bad">Refund {o.refundStatus.toLowerCase()} {o.refundAmountKobo ? formatNaira(o.refundAmountKobo) : ""}</Badge>}
            </div>
            {o.refundReason && <p className="mt-1 text-xs text-hint">Refund reason: {o.refundReason}</p>}
            <div className="mt-3 flex flex-wrap gap-2">
              {paid && (
                <Button variant="danger" className="!px-3 !py-1.5 text-sm" onClick={() => setRefundFor(o)}>
                  Refund buyer
                </Button>
              )}
              {(o.status === "PENDING" || o.status === "FAILED") && (
                <Button variant="secondary" className="!px-3 !py-1.5 text-sm" loading={busy === o.reference} onClick={() => verify(o)}>
                  Check with Paystack
                </Button>
              )}
            </div>
          </Card>
        );
      })}

      <PromptSheet
        open={refundFor !== null}
        title="Refund the buyer"
        danger
        description={
          refundFor
            ? `${formatNaira(refundFor.totalKobo)} goes back to ${refundFor.buyer.name} through Paystack. The buyer loses access, and ${formatNaira(refundFor.amountKobo)} is taken out of the seller's balance (or out of their pending withdrawal).`
            : undefined
        }
        placeholder="Reason (visible in the audit log)"
        confirmLabel="Refund"
        minLength={3}
        onClose={() => setRefundFor(null)}
        onConfirm={async (reason) => {
          await refundWithConfirm(refundFor!.reference, reason);
          WebApp.showAlert("Refund issued.");
          void reload();
        }}
      />
    </div>
  );
}
