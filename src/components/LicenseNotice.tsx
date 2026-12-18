import { useMemo } from "react";
import { COPY } from "../lib/copy";
import { SCENES, type Attribution } from "../lib/manifest";

interface Group {
  attribution: Attribution;
  titles: string[];
}

/** 内置素材的来源与许可提示（N6、R1.3）。按"来源 + 许可"归并，替换素材后文案自动跟随。 */
export default function LicenseNotice() {
  const groups = useMemo(() => {
    const map = new Map<string, Group>();
    for (const scene of SCENES) {
      const key = scene.attribution.sourceUrl + "|" + scene.attribution.licenseUrl;
      const group = map.get(key);
      if (group) group.titles.push(scene.title);
      else map.set(key, { attribution: scene.attribution, titles: [scene.title] });
    }
    return [...map.values()];
  }, []);

  if (groups.length === 0) return null;

  return (
    <aside className="license" aria-labelledby="license-title">
      <h2 id="license-title">{COPY.license.title}</h2>
      {groups.map((group) => (
        <p key={group.attribution.sourceUrl}>
          {COPY.license.intro(group.attribution.authors, group.titles.join("、"))}{" "}
          <a href={group.attribution.sourceUrl} target="_blank" rel="noreferrer noopener">
            {COPY.license.source}
          </a>
          {" · "}
          <a href={group.attribution.licenseUrl} target="_blank" rel="noreferrer noopener">
            {group.attribution.license}
          </a>
          {group.attribution.licenseTextUrl ? (
            <>
              {" · "}
              <a href={group.attribution.licenseTextUrl} target="_blank" rel="noreferrer noopener">
                {COPY.license.licenseText}
              </a>
            </>
          ) : null}
        </p>
      ))}
      <p>
        <strong>{COPY.license.nonCommercial}</strong>
      </p>
    </aside>
  );
}
