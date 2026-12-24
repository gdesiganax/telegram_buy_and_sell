import { Card, CenterSpinner, ErrorNote } from "../../components/ui";
import { formatNaira } from "../../lib/money";
import { fmtDate, useLoad } from "./shared";

interface OverviewData {
  stats: {
    salesCount: number;
    grossKobo: number;
    feesKobo: number;
    sellerEarningsKobo: number;
    awaitingPayoutCount: number;
    awaitingPayoutKobo: number;
    sellerBalancesKobo: number;
    paidOutCount: number;
    paidOutKobo: number;
    refundsCount: number;
    refundsKobo: number;
    openDisputes: number;
    openReports: number;
    newUploads: number;
    users: number;
    banned: number;
    activeListings: number;
    todayOrders: number;
  };
  activity: { id: number; type: string; actor: string | null; entityId: string | null; createdAt: string }[];
}

export default function Overview({ goTo }: { goTo: (tab: "withdrawals" | "disputes" | "uploads") => void }) {
  const { data, error, reload } = useLoad<OverviewData>("/admin/overview");
  if (error) return <ErrorNote message={error} onRetry={reload} />;
  if (!data) return <CenterSpinner />;
  const s = data.stats;

  const tile = (label: string, value: string, sub?: string, onClick?: () => void, alert?: boolean) => (
    <button onClick={onClick} disabled={!onClick} className={`rounded-2xl bg-section p-3 text-left ${alert ? "ring-2 ring-amber-500/60" : ""}`}>
      <p className="text-xs text-hint">{label}</p>
      <p className="mt-0.5 text-lg font-semibold">{value}</p>
      {sub && <p className="text-xs text-hint">{sub}</p>}
    </button>
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3">
        {tile("Withdrawals waiting", formatNaira(s.awaitingPayoutKobo), `${s.awaitingPayoutCount} request(s)`, () => goTo("withdrawals"), s.awaitingPayoutCount > 0)}
        {tile("Open disputes", String(s.openDisputes), "money on hold", () => goTo("disputes"), s.openDisputes > 0)}
        {tile("New uploads", String(s.newUploads), "not checked yet", () => goTo("uploads"), s.newUploads > 0)}
        {tile("Reported items", String(s.openReports), "open reports", () => goTo("uploads"), s.openReports > 0)}
        {tile("Sales today", String(s.todayOrders))}
        {tile("Collected (gross)", formatNaira(s.grossKobo), `${s.salesCount} sale(s)`)}
        {tile("Platform fees", formatNaira(s.feesKobo))}
        {tile("Paid to sellers", formatNaira(s.paidOutKobo), `${s.paidOutCount} withdrawal(s)`)}
        {tile("Seller balances", formatNaira(s.sellerBalancesKobo), "earned, not yet withdrawn")}
        {tile("Refunded", formatNaira(s.refundsKobo), `${s.refundsCount} order(s)`)}
        {tile("Users", String(s.users), `${s.banned} banned`)}
        {tile("Active listings", String(s.activeListings))}
      </div>

      <Card>
        <p className="mb-2 font-semibold">Recent activity</p>
        <div className="flex flex-col divide-y divide-bg2">
          {data.activity.map((a) => (
            <div key={a.id} className="py-2 text-sm">
              <div className="flex justify-between gap-2">
                <span className="font-mono text-xs font-semibold">{a.type}</span>
                <span className="shrink-0 text-xs text-hint">{fmtDate(a.createdAt)}</span>
              </div>
              <p className="truncate text-xs text-hint">
                {a.actor ?? "system"}
                {a.entityId ? ` · ${a.entityId}` : ""}
              </p>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
