import { afterEach, describe, expect, it, vi } from "vitest";
import type * as THREE from "three";
import { emptyFloorMap } from "../../lib/floorMap";
import { MAX_PITCH } from "../../lib/pose";
import { RoamController, type RoamScene } from "../RoamController";

/** 视角灵敏度：0.0025 弧度 / 像素（与 RoamController 内部一致）。 */
const LOOK = 0.0025;
const DT = 1 / 60;

type Listener = (event: any) => void;

interface FakeTarget {
  listeners: Map<string, Set<Listener>>;
  innerWidth: number;
  addEventListener(type: string, listener: Listener): void;
  removeEventListener(type: string, listener: Listener): void;
  setPointerCapture(pointerId: number): void;
  hasPointerCapture(pointerId: number): boolean;
  releasePointerCapture(pointerId: number): void;
}

function createTarget(): FakeTarget {
  const listeners = new Map<string, Set<Listener>>();
  const captured = new Set<number>();
  return {
    listeners,
    innerWidth: 1000,
    addEventListener(type, listener) {
      const set = listeners.get(type) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    setPointerCapture(pointerId) {
      captured.add(pointerId);
    },
    hasPointerCapture(pointerId) {
      return captured.has(pointerId);
    },
    releasePointerCapture(pointerId) {
      captured.delete(pointerId);
    },
  };
}

function listenerCount(target: FakeTarget): number {
  let total = 0;
  for (const set of target.listeners.values()) total += set.size;
  return total;
}

function dispatch(target: FakeTarget, type: string, event: Record<string, unknown>): void {
  const set = target.listeners.get(type);
  if (!set) return;
  for (const listener of [...set]) listener(event);
}

interface PointerOptions {
  pointerId?: number;
  pointerType?: string;
  button?: number;
  isPrimary?: boolean;
}

function pointerEvent(
  type: string,
  x: number,
  y: number,
  options: PointerOptions = {},
): Record<string, unknown> {
  return {
    type,
    pointerId: options.pointerId ?? 1,
    pointerType: options.pointerType ?? "mouse",
    button: options.button ?? 0,
    isPrimary: options.isPrimary ?? true,
    buttons: type === "pointerup" ? 0 : 1,
    clientX: x,
    clientY: y,
    preventDefault() {},
  };
}

interface CameraState {
  px: number;
  py: number;
  pz: number;
  rx: number;
  ry: number;
  rz: number;
  order: string;
}

function createCamera(): { camera: unknown; state: CameraState } {
  const state: CameraState = { px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0, order: "" };
  const camera = {
    position: {
      set(x: number, y: number, z: number): void {
        state.px = x;
        state.py = y;
        state.pz = z;
      },
    },
    rotation: {
      set(x: number, y: number, z: number, order: string): void {
        state.rx = x;
        state.ry = y;
        state.rz = z;
        state.order = order;
      },
    },
  };
  return { camera, state };
}

const FLY_SCENE: RoamScene = {
  start: { position: [0, 1, 0], yaw: 0, pitch: 0 },
  walkBounds: { min: [-10, -10, -10], max: [10, 10, 10] },
  flyBounds: { min: [-10, -10, -10], max: [10, 10, 10] },
  floor: null,
  floorReliable: false,
  eyeHeight: 1,
};

/** 漫游模式：平整地面在 y = 0，起点正好在视角高度上（地面跟随已收敛）。 */
const WALK_SCENE: RoamScene = {
  ...FLY_SCENE,
  floor: emptyFloorMap(),
  floorReliable: true,
  floorY: 0,
};

interface Harness {
  controller: RoamController;
  state: CameraState;
  element: FakeTarget;
  windowTarget: FakeTarget;
  changes: { count: number };
}

function createHarness(scene: RoamScene = FLY_SCENE): Harness {
  const windowTarget = createTarget();
  vi.stubGlobal("window", windowTarget);
  // isEditable() 用 instanceof HTMLElement；node 环境里没有 DOM，给个空类即可
  vi.stubGlobal("HTMLElement", class {});
  const { camera, state } = createCamera();
  const changes = { count: 0 };
  const controller = new RoamController(camera as THREE.PerspectiveCamera, () => {
    changes.count += 1;
  });
  const element = createTarget();
  controller.attach(element as unknown as HTMLElement);
  controller.setScene(scene, scene.floorReliable ? "walk" : "fly");
  return { controller, state, element, windowTarget, changes };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/** 一次完整拖拽：按下 → 移动 → 推进一帧 →（默认）松开。 */
function drag(
  controller: RoamController,
  element: FakeTarget,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  options: PointerOptions & { release?: boolean } = {},
): void {
  dispatch(element, "pointerdown", pointerEvent("pointerdown", fromX, fromY, options));
  dispatch(element, "pointermove", pointerEvent("pointermove", toX, toY, options));
  controller.update(DT);
  if (options.release !== false) {
    dispatch(element, "pointerup", pointerEvent("pointerup", toX, toY, options));
  }
}

describe("RoamController 视角拖拽", () => {
  it("只转视角（位置不变）时也要更新相机并通知重绘", () => {
    const { controller, state, element, changes } = createHarness();
    const base = changes.count;
    drag(controller, element, 100, 100, 300, 100);

    // 位置没动，但相机必须已经转过去
    expect(state.px).toBe(0);
    expect(state.py).toBe(1);
    expect(state.pz).toBe(0);
    expect(state.ry).toBeCloseTo(-200 * LOOK, 9);
    expect(state.rx).toBe(0);
    expect(controller.currentPose.yaw).toBeCloseTo(-200 * LOOK, 9);
    expect(changes.count).toBe(base + 1);
  });

  it("连续多次拖拽都生效（回归：只能拖动一下）", () => {
    const { controller, state, element } = createHarness();
    drag(controller, element, 100, 100, 300, 100);
    expect(state.ry).toBeCloseTo(-0.5, 9);
    drag(controller, element, 300, 100, 500, 100);
    expect(state.ry).toBeCloseTo(-1.0, 9);
    drag(controller, element, 500, 100, 700, 100);
    expect(state.ry).toBeCloseTo(-1.5, 9);
    expect(controller.currentPose.yaw).toBeCloseTo(-1.5, 9);
  });

  it("垂直拖拽更新俯仰", () => {
    const { controller, state, element } = createHarness();
    drag(controller, element, 100, 100, 100, 200);
    expect(state.rx).toBeCloseTo(-100 * LOOK, 9);
    expect(state.ry).toBe(0);
  });

  it("俯仰夹紧在 ±89°", () => {
    const { controller, state, element } = createHarness();
    drag(controller, element, 100, 100, 100, -10000);
    expect(state.rx).toBeCloseTo(MAX_PITCH, 9);
    drag(controller, element, 100, -10000, 100, 100);
    expect(state.rx).toBeCloseTo(-MAX_PITCH, 9);
  });

  it("漫游模式下拖拽同样更新相机", () => {
    const { controller, state, element, changes } = createHarness(WALK_SCENE);
    const base = changes.count;
    drag(controller, element, 100, 100, 300, 100);
    expect(state.ry).toBeCloseTo(-200 * LOOK, 9);
    expect(state.py).toBe(1);
    expect(changes.count).toBe(base + 1);
  });

  it("走动时相机朝向始终等于位姿（不跳变）", () => {
    const { controller, state, element } = createHarness();
    drag(controller, element, 100, 100, 300, 150);
    controller.setJoystick(0, 1);
    for (let i = 0; i < 30; i++) {
      controller.update(DT);
      expect(state.ry).toBe(controller.currentPose.yaw);
      expect(state.rx).toBe(controller.currentPose.pitch);
      expect(state.pz).toBe(controller.currentPose.position[2]);
    }
    expect(state.pz).toBeLessThan(0);
  });

  it("鼠标非左键不开始拖拽", () => {
    const { controller, state, element } = createHarness();
    dispatch(element, "pointerdown", pointerEvent("pointerdown", 100, 100, { button: 2 }));
    dispatch(element, "pointermove", pointerEvent("pointermove", 300, 100));
    controller.update(DT);
    expect(state.ry).toBe(0);
  });

  it("触屏左半屏按下留给摇杆，右半屏才拖拽", () => {
    const { controller, state, element } = createHarness();
    drag(controller, element, 100, 300, 200, 300, { pointerType: "touch", pointerId: 7 });
    expect(state.ry).toBe(0);
    drag(controller, element, 600, 300, 700, 300, { pointerType: "touch", pointerId: 8 });
    expect(state.ry).toBeCloseTo(-100 * LOOK, 9);
  });
});

describe("RoamController 指针状态", () => {
  it("丢了 pointerup 之后，同 id 的下一次按下仍能开始拖拽", () => {
    const { controller, state, element } = createHarness();
    dispatch(element, "pointerdown", pointerEvent("pointerdown", 100, 100));
    dispatch(element, "pointermove", pointerEvent("pointermove", 150, 100));
    // 没有 pointerup：模拟它丢了
    dispatch(element, "pointerdown", pointerEvent("pointerdown", 500, 100));
    dispatch(element, "pointermove", pointerEvent("pointermove", 600, 100));
    controller.update(DT);
    expect(state.ry).toBeCloseTo(-(50 + 100) * LOOK, 9);
  });

  it("lostpointercapture 结束拖拽", () => {
    const { controller, state, element } = createHarness();
    dispatch(element, "pointerdown", pointerEvent("pointerdown", 100, 100));
    dispatch(element, "pointermove", pointerEvent("pointermove", 200, 100));
    dispatch(element, "lostpointercapture", pointerEvent("lostpointercapture", 200, 100));
    dispatch(element, "pointermove", pointerEvent("pointermove", 300, 100));
    controller.update(DT);
    expect(state.ry).toBeCloseTo(-100 * LOOK, 9);
  });

  it("窗口失焦不打断正在进行的拖拽", () => {
    const { controller, state, element, windowTarget } = createHarness();
    dispatch(element, "pointerdown", pointerEvent("pointerdown", 100, 100));
    dispatch(element, "pointermove", pointerEvent("pointermove", 200, 100));
    dispatch(windowTarget, "blur", { type: "blur" });
    dispatch(element, "pointermove", pointerEvent("pointermove", 300, 100));
    controller.update(DT);
    expect(state.ry).toBeCloseTo(-200 * LOOK, 9);
  });

  it("已有手指在拖拽时忽略另一根手指", () => {
    const { controller, state, element } = createHarness();
    const first = { pointerId: 5, pointerType: "touch", isPrimary: true };
    const second = { pointerId: 6, pointerType: "touch", isPrimary: false };
    dispatch(element, "pointerdown", pointerEvent("pointerdown", 600, 100, first));
    dispatch(element, "pointerdown", pointerEvent("pointerdown", 600, 400, second));
    dispatch(element, "pointermove", pointerEvent("pointermove", 700, 400, second));
    dispatch(element, "pointermove", pointerEvent("pointermove", 700, 100, first));
    controller.update(DT);
    // 只有第一根手指的 100px 生效；第二根手指的 100px 被忽略
    expect(state.ry).toBeCloseTo(-100 * LOOK, 9);
    expect(state.rx).toBe(0);
  });

  it("触屏丢了结束事件后，下一根主手指仍能开始拖拽", () => {
    const { controller, state, element } = createHarness();
    const stale = { pointerId: 5, pointerType: "touch", isPrimary: true };
    const next = { pointerId: 7, pointerType: "touch", isPrimary: true };
    dispatch(element, "pointerdown", pointerEvent("pointerdown", 600, 100, stale));
    dispatch(element, "pointermove", pointerEvent("pointermove", 650, 100, stale));
    // 没有 pointerup / pointercancel / lostpointercapture：模拟全部丢失
    dispatch(element, "pointerdown", pointerEvent("pointerdown", 600, 300, next));
    dispatch(element, "pointermove", pointerEvent("pointermove", 700, 300, next));
    controller.update(DT);
    expect(state.ry).toBeCloseTo(-(50 + 100) * LOOK, 9);
  });

  it("detach 之后不再响应事件，且监听器全部移除", () => {
    const { controller, state, element, windowTarget } = createHarness();
    controller.detach();
    expect(listenerCount(element)).toBe(0);
    expect(listenerCount(windowTarget)).toBe(0);
    dispatch(element, "pointerdown", pointerEvent("pointerdown", 100, 100));
    dispatch(element, "pointermove", pointerEvent("pointermove", 300, 100));
    controller.update(DT);
    expect(state.ry).toBe(0);
  });
});

describe("RoamController 按需渲染", () => {
  it("没有输入时不通知重绘（飞行模式）", () => {
    const { controller, state, changes } = createHarness();
    const base = changes.count;
    for (let i = 0; i < 180; i++) controller.update(DT);
    expect(changes.count).toBe(base);
    expect(state).toEqual({ px: 0, py: 1, pz: 0, rx: 0, ry: 0, rz: 0, order: "YXZ" });
  });

  it("没有输入时不通知重绘（漫游模式，地面跟随已收敛）", () => {
    const { controller, state, changes } = createHarness(WALK_SCENE);
    const base = changes.count;
    for (let i = 0; i < 180; i++) controller.update(DT);
    expect(changes.count).toBe(base);
    expect(state.py).toBe(1);
  });

  it("位置变化时更新相机位置并通知重绘", () => {
    const { controller, state, changes } = createHarness();
    const base = changes.count;
    controller.setJoystick(0, 1);
    for (let i = 0; i < 30; i++) controller.update(DT);
    expect(state.pz).toBeLessThan(-0.1);
    expect(state.px).toBe(0);
    expect(changes.count).toBeGreaterThan(base);
  });

  it("滚轮沿视线前进", () => {
    const { controller, state, element, changes } = createHarness();
    const base = changes.count;
    dispatch(element, "wheel", { type: "wheel", deltaY: -200, deltaMode: 0, preventDefault() {} });
    controller.update(DT);
    expect(state.pz).toBeCloseTo(-(1 - Math.exp(-10 / 60)), 6);
    expect(changes.count).toBe(base + 1);
  });

  it("R 复位回到起始位姿并更新相机", () => {
    const { controller, state, element, windowTarget, changes } = createHarness();
    drag(controller, element, 100, 100, 300, 200);
    const base = changes.count;
    dispatch(windowTarget, "keydown", {
      type: "keydown",
      code: "KeyR",
      key: "r",
      repeat: false,
      target: null,
      preventDefault() {},
    });
    expect(state.ry).toBe(0);
    expect(state.rx).toBe(0);
    expect(state.px).toBe(0);
    expect(state.py).toBe(1);
    expect(state.pz).toBe(0);
    expect(changes.count).toBe(base + 1);
  });
});
