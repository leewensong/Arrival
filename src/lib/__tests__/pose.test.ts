import { describe, expect, it } from "vitest";
import {
  MAX_PITCH,
  applyLook,
  clampPitch,
  damp,
  flatForward,
  flatRight,
  moveDirection,
  posesEqual,
  viewDirection,
  wrapAngle,
  yawToward,
} from "../pose";

const close = (actual: number, expected: number, eps = 1e-9) => {
  expect(Math.abs(actual - expected)).toBeLessThan(eps);
};

describe("pose", () => {
  it("俯仰被夹在 ±89°", () => {
    expect(clampPitch(Math.PI)).toBeCloseTo(MAX_PITCH, 12);
    expect(clampPitch(-Math.PI)).toBeCloseTo(-MAX_PITCH, 12);
    expect(clampPitch(0.3)).toBe(0.3);
  });

  it("默认朝向是 -Z；俯仰向上时 y 为正", () => {
    const forward = viewDirection(0, 0);
    close(forward[0], 0);
    close(forward[1], 0);
    close(forward[2], -1);
    const up = viewDirection(0, Math.PI / 4);
    close(up[1], Math.SQRT1_2);
    close(up[2], -Math.SQRT1_2);
  });

  it("偏航 +90° 时朝向 -X（向左转），右向为 -Z", () => {
    const f = flatForward(Math.PI / 2);
    close(f[0], -1);
    close(f[2], 0);
    const r = flatRight(Math.PI / 2);
    close(r[0], 0);
    close(r[2], -1);
  });

  it("前进与右移互相垂直", () => {
    const f = flatForward(0.7);
    const r = flatRight(0.7);
    close(f[0] * r[0] + f[1] * r[1] + f[2] * r[2], 0);
  });

  it("漫游模式只在水平面移动；飞行模式沿视线并可升降", () => {
    const walk = moveDirection({ forward: 1, right: 0, up: 1 }, 0, Math.PI / 4, "walk");
    close(walk[0], 0);
    close(walk[1], 0);
    close(walk[2], -1);
    const fly = moveDirection({ forward: 1, right: 0, up: 1 }, 0, Math.PI / 4, "fly");
    close(fly[1], Math.SQRT1_2 + 1);
  });

  it("applyLook 夹紧俯仰并折回偏航", () => {
    const pose = applyLook({ position: [1, 2, 3], yaw: Math.PI - 0.1, pitch: 0 }, 0.2, 5);
    expect(pose.yaw).toBeLessThanOrEqual(Math.PI);
    expect(pose.yaw).toBeGreaterThan(-Math.PI);
    expect(pose.pitch).toBeCloseTo(MAX_PITCH, 12);
    expect(pose.position).toEqual([1, 2, 3]);
  });

  it("wrapAngle 把角度折回 (-π, π]", () => {
    close(wrapAngle(0), 0);
    close(wrapAngle(3 * Math.PI), Math.PI);
    close(wrapAngle(-3 * Math.PI / 2), Math.PI / 2);
    close(wrapAngle(3 * Math.PI / 2), -Math.PI / 2);
  });

  it("damp 与帧率无关：同样的总时间得到同样的结果", () => {
    const run = (steps: number) => {
      let value = 0;
      for (let i = 0; i < steps; i++) value = damp(value, 1, 12, 1 / steps);
      return value;
    };
    close(run(30), run(120), 1e-9);
    expect(run(60)).toBeCloseTo(1 - Math.exp(-12), 9);
  });

  it("yawToward 面向目标", () => {
    expect(yawToward(0, 0, 0, -1)).toBeCloseTo(0);
    expect(yawToward(0, 0, 1, 0)).toBeCloseTo(-Math.PI / 2);
    expect(yawToward(2, 2, 2, 2)).toBe(0);
  });

  it("posesEqual 带容差", () => {
    const a = { position: [0, 0, 0] as [number, number, number], yaw: 0, pitch: 0 };
    const b = { position: [1e-9, 0, 0] as [number, number, number], yaw: 0, pitch: 0 };
    expect(posesEqual(a, b)).toBe(true);
    expect(posesEqual(a, { ...a, yaw: 0.01 })).toBe(false);
  });
});
