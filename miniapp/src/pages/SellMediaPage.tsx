import { useEffect, useMemo, useRef, useState } from "react";
import type { Navigate } from "../App";
import { Button, Card, CenterSpinner, ErrorNote, Field, inputClass, Page, Row } from "../components/ui";
import { apiGet, apiUpload, type Me } from "../lib/api";
import { breakdown, formatBytes, formatNaira, nairaToKobo } from "../lib/money";
import { haptic, WebApp } from "../lib/telegram";

export default function SellMediaPage({ navigate, groupChatId }: { navigate: Navigate; groupChatId?: string }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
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

  // Release object URLs.
  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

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

  const pickFile = (f: File | undefined) => {
    setFileError(null);
    if (!f) return;
    if (!f.type.startsWith("image/") && !f.type.startsWith("video/")) {
      setFileError("Choose a photo or video file.");
      haptic.error();
      return;
    }
    if (f.size > me.maxUploadBytes) {
      setFileError(`That file is ${formatBytes(f.size)}. The limit is ${formatBytes(me.maxUploadBytes)}.`);
      haptic.error();
      return;
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFile(f);
    setPreviewUrl(URL.createObjectURL(f));
    haptic.select();
  };

  const uploading = progress !== null;
  const canSubmit = Boolean(file && title.trim().length >= 2 && priceKobo && !priceError && group && owns && !uploading);

  const submit = async () => {
    if (!file || !priceKobo) return;
    setSubmitError(null);
    setProgress(0);
    const form = new FormData();
    form.append("title", title.trim());
    if (description.trim()) form.append("description", description.trim());
    form.append("priceNaira", (priceKobo / 100).toFixed(2));
    form.append("groupChatId", group);
    form.append("ownershipConfirmed", owns ? "true" : "false");
    form.append("file", file, file.name);
    try {
      await apiUpload("/media", form, (f) => setProgress(f));
      haptic.success();
      WebApp.showAlert("Posted! Your locked item is live in the group.", () => navigate({ name: "home" }));
    } catch (e) {
      haptic.error();
      setSubmitError((e as Error).message);
    } finally {
      setProgress(null);
    }
  };

  const isVideo = file?.type.startsWith("video/");

  return (
    <Page title="Sell Photo / Video" subtitle="Members see a blurred preview and pay to unlock the original.">
      <Card className="!p-0 overflow-hidden">
        <input
          ref={inputRef}
          type="file"
          accept="image/*,video/*"
          className="hidden"
          onChange={(e) => pickFile(e.target.files?.[0])}
        />
        {previewUrl ? (
          <div className="relative bg-black">
            {isVideo ? (
              <video src={previewUrl} className="max-h-80 w-full object-contain" controls playsInline muted />
            ) : (
              <img src={previewUrl} alt="Preview" className="max-h-80 w-full object-contain" />
            )}
            <div className="flex items-center justify-between bg-section px-4 py-2.5 text-sm">
              <span className="truncate text-hint">
                {file?.name} · {file && formatBytes(file.size)}
              </span>
              <Button variant="ghost" className="!px-2 !py-1 text-sm" disabled={uploading} onClick={() => inputRef.current?.click()}>
                Change
              </Button>
            </div>
          </div>
        ) : (
          <button onClick={() => inputRef.current?.click()} className="flex w-full flex-col items-center gap-2 px-4 py-10 text-center">
            <span className="text-4xl">📤</span>
            <span className="font-semibold">Choose photo or video</span>
            <span className="text-sm text-hint">Up to {formatBytes(me.maxUploadBytes)}</span>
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
        <Field label="Price (₦)" hint={priceError ? <span className="text-danger">{priceError}</span> : undefined}>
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
            <span className="font-semibold">This photo or video is my own.</span>{" "}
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
