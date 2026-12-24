import { useEffect, useState, type ReactNode } from "react";
import { Button, inputClass } from "./ui";

/** Bottom sheet with a text field: used for refund reasons, ban reasons, disputes, notes. */
export function PromptSheet({
  open,
  title,
  description,
  placeholder,
  confirmLabel,
  danger,
  minLength = 0,
  initial = "",
  extra,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description?: ReactNode;
  placeholder?: string;
  confirmLabel: string;
  danger?: boolean;
  minLength?: number;
  initial?: string;
  extra?: ReactNode;
  onConfirm: (text: string) => Promise<void> | void;
  onClose: () => void;
}) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setText(initial);
      setError(null);
    }
  }, [open, initial]);

  if (!open) return null;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(text.trim());
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40" onClick={busy ? undefined : onClose}>
      <div
        className="w-full max-w-xl rounded-t-3xl bg-section p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-hint/40" />
        <h2 className="text-lg font-semibold">{title}</h2>
        {description && <div className="mt-1 text-sm text-hint">{description}</div>}
        <textarea
          autoFocus
          className={`${inputClass} mt-4 min-h-[96px] resize-none`}
          placeholder={placeholder}
          value={text}
          maxLength={1000}
          onChange={(e) => setText(e.target.value)}
        />
        {extra}
        {error && <p className="mt-2 text-sm text-danger">{error}</p>}
        <div className="mt-4 flex gap-2">
          <Button variant="secondary" className="flex-1" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            className={`flex-1 ${danger ? "!bg-danger !text-white" : ""}`}
            loading={busy}
            disabled={text.trim().length < minLength}
            onClick={submit}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Pick one option from a list (e.g. report reasons). */
export function ChoiceSheet({
  open,
  title,
  options,
  onPick,
  onClose,
}: {
  open: boolean;
  title: string;
  options: string[];
  onPick: (option: string) => Promise<void> | void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40" onClick={onClose}>
      <div className="w-full max-w-xl rounded-t-3xl bg-section p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]" onClick={(e) => e.stopPropagation()}>
        <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-hint/40" />
        <h2 className="mb-3 text-lg font-semibold">{title}</h2>
        <div className="flex flex-col gap-2">
          {options.map((o) => (
            <Button
              key={o}
              variant="secondary"
              full
              className="!justify-start"
              loading={busy === o}
              disabled={busy !== null}
              onClick={async () => {
                setBusy(o);
                try {
                  await onPick(o);
                  onClose();
                } finally {
                  setBusy(null);
                }
              }}
            >
              {o}
            </Button>
          ))}
          <Button variant="ghost" full onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </div>
  );
}
