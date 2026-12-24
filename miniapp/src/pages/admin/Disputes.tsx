import { useState } from "react";
import { PromptSheet } from "../../components/Sheet";
import { Badge, Button, Card, CenterSpinner, ErrorNote } from "../../components/ui";
import { apiSend } from "../../lib/api";
import { formatNaira } from "../../lib/money";
import { WebApp } from "../../lib/telegram";
import { confirm, Empty, fmtDate, isStatus, Segmented, useLoad, Who, type UserBrief } from "./shared";

interface DisputeRow {
  id: number;
  status: "OPEN" | "REFUNDED" | "REJECTED";
  source: string;
  reason: string;
  resolutionNote: string | null;
  resolvedBy: string | null;
  createdAt: string;
  resolvedAt: string | null;
  order: {
    reference: string;
    shortCode: string;
    title: string;
    totalKobo: number;
    amountKobo: number;
    status: string;
    payoutStatus: string;
    buyer: UserBrief;
    seller: UserBrief;
    paidAt: string | null;
  } | null;
}

export default function Disputes() {
  const [status, setStatus] = useState<"OPEN" | "ALL">("OPEN");
  const { data, error, loading, reload } = useLoad<{ disputes: DisputeRow[] }>(`/admin/disputes?status=${status}`);
  const [sheet, setSheet] = useState<{ d: DisputeRow; action: "refund" | "reject" } | null>(null);

  const resolve = async (d: DisputeRow, action: "refund" | "reject", note: string) => {
    try {
      await apiSend("POST", `/admin/disputes/${d.id}/resolve`, { action, note });
    } catch (e) {
      if (!isStatus(e, 428)) throw e;
      if (!(await confirm((e as Error).message))) throw new Error("Cancelled.");
      await apiSend("POST", `/admin/disputes/${d.id}/resolve`, { action, note, force: true });
    }
    WebApp.showAlert(action === "refund" ? "Buyer refunded and dispute closed." : "Dispute rejected. The payout can now be approved.");
    void reload();
  };

  return (
    <div className="flex flex-col gap-3">
      <Segmented
        value={status}
        onChange={setStatus}
        options={[
          { value: "OPEN", label: "Open" },
          { value: "ALL", label: "All" },
        ]}
      />
      {error && <ErrorNote message={error} onRetry={reload} />}
      {loading && !data && <CenterSpinner />}
      {data && data.disputes.length === 0 && <Empty>No disputes. 👍</Empty>}
      {data?.disputes.map((d) => (
        <Card key={d.id}>
          <div className="flex items-start justify-between gap-2">
            <p className="font-semibold">{d.order?.title ?? d.order?.reference ?? "Order"}</p>
            <Badge tone={d.status === "OPEN" ? "warn" : d.status === "REFUNDED" ? "bad" : "neutral"}>{d.status}</Badge>
          </div>
          <p className="text-xs text-hint">
            #{d.id} · {d.source === "PAYSTACK" ? "Paystack chargeback" : "Opened by buyer"} · {fmtDate(d.createdAt)}
          </p>
          <p className="mt-2 rounded-lg bg-bg2 px-2.5 py-2 text-sm whitespace-pre-line">{d.reason}</p>
          {d.order && (
            <div className="mt-2 flex flex-col gap-0.5">
              <Who label="Buyer" user={d.order.buyer} />
              <Who label="Seller" user={d.order.seller} />
              <p className="text-sm">
                <span className="text-hint">Paid </span>
                {formatNaira(d.order.totalKobo)}
                <span className="text-hint"> · payout {d.order.payoutStatus.toLowerCase()}</span>
              </p>
              <p className="font-mono text-xs text-hint">{d.order.reference}</p>
            </div>
          )}
          {d.status !== "OPEN" && (
            <p className="mt-2 text-xs text-hint">
              Resolved by {d.resolvedBy ?? "admin"} {fmtDate(d.resolvedAt)}
              {d.resolutionNote ? `: ${d.resolutionNote}` : ""}
            </p>
          )}
          {d.status === "OPEN" && (
            <div className="mt-3 flex gap-2">
              <Button variant="danger" className="flex-1 !py-2 text-sm" onClick={() => setSheet({ d, action: "refund" })}>
                Refund buyer
              </Button>
              <Button variant="secondary" className="flex-1 !py-2 text-sm" onClick={() => setSheet({ d, action: "reject" })}>
                Reject
              </Button>
            </div>
          )}
        </Card>
      ))}

      <PromptSheet
        open={sheet !== null}
        title={sheet?.action === "refund" ? "Refund the buyer" : "Reject the dispute"}
        danger={sheet?.action === "refund"}
        description={
          sheet?.action === "refund"
            ? `${sheet.d.order ? formatNaira(sheet.d.order.totalKobo) : "The full amount"} is refunded through Paystack and the seller's payout is cancelled.`
            : "The buyer is told the dispute was closed, and the seller's payout can be approved."
        }
        placeholder={sheet?.action === "refund" ? "Note (sent to the audit log)" : "Note to the buyer (optional)"}
        confirmLabel={sheet?.action === "refund" ? "Refund" : "Reject dispute"}
        minLength={sheet?.action === "refund" ? 3 : 0}
        onClose={() => setSheet(null)}
        onConfirm={(note) => resolve(sheet!.d, sheet!.action, note)}
      />
    </div>
  );
}
