import { useState, type FormEvent } from "react";
import { COPY } from "../lib/copy";
import { toSceneError } from "../lib/errors";
import { parseRemoteUrl } from "../lib/sceneSource";

/** 从 URL 打开远程场景：只接受 http / https（R5.2）。 */
export default function UrlImport({ onOpen }: { onOpen: (url: string) => void }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    try {
      onOpen(parseRemoteUrl(value));
    } catch (caught) {
      setError(toSceneError(caught).message);
    }
  };

  return (
    <form className="url-import" onSubmit={submit} noValidate>
      <label htmlFor="scene-url">{COPY.url.label}</label>
      <div className="url-row">
        <input
          id="scene-url"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder={COPY.url.placeholder}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            if (error) setError(null);
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby="scene-url-hint"
        />
        <button type="submit" className="btn btn-primary">
          {COPY.url.submit}
        </button>
      </div>
      <p id="scene-url-hint" className={error ? "hint hint-error" : "hint"} role={error ? "alert" : undefined}>
        {error ?? COPY.url.hint}
      </p>
    </form>
  );
}
