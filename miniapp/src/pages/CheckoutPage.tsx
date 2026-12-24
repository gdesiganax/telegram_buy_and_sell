import { useCallback, useEffect, useRef, useState } from "react";
import type { Navigate } from "../App";
import { ChoiceSheet } from "../components/Sheet";
import { Badge, Button, Card, CenterSpinner, ErrorNote, Page, Row } from "../components/ui";
import { apiGet, apiSend, type Item, type Me, type Order } from "../lib/api";
import { formatNaira, mediaIcon, mediaSummary } from "../lib/money";
import { haptic, WebApp } from "../lib/telegram";

interface ItemResponse {
  item: Item;
  owned: boolean;
  order: Order | null;
}

const POLL_MS = 5000;

export default function CheckoutPage({ navigate, shortCode, openReport = false }: { navigate: Navigate; shortCode: string; openReport?: boolean }) {
  const [item, setItem] = useState<Item | null>(null);
  const [owned, setOwned] = useState(false);
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [openedPay, setOpenedPay] = useState(false);
  const [reportOpen, setReportOpen] = useState(openReport);
  const [reasons, setReasons] = useState<string[]>([]);
  const notified = useRef(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await apiGet<ItemResponse>(`/items/${encodeURIComponent(shortCode)}`);
      setItem(r.item);
      setOwned(r.owned);
      if (r.owned) return;
      const o = await apiSend<{ owned: boolean; order: Order | null }>("POST", `/orders/${encodeURIComponent(shortCode)}`);
      setOwned(o.owned);
      setOrder(o.order);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [shortCode]);

  useEffect(() => {
    void load();
    apiGet<Me>("/me")
      .then((m) => setReasons(m.reportReasons))
      .catch(() => undefined);
  }, [load]);

  const checkNow = useCallback(
    async (silent = false) => {
      if (!order) return;
      if (!silent) setChecking(true);
      try {
        const r = await apiSend<{ result: string; order: Order }>("POST", `/orders/verify/${order.reference}`);
        setOrder(r.order);
        if (!silent && r.result !== "paid") {
          WebApp.showAlert(r.result === "failed" ? "That payment attempt failed. Please try again." : "We haven't received the payment yet. If you just paid, give it a moment.");
        }
      } catch (e) {
        if (!silent) WebApp.showAlert((e as Error).message);
      } finally {
        if (!silent) setChecking(false);
      }
    },
    [order],
  );

  // Poll while pending; ask Paystack directly when the user comes back from the payment page.
  useEffect(() => {
    if (!order || order.status !== "PENDING") return;
    const t = setInterval(async () => {
      try {
        const r = await apiGet<{ order: Order }>(`/orders/status/${order.reference}`);
        if (r.order.status !== "PENDING") setOrder(r.order);
      } catch {
        /* keep polling */
      }
    }, POLL_MS);
    const onBack = () => {
      if (document.visibilityState === "visible" && openedPay) void checkNow(true);
    };
    document.addEventListener("visibilitychange", onBack);
    WebApp.onEvent("activated" as never, onBack);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onBack);
      WebApp.offEvent("activated" as never, onBack);
    };
  }, [order, openedPay, checkNow]);

  const paid = order?.status === "PAID" || order?.status === "DELIVERED";
  useEffect(() => {
    if (paid && !notified.current) {
      notified.current = true;
      haptic.success();
    }
  }, [paid]);

  const pay = () => {
    if (!order?.authorizationUrl) return;
    setOpenedPay(true);
    WebApp.openLink(order.authorizationUrl);
  };

  const resend = async () => {
    setSending(true);
    try {
      await apiSend("POST", `/purchases/${shortCode}/deliver`);
      haptic.success();
      WebApp.showAlert("Sent! Check your chat with the bot.");
    } catch (e) {
      haptic.error();
      WebApp.showAlert((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const report = async (reason: string) => {
    const r = await apiSend<{ alreadyReported: boolean }>("POST", `/items/${shortCode}/report`, { reason });
    haptic.success();
    WebApp.showAlert(r.alreadyReported ? "You've already reported this item." : "Thanks. The admins will review it.");
  };

  if (error) return <Page title="Checkout"><ErrorNote message={error} onRetry={load} /></Page>;
  if (!item) return <CenterSpinner />;

  const header = (
    <Card>
      <div className="flex items-start gap-3">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-bg2 text-2xl">
          {mediaIcon(item)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{item.title}</p>
          {item.description && <p className="mt-0.5 text-sm whitespace-pre-line text-hint">{item.description}</p>}
          <p className="mt-1 text-xs text-hint">
            {mediaSummary(item)}
            {item.itemCount > 1 ? " for one price · " : " · "}
            {item.seller ? `by ${item.seller} · ` : ""}
            {item.salesCount} sold
          </p>
        </div>
      </div>
    </Card>
  );

  const reportLink = !item.isMine && (
    <>
      <button className="mx-auto text-sm text-hint underline" onClick={() => setReportOpen(true)}>
        🚩 Report this item
      </button>
      <ChoiceSheet open={reportOpen} title="What's wrong with this item?" options={reasons} onPick={report} onClose={() => setReportOpen(false)} />
    </>
  );

  if (owned || paid) {
    return (
      <Page title={paid && !owned ? "Payment received 🎉" : "Unlocked"}>
        {header}
        <Card className="text-center">
          <p className="text-4xl">✅</p>
          <p className="mt-2 font-semibold">{order?.status === "PAID" ? "Payment confirmed, sending your file…" : item.isMine ? "This is your item" : "You own this item"}</p>
          <p className="mt-1 text-sm text-hint">The original is in your private chat with the bot. Forwarding and saving are disabled.</p>
          <div className="mt-4 flex flex-col gap-2">
            <Button full loading={sending} onClick={resend}>
              📥 Send to my chat{item.isMine ? "" : " again"}
            </Button>
            <Button full variant="secondary" onClick={() => WebApp.close()}>
              Back to Telegram
            </Button>
          </div>
        </Card>
        {reportLink}
      </Page>
    );
  }

  if (item.status !== "ACTIVE") {
    return (
      <Page title="Checkout">
        {header}
        <ErrorNote message="The seller has paused sales of this item." />
      </Page>
    );
  }

  if (!order) return <CenterSpinner />;

  return (
    <Page title="Checkout" subtitle="Pay securely with Paystack to unlock">
      {header}

      <Card>
        <Row label="Price" value={formatNaira(order.amountKobo)} />
        <Row label="Service fee" value={formatNaira(order.feeKobo)} />
        <div className="my-1 border-t border-bg2" />
        <Row label="Total" value={formatNaira(order.totalKobo)} strong />
      </Card>

      <Button full className="py-4 text-base" disabled={!order.authorizationUrl} onClick={pay}>
        💳 Pay {formatNaira(order.totalKobo)}
      </Button>
      <p className="-mt-2 px-1 text-center text-xs text-hint">Card, bank transfer or USSD. Opens Paystack's secure checkout.</p>

      {openedPay && (
        <Card className="flex items-center gap-3 !py-3">
          <span className="relative flex h-3 w-3">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-500 opacity-60" />
            <span className="relative inline-flex h-3 w-3 rounded-full bg-amber-500" />
          </span>
          <div className="flex-1 text-sm">
            <p className="font-medium">Waiting for payment…</p>
            <p className="text-hint">This screen updates automatically once Paystack confirms.</p>
          </div>
          <Badge tone="warn">Pending</Badge>
        </Card>
      )}

      <Button variant="secondary" full loading={checking} onClick={() => checkNow(false)}>
        I've paid, check now
      </Button>

      <p className="px-1 text-center text-xs text-hint">
        Reference: <span className="font-mono">{order.reference}</span>
      </p>

      <Button variant="ghost" full onClick={() => navigate({ name: "home" })}>
        Back to home
      </Button>
      {reportLink}
    </Page>
  );
}
