import { estimateEyeHeight, type Bounds } from "./bounds";
import { clamp } from "./pose";

/** 采样数组的步长：x, y, z, opacity。 */
export const SAMPLE_STRIDE = 4;

/**
 * 地面坡度超过这个角度就不适合贴地行走（R2.8）。
 * COLMAP 重建常常没有对齐重力，倾斜的"地面"走起来像爬坡，应改用飞行模式。
 */
export const MAX_WALK_TILT_DEG = 12;

export interface FloorMapOptions {
  /** 最长边大致分成多少格（默认 128）。 */
  targetCells?: number;
  /** 单轴格数上限（默认 256）。 */
  maxCells?: number;
  /** 竖向直方图的桶数（默认 64）。 */
  bins?: number;
  /** 一格至少多少个样本才给出地面高度（默认 6）。 */
  minCellSamples?: number;
  /** 忽略不透明度低于该值的样本（默认 0.1）。 */
  minOpacity?: number;
  /** 地面桶的计数需达到该格峰值桶的多少比例（默认 0.2）。 */
  peakRatio?: number;
  /** 比周围高出多少算"桌面 / 沙发"，需要吸附到周围地面（默认 0.25 × 估算视角高度）。 */
  stepHeight?: number;
}

export interface FloorMap {
  originX: number;
  originZ: number;
  cell: number;
  cols: number;
  rows: number;
  /** 每格地面高度（世界坐标）；NaN 表示没有数据。 */
  heights: Float32Array;
  /** 每格 × 每桶的样本计数，供遮挡判断使用。 */
  histogram: Uint32Array;
  /** 每格的样本总数。 */
  totals: Uint32Array;
  minY: number;
  binHeight: number;
  bins: number;
  /** 有地面高度的格子占比。 */
  validRatio: number;
  /** 有效格子地面高度的极差。 */
  heightRange: number;
  extentY: number;
  /** 落在主导地面平面上的格子的高度范围。 */
  inlierMin: number;
  inlierMax: number;
  /** 可走高度带：平面内的高度范围外扩一个台阶高度，漫游时地面高度夹在这里。 */
  bandMin: number;
  bandMax: number;
  /** 落在主导地面平面上的格子占全部格子的比例。 */
  inlierRatio: number;
  /** 拟合地面的坡度（度）；0 表示水平。 */
  tiltDeg: number;
  /** 可走区域：有效且在高度带内的格子的包围盒（XZ），Y 为高度带；没有则 null。 */
  walkBounds: Bounds | null;
}

function clampInt(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : Math.floor(value);
}

export function emptyFloorMap(): FloorMap {
  return {
    originX: 0,
    originZ: 0,
    cell: 1,
    cols: 1,
    rows: 1,
    heights: new Float32Array([NaN]),
    histogram: new Uint32Array(0),
    totals: new Uint32Array(1),
    minY: 0,
    binHeight: 0,
    bins: 0,
    validRatio: 0,
    heightRange: 0,
    extentY: 0,
    inlierMin: 0,
    inlierMax: 0,
    bandMin: 0,
    bandMax: 0,
    inlierRatio: 0,
    tiltDeg: 0,
    walkBounds: null,
  };
}

interface Plane {
  /** 平面 y = a·x + b·z + c 的系数。 */
  a: number;
  b: number;
  c: number;
}

/** 可复现的伪随机数：RANSAC 每次给出相同结果。 */
function mulberry32(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 最小二乘拟合 y = a·x + b·z + c（先减去质心以改善条件数）。 */
function fitPlane(
  xs: Float64Array,
  ys: Float64Array,
  zs: Float64Array,
  mask: Uint8Array,
): Plane {
  let n = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < xs.length; i++) {
    if (!mask[i]) continue;
    n++;
    cx += xs[i];
    cy += ys[i];
    cz += zs[i];
  }
  if (n < 3) return { a: 0, b: 0, c: n > 0 ? cy / n : 0 };
  cx /= n;
  cy /= n;
  cz /= n;

  let sxx = 0;
  let sxz = 0;
  let szz = 0;
  let sxy = 0;
  let szy = 0;
  for (let i = 0; i < xs.length; i++) {
    if (!mask[i]) continue;
    const x = xs[i] - cx;
    const y = ys[i] - cy;
    const z = zs[i] - cz;
    sxx += x * x;
    sxz += x * z;
    szz += z * z;
    sxy += x * y;
    szy += z * y;
  }
  // 中心化后法方程为 [sxx sxz; sxz szz]·[a b]ᵀ = [sxy szy]ᵀ
  const det = sxx * szz - sxz * sxz;
  if (Math.abs(det) < 1e-12) return { a: 0, b: 0, c: cy };
  const a = (sxy * szz - szy * sxz) / det;
  const b = (szy * sxx - sxy * sxz) / det;
  return { a, b, c: cy - a * cx - b * cz };
}

