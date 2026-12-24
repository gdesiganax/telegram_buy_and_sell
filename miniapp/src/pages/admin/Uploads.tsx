import { useEffect, useState } from "react";
import { PromptSheet } from "../../components/Sheet";
import { Badge, Button, CenterSpinner, ErrorNote } from "../../components/ui";
import { apiSend } from "../../lib/api";
import { formatNaira, mediaSummary } from "../../lib/money";
import { haptic, WebApp } from "../../lib/telegram";
import { act, confirm, Empty, fmtDate, SearchBox, Segmented, useLoad, Who, type UserBrief } from "./shared";
import { BanSheet } from "./Users";

type Filter = "new" | "reported" | "live" | "removed" | "all";

export interface AdminListing {
  shortCode: string;
  title: string;
  description: string | null;
  mediaType: "PHOTO" | "VIDEO";
  priceKobo: number;
  status: string;
  salesCount: number;
  removedReason: string | null;
  groupTitle: string;
  seller: UserBrief;
  ownershipConfirmed: boolean;
  openReports: number;
  reportReasons: string[];
  reviewed: boolean;
  reviewedAt: string | null;
  thumbUrl: string | null;
  mediaUrl: string;
  photoCount: number;
  videoCount: number;
  /** Every file in the post, in order (first = cover). */
  items: { mediaType: "PHOTO" | "VIDEO"; thumbUrl: string | null; mediaUrl: string }[];
  createdAt: string;
}

const DEFAULT_REMOVE_MESSAGE =
  "It breaks our rules: you can only sell photos and videos that you created yourself. Repeated violations will get your account banned.";

/**
 * Every upload goes live straight away. Admins check them here whenever they like.
 * Reviewing is silent: sellers are only contacted if a post is removed.
 */
