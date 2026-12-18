import { COPY } from "../lib/copy";

export interface ErrorAction {
  label: string;
  onClick: () => void;
  primary?: boolean;
}

interface Props {
  message: string;
  detail?: string;
  actions: ErrorAction[];
}

/** 加载失败时的说明与操作（R3.8、R4.5）。 */
export default function ErrorView({ message, detail, actions }: Props) {
  return (
    <div className="error-view" role="alert">
      <div className="error-card panel">
        <h1>{COPY.viewer.error.title}</h1>
        <p>{message}</p>
        {detail ? (
          <details>
            <summary>{COPY.viewer.error.detail}</summary>
            <pre>{detail}</pre>
          </details>
        ) : null}
        <div className="error-actions">
          {actions.map((action) => (
            <button
              key={action.label}
              type="button"
              className={"hud-btn-text" + (action.primary ? " is-primary" : "")}
              onClick={action.onClick}
            >
              {action.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
