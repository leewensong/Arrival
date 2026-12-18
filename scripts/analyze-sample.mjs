#!/usr/bin/env node
// 开发辅助：离线分析一个 .splat 场景，输出包围盒分位数、地面高度图、坡度与起始位姿候选。
// 用途是给 src/lib/manifest.ts 里的 alignQuat / eyeHeight / start 调值；不参与构建。
//
// 用法：
//   node scripts/analyze-sample.mjs public/samples/room.splat --flip --fit-plane
//   node scripts/analyze-sample.mjs public/samples/room.splat --flip --align x,y,z,w --eye 4.2 --png out.png
//   node scripts/analyze-sample.mjs public/samples/room.splat --flip --align x,y,z,w --start 1.5,-2,180
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createServer } from "vite";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--") && !/^-?[\d.]+(,[\d.-]+)*$/.test(a));
if (!file) {
  console.error("用法：node scripts/analyze-sample.mjs <file.splat> [--flip] [--fit-plane] [--align x,y,z,w] [--start x,z,yawDeg] [--eye h] [--png out.png] [--views out.png]");
  process.exit(1);
}
const flag = (name) => args.includes(name);
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const pngPath = option("--png");
const viewsPath = option("--views");
const flip = flag("--flip");
const fitPlane = flag("--fit-plane");
const alignOption = option("--align");
const startOption = option("--start");
const eyeOption = option("--eye");

const server = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "error",
  root: process.cwd(),
});
const floorMap = await server.ssrLoadModule("/src/lib/floorMap.ts");
const startPose = await server.ssrLoadModule("/src/lib/startPose.ts");
const boundsLib = await server.ssrLoadModule("/src/lib/bounds.ts");
const poseLib = await server.ssrLoadModule("/src/lib/pose.ts");
await server.close();

const { buildFloorMap, sampleFloor, sampleFloorInBand, isFloorReliable, SAMPLE_STRIDE } = floorMap;
const { resolveStart } = startPose;
const { estimateEyeHeight } = boundsLib;
const { degToRad, radToDeg } = poseLib;

const RECORD = 32;
const buffer = fs.readFileSync(file);
const count = Math.floor(buffer.byteLength / RECORD);

// 抽样：最多 30 万个，步长与 src/engine/sceneAnalysis.ts 一致
const step = Math.max(1, Math.floor(count / 300_000));
let samples = new Float32Array(Math.ceil(count / step) * SAMPLE_STRIDE);
let n = 0;
for (let i = 0; i < count; i += step) {
  const o = i * RECORD;
  const x = buffer.readFloatLE(o);
  let y = buffer.readFloatLE(o + 4);
  let z = buffer.readFloatLE(o + 8);
  if (flip) {
    y = -y;
    z = -z;
  }
  samples[n * SAMPLE_STRIDE] = x;
  samples[n * SAMPLE_STRIDE + 1] = y;
  samples[n * SAMPLE_STRIDE + 2] = z;
  samples[n * SAMPLE_STRIDE + 3] = buffer[o + 27] / 255;
  n++;
}

function rotate(q, v) {
  const [x, y, z, w] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
}

function applyQuat(q) {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < n; i++) {
    const o = i * SAMPLE_STRIDE;
    const v = rotate(q, [samples[o], samples[o + 1], samples[o + 2]]);
    out[o] = v[0];
    out[o + 1] = v[1];
    out[o + 2] = v[2];
    out[o + 3] = samples[o + 3];
  }
  samples = out;
}

function axisValues(axis) {
  const values = new Float32Array(n);
  for (let i = 0; i < n; i++) values[i] = samples[i * SAMPLE_STRIDE + axis];
  values.sort();
  return values;
}

function percentileOf(sorted, f) {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(f * (sorted.length - 1))))];
}

/** 与 src/engine/sceneAnalysis.ts 的 robustBounds 一致：各轴 2%–98% 分位。 */
function robustBounds() {
  const min = [];
  const max = [];
  for (let axis = 0; axis < 3; axis++) {
    const values = axisValues(axis);
    min.push(percentileOf(values, 0.02));
    max.push(percentileOf(values, 0.98));
  }
  return { min, max };
}

