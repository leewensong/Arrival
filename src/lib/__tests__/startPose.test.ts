import { describe, expect, it } from "vitest";
import type { Bounds } from "../bounds";
import { buildFloorMap } from "../floorMap";
import { flatForward } from "../pose";
import { chooseStartPose, resolveStart } from "../startPose";

const BOUNDS: Bounds = { min: [-5, -1, -5], max: [5, 3, 5] };
const EYE = 1.5;

function floorWith(block?: (x: number, z: number) => number | undefined) {
  const out: number[] = [];
  for (let x = -4.975; x < 5; x += 0.05) {
    for (let z = -4.975; z < 5; z += 0.05) {
      out.push(x, block?.(x, z) ?? 0, z, 1);
    }
  }
  return buildFloorMap(new Float32Array(out), BOUNDS, { targetCells: 32 });
}

describe("startPose", () => {
  it("空旷地面：起点靠近中心、站在地面之上、面向质心", () => {
    const pose = chooseStartPose(BOUNDS, floorWith(), EYE, { x: 3, z: 0 });
    expect(Math.hypot(pose.position[0], pose.position[2])).toBeLessThan(0.4);
    expect(pose.position[1]).toBeCloseTo(EYE, 1);
    expect(pose.pitch).toBe(0);
    const f = flatForward(pose.yaw);
    expect(f[0] * (3 - pose.position[0]) + f[2] * (0 - pose.position[2])).toBeGreaterThan(0);
  });

  it("中心有立柱时避开中心", () => {
    const floor = floorWith((x, z) => (Math.abs(x) < 0.4 && Math.abs(z) < 0.4 ? 1.6 : 0));
    const pose = chooseStartPose(BOUNDS, floor, EYE, { x: 0, z: 0 });
    expect(Math.hypot(pose.position[0], pose.position[2])).toBeGreaterThan(0.4);
  });

  it("没有地面数据时退化为包围盒中心", () => {
    const pose = chooseStartPose(BOUNDS, buildFloorMap(new Float32Array(0), BOUNDS), EYE);
    expect(pose.position).toEqual([0, BOUNDS.min[1] + EYE, 0]);
    expect(pose.yaw).toBe(0);
  });

  it("resolveStart：清单给定时优先使用清单的值", () => {
    const start = { position: [1, 2, 3] as [number, number, number], yaw: 0.5, pitch: -0.1 };
    const result = resolveStart(BOUNDS, floorWith(), { eyeHeight: 2, start });
    expect(result.eyeHeight).toBe(2);
    expect(result.start).toBe(start);
  });

  it("resolveStart：缺省时自动估算视角高度", () => {
    const result = resolveStart(BOUNDS, floorWith());
    expect(result.eyeHeight).toBeGreaterThan(0);
    expect(result.start.position[1]).toBeCloseTo(result.eyeHeight, 1);
  });
});
