import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import ConfirmDialog from "../components/ConfirmDialog";
import DropZone from "../components/DropZone";
import GalleryCard from "../components/GalleryCard";
import { BrandMark, UploadIcon } from "../components/Icons";
import LicenseNotice from "../components/LicenseNotice";
import UrlImport from "../components/UrlImport";
import { useFileDrop } from "../hooks/useFileDrop";
import { useOpenFile } from "../hooks/useOpenFile";
import { useSettings } from "../hooks/useSettings";
import { useTheme } from "../hooks/useTheme";
import { COPY } from "../lib/copy";
import { formatBytes } from "../lib/format";
import { SCENES } from "../lib/manifest";

/** 画廊页：示例空间、打开本地文件（按钮 / 拖放）、从 URL 打开、许可提示。 */
export default function HomePage() {
  const navigate = useNavigate();
  const [settings] = useSettings();
  useTheme(settings.theme);
  const openFile = useOpenFile();
  const dragging = useFileDrop(openFile.open);
  const [showUrl, setShowUrl] = useState(false);

  return (
    <div className="page">
      <header className="site-header container">
        <Link to="/" className="brand">
          <BrandMark className="brand-mark" />
          {COPY.site.name}
        </Link>
        <button type="button" className="btn btn-ghost" onClick={openFile.pick}>
          {COPY.nav.openFile}
        </button>
      </header>

      <main>
        <section className="container">
          <div className="hero">
            <p className="eyebrow">{COPY.site.eyebrow}</p>
            <h1>
              {COPY.site.headline[0]}
              <br />
              {COPY.site.headline[1]}
            </h1>
            <p className="lede">{COPY.site.lede}</p>
            <div className="hero-actions">
              <button type="button" className="btn btn-primary" onClick={openFile.pick}>
                <UploadIcon />
                {COPY.nav.openFile}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                aria-expanded={showUrl}
                onClick={() => setShowUrl((value) => !value)}
              >
                {COPY.nav.openUrl}
              </button>
            </div>
            {showUrl ? (
              <UrlImport
                onOpen={(url) =>
                  navigate("/space/remote?url=" + encodeURIComponent(url), { state: { from: "gallery" } })
                }
              />
            ) : null}
            <DropZone onPick={openFile.pick} />
            {openFile.error ? (
              <p className="hint hint-error" role="alert">
                {openFile.error.message}
                {openFile.error.detail ? "（" + openFile.error.detail + "）" : ""}
              </p>
            ) : null}
          </div>
        </section>

        <section className="section container" aria-labelledby="gallery-title">
          <div className="section-head">
            <h2 id="gallery-title">{COPY.gallery.title}</h2>
            <span className="count">{COPY.gallery.count(SCENES.length)}</span>
          </div>
          {SCENES.length === 0 ? (
            <div className="empty">
              <p>{COPY.gallery.emptyTitle}</p>
              <p className="hint">{COPY.gallery.emptyHint}</p>
            </div>
          ) : (
            <div className="grid">
              {SCENES.map((scene) => (
                <GalleryCard key={scene.id} scene={scene} />
              ))}
            </div>
          )}
        </section>

        <div className="container">
          <LicenseNotice />
        </div>
      </main>

      <footer className="site-footer container">
        <span>{COPY.footer.note}</span>
        <span>{COPY.site.name}</span>
      </footer>

      <input {...openFile.inputProps} />
      <ConfirmDialog
        open={openFile.large !== null}
        title={COPY.confirm.largeTitle}
        body={openFile.large ? COPY.confirm.largeBody(formatBytes(openFile.large.size)) : ""}
        confirmLabel={COPY.confirm.continue}
        onConfirm={openFile.confirmLarge}
        onCancel={openFile.cancelLarge}
      />
      {dragging ? <div className="drop-overlay is-page">{COPY.drop.overlay}</div> : null}
    </div>
  );
}
