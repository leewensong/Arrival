import { clamp, type Vec3 } from "./pose";

export interface Bounds {
  min: Vec3;
  max: Vec3;
}

export function boundsSize(b: Bounds): Vec3 {
  return [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
}

export function boundsCenter(b: Bounds): Vec3 {
  return [
    (b.min[0] + b.max[0]) / 2,
    (b.min[1] + b.max[1]) / 2,
    (b.min[2] + b.max[2]) / 2,
  ];
}

/** XZ 平面的对角线长度。 */
export function horizontalDiagonal(b: Bounds): number {
  const s = boundsSize(b);
  return Math.hypot(s[0], s[2]);
}

export function isValidBounds(b: Bounds): boolean {
  return (
    b.min.every(Number.isFinite) &&
    b.max.every(Number.isFinite) &&
    b.min[0] <= b.max[0] &&
    b.min[1] <= b.max[1] &&
    b.min[2] <= b.max[2]
  );
}

/** 各方向向外扩 ratio × 该方向边长；退化（边长为 0）的方向按最长边计算（R2.9）。 */
export function expandBounds(b: Bounds, ratio: number): Bounds {
  const s = boundsSize(b);
  const longest = Math.max(s[0], s[1], s[2]);
  const margin = (i: number) => (s[i] > 0 ? s[i] * ratio : longest * ratio);
  return {
    min: [b.min[0] - margin(0), b.min[1] - margin(1), b.min[2] - margin(2)],
    max: [b.max[0] + margin(0), b.max[1] + margin(1), b.max[2] + margin(2)],
  };
}

export function clampToBounds(p: Vec3, b: Bounds): Vec3 {
  return [
    clamp(p[0], b.min[0], b.max[0]),
    clamp(p[1], b.min[1], b.max[1]),
    clamp(p[2], b.min[2], b.max[2]),
  ];
}

/**
 * 自动估算视角高度（场景单位）。
 * COLMAP 重建没有真实尺度，这里只让相机落在"看起来像人眼"的高度：
 * 约为水平对角线的 20%，并限制在竖向范围的 45% 以内。
 */
export function estimateEyeHeight(b: Bounds): number {
  const diag = horizontalDiagonal(b);
  if (!(diag > 0)) return 1;
  const lower = 0.02 * diag;
  const upper = Math.max(lower, 0.45 * (b.max[1] - b.min[1]));
  return clamp(0.2 * diag, lower, upper);
}
