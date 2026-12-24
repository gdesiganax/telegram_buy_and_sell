import { useState } from "react";
import { PromptSheet } from "../../components/Sheet";
import { Badge, Button, Card, CenterSpinner, ErrorNote } from "../../components/ui";
import { apiGet, apiSend } from "../../lib/api";
import { formatNaira } from "../../lib/money";
import { WebApp } from "../../lib/telegram";
import { act, confirm, Empty, fmtDate, Segmented, useLoad, Who, type UserBrief } from "./shared";

type Status = "REQUESTED" | "PROCESSING" | "PAID" | "FAILED" | "REJECTED" | "ALL";

interface AdminWithdrawal {
  id: number;
  amountKobo: number;
  orderCount: number;
  status: Exclude<Status, "ALL">;
  bankName: string | null;
  accountNumber: string;
  accountName: string;
  method: "PAYSTACK" | "MANUAL" | null;
  note: string | null;
  failureReason: string | null;
  createdAt: string;
  approvedAt: string | null;
  approvedBy: string | null;
  payoutReference: string | null;
  seller: UserBrief;
}

interface IncludedOrder {
  reference: string;
  title: string;
  amountKobo: number;
  buyer: UserBrief;
  paidAt: string | null;
}

const tone = (s: string) => (s === "PAID" ? "good" : s === "REQUESTED" ? "warn" : s === "PROCESSING" ? "info" : s === "FAILED" ? "bad" : "neutral");

