import { describe, expect, it } from "vitest";
import {
  boundsCenter,
  boundsSize,
  clampToBounds,
  estimateEyeHeight,
  expandBounds,
  horizontalDiagonal,
  isValidBounds,
} from "../bounds";
import type { Bounds } from "../bounds";

const BOX: Bounds = { min: [-5, 0, -2], max: [5, 3, 2] };

describe("bounds", () => {
  it("尺寸、中心与水平对角线", () => {
    expect(boundsSize(BOX)).toEqual([10, 3, 4]);
    expect(boundsCenter(BOX)).toEqual([0, 1.5, 0]);
    expect(horizontalDiagonal(BOX)).toBeCloseTo(Math.hypot(10, 4));
  });

  it("外扩 10%：每个方向各扩该方向边长的 10%", () => {
    const expanded = expandBounds(BOX, 0.1);
    for (let i = 0; i < 3; i++) {
      expect(expanded.min[i]).toBeCloseTo([-6, -0.3, -2.4][i], 12);
      expect(expanded.max[i]).toBeCloseTo([6, 3.3, 2.4][i], 12);
    }
  });

  it("退化方向按最长边外扩", () => {
    const flat: Bounds = { min: [0, 0, 0], max: [10, 0, 0] };
    const expanded = expandBounds(flat, 0.1);
    expect(expanded.min).toEqual([-1, -1, -1]);
    expect(expanded.max).toEqual([11, 1, 1]);
  });

  it("夹紧到包围盒内", () => {
    expect(clampToBounds([100, -100, 0], BOX)).toEqual([5, 0, 0]);
    expect(clampToBounds([1, 2, 3], BOX)).toEqual([1, 2, 2]);
  });

  it("isValidBounds", () => {
    expect(isValidBounds(BOX)).toBe(true);
    expect(isValidBounds({ min: [1, 0, 0], max: [0, 1, 1] })).toBe(false);
    expect(isValidBounds({ min: [NaN, 0, 0], max: [1, 1, 1] })).toBe(false);
  });

  it("视角高度估算：随场景尺度变化，并受竖向范围限制", () => {
    const small = estimateEyeHeight({ min: [-1, 0, -1], max: [1, 1, 1] });
    const large = estimateEyeHeight({ min: [-10, 0, -10], max: [10, 5, 10] });
    expect(large).toBeGreaterThan(small);
    // 竖向范围把 20% 压到 45% 上限
    const low = estimateEyeHeight({ min: [-10, 0, -10], max: [10, 4, 10] });
    expect(low).toBeCloseTo(0.45 * 4, 12);
    // 极扁的场景：下限（对角线的 2%）优先于 45% 上限
    const flat = estimateEyeHeight({ min: [-10, 0, -10], max: [10, 0.5, 10] });
    expect(flat).toBeCloseTo(0.02 * Math.hypot(20, 20), 12);
    expect(estimateEyeHeight({ min: [0, 0, 0], max: [0, 1, 0] })).toBe(1);
  });
});
