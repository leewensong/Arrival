import { useState } from "react";
import { Link } from "react-router-dom";
import { COPY } from "../lib/copy";
import { formatBytes } from "../lib/format";
import type { SceneManifestEntry } from "../lib/manifest";

/** 画廊卡片：封面、标题、简介、格式、splat 数与体积（R1.1）。整张卡片是一个链接，键盘可用（R1.7）。 */
export default function GalleryCard({ scene }: { scene: SceneManifestEntry }) {
  const [posterFailed, setPosterFailed] = useState(false);

  return (
    <Link to={"/space/" + scene.id} className="card" state={{ from: "gallery" }}>
      <div className="card-media">
        {posterFailed ? (
          <span className="card-fallback" aria-hidden="true">
            {scene.title.slice(0, 1)}
          </span>
        ) : (
          <img src={scene.poster} alt="" loading="lazy" decoding="async" onError={() => setPosterFailed(true)} />
        )}
        <span className="card-badge">{COPY.gallery.category[scene.category]}</span>
      </div>
      <div className="card-body">
        <h3 className="card-title">{scene.title}</h3>
        <p className="card-summary">{scene.summary}</p>
        <dl className="card-meta">
          <div>
            <dt className="sr-only">{COPY.gallery.format}</dt>
            <dd>.{scene.fileType}</dd>
          </div>
          <div>
            <dt className="sr-only">{COPY.gallery.splats}</dt>
            <dd>
              <b>{scene.splatCount.toLocaleString("en-US")}</b> splats
            </dd>
          </div>
          <div>
            <dt className="sr-only">{COPY.gallery.size}</dt>
            <dd>
              <b>{formatBytes(scene.bytes)}</b>
            </dd>
          </div>
        </dl>
      </div>
    </Link>
  );
}