function centroid() {
  let x = 0;
  let z = 0;
  for (let i = 0; i < n; i++) {
    x += samples[i * SAMPLE_STRIDE];
    z += samples[i * SAMPLE_STRIDE + 2];
  }
  return { x: x / n, z: z / n };
}

function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 用地面高度图里落在高度带内的格子拟合平面（RANSAC + 最小二乘），返回把法线转到 +Y 的四元数。
 * RANSAC 是必要的：远处漂浮点堆出的"假地面"格子会占相当比例，最小二乘会被它们带偏。
 */
function fitFloorPlane(floor) {
  const points = [];
  for (let row = 0; row < floor.rows; row++) {
    for (let col = 0; col < floor.cols; col++) {
      const h = floor.heights[row * floor.cols + col];
      if (Number.isNaN(h) || h < floor.bandMin || h > floor.bandMax) continue;
      points.push([floor.originX + (col + 0.5) * floor.cell, h, floor.originZ + (row + 0.5) * floor.cell]);
    }
  }
  if (points.length < 8) return null;
  const diag = Math.hypot(floor.cols * floor.cell, floor.rows * floor.cell);
  const tolerance = Math.max(2 * floor.binHeight, 0.03 * diag);
  const random = mulberry32(20240607);
  let best = null;
  for (let iteration = 0; iteration < 1500; iteration++) {
    const a = points[Math.floor(random() * points.length)];
    const b = points[Math.floor(random() * points.length)];
    const c = points[Math.floor(random() * points.length)];
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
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
    const d = nx * a[0] + ny * a[1] + nz * a[2];
    let count = 0;
    for (const point of points) {
      if (Math.abs(nx * point[0] + ny * point[1] + nz * point[2] - d) <= tolerance) count++;
    }
    if (!best || count > best.count) best = { nx, ny, nz, d, count };
  }
  if (!best) return null;

  // 在内点上做最小二乘（中心化）
  const inliers = points.filter(
    (point) => Math.abs(best.nx * point[0] + best.ny * point[1] + best.nz * point[2] - best.d) <= tolerance,
  );
  if (inliers.length < 8) return null;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const point of inliers) {
    cx += point[0];
    cy += point[1];
    cz += point[2];
  }
  cx /= inliers.length;
  cy /= inliers.length;
  cz /= inliers.length;
  let sxx = 0;
  let sxz = 0;
  let szz = 0;
  let sxy = 0;
  let szy = 0;
  for (const point of inliers) {
    const x = point[0] - cx;
    const y = point[1] - cy;
    const z = point[2] - cz;
    sxx += x * x;
    sxz += x * z;
    szz += z * z;
    sxy += x * y;
    szy += z * y;
  }
  const det = sxx * szz - sxz * sxz;
  if (Math.abs(det) < 1e-12) return null;
  const a = (sxy * szz - szy * sxz) / det;
  const b = (szy * sxx - sxy * sxz) / det;
  const residualAt = (point) => Math.abs(point[1] - (cy + a * (point[0] - cx) + b * (point[2] - cz)));
  const residuals = inliers.map(residualAt).sort((p, q) => p - q);
  const norm = Math.hypot(a, 1, b);
  const normal = [-a / norm, 1 / norm, -b / norm];
  const tiltDeg = (Math.atan(Math.hypot(a, b)) * 180) / Math.PI;
  // 旋转轴 = n × Y = (-n.z, 0, n.x)，转角 = acos(n.y)
  const axisLength = Math.hypot(normal[0], normal[2]);
  const angle = Math.acos(Math.max(-1, Math.min(1, normal[1])));
  const quat =
    axisLength < 1e-9
      ? [0, 0, 0, 1]
      : [(-normal[2] / axisLength) * Math.sin(angle / 2), 0, (normal[0] / axisLength) * Math.sin(angle / 2), Math.cos(angle / 2)];
  return {
    a,
    b,
    c: cy - a * cx - b * cz,
    tiltDeg,
    residualMedian: residuals[Math.floor(residuals.length / 2)],
    inliers: inliers.length,
    cells: points.length,
    tolerance,
    quat,
  };
}

