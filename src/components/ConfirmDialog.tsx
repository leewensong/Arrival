import { useEffect, useRef } from "react";
import { COPY } from "../lib/copy";

interface Props {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  /** panel：查看器里的深色玻璃样式；dialog：首页的主题样式 */
  variant?: "panel" | "dialog";
}

/** 确认对话框：默认聚焦在确认按钮上，Esc 取消。 */
export default function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  onConfirm,
  onCancel,
  variant = "dialog",
}: Props) {
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) confirmRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onCancel]);

  if (!open) return null;

  const backdrop = variant === "panel" ? "panel-backdrop" : "modal-backdrop";
  const box = variant === "panel" ? "panel" : "dialog";
  const secondary = variant === "panel" ? "hud-btn-text" : "btn btn-secondary";
  const primary = variant === "panel" ? "hud-btn-text is-primary" : "btn btn-primary";

  return (
    <div className={backdrop} onClick={onCancel}>
      <div
        className={box}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-body"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="confirm-title">{title}</h2>
        <p id="confirm-body">{body}</p>
        <div className="dialog-actions">
          <button type="button" className={secondary} onClick={onCancel}>
            {COPY.confirm.cancel}
          </button>
          <button type="button" ref={confirmRef} className={primary} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
