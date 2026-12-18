import type { QualityLevel } from "../lib/settings";

export interface RenderParams {
  pixelRatio: number;
  /** 高斯截断半径（标准差倍数）；越小越省性能。 */
  maxStdDev: number;
}

/** 移动端渲染像素比上限（R7.3） */
export const MOBILE_PIXEL_RATIO_CAP = 1.5;

/** 自动档可用的像素比档位 */
export const AUTO_PIXEL_RATIO_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2];

const MAX_STD_DEV: Record<Exclude<QualityLevel, "auto">, number> = {
  low: Math.sqrt(5),
  medium: Math.sqrt(6),
  high: Math.sqrt(8),
};

/** 该档位允许的最高像素比。 */
export function pixelRatioCap(
  level: Exclude<QualityLevel, "auto">,
  devicePixelRatio: number,
  isMobile: boolean,
): number {
  const device = Math.min(Math.max(devicePixelRatio, 1), 2);
  const cap = level === "low" ? 1 : level === "medium" ? Math.min(1.5, device) : device;
  return isMobile ? Math.min(cap, MOBILE_PIXEL_RATIO_CAP) : cap;
}

/** 自动档的像素比上限：移动端 1.5，桌面端跟随设备（最多 2）。 */
export function autoPixelRatioCap(devicePixelRatio: number, isMobile: boolean): number {
  return isMobile ? MOBILE_PIXEL_RATIO_CAP : Math.min(Math.max(devicePixelRatio, 1), 2);
}

export function renderParamsFor(
  level: QualityLevel,
  devicePixelRatio: number,
  isMobile: boolean,
): RenderParams {
  if (level === "auto") {
    const start = Math.min(isMobile ? 1 : 1.5, autoPixelRatioCap(devicePixelRatio, isMobile));
    return { pixelRatio: start, maxStdDev: MAX_STD_DEV.medium };
  }
  return {
    pixelRatio: pixelRatioCap(level, devicePixelRatio, isMobile),
    maxStdDev: MAX_STD_DEV[level],
  };
}

/** R6.2 的阈值 */
export const AUTO_LOW_FPS = 30;
export const AUTO_HIGH_FPS = 55;
const WINDOW_MS = 2000;
const PAUSE_MS = 250;
const CEILING_HOLD_MS = 60_000;

function nearestIndex(steps: number[], value: number): number {
  let best = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < steps.length; i++) {
    const dist = Math.abs(steps[i] - value);
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}

/**
 * 自动档的像素比调节（R6.2）：
 * 连续渲染的 2 秒内平均帧率低于 30 则降一档（最低 0.5），高于 55 则升一档（不超过上限）。
 * 只统计连续渲染的帧，停止移动或切到后台造成的中断不计入。
 * 降档后的 60 秒内不允许回升到降档前的档位，避免来回抖动。
 */
export class AutoQualityController {
  private readonly steps: number[];
  private index: number;
  private ceiling: number;
  private ceilingUntil = 0;
  private lastFrameAt = 0;
  private frames = 0;
  private activeMs = 0;

  constructor(cap: number, initial: number, private readonly now: () => number = () => performance.now()) {
    const steps = AUTO_PIXEL_RATIO_STEPS.filter((step) => step <= cap + 1e-9);
    this.steps = steps.length > 0 ? steps : [Math.min(cap, 1)];
    this.index = nearestIndex(this.steps, initial);
    this.ceiling = this.steps.length - 1;
  }

  get pixelRatio(): number {
    return this.steps[this.index];
  }

  /** 记录一帧实际渲染；需要调整像素比时返回新值，否则返回 undefined。 */
  recordFrame(): number | undefined {
    const t = this.now();
    const dt = t - this.lastFrameAt;
    this.lastFrameAt = t;
    if (dt > PAUSE_MS || dt <= 0) {
      this.frames = 0;
      this.activeMs = 0;
      return undefined;
    }
    this.frames++;
    this.activeMs += dt;
    if (this.activeMs < WINDOW_MS) return undefined;

    const fps = (this.frames * 1000) / this.activeMs;
    this.frames = 0;
    this.activeMs = 0;

    if (fps < AUTO_LOW_FPS) {
      if (this.index === 0) return undefined;
      this.ceiling = this.index - 1;
      this.ceilingUntil = t + CEILING_HOLD_MS;
      this.index--;
      return this.steps[this.index];
    }
    if (fps > AUTO_HIGH_FPS && this.index < this.steps.length - 1) {
      if (this.index < this.ceiling || t >= this.ceilingUntil) {
        this.index++;
        return this.steps[this.index];
      }
    }
    return undefined;
  }
}
