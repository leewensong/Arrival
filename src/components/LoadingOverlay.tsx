import { useEffect, useState } from "react";
import type { ViewerStatus } from "../hooks/useViewer";
import { COPY } from "../lib/copy";
import { formatBytes } from "../lib/format";

interface Props {
  status: ViewerStatus;
  progress: { loaded: number; total: number | undefined } | null;
  title: string;
  onCancel: () => void;
}

/** 加载遮罩：场景名、进度与取消（R4.1–R4.4）。就绪后 1 秒内淡出。 */
export default function LoadingOverlay({ status, progress, title, onCancel }: Props) {
  const [phase, setPhase] = useState<"shown" | "fading" | "gone">("shown");

  useEffect(() => {
    if (status === "ready" || status === "error" || status === "cancelled") {
      setPhase("fading");
      const timer = window.setTimeout(() => setPhase("gone"), 450);
      return () => window.clearTimeout(timer);
    }
    setPhase("shown");
  }, [status]);

  if (phase === "gone") return null;

  const fraction = progress?.total ? Math.min(1, progress.loaded / progress.total) : null;
  const stage =
    status === "fetching"
      ? fraction !== null
        ? COPY.viewer.loading.fetching + " " + Math.round(fraction * 100) + "%"
        : COPY.viewer.loading.fetching + " " + formatBytes(progress?.loaded ?? 0)
      : status === "decoding"
        ? COPY.viewer.loading.decoding
        : status === "analyzing"
          ? COPY.viewer.loading.analyzing
          : COPY.viewer.loading.preparing;

  return (
    <div className={"overlay" + (phase === "fading" ? " is-fading" : "")} role="status" aria-live="polite">
      <div className="loader panel">
        <p className="loader-title">{title}</p>
        <div
          className={"progress" + (fraction === null ? " is-indeterminate" : "")}
          role="progressbar"
          aria-label={stage}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={fraction !== null ? Math.round(fraction * 100) : undefined}
        >
          <div className="progress-bar" style={fraction !== null ? { transform: "scaleX(" + fraction + ")" } : undefined} />
        </div>
        <p className="loader-stage">{stage}</p>
        <button type="button" className="hud-btn-text" onClick={onCancel}>
          {COPY.viewer.loading.cancel}
        </button>
      </div>
    </div>
  );
}