function quatMultiply(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

let alignQuat = alignOption ? alignOption.split(",").map(Number) : null;
if (fitPlane) {
  // 每次对齐后地面高度图的网格会变，因此迭代几轮直到自洽（对齐后坡度接近 0）
  let total = [0, 0, 0, 1];
  for (let pass = 0; pass < 6; pass++) {
    const fit = fitFloorPlane(buildFloorMap(samples, robustBounds()));
    if (!fit) {
      console.error("无法拟合地面平面：有效格子太少");
      process.exit(2);
    }
    console.log(
      "第 " + (pass + 1) + " 轮拟合：坡度 " + fit.tiltDeg.toFixed(2) + "°，残差中位数 " + fit.residualMedian.toFixed(3) + "，内点 " + fit.inliers + "/" + fit.cells + "（容差 " + fit.tolerance.toFixed(3) + "）",
    );
    if (fit.tiltDeg < 0.25) break;
    applyQuat(fit.quat);
    total = quatMultiply(fit.quat, total);
  }
  alignQuat = total;
  console.log("对齐四元数 alignQuat: [" + alignQuat.map((v) => Number(v.toFixed(6))).join(", ") + "]");
} else if (alignQuat) {
  applyQuat(alignQuat);
  console.log("已应用对齐旋转 [" + alignQuat.map((v) => Number(v.toFixed(6))).join(", ") + "]");
}

const robust = robustBounds();
const floor = buildFloorMap(samples, robust);
const reliable = isFloorReliable(floor);
const autoEye = estimateEyeHeight(robust);
const centre = centroid();

const eyeHeight = eyeOption ? Number(eyeOption) : autoEye;
const start = startOption
  ? (() => {
      const [x, z, yawDeg] = startOption.split(",").map(Number);
      const ground = sampleFloorInBand(floor, x, z, robust.min[1]);
      return { position: [x, ground + eyeHeight, z], yaw: degToRad(yawDeg), pitch: 0 };
    })()
  : resolveStart(robust, floor, { eyeHeight, centroid: centre, walkBounds: floor.walkBounds }).start;

const report = {
  file: path.basename(file),
  splats: count,
  sampled: n,
  flip,
  alignQuat: alignQuat ? alignQuat.map((v) => Number(v.toFixed(6))) : null,
  robustBounds: { min: robust.min.map((v) => Number(v.toFixed(3))), max: robust.max.map((v) => Number(v.toFixed(3))) },
  robustSize: [0, 1, 2].map((i) => Number((robust.max[i] - robust.min[i]).toFixed(3))),
  centroid: { x: Number(centre.x.toFixed(3)), z: Number(centre.z.toFixed(3)) },
  floor: {
    cols: floor.cols,
    rows: floor.rows,
    cell: Number(floor.cell.toFixed(4)),
    validRatio: Number(floor.validRatio.toFixed(3)),
    inlierRatio: Number(floor.inlierRatio.toFixed(3)),
    inlierMin: Number(floor.inlierMin.toFixed(3)),
    inlierMax: Number(floor.inlierMax.toFixed(3)),
    band: [Number(floor.bandMin.toFixed(3)), Number(floor.bandMax.toFixed(3))],
    tiltDeg: Number(floor.tiltDeg.toFixed(2)),
    extentY: Number(floor.extentY.toFixed(3)),
    reliable,
    walkBounds: floor.walkBounds
      ? { min: floor.walkBounds.min.map((v) => Number(v.toFixed(3))), max: floor.walkBounds.max.map((v) => Number(v.toFixed(3))) }
      : null,
  },
  autoEyeHeight: Number(autoEye.toFixed(3)),
  eyeHeight: Number(eyeHeight.toFixed(3)),
  start: {
    position: start.position.map((v) => Number(v.toFixed(3))),
    yawDeg: Number(radToDeg(start.yaw).toFixed(1)),
    ground: Number((start.position[1] - eyeHeight).toFixed(3)),
  },
};
console.log(JSON.stringify(report, null, 2));

// ASCII 俯视图：每个字符 = 一格；数字/字母 = 相对地面中位数的高度（分米，0-9、a-z），"." = 无数据
const validHeights = [];
for (let i = 0; i < floor.heights.length; i++) {
  if (!Number.isNaN(floor.heights[i])) validHeights.push(floor.heights[i]);
}
validHeights.sort((a, b) => a - b);
const median = validHeights.length > 0 ? validHeights[Math.floor(validHeights.length / 2)] : 0;
const rows = Math.min(floor.rows, 56);
const cols = Math.min(floor.cols, 56);
const rowStep = floor.rows / rows;
const colStep = floor.cols / cols;
const digits = "0123456789abcdefghijklmnopqrstuvwxyz";
console.log(
  "ASCII 俯视图（行 = z 从小到大，列 = x 从小到大；每格 " + (floor.cell * colStep).toFixed(3) + " × " + (floor.cell * rowStep).toFixed(3) + "；地面中位数 y=" + median.toFixed(3) + "）",
);
let header = "        ";
for (let c = 0; c < cols; c++) {
  const worldX = floor.originX + (c + 0.5) * colStep * floor.cell;
  header += c % 8 === 0 ? String(Math.round(worldX)).padEnd(8, " ") : "";
}
console.log(header);
for (let r = 0; r < rows; r++) {
  let line = "";
  const worldZ = floor.originZ + (r + 0.5) * rowStep * floor.cell;
  for (let c = 0; c < cols; c++) {
    const srcRow = Math.min(floor.rows - 1, Math.floor(r * rowStep));
    const srcCol = Math.min(floor.cols - 1, Math.floor(c * colStep));
    const h = floor.heights[srcRow * floor.cols + srcCol];
    if (Number.isNaN(h)) {
      line += ".";
      continue;
    }
    const dm = Math.round((h - median) * 10);
    line += digits[Math.max(0, Math.min(digits.length - 1, dm + 10))];
  }
  console.log(String(Math.round(worldZ)).padStart(6, " ") + "  " + line);
}
console.log(
  "起点 world x=" + start.position[0].toFixed(3) + " z=" + start.position[2].toFixed(3) + " yaw=" + radToDeg(start.yaw).toFixed(1) + "°",
);

// --cell x,z：打印某个格子的竖向直方图与检测到的地面高度（调试地面检测用）
const cellOption = option("--cell");
if (cellOption) {
  for (const pair of cellOption.split(";")) {
    const [cx, cz] = pair.split(",").map(Number);
    const col = Math.min(floor.cols - 1, Math.max(0, Math.floor((cx - floor.originX) / floor.cell)));
    const row = Math.min(floor.rows - 1, Math.max(0, Math.floor((cz - floor.originZ) / floor.cell)));
    const idx = row * floor.cols + col;
    const counts = [];
    for (let b = 0; b < floor.bins; b++) counts.push(floor.histogram[idx * floor.bins + b]);
    const peak = Math.max(...counts);
    const threshold = Math.max(3, peak * 0.2);
    const lines = [];
    for (let b = 0; b < floor.bins; b++) {
      if (counts[b] === 0) continue;
      const y0 = floor.minY + b * floor.binHeight;
      lines.push("  桶 " + b + " y∈[" + y0.toFixed(2) + "," + (y0 + floor.binHeight).toFixed(2) + "] 计数 " + counts[b] + (counts[b] >= threshold ? "  ← 达阈值" : ""));
    }
    console.log("格子 (" + cx + ", " + cz + ") col=" + col + " row=" + row + " 总数=" + floor.totals[idx] + " 峰值=" + peak + " 阈值=" + threshold.toFixed(1) + " 检测地面=" + (Number.isNaN(floor.heights[idx]) ? "NaN" : floor.heights[idx].toFixed(3)));
    console.log(lines.join("\n"));
  }
}

// --height-hist：有效格子地面高度的分布（每 0.25 单位一档），以及各区域内的样本占比
if (flag("--height-hist")) {
  const bucket = 0.25;
  const counts = new Map();
  for (const h of validHeights) {
    const key = Math.floor(h / bucket) * bucket;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const keys = [...counts.keys()].sort((a, b) => a - b);
  const max = Math.max(...counts.values());
  console.log("有效格子高度分布（共 " + validHeights.length + " 格）：");
  for (const key of keys) {
    const count = counts.get(key);
    console.log("  y∈[" + key.toFixed(2) + "," + (key + bucket).toFixed(2) + "] " + String(count).padStart(5) + " " + "#".repeat(Math.round((40 * count) / max)));
  }
}

if (pngPath) writeFloorPng(pngPath);
if (viewsPath) writeViews(viewsPath);

/** 地面高度图（蓝 = 低，红 = 高）与起点朝向。 */
function writeFloorPng(outPath) {
  const size = 900;
  const pad = 0.02;
  const minX = robust.min[0] - (robust.max[0] - robust.min[0]) * pad;
  const maxX = robust.max[0] + (robust.max[0] - robust.min[0]) * pad;
  const minZ = robust.min[2] - (robust.max[2] - robust.min[2]) * pad;
  const maxZ = robust.max[2] + (robust.max[2] - robust.min[2]) * pad;
  const scale = size / Math.max(maxX - minX, maxZ - minZ);
  const W = Math.round((maxX - minX) * scale);
  const H = Math.round((maxZ - minZ) * scale);
  const rgba = Buffer.alloc(W * H * 4, 0);
  const set = (px, py, r, g, b, a = 255) => {
    if (px < 0 || py < 0 || px >= W || py >= H) return;
    const o = (py * W + px) * 4;
    rgba[o] = Math.round((rgba[o] * (255 - a) + r * a) / 255);
    rgba[o + 1] = Math.round((rgba[o + 1] * (255 - a) + g * a) / 255);
    rgba[o + 2] = Math.round((rgba[o + 2] * (255 - a) + b * a) / 255);
    rgba[o + 3] = 255;
  };
  const lo = floor.inlierMin;
  const hi = floor.inlierMax;
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const x = minX + (px + 0.5) / scale;
      const z = minZ + (py + 0.5) / scale;
      const h = sampleFloor(floor, x, z, NaN);
      if (Number.isNaN(h)) {
        set(px, py, 18, 18, 22);
        continue;
      }
      const t = Math.max(0, Math.min(1, (h - lo) / Math.max(1e-6, hi - lo)));
      set(px, py, Math.round(255 * t), Math.round(255 * (1 - Math.abs(t - 0.5) * 2)), Math.round(255 * (1 - t)));
    }
  }
  const span = Math.max(maxX - minX, maxZ - minZ);
  const tick = span > 80 ? 10 : span > 30 ? 5 : span > 12 ? 2 : 1;
  for (let gx = Math.ceil(minX / tick) * tick; gx <= maxX; gx += tick) {
    const px = Math.round((gx - minX) * scale);
    const strong = Math.abs(gx / (tick * 5) - Math.round(gx / (tick * 5))) < 1e-6;
    for (let py = 0; py < H; py++) set(px, py, 255, 255, 255, strong ? 90 : 35);
  }
  for (let gz = Math.ceil(minZ / tick) * tick; gz <= maxZ; gz += tick) {
    const py = Math.round((gz - minZ) * scale);
    const strong = Math.abs(gz / (tick * 5) - Math.round(gz / (tick * 5))) < 1e-6;
    for (let px = 0; px < W; px++) set(px, py, 255, 255, 255, strong ? 90 : 35);
  }
  const sx = Math.round((start.position[0] - minX) * scale);
  const sy = Math.round((start.position[2] - minZ) * scale);
  for (let d = -6; d <= 6; d++) {
    for (let e = -6; e <= 6; e++) {
      if (d * d + e * e <= 36) set(sx + d, sy + e, 255, 255, 255);
    }
  }
  const dirX = -Math.sin(start.yaw);
  const dirZ = -Math.cos(start.yaw);
  for (let d = 0; d <= 40; d++) {
    set(Math.round(sx + dirX * d), Math.round(sy + dirZ * d), 255, 255, 0);
    set(Math.round(sx + dirX * d) + 1, Math.round(sy + dirZ * d), 255, 255, 0);
  }
  fs.writeFileSync(outPath, encodePng(W, H, rgba));
  console.log(
    "已写出 " + outPath + "（" + W + "×" + H + "，网格间距 " + tick + "，x∈[" + minX.toFixed(2) + "," + maxX.toFixed(2) + "] z∈[" + minZ.toFixed(2) + "," + maxZ.toFixed(2) + "]）",
  );
}

