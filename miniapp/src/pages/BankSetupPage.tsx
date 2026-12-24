import { useEffect, useMemo, useRef, useState } from "react";
import type { Navigate } from "../App";
import { Button, Card, CenterSpinner, ErrorNote, Field, inputClass, Page } from "../components/ui";
import { apiGet, apiSend, type Me, type Payout } from "../lib/api";
import { haptic } from "../lib/telegram";

interface Bank {
  name: string;
  code: string;
}

type Verify = { state: "idle" } | { state: "checking" } | { state: "ok"; accountName: string } | { state: "error"; message: string };

export default function BankSetupPage({ navigate, returnTo }: { navigate: Navigate; returnTo?: "withdraw" }) {
  const [banks, setBanks] = useState<Bank[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [current, setCurrent] = useState<Payout | null>(null);
  const [query, setQuery] = useState("");
  const [bankCode, setBankCode] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [verify, setVerify] = useState<Verify>({ state: "idle" });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const requestId = useRef(0);

  const load = async () => {
    setLoadError(null);
    try {
      const [b, me] = await Promise.all([apiGet<{ banks: Bank[] }>("/banks"), apiGet<Me>("/me")]);
      setBanks(b.banks);
      setCurrent(me.payout);
      if (me.payout.bankCode) setBankCode(me.payout.bankCode);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  // Auto-verify once a bank and 10 digits are present.
  useEffect(() => {
    if (!bankCode || accountNumber.length !== 10) {
      setVerify({ state: "idle" });
      return;
    }
    const id = ++requestId.current;
    setVerify({ state: "checking" });
    const t = setTimeout(async () => {
      try {
        const r = await apiGet<{ accountName: string }>(
          `/bank/resolve?bankCode=${encodeURIComponent(bankCode)}&accountNumber=${accountNumber}`,
        );
        if (id !== requestId.current) return;
        setVerify({ state: "ok", accountName: r.accountName });
        haptic.success();
      } catch (e) {
        if (id !== requestId.current) return;
        setVerify({ state: "error", message: (e as Error).message });
        haptic.error();
      }
    }, 400);
    return () => clearTimeout(t);
  }, [bankCode, accountNumber]);

  const filtered = useMemo(() => {
    if (!banks) return [];
    const q = query.trim().toLowerCase();
    return q ? banks.filter((b) => b.name.toLowerCase().includes(q)) : banks;
  }, [banks, query]);

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await apiSend<Payout>("POST", "/bank", { bankCode, accountNumber });
      haptic.success();
      navigate(returnTo === "withdraw" ? { name: "withdraw" } : { name: "home" });
    } catch (e) {
      haptic.error();
      setSaveError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (loadError) return <Page title="Bank account"><ErrorNote message={loadError} onRetry={load} /></Page>;
  if (!banks) return <CenterSpinner />;

  const selectedBank = banks.find((b) => b.code === bankCode);

  return (
    <Page title="Bank account" subtitle="Where your withdrawals are paid. The account name is checked with your bank.">
      {current?.hasPayoutBank && (
        <Card className="!py-3 text-sm">
          Current: <span className="font-semibold">{current.accountName}</span> · {current.bankName} · {current.accountNumber}
        </Card>
      )}

      <Card className="flex flex-col gap-4">
        <Field label="Bank" hint={selectedBank ? `Selected: ${selectedBank.name}` : undefined}>
          <input className={inputClass} placeholder="Search banks…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select
            className={inputClass}
            value={bankCode}
            onChange={(e) => {
              haptic.select();
              setBankCode(e.target.value);
            }}
          >
            <option value="">Select your bank</option>
            {filtered.map((b) => (
              <option key={b.code} value={b.code}>
                {b.name}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Account number (NUBAN)">
          <input
            className={`${inputClass} tracking-widest`}
            inputMode="numeric"
            autoComplete="off"
            placeholder="0123456789"
            maxLength={10}
            value={accountNumber}
            onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, "").slice(0, 10))}
          />
        </Field>

        <div className="min-h-[52px] rounded-xl bg-bg2 px-3.5 py-3 text-[15px]">
          {verify.state === "idle" && <span className="text-hint">Account name appears here after verification</span>}
          {verify.state === "checking" && <span className="text-hint">Verifying account…</span>}
          {verify.state === "ok" && (
            <span className="font-semibold">
              ✅ {verify.accountName}
            </span>
          )}
          {verify.state === "error" && <span className="text-danger">{verify.message}</span>}
        </div>
      </Card>

      {saveError && <p className="px-1 text-sm text-danger">{saveError}</p>}

      <Button full disabled={verify.state !== "ok"} loading={saving} onClick={save}>
        {returnTo === "withdraw" ? "Save and continue" : "Save bank account"}
      </Button>
    </Page>
  );
}
