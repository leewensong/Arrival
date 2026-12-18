import { describe, expect, it } from "vitest";
import type { Bounds } from "../bounds";
import {
  MAX_WALK_TILT_DEG,
  buildFloorMap,
  emptyFloorMap,
  isFloorReliable,
  obstructionRatio,
  sampleFloor,
  sampleFloorInBand,
} from "../floorMap";

const BOUNDS: Bounds = { min: [-5, -1, -5], max: [5, 3, 5] };
const OPTS = { targetCells: 32 };

type Filter = (x: number, z: number) => number | undefined;

/** 生成水平面样本；filter 返回 undefined 的位置跳过，返回数值则用该高度。 */
function plane(filter: Filter = () => 0, step = 0.05): Float32Array {
  const out: number[] = [];
  for (let x = -4.975; x < 5; x += step) {
    for (let z = -4.975; z < 5; z += step) {
      const y = filter(x, z);
      if (y === undefined) continue;
      out.push(x, y, z, 1);
    }
  }
  return new Float32Array(out);
}

describe("floorMap", () => {
  it("平面：查询结果接近平面高度", () => {
    const map = buildFloorMap(plane(() => 0.3), BOUNDS, OPTS);
    expect(map.cols).toBe(32);
    expect(map.rows).toBe(32);
    for (const [x, z] of [[0, 0], [-4, 3], [4.5, -4.5], [2, 2]]) {
      expect(sampleFloor(map, x, z, 99)).toBeCloseTo(0.3, 1);
    }
    expect(isFloorReliable(map)).toBe(true);
  });

  it("斜坡：高度随 x 变化", () => {
    const map = buildFloorMap(plane((x) => 0.1 * x), BOUNDS, OPTS);
    expect(sampleFloor(map, -2, 0, 99)).toBeCloseTo(-0.2, 1);
    expect(sampleFloor(map, 2, 0, 99)).toBeCloseTo(0.2, 1);
  });

  it("孔洞：中心没有数据时取最近的有效格，而不是 fallback", () => {
    const map = buildFloorMap(plane((x, z) => (Math.abs(x) < 0.5 && Math.abs(z) < 0.5 ? undefined : 0)), BOUNDS, OPTS);
    expect(sampleFloor(map, 0, 0, 42)).toBeCloseTo(0, 1);
  });

  it("完全没有数据时返回 fallback", () => {
    const map = buildFloorMap(new Float32Array(0), BOUNDS, OPTS);
    expect(sampleFloor(map, 0, 0, 42)).toBe(42);
    expect(isFloorReliable(map)).toBe(false);
    expect(sampleFloor(emptyFloorMap(), 0, 0, 7)).toBe(7);
  });

  it("桌面吸附：只有桌面样本的格子落到周围地面高度", () => {
    const map = buildFloorMap(
      plane((x, z) => (Math.abs(x) < 0.6 && Math.abs(z) < 0.6 ? 1.2 : 0)),
      BOUNDS,
      OPTS,
    );
    expect(sampleFloor(map, 0, 0, 99)).toBeCloseTo(0, 1);
    expect(sampleFloor(map, 3, 3, 99)).toBeCloseTo(0, 1);
  });

  it("低不透明度的样本被忽略", () => {
    const faint = new Float32Array(plane(() => 2).map((v, i) => (i % 4 === 3 ? 0.01 : v)));
    const map = buildFloorMap(faint, BOUNDS, OPTS);
    expect(isFloorReliable(map)).toBe(false);
  });

  it("覆盖太少时判定为不可靠", () => {
    const map = buildFloorMap(plane((x, z) => (Math.abs(x) < 0.3 && Math.abs(z) < 0.3 ? 0 : undefined)), BOUNDS, OPTS);
    expect(map.validRatio).toBeLessThan(0.05);
    expect(isFloorReliable(map)).toBe(false);
  });

  it("台阶：只把占主导的一层算作可走区域", () => {
    const map = buildFloorMap(plane((x) => (x < 0 ? -0.9 : 2.9)), BOUNDS, OPTS);
    // 整体高差仍然很大，但 RANSAC 只认占主导的那一层
    expect(map.heightRange).toBeGreaterThan(0.8 * map.extentY);
    expect(map.inlierMax - map.inlierMin).toBeLessThan(0.1);
    expect(map.inlierRatio).toBeGreaterThan(0.4);
    expect(isFloorReliable(map)).toBe(true);
    // 可走区域只覆盖其中一侧
    const bounds = map.walkBounds;
    expect(bounds).not.toBeNull();
    const leftOnly = Math.abs((bounds?.max[0] ?? 0) - 0) < 0.5;
    const rightOnly = Math.abs((bounds?.min[0] ?? 0) - 0) < 0.5;
    expect(leftOnly !== rightOnly).toBe(true);
  });

  it("obstructionRatio：高度区间内的样本占比", () => {
    const samples: number[] = [];
    for (let i = 0; i < 100; i++) samples.push(-0.9 + i * 0.018, 0, -0.9 + i * 0.018, 1);
    for (let i = 0; i < 50; i++) samples.push(-0.9 + i * 0.036, 1.6, -0.9 + i * 0.036, 1);
    const map = buildFloorMap(new Float32Array(samples), { min: [-1, -1, -1], max: [1, 3, 1] }, { targetCells: 1 });
    expect(obstructionRatio(map, 0, 0, 1, 2)).toBeCloseTo(50 / 150, 6);
    expect(obstructionRatio(map, 0, 0, -0.5, 0.5)).toBeCloseTo(100 / 150, 6);
    expect(obstructionRatio(emptyFloorMap(), 0, 0, 0, 1)).toBe(0);
  });

  it("坡度：拟合平面给出坡度角，缓坡可走、陡坡不可走", () => {
    const flat = buildFloorMap(plane(() => 0), BOUNDS, OPTS);
    expect(flat.tiltDeg).toBeCloseTo(0, 2);
    expect(isFloorReliable(flat)).toBe(true);

    const gentle = buildFloorMap(plane((x) => 0.1 * x), BOUNDS, OPTS);
    expect(gentle.tiltDeg).toBeCloseTo((Math.atan(0.1) * 180) / Math.PI, 0);
    expect(isFloorReliable(gentle)).toBe(true);

    // 0.25 的坡度约 14°，超过 MAX_WALK_TILT_DEG
    const steep = buildFloorMap(plane((x) => 0.25 * x), BOUNDS, OPTS);
    expect(steep.tiltDeg).toBeGreaterThan(MAX_WALK_TILT_DEG);
    expect(isFloorReliable(steep)).toBe(false);
  });

  it("可走区域只覆盖有地面的格子", () => {
    const map = buildFloorMap(plane((x) => (x < 0 ? 0 : undefined)), BOUNDS, OPTS);
    expect(map.walkBounds).not.toBeNull();
    expect(map.walkBounds?.min[0]).toBeCloseTo(-5, 1);
    expect(map.walkBounds?.max[0]).toBeCloseTo(0, 1);
    expect(map.walkBounds?.min[2]).toBeCloseTo(-5, 1);
    expect(map.walkBounds?.max[2]).toBeCloseTo(5, 1);
    expect(map.walkBounds?.min[1]).toBeCloseTo(map.bandMin, 6);
    expect(map.walkBounds?.max[1]).toBeCloseTo(map.bandMax, 6);
    expect(emptyFloorMap().walkBounds).toBeNull();
  });

  it("离群格不会把相机拽进坑里", () => {
    const map = buildFloorMap(
      plane((x, z) => (Math.abs(x) < 0.6 && Math.abs(z) < 0.6 ? -2.8 : 0)),
      BOUNDS,
      OPTS,
    );
    expect(sampleFloor(map, 0, 0, 99)).toBeLessThan(-1);
    const clamped = sampleFloorInBand(map, 0, 0, 99);
    expect(clamped).toBeGreaterThanOrEqual(map.bandMin);
    expect(clamped).toBeLessThan(0.5);
    expect(sampleFloorInBand(emptyFloorMap(), 0, 0, 7)).toBe(7);
  });
});