/**
 * 由 splat 采样（世界坐标）估计地面高度图。
 *
 * 1. 在包围盒 XZ 平面铺网格，每格把样本按 Y 分桶。
 * 2. 每格取"自下而上第一个计数足够大的桶"作为地面：地面通常是最低的大面积水平面。
 * 3. 明显高于周围低分位水平的格子（桌面、沙发）吸附到周围水平。
 * 4. 3×3 中值滤波去掉孤立尖刺。
 * 5. 用 RANSAC 拟合占主导的地面平面，得到坡度、可走区域与高度带。
 */
export function buildFloorMap(
  samples: Float32Array,
  bounds: Bounds,
  options: FloorMapOptions = {},
): FloorMap {
  const targetCells = options.targetCells ?? 128;
  const maxCells = options.maxCells ?? 256;
  const bins = options.bins ?? 64;
  const minCellSamples = options.minCellSamples ?? 6;
  const minOpacity = options.minOpacity ?? 0.1;
  const peakRatio = options.peakRatio ?? 0.2;

  const sizeX = bounds.max[0] - bounds.min[0];
  const sizeY = bounds.max[1] - bounds.min[1];
  const sizeZ = bounds.max[2] - bounds.min[2];
  const longest = Math.max(sizeX, sizeZ);
  if (!(longest > 0) || !(sizeY > 0)) return emptyFloorMap();

  const cell = longest / targetCells;
  const cols = clampInt(Math.ceil(sizeX / cell), 1, maxCells);
  const rows = clampInt(Math.ceil(sizeZ / cell), 1, maxCells);
  const binHeight = sizeY / bins;
  const cellCount = cols * rows;
  const histogram = new Uint32Array(cellCount * bins);
  const sums = new Float32Array(cellCount * bins);
  const totals = new Uint32Array(cellCount);

  for (let i = 0; i + 3 < samples.length; i += SAMPLE_STRIDE) {
    const opacity = samples[i + 3];
    if (!(opacity >= minOpacity)) continue;
    const x = samples[i];
    const y = samples[i + 1];
    const z = samples[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    const col = clampInt((x - bounds.min[0]) / cell, 0, cols - 1);
    const row = clampInt((z - bounds.min[2]) / cell, 0, rows - 1);
    const bin = clampInt((y - bounds.min[1]) / binHeight, 0, bins - 1);
    const slot = (row * cols + col) * bins + bin;
    histogram[slot]++;
    sums[slot] += y;
    totals[row * cols + col]++;
  }

  // 1) 每格的地面候选
  const raw = new Float32Array(cellCount).fill(NaN);
  for (let idx = 0; idx < cellCount; idx++) {
    if (totals[idx] < minCellSamples) continue;
    const base = idx * bins;
    let peak = 0;
    for (let b = 0; b < bins; b++) {
      if (histogram[base + b] > peak) peak = histogram[base + b];
    }
    const threshold = Math.max(3, peak * peakRatio);
    for (let b = 0; b < bins; b++) {
      if (histogram[base + b] >= threshold) {
        raw[idx] = sums[base + b] / histogram[base + b];
        break;
      }
    }
  }

  // 2) 邻域一致性：比 5×5 邻域的低分位高出 stepHeight 的格子，吸附到该低分位
  const stepHeight = options.stepHeight ?? 0.25 * estimateEyeHeight(bounds);
  const snapped = new Float32Array(raw);
  if (stepHeight > 0) {
    const window: number[] = [];
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const own = raw[row * cols + col];
        if (Number.isNaN(own)) continue;
        window.length = 0;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const r = row + dr;
            const c = col + dc;
            if (r < 0 || c < 0 || r >= rows || c >= cols) continue;
            const v = raw[r * cols + c];
            if (!Number.isNaN(v)) window.push(v);
          }
        }
        if (window.length < 3) continue;
        window.sort((a, b) => a - b);
        const lowerQuartile = window[Math.floor(0.25 * (window.length - 1))];
        if (own > lowerQuartile + stepHeight) snapped[row * cols + col] = lowerQuartile;
      }
    }
  }

  // 3) 3×3 中值滤波
  const heights = new Float32Array(cellCount);
  const neighbours: number[] = [];
  let valid = 0;
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const own = snapped[row * cols + col];
      if (Number.isNaN(own)) {
        heights[row * cols + col] = NaN;
        continue;
      }
      neighbours.length = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const r = row + dr;
          const c = col + dc;
          if (r < 0 || c < 0 || r >= rows || c >= cols) continue;
          const v = snapped[r * cols + c];
          if (!Number.isNaN(v)) neighbours.push(v);
        }
      }
      neighbours.sort((a, b) => a - b);
      const h = neighbours[Math.floor(neighbours.length / 2)];
      heights[row * cols + col] = h;
      valid++;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
  }

  const map: FloorMap = {
    originX: bounds.min[0],
    originZ: bounds.min[2],
    cell,
    cols,
    rows,
    heights,
    histogram,
    totals,
    minY: bounds.min[1],
    binHeight,
    bins,
    validRatio: valid / cellCount,
    heightRange: valid > 0 ? maxH - minH : 0,
    extentY: sizeY,
    inlierMin: 0,
    inlierMax: 0,
    bandMin: 0,
    bandMax: 0,
    inlierRatio: 0,
    tiltDeg: 0,
    walkBounds: null,
  };
  if (valid === 0) return map;

  // 4) 地面平面（RANSAC）、可走区域与高度带
  const xs = new Float64Array(valid);
  const ys = new Float64Array(valid);
  const zs = new Float64Array(valid);
  const cellCols = new Int32Array(valid);
  const cellRows = new Int32Array(valid);
  {
    let index = 0;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const h = heights[row * cols + col];
        if (Number.isNaN(h)) continue;
        xs[index] = bounds.min[0] + (col + 0.5) * cell;
        ys[index] = h;
        zs[index] = bounds.min[2] + (row + 0.5) * cell;
        cellCols[index] = col;
        cellRows[index] = row;
        index++;
      }
    }
  }

  // 远处漂浮点堆出来的"假地面"格子可能占相当比例，最小二乘会被带偏，所以用 RANSAC 找占主导的平面
  const diagonal = Math.hypot(cols * cell, rows * cell);
  const tolerance = Math.max(2 * binHeight, 0.03 * diagonal);
  const random = mulberry32(0x5eed);
  const stride = Math.max(1, Math.floor(valid / 1200));
  let bestCount = -1;
  let bestNx = 0;
  let bestNy = 1;
  let bestNz = 0;
  let bestD = 0;
  for (let iteration = 0; iteration < 300; iteration++) {
    const i = Math.floor(random() * valid);
    const j = Math.floor(random() * valid);
    const k = Math.floor(random() * valid);
    const ux = xs[j] - xs[i];
    const uy = ys[j] - ys[i];
    const uz = zs[j] - zs[i];
    const vx = xs[k] - xs[i];
    const vy = ys[k] - ys[i];
    const vz = zs[k] - zs[i];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-9) continue;
    nx /= length;
    ny /= length;
    nz /= length;
    if (ny < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    // 坡度超过 60° 的不像地面
    if (ny < 0.5) continue;
    const d = nx * xs[i] + ny * ys[i] + nz * zs[i];
    let inliers = 0;
    for (let s = 0; s < valid; s += stride) {
      if (Math.abs(nx * xs[s] + ny * ys[s] + nz * zs[s] - d) <= tolerance) inliers++;
    }
    if (inliers > bestCount) {
      bestCount = inliers;
      bestNx = nx;
      bestNy = ny;
      bestNz = nz;
      bestD = d;
    }
  }

  if (bestCount >= 0) {
    const mask = new Uint8Array(valid);
    let inliers = 0;
    let inlierMin = Number.POSITIVE_INFINITY;
    let inlierMax = Number.NEGATIVE_INFINITY;
    let minCol = cols;
    let maxCol = -1;
    let minRow = rows;
    let maxRow = -1;
    for (let s = 0; s < valid; s++) {
      if (Math.abs(bestNx * xs[s] + bestNy * ys[s] + bestNz * zs[s] - bestD) > tolerance) continue;
      mask[s] = 1;
      inliers++;
      if (ys[s] < inlierMin) inlierMin = ys[s];
      if (ys[s] > inlierMax) inlierMax = ys[s];
      if (cellCols[s] < minCol) minCol = cellCols[s];
      if (cellCols[s] > maxCol) maxCol = cellCols[s];
      if (cellRows[s] < minRow) minRow = cellRows[s];
      if (cellRows[s] > maxRow) maxRow = cellRows[s];
    }
    // 在内点上重新做最小二乘，得到更精确的坡度
    const plane = fitPlane(xs, ys, zs, mask);
    map.tiltDeg = (Math.atan(Math.hypot(plane.a, plane.b)) * 180) / Math.PI;
    map.inlierMin = inlierMin;
    map.inlierMax = inlierMax;
    map.bandMin = inlierMin - stepHeight;
    map.bandMax = inlierMax + stepHeight;
    map.inlierRatio = inliers / cellCount;
    map.walkBounds = {
      min: [bounds.min[0] + minCol * cell, map.bandMin, bounds.min[2] + minRow * cell],
      max: [bounds.min[0] + (maxCol + 1) * cell, map.bandMax, bounds.min[2] + (maxRow + 1) * cell],
    };
  }

  return map;
}

