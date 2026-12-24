import { useCallback, useEffect, useState } from "react";
import type { Navigate } from "../App";
import { PromptSheet } from "../components/Sheet";
import { Badge, Button, Card, CenterSpinner, ErrorNote, Page } from "../components/ui";
import { apiGet, apiSend, type Listing, type Me, type Purchase, type Wallet } from "../lib/api";
import { formatNaira, mediaIcon, mediaSummary } from "../lib/money";
import { haptic, WebApp } from "../lib/telegram";

type Tab = "listings" | "purchases";

export default function HomePage({ navigate, launchGroup }: { navigate: Navigate; launchGroup?: string }) {
  const [me, setMe] = useState<Me | null>(null);
  const [listings, setListings] = useState<Listing[] | null>(null);
  const [purchases, setPurchases] = useState<Purchase[] | null>(null);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [tab, setTab] = useState<Tab>("listings");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const q = launchGroup ? `?group=${encodeURIComponent(launchGroup)}` : "";
      const [m, l, p, w] = await Promise.all([
        apiGet<Me>(`/me${q}`),
        apiGet<{ listings: Listing[] }>("/listings"),
        apiGet<{ purchases: Purchase[] }>("/purchases"),
        apiGet<Wallet>("/wallet"),
      ]);
      setWallet(w);
      setMe(m);
      setListings(l.listings);
      setPurchases(p.purchases);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [launchGroup]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <Page><ErrorNote message={error} onRetry={load} /></Page>;
  if (!me || !listings || !purchases || !wallet) return <CenterSpinner />;

  const totalEarned = listings.reduce((s, l) => s + l.earnedKobo, 0);
  const totalSales = listings.reduce((s, l) => s + l.salesCount, 0);

  return (
    <Page title={`Hi, ${me.user.firstName ?? "there"} 👋`} subtitle="Sell locked photos & videos in your groups">
      {me.user.isAdmin && (
        <Button variant="secondary" full onClick={() => navigate({ name: "admin" })}>
          🛡 Admin{me.user.isSuperAdmin ? " (owner)" : ""}
        </Button>
      )}
      <BalanceCard wallet={wallet} onOpen={() => navigate({ name: "withdraw" })} />

      <Button full className="py-4 text-base" onClick={() => navigate({ name: "sell", groupChatId: launchGroup })}>
        📸 Sell Photo / Video
      </Button>

      <div className="grid grid-cols-2 gap-3">
        <Card className="!p-3">
          <p className="text-xs text-hint">Total sales</p>
          <p className="mt-0.5 text-lg font-semibold">{totalSales}</p>
        </Card>
        <Card className="!p-3">
          <p className="text-xs text-hint">Earned</p>
          <p className="mt-0.5 text-lg font-semibold">{formatNaira(totalEarned)}</p>
        </Card>
      </div>

      <div className="flex rounded-xl bg-bg2 p-1">
        {(["listings", "purchases"] as Tab[]).map((t) => (
          <button
            key={t}
            onClick={() => {
              haptic.select();
              setTab(t);
            }}
            className={`flex-1 rounded-lg py-2 text-sm font-semibold transition ${tab === t ? "bg-section shadow-sm" : "text-hint"}`}
          >
            {t === "listings" ? `My Listings (${listings.length})` : `My Purchases (${purchases.length})`}
          </button>
        ))}
      </div>

      {tab === "listings" ? (
        <ListingsTab listings={listings} onChanged={load} />
      ) : (
        <PurchasesTab purchases={purchases} onChanged={load} />
      )}
    </Page>
  );
}

function BalanceCard({ wallet, onOpen }: { wallet: Wallet; onOpen: () => void }) {
  return (
    <Card>
      <div className="flex items-center gap-3">
        <span className="text-2xl">💰</span>
        <div className="min-w-0 flex-1">
          <p className="text-xs text-hint">Balance</p>
          <p className="text-xl font-semibold">{formatNaira(wallet.availableKobo)}</p>
          {wallet.pendingWithdrawalKobo > 0 && <p className="text-xs text-hint">{formatNaira(wallet.pendingWithdrawalKobo)} being withdrawn</p>}
        </div>
        <Button variant="secondary" className="!px-4 !py-2 text-sm" onClick={onOpen}>
          Withdraw
        </Button>
      </div>
    </Card>
  );
}

