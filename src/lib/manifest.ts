import generated from "./samples.generated.json";
import { isValidBounds, type Bounds } from "./bounds";
import { SPLAT_RECORD_BYTES } from "./format";

export type SceneCategory = "indoor" | "outdoor" | "object";

export interface Attribution {
  dataset: string;
  authors: string;
  sourceUrl: string;
  license: string;
  licenseUrl: string;
  /** 站内许可全文的地址（可选） */
  licenseTextUrl?: string;
  /** 素材做了什么处理 */
  note: string;
}

export interface SceneManifestEntry {
  /** 路由参数，例如 /space/room */
  id: string;
  title: string;
  summary: string;
  category: SceneCategory;
  /** 场景文件地址（站内） */
  url: string;
  /** 封面图 */
  poster: string;
  fileType: "splat";
  /** 是否绕 X 轴翻转 180° */
  flipY: boolean;
  /**
   * 翻转之后额外施加的旋转（四元数 x, y, z, w）：把场景的上方向转到 +Y。
   * COLMAP 重建未必对齐重力，倾斜的场景无法贴地行走。
   * 由 scripts/analyze-sample.mjs --fit-plane 计算。
   */
  alignQuat?: [number, number, number, number];
  /** 可走范围；缺省时由地面高度图自动得出。 */
  walkBounds?: Bounds;
  /**
   * 室内平整地面的高度（世界坐标）。指定后漫游时直接用它，不再跟随逐格地面图：
   * 家具顶面、地板破洞都不会让相机上下颠簸。
   */
  floorY?: number;
  splatCount: number;
  bytes: number;
  /** 视角高度（场景单位）；缺省时自动估算 */
  eyeHeight?: number;
  /** 起始位姿；缺省时自动选择 */
  start?: { position: [number, number, number]; yawDeg: number; pitchDeg: number };
  attribution: Attribution;
}

const INRIA: Attribution = {
  dataset: "3D Gaussian Splatting 数据集",
  authors: "Kerbl, Kopanas, Leimkühler, Drettakis（Inria / MPII）",
  sourceUrl: "https://repo-sam.inria.fr/fungraph/3d-gaussian-splatting/",
  license: "Gaussian-Splatting License（仅限非商业用途）",
  licenseUrl: "https://github.com/graphdeco-inria/gaussian-splatting/blob/main/LICENSE.md",
  licenseTextUrl: "/samples/LICENSE-Gaussian-Splatting.md",
  note: "经 cakewalk/splat-data 转换为 .splat，保留最重要的 50 万个 splat。",
};

/** 内置示例。体积与 splat 数来自 scripts/prepare-samples.mjs 生成的 JSON。 */
export const SCENES: readonly SceneManifestEntry[] = [
  {
    id: "room",
    title: "房间",
    summary: "室内场景，适合体验贴地行走与环顾。",
    category: "indoor",
    url: "/samples/room.splat",
    poster: "/posters/room.jpg",
    fileType: "splat",
    flipY: true,
    alignQuat: [-0.25757, -0.003574, 0.024487, 0.965943],
    eyeHeight: 4.0,
    floorY: -3.7,
    start: { position: [0.8, 0.3, 6.0], yawDeg: 0, pitchDeg: 0 },
    walkBounds: { min: [-3.0, -4.5, -5.2], max: [3.9, 3.0, 7.8] },
    splatCount: generated.room.splatCount,
    bytes: generated.room.bytes,
    attribution: { ...INRIA, note: "extra 数据集的 room 场景。" + INRIA.note },
  },
  {
    id: "garden",
    title: "花园",
    summary: "室外场景：草坪、房屋与池塘，可以绕着走。",
    category: "outdoor",
    url: "/samples/garden.splat",
    poster: "/posters/garden.jpg",
    fileType: "splat",
    flipY: true,
    alignQuat: [-0.357927, -0.000078, 0.00413, 0.93374],
    eyeHeight: 4.0,
    // 略微下压：重建里没有天空，水平视角会在画面上方留出一大片黑
    start: { position: [2, 0.9, -6], yawDeg: 135, pitchDeg: -8 },
    // 草坪与房屋前的空地；自动得出的范围会覆盖远处的树篱，相机走进去会被抬高
    walkBounds: { min: [-13, -8, -14], max: [14, 9, 5] },
    splatCount: generated.garden.splatCount,
    bytes: generated.garden.bytes,
    attribution: { ...INRIA, note: "extra 数据集的 garden 场景。" + INRIA.note },
  },
  {
    id: "bicycle",
    title: "林荫草地",
    summary: "室外场景：树荫下的草地与小路，可以绕着走。",
    category: "outdoor",
    url: "/samples/bicycle.splat",
    poster: "/posters/bicycle.jpg",
    fileType: "splat",
    flipY: true,
    alignQuat: [-0.123284, 0.000248, -0.006738, 0.992349],
    eyeHeight: 3.5,
    start: { position: [-4, 1.85, -8], yawDeg: 180, pitchDeg: 0 },
    // 草地与小路；自动得出的范围包含四周的树篱
    walkBounds: { min: [-17, -3, -10], max: [6, 8, 9] },
    splatCount: generated.bicycle.splatCount,
    bytes: generated.bicycle.bytes,
    attribution: { ...INRIA, note: "extra 数据集的 bicycle 场景。" + INRIA.note },
  },
];

export function getScene(id: string): SceneManifestEntry | undefined {
  return SCENES.find((scene) => scene.id === id);
}

/** 校验清单，返回问题列表（空数组表示通过）。 */
export function validateManifest(entries: readonly SceneManifestEntry[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const label = entry.id || "(缺少 id)";
    if (!entry.id) problems.push("存在缺少 id 的条目");
    if (seen.has(entry.id)) problems.push(label + ": id 重复");
    seen.add(entry.id);
    if (!entry.title) problems.push(label + ": 缺少标题");
    if (!entry.url.startsWith("/")) problems.push(label + ": url 必须是站内路径");
    if (!entry.poster.startsWith("/")) problems.push(label + ": poster 必须是站内路径");
    if (!Number.isInteger(entry.splatCount) || entry.splatCount <= 0) {
      problems.push(label + ": splatCount 必须是正整数");
    }
    if (!Number.isInteger(entry.bytes) || entry.bytes <= 0) {
      problems.push(label + ": bytes 必须是正整数");
    } else if (entry.fileType === "splat" && entry.bytes !== entry.splatCount * SPLAT_RECORD_BYTES) {
      problems.push(label + ": bytes 应等于 splatCount × 32");
    }
    if (!entry.attribution.license || !entry.attribution.licenseUrl) {
      problems.push(label + ": 缺少许可信息");
    }
    if (entry.floorY !== undefined && !Number.isFinite(entry.floorY)) {
      problems.push(label + ": floorY 必须是有限数值");
    }
    if (entry.walkBounds && !isValidBounds(entry.walkBounds)) {
      problems.push(label + ": walkBounds 不是合法的包围盒");
    }
    if (entry.alignQuat) {
      const [x, y, z, w] = entry.alignQuat;
      const length = Math.hypot(x, y, z, w);
      if (![x, y, z, w].every(Number.isFinite) || Math.abs(length - 1) > 1e-3) {
        problems.push(label + ": alignQuat 必须是单位四元数");
      }
    }
  }
  return problems;
}