/** 最近的 3 圈内离 (col, row) 最近的有效格高度；找不到返回 undefined。 */
export function nearestValidHeight(
  map: FloorMap,
  col: number,
  row: number,
  maxRings: number,
): number | undefined {
  for (let ring = 1; ring <= maxRings; ring++) {
    let best: number | undefined;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let dr = -ring; dr <= ring; dr++) {
      for (let dc = -ring; dc <= ring; dc++) {
        if (Math.max(Math.abs(dr), Math.abs(dc)) !== ring) continue;
        const r = row + dr;
        const c = col + dc;
        if (r < 0 || c < 0 || r >= map.rows || c >= map.cols) continue;
        const h = map.heights[r * map.cols + c];
        if (Number.isNaN(h)) continue;
        const dist = dr * dr + dc * dc;
        if (dist < bestDist) {
          bestDist = dist;
          best = h;
        }
      }
    }
    if (best !== undefined) return best;
  }
  return undefined;
}

/**
 * 查询 (x, z) 处的地面高度：相邻 4 格双线性插值（只用有效格）；
 * 全部无效时取最近 3 圈内的有效格；仍无则返回 fallback。
 */
export function sampleFloor(map: FloorMap, x: number, z: number, fallback: number): number {
  if (map.bins === 0) return fallback;
  const fx = (x - map.originX) / map.cell - 0.5;
  const fz = (z - map.originZ) / map.cell - 0.5;
  const i0 = Math.floor(fx);
  const j0 = Math.floor(fz);
  const tx = fx - i0;
  const tz = fz - j0;
  let sum = 0;
  let weight = 0;
  for (let dj = 0; dj <= 1; dj++) {
    for (let di = 0; di <= 1; di++) {
      const col = i0 + di;
      const row = j0 + dj;
      if (col < 0 || row < 0 || col >= map.cols || row >= map.rows) continue;
      const h = map.heights[row * map.cols + col];
      if (Number.isNaN(h)) continue;
      const w = (di === 0 ? 1 - tx : tx) * (dj === 0 ? 1 - tz : tz);
      sum += h * w;
      weight += w;
    }
  }
  if (weight > 1e-6) return sum / weight;
  const near = nearestValidHeight(
    map,
    clampInt(Math.round(fx), 0, map.cols - 1),
    clampInt(Math.round(fz), 0, map.rows - 1),
    3,
  );
  return near ?? fallback;
}

