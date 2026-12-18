import { useEffect, useRef } from "react";
import { COPY } from "../lib/copy";
import { CloseIcon } from "./Icons";

function Rows({ rows }: { rows: readonly { label: string; keys: readonly string[]; note: string }[] }) {
  return (
    <dl className="help-list">
      {rows.map((row) => (
        <div key={row.label}>
          <dt>{row.label}</dt>
          <dd>
            {row.keys.map((key) => (
              <kbd key={key}>{key}</kbd>
            ))}
            {row.note ? <span>{row.note}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** 操作帮助：桌面与触屏两套说明。variant="portal" 是启动房间的操作。 */
export default function HelpOverlay({
  onClose,
  variant = "viewer",
}: {
  onClose: () => void;
  variant?: "viewer" | "portal";
}) {
  const portal = variant === "portal";
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  return (
    <div className="panel-backdrop" onClick={onClose}>
      <div
        className="panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-title"
        tabIndex={-1}
        ref={panelRef}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="panel-head">
          <h2 id="help-title">{COPY.help.title}</h2>
          <button type="button" className="hud-btn" onClick={onClose} aria-label={COPY.help.close}>
            <CloseIcon />
          </button>
        </div>
        <div className="help-group">
          <h3>{COPY.help.desktop}</h3>
          <Rows rows={portal ? COPY.help.portalRows : COPY.help.rows} />
        </div>
        <div className="help-group">
          <h3>{COPY.help.touch}</h3>
          <Rows rows={portal ? COPY.help.portalTouchRows : COPY.help.touchRows} />
        </div>
        {portal ? (
          <div className="help-group">
            <h3>{COPY.help.xr}</h3>
            <Rows rows={COPY.help.xrRows} />
          </div>
        ) : null}
        <p>{portal ? COPY.help.portalNote : COPY.help.note}</p>
      </div>
    </div>
  );
}