export default function Uploads() {
  const [filter, setFilter] = useState<Filter>("new");
  const [q, setQ] = useState("");
  const { data, error, loading, reload } = useLoad<{ listings: AdminListing[] }>(`/admin/listings?filter=${filter}&q=${encodeURIComponent(q)}&limit=100`);
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [removeFor, setRemoveFor] = useState<AdminListing | null>(null);
  const [ban, setBan] = useState<UserBrief | null>(null);
  const [busy, setBusy] = useState(false);
  // Items handled in this session, hidden from the "New" list without refetching.
  const [done, setDone] = useState<Set<string>>(new Set());

  useEffect(() => setDone(new Set()), [filter, q]);

  const items = (data?.listings ?? []).filter((l) => !(filter === "new" && done.has(l.shortCode)));
  const current = openIndex !== null ? items[openIndex] : undefined;

  /** After acting on the open item, show the next one (or close at the end). */
  const advance = (code: string) => {
    if (filter === "new") {
      setDone((d) => new Set(d).add(code));
      // The list shrinks by one, so the same index now points at the next item.
      if (openIndex !== null && openIndex >= items.length - 1) setOpenIndex(null);
    } else if (openIndex !== null) {
      setOpenIndex(openIndex + 1 < items.length ? openIndex + 1 : null);
    }
  };

  const markReviewed = async (l: AdminListing) => {
    setBusy(true);
    const ok = await act(() => apiSend("POST", "/admin/listings/review", { shortCodes: [l.shortCode] }));
    setBusy(false);
    if (ok) {
      l.reviewed = true;
      advance(l.shortCode);
    }
  };

  const markAllReviewed = async () => {
    const codes = items.filter((l) => !l.reviewed).map((l) => l.shortCode);
    if (!codes.length) return;
    if (!(await confirm(`Mark all ${codes.length} uploads on this list as checked? Only do this if you've looked through them.`))) return;
    if (await act(() => apiSend("POST", "/admin/listings/review", { shortCodes: codes }))) void reload();
  };

  return (
    <div className="flex flex-col gap-3">
      <Segmented<Filter>
        value={filter}
        onChange={setFilter}
        options={[
          { value: "new", label: "🆕 New" },
          { value: "reported", label: "🚩 Reported" },
          { value: "live", label: "Live" },
          { value: "removed", label: "Removed" },
          { value: "all", label: "All" },
        ]}
      />
      <SearchBox value={q} onChange={setQ} placeholder="Search title, item code or seller id" />
      <p className="px-1 text-xs text-hint">
        {filter === "new"
          ? "Uploads no admin has checked yet. They are already live. Sellers never see whether a post was checked."
          : "Tap an upload to view the original."}
      </p>

      {error && <ErrorNote message={error} onRetry={reload} />}
      {loading && !data && <CenterSpinner />}
      {data && items.length === 0 && <Empty>{filter === "new" ? "All caught up. Nothing new to check. 👍" : "Nothing here."}</Empty>}

      {items.length > 0 && (
        <>
          <div className="grid grid-cols-3 gap-1.5">
            {items.map((l, i) => (
              <button
                key={l.shortCode}
                onClick={() => {
                  haptic.tap();
                  setOpenIndex(i);
                }}
                className="relative aspect-square overflow-hidden rounded-xl bg-section"
              >
                {l.thumbUrl ? (
                  <img src={l.thumbUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
                ) : (
                  <span className="flex h-full w-full items-center justify-center text-3xl">🎬</span>
                )}
                {l.items.length > 1 ? (
                  <span className="absolute right-1 bottom-1 rounded bg-black/60 px-1 text-[10px] text-white">🗂 {l.items.length}</span>
                ) : (
                  l.mediaType === "VIDEO" && <span className="absolute right-1 bottom-1 rounded bg-black/60 px-1 text-[10px] text-white">▶ video</span>
                )}
                {l.openReports > 0 && <span className="absolute top-1 left-1 rounded bg-red-600 px-1 text-[10px] font-bold text-white">🚩 {l.openReports}</span>}
                {l.status === "REMOVED" && <span className="absolute inset-0 flex items-center justify-center bg-black/60 text-xs font-semibold text-white">Removed</span>}
                {filter !== "new" && !l.reviewed && l.status !== "REMOVED" && <span className="absolute top-1 right-1 h-2.5 w-2.5 rounded-full bg-sky-500 ring-2 ring-white" />}
              </button>
            ))}
          </div>
          {filter === "new" && (
            <Button variant="ghost" full onClick={markAllReviewed}>
              Mark all on this list as checked
            </Button>
          )}
        </>
      )}

      {current && (
        <Viewer
          key={current.shortCode}
          l={current}
          position={`${openIndex! + 1} / ${items.length}`}
          busy={busy}
          onClose={() => setOpenIndex(null)}
          onOk={() => markReviewed(current)}
          onSkip={() => setOpenIndex(openIndex! + 1 < items.length ? openIndex! + 1 : null)}
          onRemove={() => setRemoveFor(current)}
          onBan={() => setBan(current.seller)}
          onRestore={async () => {
            if (await act(() => apiSend("POST", `/admin/listings/${current.shortCode}/restore`), "Restored as paused. The seller can resume it.")) {
              setOpenIndex(null);
              void reload();
            }
          }}
          onDismissReports={async () => {
            if (await act(() => apiSend("POST", "/admin/reports/dismiss", { shortCode: current.shortCode }))) {
              current.openReports = 0;
              void reload();
            }
          }}
        />
      )}

      <PromptSheet
        open={removeFor !== null}
        title="Remove this post"
        danger
        description="The post is deleted from the group and no one else can buy it. People who already bought it keep their file. The seller receives exactly the message below."
        placeholder="Message to the seller"
        initial={DEFAULT_REMOVE_MESSAGE}
        confirmLabel="Remove and send message"
        minLength={3}
        onClose={() => setRemoveFor(null)}
        onConfirm={async (message) => {
          const l = removeFor!;
          await apiSend("POST", `/admin/listings/${l.shortCode}/takedown`, { reason: message });
          haptic.success();
          l.status = "REMOVED";
          l.reviewed = true;
          if (filter === "new" || filter === "live") advance(l.shortCode);
          void reload();
        }}
      />
      <BanSheet
        user={ban}
        onClose={() => setBan(null)}
        onDone={() => {
          setOpenIndex(null);
          void reload();
        }}
      />
    </div>
  );
}

function Viewer({
  l,
  position,
  busy,
  onClose,
  onOk,
  onSkip,
  onRemove,
  onBan,
  onRestore,
  onDismissReports,
}: {
  l: AdminListing;
  position: string;
  busy: boolean;
  onClose: () => void;
  onOk: () => void;
  onSkip: () => void;
  onRemove: () => void;
  onBan: () => void;
  onRestore: () => void;
  onDismissReports: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const [fileIndex, setFileIndex] = useState(0);
  // New post opened: start at its first file.
  useEffect(() => {
    setFileIndex(0);
    setFailed(false);
  }, [l.shortCode]);
  const files = l.items.length ? l.items : [{ mediaType: l.mediaType, thumbUrl: l.thumbUrl, mediaUrl: l.mediaUrl }];
  const file = files[Math.min(fileIndex, files.length - 1)]!;
  const goFile = (i: number) => {
    setFileIndex(i);
    setFailed(false);
    haptic.select();
  };
  const removed = l.status === "REMOVED";

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-black text-white">
      <div className="flex items-center justify-between px-4 pt-3 pb-2 text-sm">
        <button onClick={onClose} className="rounded-full bg-white/15 px-3 py-1">
          ✕ Close
        </button>
        <span className="text-white/70">{position}</span>
        <button onClick={onSkip} className="rounded-full bg-white/15 px-3 py-1">
          Skip ›
        </button>
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center px-2">
        {failed ? (
          <div className="text-center text-sm text-white/70">
            <p>Couldn't load the file.</p>
            <button
              className="mt-2 underline"
              onClick={() =>
                act(() => apiSend("POST", `/admin/listings/${l.shortCode}/preview`), "Sent to your chat with the bot instead.")
              }
            >
              Send it to my Telegram chat
            </button>
          </div>
        ) : file.mediaType === "PHOTO" ? (
          <img key={file.mediaUrl} src={file.mediaUrl} alt={l.title} className="max-h-full max-w-full object-contain" onError={() => setFailed(true)} />
        ) : (
          <video
            key={file.mediaUrl}
            src={file.mediaUrl}
            poster={file.thumbUrl ?? undefined}
            controls
            playsInline
            className="max-h-full max-w-full"
            onError={() => setFailed(true)}
          />
        )}
      </div>

      {files.length > 1 && (
        <div className="flex items-center gap-2 px-3 py-2">
          <button
            disabled={fileIndex === 0}
            onClick={() => goFile(fileIndex - 1)}
            className="rounded-full bg-white/15 px-3 py-1 text-sm disabled:opacity-30"
          >
            ‹
          </button>
          <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto">
            {files.map((f, i) => (
              <button
                key={f.mediaUrl}
                onClick={() => goFile(i)}
                className={`relative h-12 w-12 shrink-0 overflow-hidden rounded-lg ${i === fileIndex ? "ring-2 ring-white" : "opacity-60"}`}
              >
                {f.thumbUrl ? (
                  <img src={f.thumbUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <span className="flex h-full w-full items-center justify-center bg-white/10">🎬</span>
                )}
                {f.mediaType === "VIDEO" && f.thumbUrl && <span className="absolute right-0.5 bottom-0.5 text-[9px]">▶</span>}
              </button>
            ))}
          </div>
          <span className="shrink-0 text-xs text-white/70">
            {fileIndex + 1}/{files.length}
          </span>
          <button
            disabled={fileIndex === files.length - 1}
            onClick={() => goFile(fileIndex + 1)}
            className="rounded-full bg-white/15 px-3 py-1 text-sm disabled:opacity-30"
          >
            ›
          </button>
        </div>
      )}

      <div className="max-h-[48%] overflow-y-auto rounded-t-3xl bg-section px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-fg">
        <div className="flex items-start justify-between gap-2">
          <p className="font-semibold">{l.title}</p>
          <span className="shrink-0 font-semibold">
            {formatNaira(l.priceKobo)}
            {files.length > 1 && <span className="font-normal text-hint"> for all</span>}
          </span>
        </div>
        {l.description && <p className="mt-0.5 text-sm text-hint">{l.description}</p>}
        <div className="mt-2 flex flex-col gap-0.5 text-sm">
          <Who label="Seller" user={l.seller} />
          <p className="text-xs text-hint">
            {mediaSummary(l)} · {l.groupTitle} · posted {fmtDate(l.createdAt)} · {l.salesCount} sold · <span className="font-mono">{l.shortCode}</span>
          </p>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {l.reviewed && !removed && <Badge tone="good">Checked</Badge>}
          {removed && <Badge tone="bad">Removed</Badge>}
          {l.status === "PAUSED" && <Badge tone="warn">Paused by seller</Badge>}
          {l.openReports > 0 && <Badge tone="bad">🚩 {l.openReports} report(s)</Badge>}
        </div>
        {l.openReports > 0 && <p className="mt-1 text-xs text-hint">Reported for: {l.reportReasons.join(", ")}</p>}
        {removed && l.removedReason && <p className="mt-1 text-xs text-danger">Message sent: {l.removedReason}</p>}

        <div className="mt-3 grid grid-cols-2 gap-2">
          {!removed ? (
            <>
              {!l.reviewed ? (
                <Button loading={busy} onClick={onOk}>
                  ✓ Looks fine
                </Button>
              ) : (
                <Button variant="secondary" onClick={onSkip}>
                  Next ›
                </Button>
              )}
              <Button className="!bg-danger !text-white" onClick={onRemove}>
                Remove…
              </Button>
            </>
          ) : (
            <Button variant="secondary" className="col-span-2" onClick={onRestore}>
              Restore post
            </Button>
          )}
          {l.openReports > 0 && (
            <Button variant="secondary" onClick={onDismissReports}>
              Dismiss reports
            </Button>
          )}
          {!l.seller.banned && !l.seller.isAdmin && (
            <Button variant="danger" className={l.openReports > 0 ? "" : "col-span-2"} onClick={onBan}>
              Ban seller…
            </Button>
          )}
        </div>
        <button className="mt-3 w-full text-center text-xs text-hint underline" onClick={() => WebApp.openLink(window.location.origin + l.mediaUrl)}>
          Open in browser
        </button>
      </div>
    </div>
  );
}