/** 同 sampleFloor，但把结果夹在可走高度带内：避免相机被离群格子"拽进坑里"。 */
export function sampleFloorInBand(map: FloorMap, x: number, z: number, fallback: number): number {
  if (map.bins === 0) return fallback;
  return clamp(sampleFloor(map, x, z, fallback), map.bandMin, map.bandMax);
}

/** (x, z) 所在格子中，高度落在 [y0, y1] 的样本占比：用来判断相机是否会被物体挡住。 */
export function obstructionRatio(map: FloorMap, x: number, z: number, y0: number, y1: number): number {
  if (map.bins === 0) return 0;
  const col = clampInt((x - map.originX) / map.cell, 0, map.cols - 1);
  const row = clampInt((z - map.originZ) / map.cell, 0, map.rows - 1);
  const idx = row * map.cols + col;
  const total = map.totals[idx];
  if (!total) return 0;
  const b0 = clampInt((y0 - map.minY) / map.binHeight, 0, map.bins - 1);
  const b1 = clampInt((y1 - map.minY) / map.binHeight, 0, map.bins - 1);
  let count = 0;
  for (let b = b0; b <= b1; b++) count += map.histogram[idx * map.bins + b];
  return count / total;
}

/**
 * 地面数据是否可用（R2.8）：
 * 落在主导地面平面上的格子足够多（≥ 5%）、平面内的高差不超过竖向范围的 80%、坡度不超过 MAX_WALK_TILT_DEG。
 */
export function isFloorReliable(map: FloorMap): boolean {
  return (
    map.inlierRatio >= 0.05 &&
    map.inlierMax - map.inlierMin <= 0.8 * map.extentY &&
    map.tiltDeg <= MAX_WALK_TILT_DEG
  );
}
