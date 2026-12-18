import { describe, expect, it } from "vitest";
import { SCENES, getScene, validateManifest } from "../manifest";
import type { SceneManifestEntry } from "../manifest";

const base: SceneManifestEntry = {
  id: "demo",
  title: "示例",
  summary: "",
  category: "indoor",
  url: "/samples/demo.splat",
  poster: "/posters/demo.jpg",
  fileType: "splat",
  flipY: true,
  splatCount: 10,
  bytes: 320,
  attribution: {
    dataset: "d",
    authors: "a",
    sourceUrl: "https://example.com",
    license: "l",
    licenseUrl: "https://example.com/license",
    note: "",
  },
};

describe("manifest", () => {
  it("内置清单通过校验", () => {
    expect(validateManifest(SCENES)).toEqual([]);
    expect(SCENES.length).toBeGreaterThanOrEqual(3);
  });

  it("getScene", () => {
    expect(getScene("room")?.id).toBe("room");
    expect(getScene("nope")).toBeUndefined();
  });

  it("发现重复 id、非法路径、计数与体积不一致、缺少许可", () => {
    const problems = validateManifest([
      base,
      { ...base, url: "https://cdn.example.com/a.splat", bytes: 321 },
      { ...base, id: "demo", splatCount: 0, attribution: { ...base.attribution, license: "" } },
    ]);
    expect(problems.some((p) => p.includes("id 重复"))).toBe(true);
    expect(problems.some((p) => p.includes("站内路径"))).toBe(true);
    expect(problems.some((p) => p.includes("× 32"))).toBe(true);
    expect(problems.some((p) => p.includes("splatCount"))).toBe(true);
    expect(problems.some((p) => p.includes("许可"))).toBe(true);
  });
});
