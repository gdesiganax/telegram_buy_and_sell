import { useEffect, useMemo, useRef, useState } from "react";
import type { Navigate } from "../App";
import { Button, Card, CenterSpinner, ErrorNote, Field, inputClass, Page, Row } from "../components/ui";
import { apiGet, apiUpload, type Me } from "../lib/api";
import { breakdown, formatBytes, formatNaira, nairaToKobo } from "../lib/money";
import { haptic, WebApp } from "../lib/telegram";

interface Picked {
  file: File;
  url: string;
  id: string;
}

export default function SellMediaPage({ navigate, groupChatId }: { navigate: Navigate; groupChatId?: string }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [picked, setPicked] = useState<Picked[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [price, setPrice] = useState("");
  const [group, setGroup] = useState(groupChatId ?? "");
  const [owns, setOwns] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = async () => {
    setLoadError(null);
    try {
      const m = await apiGet<Me>(`/me${groupChatId ? `?group=${encodeURIComponent(groupChatId)}` : ""}`);
      setMe(m);
      setGroup((g) => (g && m.groups.some((x) => x.groupChatId === g) ? g : m.groups.length === 1 ? m.groups[0]!.groupChatId : g));
    } catch (e) {
      setLoadError((e as Error).message);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupChatId]);

  // Release object URLs when the page closes.
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  useEffect(() => () => pickedRef.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  const priceKobo = nairaToKobo(price);
  const fees = me && priceKobo ? breakdown(priceKobo, me.fees) : null;

  const priceError = useMemo(() => {
    if (!me || !price) return null;
    if (priceKobo === null) return "Enter a valid amount, e.g. 1500";
    if (priceKobo < me.fees.minPriceKobo) return `Minimum price is ${formatNaira(me.fees.minPriceKobo)}`;
    if (priceKobo > me.fees.maxPriceKobo) return `Maximum price is ${formatNaira(me.fees.maxPriceKobo)}`;
    return null;
  }, [me, price, priceKobo]);

  if (loadError) return <Page title="Sell"><ErrorNote message={loadError} onRetry={load} /></Page>;
  if (!me) return <CenterSpinner />;

  const totalBytes = picked.reduce((n, p) => n + p.file.size, 0);
  const count = picked.length;
  const many = count > 1;

  const addFiles = (list: FileList | null) => {
    setFileError(null);
    if (!list || list.length === 0) return;
    const problems: string[] = [];
    const next = [...picked];
    let bytes = totalBytes;
    for (const f of Array.from(list)) {
      if (!f.type.startsWith("image/") && !f.type.startsWith("video/")) {
        problems.push(`${f.name}: not a photo or video.`);
        continue;
      }
      if (f.size > me.maxUploadBytes) {
        problems.push(`${f.name} is ${formatBytes(f.size)}. Each file must be under ${formatBytes(me.maxUploadBytes)}.`);
        continue;
      }
      if (next.length >= me.maxFiles) {
        problems.push(`You can add up to ${me.maxFiles} files to one post.`);
        break;
      }
      if (bytes + f.size > me.maxTotalUploadBytes) {
        problems.push(`All files together must be under ${formatBytes(me.maxTotalUploadBytes)}.`);
        break;
      }
      bytes += f.size;
      next.push({ file: f, url: URL.createObjectURL(f), id: `${f.name}-${f.size}-${f.lastModified}-${Math.random()}` });
    }
    setPicked(next);
    if (problems.length) {
      setFileError(problems.join(" "));
      haptic.error();
    } else haptic.select();
  };

  const removeFile = (id: string) => {
    setPicked((list) => {
      const gone = list.find((p) => p.id === id);
      if (gone) URL.revokeObjectURL(gone.url);
      return list.filter((p) => p.id !== id);
    });
    setFileError(null);
    haptic.tap();
  };

  const uploading = progress !== null;
  const canSubmit = Boolean(count > 0 && title.trim().length >= 2 && priceKobo && !priceError && group && owns && !uploading);

  const submit = async () => {
    if (count === 0 || !priceKobo) return;
    setSubmitError(null);
    setProgress(0);
    const form = new FormData();
    form.append("title", title.trim());
    if (description.trim()) form.append("description", description.trim());
    form.append("priceNaira", (priceKobo / 100).toFixed(2));
    form.append("groupChatId", group);
    form.append("ownershipConfirmed", owns ? "true" : "false");
    for (const p of picked) form.append("files", p.file, p.file.name);
    try {
      await apiUpload("/media", form, (f) => setProgress(f));
      haptic.success();
      WebApp.showAlert(many ? `Posted! All ${count} files are live in the group as one locked post.` : "Posted! Your locked item is live in the group.", () =>
        navigate({ name: "home" }),
      );
    } catch (e) {
      haptic.error();
      setSubmitError((e as Error).message);
    } finally {
      setProgress(null);
    }
  };


  return (
    <Page title="Sell Photos / Videos" subtitle="Members see a blurred preview and pay once to unlock everything in the post.">
      <Card className="!p-0 overflow-hidden">
        <input
          ref={inputRef}
          type="file"
          accept="image/*,video/*"
          multiple
          className="hidden"
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = ""; // allow picking the same file again after removing it
          }}
        />
        {count > 0 ? (
          <div className="p-3">
            <div className="grid grid-cols-3 gap-2">
              {picked.map((p, i) => (
                <div key={p.id} className="relative aspect-square overflow-hidden rounded-xl bg-black">
                  {p.file.type.startsWith("video/") ? (
                    <video src={p.url} className="h-full w-full object-cover" muted playsInline preload="metadata" />
                  ) : (
                    <img src={p.url} alt="" className="h-full w-full object-cover" />
                  )}
                  {p.file.type.startsWith("video/") && (
                    <span className="absolute bottom-1 left-1 rounded bg-black/60 px-1 text-[10px] text-white">▶ video</span>
                  )}
                  {i === 0 && many && <span className="absolute top-1 left-1 rounded bg-black/60 px-1 text-[10px] text-white">cover</span>}
                  {!uploading && (
                    <button
                      aria-label="Remove"
                      onClick={() => removeFile(p.id)}
                      className="absolute top-1 right-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/65 text-sm text-white"
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
              {count < me.maxFiles && !uploading && (
                <button
                  onClick={() => inputRef.current?.click()}
                  className="flex aspect-square flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-hint/40 text-hint"
                >
                  <span className="text-2xl">＋</span>
                  <span className="text-xs">Add more</span>
                </button>
              )}
            </div>
            <p className="mt-2.5 px-1 text-sm text-hint">
              {count} file{many ? "s" : ""} · {formatBytes(totalBytes)} of {formatBytes(me.maxTotalUploadBytes)}
              {many && " · sold together for one price"}
            </p>
          </div>
        ) : (
          <button onClick={() => inputRef.current?.click()} className="flex w-full flex-col items-center gap-2 px-4 py-10 text-center">
            <span className="text-4xl">📤</span>
            <span className="font-semibold">Choose photos or videos</span>
            <span className="text-sm text-hint">
              Up to {me.maxFiles} at once, sold together for one price · {formatBytes(me.maxUploadBytes)} each
            </span>
          </button>
        )}
      </Card>
      {fileError && <p className="-mt-2 px-1 text-sm text-danger">{fileError}</p>}

      <Card className="flex flex-col gap-4">
        <Field label="Title">
          <input className={inputClass} maxLength={120} placeholder="e.g. Sunset at Lekki beach" value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Description (optional)" hint={`${description.length}/600`}>
          <textarea
            className={`${inputClass} min-h-[84px] resize-none`}
            maxLength={600}
            placeholder="What will buyers get?"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        <Field label={many ? `Price for all ${count} files (₦)` : "Price (₦)"} hint={priceError ? <span className="text-danger">{priceError}</span> : undefined}>
          <div className="relative">
            <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-hint">₦</span>
            <input className={`${inputClass} pl-8`} inputMode="decimal" placeholder="1,000" value={price} onChange={(e) => setPrice(e.target.value)} />
          </div>
        </Field>

        {fees && !priceError && (
          <div className="rounded-xl bg-bg2 px-3.5 py-2">
            <Row label="Buyer pays" value={formatNaira(fees.totalKobo)} />
            <Row label={`Platform fee (${me.fees.percent}%, min ${formatNaira(me.fees.minFeeKobo)})`} value={formatNaira(fees.feeKobo)} />
            <Row label="You receive" value={formatNaira(fees.sellerNetKobo)} strong />
          </div>
        )}

        <Field
          label="Post to group"
          hint={me.groups.length === 0 ? "No connected groups. Add the bot to a group and run /setup, or open this from a group's “Sell” button." : undefined}
        >
          <select className={inputClass} value={group} onChange={(e) => setGroup(e.target.value)} disabled={me.groups.length === 0}>
            <option value="">Select a group</option>
            {me.groups.map((g) => (
              <option key={g.groupChatId} value={g.groupChatId}>
                {g.title}
              </option>
            ))}
          </select>
        </Field>
      </Card>

      <Card>
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--app-button)]"
            checked={owns}
            onChange={(e) => {
              haptic.select();
              setOwns(e.target.checked);
            }}
          />
          <span className="text-sm">
            <span className="font-semibold">{many ? "These photos and videos are my own." : "This photo or video is my own."}</span>{" "}
            <span className="text-hint">
              I created it and have the right to sell it. Stolen, copied or illegal content is removed and the seller is banned.
            </span>
          </span>
        </label>
      </Card>

      {uploading && (
        <Card className="!py-3">
          <div className="flex justify-between text-sm">
            <span>{progress! < 1 ? "Uploading…" : "Posting to group…"}</span>
            <span className="text-hint">{Math.round(progress! * 100)}%</span>
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-bg2">
            <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${Math.max(4, progress! * 100)}%` }} />
          </div>
        </Card>
      )}
      {submitError && <p className="px-1 text-sm text-danger">{submitError}</p>}

      <Button full className="py-4 text-base" disabled={!canSubmit} loading={uploading} onClick={submit}>
        {fees && !priceError ? `Post for ${formatNaira(fees.priceKobo)}` : "Post locked item"}
      </Button>
    </Page>
  );
}