/** 三联密度图：俯视 XZ、侧视 ZY、正视 XY。用来判断场景朝向、尺度与地面位置。 */
function writeViews(outPath) {
  const panel = 620;
  const gap = 14;
  const W = panel * 3 + gap * 2;
  const H = panel;
  const rgba = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    rgba[i * 4] = 12;
    rgba[i * 4 + 1] = 12;
    rgba[i * 4 + 2] = 16;
    rgba[i * 4 + 3] = 255;
  }
  const set = (px, py, r, g, b, a = 255) => {
    if (px < 0 || py < 0 || px >= W || py >= H) return;
    const o = (py * W + px) * 4;
    rgba[o] = Math.round((rgba[o] * (255 - a) + r * a) / 255);
    rgba[o + 1] = Math.round((rgba[o + 1] * (255 - a) + g * a) / 255);
    rgba[o + 2] = Math.round((rgba[o + 2] * (255 - a) + b * a) / 255);
  };
  const ranges = [0, 1, 2].map((axis) => {
    const values = axisValues(axis);
    return [percentileOf(values, 0.001), percentileOf(values, 0.999)];
  });
  const panels = [
    { name: "俯视 XZ（上 = z 小）", ax: 0, ay: 2, flipY: false },
    { name: "侧视 ZY（上 = y 大）", ax: 2, ay: 1, flipY: true },
    { name: "正视 XY（上 = y 大）", ax: 0, ay: 1, flipY: true },
  ];
  panels.forEach((view, index) => {
    const [x0, x1] = ranges[view.ax];
    const [y0, y1] = ranges[view.ay];
    const scale = (panel - 20) / Math.max(x1 - x0, y1 - y0);
    const ox = index * (panel + gap) + 10;
    const oy = 10;
    const density = new Float32Array(panel * panel);
    let maxCount = 0;
    for (let i = 0; i < n; i++) {
      if (samples[i * SAMPLE_STRIDE + 3] < 0.1) continue;
      const x = samples[i * SAMPLE_STRIDE + view.ax];
      const y = samples[i * SAMPLE_STRIDE + view.ay];
      const px = Math.floor((x - x0) * scale);
      const py = Math.floor((y - y0) * scale);
      if (px < 0 || py < 0 || px >= panel || py >= panel) continue;
      const slot = (view.flipY ? panel - 1 - py : py) * panel + px;
      density[slot]++;
      if (density[slot] > maxCount) maxCount = density[slot];
    }
    const logMax = Math.log1p(maxCount);
    for (let py = 0; py < panel; py++) {
      for (let px = 0; px < panel; px++) {
        const count = density[py * panel + px];
        if (count === 0) continue;
        const t = Math.log1p(count) / logMax;
        const r = t < 0.5 ? 0 : (t - 0.5) * 2 * 255;
        const g = t < 0.5 ? t * 2 * 255 : 255;
        const b = t < 0.5 ? 255 : (1 - (t - 0.5) * 2) * 255;
        set(ox + px, oy + py, r, g, b);
      }
    }
    const span = Math.max(x1 - x0, y1 - y0);
    const tick = span > 80 ? 10 : span > 30 ? 5 : span > 12 ? 2 : 1;
    for (let gx = Math.ceil(x0 / tick) * tick; gx <= x1; gx += tick) {
      const px = Math.round((gx - x0) * scale);
      const strong = Math.abs(gx / (tick * 5) - Math.round(gx / (tick * 5))) < 1e-6;
      for (let py = 0; py < panel; py++) set(ox + px, oy + py, 255, 255, 255, strong ? 110 : 40);
    }
    for (let gy = Math.ceil(y0 / tick) * tick; gy <= y1; gy += tick) {
      const py = Math.round((gy - y0) * scale);
      const strong = Math.abs(gy / (tick * 5) - Math.round(gy / (tick * 5))) < 1e-6;
      for (let px = 0; px < panel; px++) set(ox + px, oy + (view.flipY ? panel - 1 - py : py), 255, 255, 255, strong ? 110 : 40);
    }
    console.log(
      view.name +
        "：横轴 [" + x0.toFixed(2) + ", " + x1.toFixed(2) + "]，纵轴 [" + y0.toFixed(2) + ", " + y1.toFixed(2) + "]，网格 " + tick + "（粗线 " + tick * 5 + "），" + scale.toFixed(2) + " px/单位",
    );
  });
  fs.writeFileSync(outPath, encodePng(W, H, rgba));
  console.log("已写出 " + outPath + "（" + W + "×" + H + "）");
}

function encodePng(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