export default function Withdrawals() {
  const [status, setStatus] = useState<Status>("REQUESTED");
  const { data, error, loading, reload } = useLoad<{ withdrawals: AdminWithdrawal[] }>(`/admin/withdrawals?status=${status}`);
  const [busy, setBusy] = useState<number | null>(null);
  const [sheet, setSheet] = useState<{ kind: "manual" | "reject"; w: AdminWithdrawal } | null>(null);
  const [expanded, setExpanded] = useState<Record<number, IncludedOrder[] | "loading">>({});

  const payPaystack = async (w: AdminWithdrawal) => {
    if (!(await confirm(`Send ${formatNaira(w.amountKobo)} to ${w.accountName} (${w.bankName ?? ""} ${w.accountNumber}) from your Paystack balance?`))) return;
    setBusy(w.id);
    await act(async () => {
      const r = await apiSend<{ status: string; warning?: string }>("POST", `/admin/withdrawals/${w.id}/pay`, { method: "PAYSTACK" });
      WebApp.showAlert(r.warning ?? (r.status === "PAID" ? "Paid." : "Transfer sent. It will show as paid once Paystack confirms."));
    });
    setBusy(null);
    void reload();
  };

  const toggleOrders = async (w: AdminWithdrawal) => {
    if (expanded[w.id]) {
      setExpanded(({ [w.id]: _, ...rest }) => rest);
      return;
    }
    setExpanded((e) => ({ ...e, [w.id]: "loading" }));
    try {
      const r = await apiGet<{ orders: IncludedOrder[] }>(`/admin/withdrawals/${w.id}/orders`);
      setExpanded((e) => ({ ...e, [w.id]: r.orders }));
    } catch (e) {
      WebApp.showAlert((e as Error).message);
      setExpanded(({ [w.id]: _, ...rest }) => rest);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <Segmented<Status>
        value={status}
        onChange={setStatus}
        options={[
          { value: "REQUESTED", label: "Waiting" },
          { value: "PROCESSING", label: "Processing" },
          { value: "PAID", label: "Paid" },
          { value: "FAILED", label: "Failed" },
          { value: "REJECTED", label: "Rejected" },
          { value: "ALL", label: "All" },
        ]}
      />
      {error && <ErrorNote message={error} onRetry={reload} />}
      {loading && !data && <CenterSpinner />}
      {data && data.withdrawals.length === 0 && <Empty>{status === "REQUESTED" ? "No withdrawal requests waiting. 🎉" : "Nothing here."}</Empty>}

      {data?.withdrawals.map((w) => {
        const orders = expanded[w.id];
        return (
          <Card key={w.id}>
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xl font-bold">{formatNaira(w.amountKobo)}</p>
                <p className="text-xs text-hint">
                  #{w.id} · {w.orderCount} sale(s) · requested {fmtDate(w.createdAt)}
                </p>
              </div>
              <Badge tone={tone(w.status)}>{w.status}</Badge>
            </div>
            <div className="mt-2">
              <Who label="Seller" user={w.seller} />
            </div>
            <div className="mt-2 rounded-lg bg-bg2 px-2.5 py-2 text-sm">
              <p className="font-semibold">{w.accountName}</p>
              <p className="text-hint">
                {w.bankName ?? "Bank"} · <span className="font-mono">{w.accountNumber}</span>
              </p>
            </div>
            {w.approvedAt && (
              <p className="mt-1 text-xs text-hint">
                {w.method === "MANUAL" ? "Marked paid manually" : "Paystack transfer"} by {w.approvedBy ?? "admin"} · {fmtDate(w.approvedAt)}
                {w.note ? ` · ${w.note}` : ""}
              </p>
            )}
            {w.failureReason && <p className="mt-1 text-xs text-danger">{w.failureReason}</p>}

            <button className="mt-2 text-sm text-link" onClick={() => toggleOrders(w)}>
              {orders ? "Hide sales" : "Show sales in this withdrawal"}
            </button>
            {orders === "loading" && <p className="text-xs text-hint">Loading…</p>}
            {Array.isArray(orders) && (
              <div className="mt-1 flex flex-col divide-y divide-bg2 text-sm">
                {orders.length === 0 && <p className="py-1 text-xs text-hint">No sales are linked any more.</p>}
                {orders.map((o) => (
                  <div key={o.reference} className="flex justify-between gap-2 py-1.5">
                    <span className="min-w-0 truncate">
                      {o.title} <span className="text-xs text-hint">· {o.buyer.name}</span>
                    </span>
                    <span className="shrink-0">{formatNaira(o.amountKobo)}</span>
                  </div>
                ))}
              </div>
            )}

            {w.status === "REQUESTED" && (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button className="!px-3 !py-1.5 text-sm" loading={busy === w.id} onClick={() => payPaystack(w)}>
                  Pay via Paystack
                </Button>
                <Button variant="secondary" className="!px-3 !py-1.5 text-sm" onClick={() => setSheet({ kind: "manual", w })}>
                  Mark paid manually
                </Button>
                <Button variant="danger" className="!px-3 !py-1.5 text-sm" onClick={() => setSheet({ kind: "reject", w })}>
                  Reject
                </Button>
              </div>
            )}
          </Card>
        );
      })}

      <PromptSheet
        open={sheet?.kind === "manual"}
        title={`Mark ${sheet ? formatNaira(sheet.w.amountKobo) : ""} as paid`}
        description="Use this after you've paid the seller yourself, e.g. from your bank app. Nothing is sent through Paystack. The seller is notified."
        placeholder="Optional note, e.g. your bank transfer reference"
        confirmLabel="Mark as paid"
        onClose={() => setSheet(null)}
        onConfirm={async (note) => {
          await apiSend("POST", `/admin/withdrawals/${sheet!.w.id}/pay`, { method: "MANUAL", note: note || undefined });
          void reload();
        }}
      />
      <PromptSheet
        open={sheet?.kind === "reject"}
        title="Reject this withdrawal"
        danger
        description="The money goes back to the seller's balance and they are told why. They can request again later."
        placeholder="Reason, e.g. Bank details don't match the seller's name"
        confirmLabel="Reject"
        minLength={3}
        onClose={() => setSheet(null)}
        onConfirm={async (reason) => {
          await apiSend("POST", `/admin/withdrawals/${sheet!.w.id}/reject`, { reason });
          void reload();
        }}
      />
    </div>
  );
}
