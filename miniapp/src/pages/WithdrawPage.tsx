import { useCallback, useEffect, useState } from "react";
import type { Navigate } from "../App";
import { Badge, Button, Card, CenterSpinner, ErrorNote, Page, Row } from "../components/ui";
import { apiGet, apiSend, type Wallet, type Withdrawal } from "../lib/api";
import { formatNaira } from "../lib/money";
import { haptic, WebApp } from "../lib/telegram";

const statusView: Record<Withdrawal["status"], { label: string; tone: "warn" | "info" | "good" | "bad" | "neutral" }> = {
  REQUESTED: { label: "Waiting for approval", tone: "warn" },
  PROCESSING: { label: "Being paid", tone: "info" },
  PAID: { label: "Paid", tone: "good" },
  FAILED: { label: "Failed, back in balance", tone: "bad" },
  REJECTED: { label: "Cancelled, back in balance", tone: "neutral" },
};

export default function WithdrawPage({ navigate }: { navigate: Navigate }) {
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setWallet(await apiGet<Wallet>("/wallet"));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <Page title="Balance"><ErrorNote message={error} onRetry={load} /></Page>;
  if (!wallet) return <CenterSpinner />;

  const open = wallet.withdrawals.find((w) => w.status === "REQUESTED" || w.status === "PROCESSING");
  const enough = wallet.availableKobo >= wallet.minWithdrawalKobo;

  const withdraw = async () => {
    // The bank account is only asked for now, when the seller actually wants their money.
    if (!wallet.bank) {
      navigate({ name: "bank", returnTo: "withdraw" });
      return;
    }
    const ok = await new Promise<boolean>((resolve) =>
      WebApp.showConfirm(`Withdraw ${formatNaira(wallet.availableKobo)} to ${wallet.bank!.accountName} · ${wallet.bank!.bankName ?? ""} · ${wallet.bank!.accountNumber}?`, resolve),
    );
    if (!ok) return;
    setBusy(true);
    try {
      await apiSend("POST", "/withdrawals");
      haptic.success();
      WebApp.showAlert("Withdrawal requested. You'll get a message here when it's paid.");
      await load();
    } catch (e) {
      haptic.error();
      WebApp.showAlert((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (w: Withdrawal) => {
    const ok = await new Promise<boolean>((resolve) => WebApp.showConfirm("Cancel this withdrawal? The money goes back to your balance.", resolve));
    if (!ok) return;
    try {
      await apiSend("POST", `/withdrawals/${w.id}/cancel`);
      haptic.success();
      await load();
    } catch (e) {
      WebApp.showAlert((e as Error).message);
    }
  };

  return (
    <Page title="Balance & withdraw" subtitle="Earnings from your sales collect here.">
      <Card className="text-center">
        <p className="text-sm text-hint">Available to withdraw</p>
        <p className="mt-1 text-4xl font-bold">{formatNaira(wallet.availableKobo)}</p>
        <p className="mt-1 text-xs text-hint">from {wallet.availableSales} sale(s)</p>
        <Button full className="mt-4 py-4 text-base" disabled={!enough || Boolean(open)} loading={busy} onClick={withdraw}>
          {wallet.bank ? "💸 Withdraw" : "💸 Withdraw (add bank account)"}
        </Button>
        {!enough && !open && (
          <p className="mt-2 text-xs text-hint">You can withdraw once your balance reaches {formatNaira(wallet.minWithdrawalKobo)}.</p>
        )}
        {open && <p className="mt-2 text-xs text-hint">You have a withdrawal in progress.</p>}
      </Card>

      <Card>
        <Row label="Being withdrawn" value={formatNaira(wallet.pendingWithdrawalKobo)} />
        {wallet.onHoldKobo > 0 && <Row label="On hold (buyer dispute)" value={formatNaira(wallet.onHoldKobo)} />}
        <Row label="Withdrawn so far" value={formatNaira(wallet.withdrawnKobo)} />
      </Card>

      <Card>
        <div className="flex items-center gap-3">
          <span className="text-2xl">🏦</span>
          <div className="min-w-0 flex-1">
            {wallet.bank ? (
              <>
                <p className="truncate font-semibold">{wallet.bank.accountName}</p>
                <p className="truncate text-sm text-hint">
                  {wallet.bank.bankName ?? "Bank"} · {wallet.bank.accountNumber}
                </p>
              </>
            ) : (
              <>
                <p className="font-semibold">No bank account yet</p>
                <p className="text-sm text-hint">You'll add it when you make your first withdrawal.</p>
              </>
            )}
          </div>
          <Button variant="ghost" className="!px-2" onClick={() => navigate({ name: "bank", returnTo: "withdraw" })}>
            {wallet.bank ? "Change" : "Add"}
          </Button>
        </div>
      </Card>

      {wallet.withdrawals.length > 0 && (
        <Card>
          <p className="mb-2 font-semibold">Withdrawals</p>
          <div className="flex flex-col divide-y divide-bg2">
            {wallet.withdrawals.map((w) => (
              <div key={w.id} className="py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">{formatNaira(w.amountKobo)}</span>
                  <Badge tone={statusView[w.status].tone}>{statusView[w.status].label}</Badge>
                </div>
                <p className="text-xs text-hint">
                  #{w.id} · {new Date(w.createdAt).toLocaleDateString()} · {w.accountNumber}
                </p>
                {w.failureReason && w.status !== "PAID" && <p className="text-xs text-hint">{w.failureReason}</p>}
                {w.status === "REQUESTED" && (
                  <button className="mt-1 text-xs text-danger underline" onClick={() => cancel(w)}>
                    Cancel withdrawal
                  </button>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}
    </Page>
  );
}