function ListingsTab({ listings, onChanged }: { listings: Listing[]; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);

  if (listings.length === 0) {
    return (
      <Card className="text-center">
        <p className="text-3xl">🖼️</p>
        <p className="mt-2 font-medium">No listings yet</p>
        <p className="mt-1 text-sm text-hint">Tap “Sell Photo / Video” to post your first locked item to a group.</p>
      </Card>
    );
  }

  const setStatus = async (l: Listing, status: Listing["status"]) => {
    if (status === "DELETED") {
      const ok = await new Promise<boolean>((resolve) =>
        WebApp.showConfirm(`Remove “${l.title}”? Buyers will no longer be able to unlock it. Past buyers keep access.`, resolve),
      );
      if (!ok) return;
    }
    setBusy(l.shortCode);
    try {
      await apiSend("PATCH", `/listings/${l.shortCode}`, { status });
      haptic.success();
      onChanged();
    } catch (e) {
      haptic.error();
      WebApp.showAlert((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {listings.map((l) => (
        <Card key={l.shortCode}>
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-bg2 text-xl">
              {mediaIcon(l)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <p className="truncate font-semibold">{l.title}</p>
                {l.status === "PAUSED" && <Badge tone="warn">Paused</Badge>}
                {l.status === "REMOVED" && <Badge tone="bad">Removed</Badge>}
              </div>
              <p className="truncate text-sm text-hint">
                {mediaSummary(l)} · {l.groupTitle ?? "Group"}
              </p>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                <span>
                  <span className="text-hint">Price </span>
                  {formatNaira(l.priceKobo)}
                </span>
                <span>
                  <span className="text-hint">Sold </span>
                  {l.salesCount}
                </span>
                <span>
                  <span className="text-hint">Earned </span>
                  {formatNaira(l.earnedKobo)}
                </span>
                <span>
                  <span className="text-hint">Withdrawn </span>
                  {formatNaira(l.paidOutKobo)}
                </span>
              </div>
              {l.status === "REMOVED" && (
                <p className="mt-2 rounded-lg bg-danger/10 px-2.5 py-1.5 text-xs text-danger">
                  Removed by the admins{l.removedReason ? `: ${l.removedReason}` : "."}
                </p>
              )}
            </div>
          </div>
          {l.status !== "REMOVED" && (
          <div className="mt-3 flex justify-end gap-1 border-t border-bg2 pt-2">
            <Button
              variant="ghost"
              className="!py-1.5 text-sm"
              loading={busy === l.shortCode}
              onClick={() => setStatus(l, l.status === "ACTIVE" ? "PAUSED" : "ACTIVE")}
            >
              {l.status === "ACTIVE" ? "Pause sales" : "Resume sales"}
            </Button>
            <Button variant="danger" className="!py-1.5 text-sm" disabled={busy === l.shortCode} onClick={() => setStatus(l, "DELETED")}>
              Remove
            </Button>
          </div>
          )}
        </Card>
      ))}
    </div>
  );
}

function PurchasesTab({ purchases, onChanged }: { purchases: Purchase[]; onChanged: () => void }) {
  const [sending, setSending] = useState<string | null>(null);
  const [disputeFor, setDisputeFor] = useState<Purchase | null>(null);

  if (purchases.length === 0) {
    return (
      <Card className="text-center">
        <p className="text-3xl">🛍️</p>
        <p className="mt-2 font-medium">No purchases yet</p>
        <p className="mt-1 text-sm text-hint">Tap “🔓 Unlock & Pay” on a post in a group to buy something.</p>
      </Card>
    );
  }

  const resend = async (p: Purchase) => {
    setSending(p.reference);
    try {
      await apiSend("POST", `/purchases/${p.shortCode}/deliver`);
      haptic.success();
      WebApp.showAlert("Sent! Check your chat with the bot.");
    } catch (e) {
      haptic.error();
      WebApp.showAlert((e as Error).message);
    } finally {
      setSending(null);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {purchases.map((p) => {
        const refunded = p.status === "REFUNDED";
        const disputeOpen = p.dispute?.status === "OPEN";
        return (
          <Card key={p.reference}>
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-bg2 text-xl">
                {p.mediaType === "VIDEO" ? "🎬" : "📷"}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{p.title}</p>
                <p className="text-sm text-hint">
                  {formatNaira(p.totalKobo)} · {p.paidAt ? new Date(p.paidAt).toLocaleDateString() : ""}
                </p>
              </div>
              {!refunded && (
                <Button variant="secondary" className="!px-3 !py-2 text-sm" loading={sending === p.reference} onClick={() => resend(p)}>
                  📥 Send
                </Button>
              )}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-bg2 pt-2 text-xs">
              {refunded && <Badge tone="good">Refunded {p.refundAmountKobo ? formatNaira(p.refundAmountKobo) : ""}</Badge>}
              {disputeOpen && <Badge tone="warn">Dispute under review</Badge>}
              {p.dispute?.status === "REJECTED" && <Badge>Dispute closed{p.dispute.resolutionNote ? `: ${p.dispute.resolutionNote}` : ""}</Badge>}
              {!refunded && !disputeOpen && (
                <button className="ml-auto text-sm text-hint underline" onClick={() => setDisputeFor(p)}>
                  Report a problem
                </button>
              )}
            </div>
          </Card>
        );
      })}
      <PromptSheet
        open={disputeFor !== null}
        title="Report a problem with this purchase"
        description="Tell the admins what went wrong (e.g. the file doesn't match the description). They can refund you if the complaint is valid."
        placeholder="Describe the problem…"
        confirmLabel="Open dispute"
        minLength={10}
        onClose={() => setDisputeFor(null)}
        onConfirm={async (reason) => {
          await apiSend("POST", `/purchases/${disputeFor!.reference}/dispute`, { reason });
          haptic.success();
          WebApp.showAlert("Dispute opened. The admins will review it.");
          onChanged();
        }}
      />
    </div>
  );
}
