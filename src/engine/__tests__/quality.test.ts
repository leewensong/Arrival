import { describe, expect, it } from "vitest";
import {
  AUTO_PIXEL_RATIO_STEPS,
  AutoQualityController,
  MOBILE_PIXEL_RATIO_CAP,
  autoPixelRatioCap,
  pixelRatioCap,
  renderParamsFor,
} from "../quality";

/** 可手动推进的时钟。 */
function makeClock() {
  let t = 0;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

/** 模拟连续渲染 seconds 秒，返回期间发生的像素比变化。 */
function run(
  controller: AutoQualityController,
  clock: ReturnType<typeof makeClock>,
  fps: number,
  seconds: number,
): number[] {
  const changes: number[] = [];
  const frames = Math.round(fps * seconds);
  for (let i = 0; i < frames; i++) {
    clock.advance(1000 / fps);
    const next = controller.recordFrame();
    if (next !== undefined) changes.push(next);
  }
  return changes;
}

describe("quality", () => {
  it("档位：像素比上限与截断半径", () => {
    expect(pixelRatioCap("low", 2, false)).toBe(1);
    expect(pixelRatioCap("medium", 2, false)).toBe(1.5);
    expect(pixelRatioCap("high", 3, false)).toBe(2);
    expect(pixelRatioCap("high", 1, false)).toBe(1);
    expect(pixelRatioCap("high", 3, true)).toBe(MOBILE_PIXEL_RATIO_CAP);
    expect(renderParamsFor("low", 2, false).maxStdDev).toBeCloseTo(Math.sqrt(5));
    expect(renderParamsFor("high", 2, false).maxStdDev).toBeCloseTo(Math.sqrt(8));
    expect(renderParamsFor("auto", 2, false).pixelRatio).toBe(1.5);
    expect(renderParamsFor("auto", 3, true).pixelRatio).toBe(1);
    expect(autoPixelRatioCap(3, false)).toBe(2);
    expect(autoPixelRatioCap(3, true)).toBe(1.5);
  });

  it("自动档：帧率低于 30 时降档，最低 0.5", () => {
    const clock = makeClock();
    const controller = new AutoQualityController(2, 1.5, clock.now);
    expect(run(controller, clock, 20, 2.1)).toEqual([1.25]);
    expect(run(controller, clock, 20, 6.5)).toEqual([1, 0.75, 0.5]);
    expect(controller.pixelRatio).toBe(AUTO_PIXEL_RATIO_STEPS[0]);
    expect(run(controller, clock, 20, 4)).toEqual([]);
  });

  it("自动档：帧率在 30–55 之间保持不变", () => {
    const clock = makeClock();
    const controller = new AutoQualityController(2, 1.5, clock.now);
    expect(run(controller, clock, 45, 6)).toEqual([]);
    expect(controller.pixelRatio).toBe(1.5);
  });

  it("自动档：帧率高于 55 时升档，但不超过上限", () => {
    const clock = makeClock();
    const controller = new AutoQualityController(1.5, 1, clock.now);
    expect(run(controller, clock, 60, 8)).toEqual([1.25, 1.5]);
    expect(run(controller, clock, 60, 6)).toEqual([]);
    expect(controller.pixelRatio).toBe(1.5);
  });

  it("自动档：降档后 60 秒内不回升到降档前的档位", () => {
    const clock = makeClock();
    const controller = new AutoQualityController(2, 1.5, clock.now);
    expect(run(controller, clock, 20, 2.1)).toEqual([1.25]);
    expect(run(controller, clock, 60, 10)).toEqual([]);
    expect(controller.pixelRatio).toBe(1.25);
    clock.advance(60_000);
    expect(run(controller, clock, 60, 4)).toEqual([1.5]);
  });

  it("自动档：渲染中断（停止移动）不计入统计", () => {
    const clock = makeClock();
    const controller = new AutoQualityController(2, 1.5, clock.now);
    for (let i = 0; i < 50; i++) {
      clock.advance(50);
      expect(controller.recordFrame()).toBeUndefined();
      clock.advance(1000);
    }
    expect(controller.pixelRatio).toBe(1.5);
  });
});
