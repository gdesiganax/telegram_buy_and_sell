import { useState } from "react";
import { PromptSheet } from "../../components/Sheet";
import { Badge, Button, Card, CenterSpinner, ErrorNote } from "../../components/ui";
import { apiSend } from "../../lib/api";
import { formatNaira } from "../../lib/money";
import { WebApp } from "../../lib/telegram";
import { act, confirm, Empty, fmtDate, SearchBox, Segmented, useLoad, type UserBrief } from "./shared";

type Filter = "all" | "sellers" | "banned" | "admins";

interface AdminUser extends UserBrief {
  firstName: string | null;
  lastName: string | null;
  isSuperAdmin: boolean;
  role: "USER" | "ADMIN" | "OWNER";
  banReason: string | null;
  bannedAt: string | null;
  bank: { bankName: string | null; accountNumber: string; accountName: string | null } | null;
  salesCount: number;
  earnedKobo: number;
  purchasesCount: number;
  listingsCount: number;
  removedListings: number;
  createdAt: string;
}

/** Ban dialog shared with the Content tab. */
export function BanSheet({ user, onClose, onDone }: { user: UserBrief | null; onClose: () => void; onDone: () => void }) {
  const [removeListings, setRemoveListings] = useState(true);
  return (
    <PromptSheet
      open={user !== null}
      title={`Ban ${user?.name ?? "user"}`}
      danger
      description="They can no longer use the bot or the Mini App: no selling, no buying, no new withdrawals. A withdrawal they already requested stays in the Withdrawals tab for you to pay or reject."
      placeholder="Reason, e.g. Selling content that isn't theirs"
      initial="Selling content that isn't theirs"
      confirmLabel="Ban user"
      minLength={3}
      extra={
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" className="h-5 w-5 accent-[var(--app-button)]" checked={removeListings} onChange={(e) => setRemoveListings(e.target.checked)} />
          Also take down all their listings
        </label>
      }
      onClose={onClose}
      onConfirm={async (reason) => {
        const r = await apiSend<{ removedListings: number }>("POST", `/admin/users/${user!.tgId}/ban`, { reason, removeListings });
        WebApp.showAlert(`User banned${r.removedListings ? ` and ${r.removedListings} listing(s) removed` : ""}.`);
        onDone();
      }}
    />
  );
}

export default function Users({ isSuperAdmin, myTgId }: { isSuperAdmin: boolean; myTgId: string }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const { data, error, loading, reload } = useLoad<{ users: AdminUser[] }>(`/admin/users?filter=${filter}&q=${encodeURIComponent(q)}`);
  const [ban, setBan] = useState<UserBrief | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (key: string, question: string, fn: () => Promise<unknown>, msg: string) => {
    if (!(await confirm(question))) return;
    setBusy(key);
    const ok = await act(fn, msg);
    setBusy(null);
    if (ok) void reload();
  };

  return (
    <div className="flex flex-col gap-3">
      <Segmented<Filter>
        value={filter}
        onChange={setFilter}
        options={[
          { value: "all", label: "All" },
          { value: "sellers", label: "Sellers" },
          { value: "banned", label: "Banned" },
          { value: "admins", label: "Admins" },
        ]}
      />
      <SearchBox value={q} onChange={setQ} placeholder="Search @username, name or Telegram id" />
      {!isSuperAdmin && <p className="px-1 text-xs text-hint">Only the owner can add or remove admins.</p>}
      {error && <ErrorNote message={error} onRetry={reload} />}
      {loading && !data && <CenterSpinner />}
      {data && data.users.length === 0 && <Empty>No users found.</Empty>}

      {data?.users.map((u) => {
        const self = u.tgId === myTgId;
        return (
          <Card key={u.tgId}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate font-semibold">
                  {[u.firstName, u.lastName].filter(Boolean).join(" ") || u.name}
                  {self && <span className="text-hint"> (you)</span>}
                </p>
                <p className="text-xs text-hint">
                  {u.username ? `@${u.username} · ` : ""}
                  <span className="font-mono">{u.tgId}</span> · joined {fmtDate(u.createdAt)}
                </p>
              </div>
              <div className="flex shrink-0 gap-1">
                {u.role === "OWNER" && <Badge tone="info">Owner</Badge>}
                {u.role === "ADMIN" && <Badge tone="info">Admin</Badge>}
                {u.banned && <Badge tone="bad">Banned</Badge>}
              </div>
            </div>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-0.5 text-sm">
              <span>
                <span className="text-hint">Listings </span>
                {u.listingsCount}
                {u.removedListings ? <span className="text-danger"> ({u.removedListings} removed)</span> : null}
              </span>
              <span>
                <span className="text-hint">Sales </span>
                {u.salesCount} · {formatNaira(u.earnedKobo)}
              </span>
              <span>
                <span className="text-hint">Purchases </span>
                {u.purchasesCount}
              </span>
            </div>
            {u.bank && (
              <p className="mt-1 text-xs text-hint">
                🏦 {u.bank.accountName} · {u.bank.bankName} · {u.bank.accountNumber}
              </p>
            )}
            {u.banned && u.banReason && <p className="mt-1 text-xs text-danger">Ban reason: {u.banReason}</p>}

            {!self && u.role !== "OWNER" && (
              <div className="mt-3 flex flex-wrap gap-2">
                {u.banned ? (
                  <Button
                    variant="secondary"
                    className="!px-3 !py-1.5 text-sm"
                    loading={busy === `unban:${u.tgId}`}
                    onClick={() => run(`unban:${u.tgId}`, `Unban ${u.name}?`, () => apiSend("POST", `/admin/users/${u.tgId}/unban`), "User unbanned.")}
                  >
                    Unban
                  </Button>
                ) : (
                  (isSuperAdmin || u.role !== "ADMIN") && (
                    <Button variant="danger" className="!px-3 !py-1.5 text-sm" onClick={() => setBan(u)}>
                      Ban
                    </Button>
                  )
                )}
                {isSuperAdmin && !u.banned && (
                  u.role === "ADMIN" ? (
                    <Button
                      variant="secondary"
                      className="!px-3 !py-1.5 text-sm"
                      loading={busy === `role:${u.tgId}`}
                      onClick={() =>
                        run(`role:${u.tgId}`, `Remove admin access from ${u.name}?`, () => apiSend("POST", `/admin/users/${u.tgId}/role`, { role: "USER" }), "Admin access removed.")
                      }
                    >
                      Remove admin
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      className="!px-3 !py-1.5 text-sm"
                      loading={busy === `role:${u.tgId}`}
                      onClick={() =>
                        run(
                          `role:${u.tgId}`,
                          `Make ${u.name} an admin? They will be able to approve payouts, issue refunds and ban users.`,
                          () => apiSend("POST", `/admin/users/${u.tgId}/role`, { role: "ADMIN" }),
                          "User is now an admin.",
                        )
                      }
                    >
                      🛡 Make admin
                    </Button>
                  )
                )}
              </div>
            )}
          </Card>
        );
      })}
      <BanSheet user={ban} onClose={() => setBan(null)} onDone={reload} />
    </div>
  );
}
