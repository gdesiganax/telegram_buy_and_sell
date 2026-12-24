import { useEffect, useState } from "react";
import { Card, CenterSpinner, ErrorNote, Page } from "../components/ui";
import { apiGet, type Me } from "../lib/api";
import { haptic } from "../lib/telegram";
import Uploads from "./admin/Uploads";
import Disputes from "./admin/Disputes";
import Overview from "./admin/Overview";
import Orders from "./admin/Orders";
import Withdrawals from "./admin/Withdrawals";
import Users from "./admin/Users";

type Tab = "overview" | "uploads" | "withdrawals" | "orders" | "disputes" | "users";

const TABS: { value: Tab; label: string }[] = [
  { value: "overview", label: "📊 Overview" },
  { value: "uploads", label: "📸 Uploads" },
  { value: "withdrawals", label: "💸 Withdrawals" },
  { value: "orders", label: "🧾 Orders" },
  { value: "disputes", label: "⚖️ Disputes" },
  { value: "users", label: "👥 Users" },
];

export default function AdminPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("overview");

  useEffect(() => {
    apiGet<Me>("/me")
      .then(setMe)
      .catch((e) => setError((e as Error).message));
  }, []);

  if (error) return <Page title="Admin"><ErrorNote message={error} /></Page>;
  if (!me) return <CenterSpinner />;
  if (!me.user.isAdmin) {
    return (
      <Page title="Admin">
        <Card className="text-center">
          <p className="text-3xl">🔒</p>
          <p className="mt-2 font-semibold">Admins only</p>
          <p className="mt-1 text-sm text-hint">Ask the owner to give you admin access.</p>
        </Card>
      </Page>
    );
  }

  return (
    <Page title="Admin" subtitle={me.user.isSuperAdmin ? "You are the owner" : "Admin access granted by the owner"}>
      <div className="sticky top-0 z-10 -mx-4 bg-bg2/95 px-4 py-2 backdrop-blur">
        <div className="-mx-4 overflow-x-auto px-4">
          <div className="flex w-max gap-1 rounded-xl bg-section p-1">
            {TABS.map((t) => (
              <button
                key={t.value}
                onClick={() => {
                  haptic.select();
                  setTab(t.value);
                }}
                className={`rounded-lg px-3 py-2 text-sm font-semibold whitespace-nowrap transition ${tab === t.value ? "bg-primary text-on-primary" : "text-hint"}`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      {tab === "overview" && <Overview goTo={setTab} />}
      {tab === "withdrawals" && <Withdrawals />}
      {tab === "orders" && <Orders />}
      {tab === "disputes" && <Disputes />}
      {tab === "uploads" && <Uploads />}
      {tab === "users" && <Users isSuperAdmin={me.user.isSuperAdmin} myTgId={me.user.tgId} />}
    </Page>
  );
}
