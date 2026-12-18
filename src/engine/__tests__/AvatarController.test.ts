import { afterEach, describe, expect, it, vi } from "vitest";
import type * as THREE from "three";
import { CAMERA, OBSTACLES, START, WALK_RADIUS, groundHeight } from "../../lib/portalLayout";
import { AvatarController, JUMP_SPEED, WALK_SPEED, type AvatarWorld } from "../AvatarController";

/** 视角灵敏度：0.005 弧度 / 像素（与 AvatarController 内部一致）。 */
const LOOK = 0.005;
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

interface Harness {
  controller: AvatarController;
  state: CameraState;
  element: FakeTarget;
  windowTarget: FakeTarget;
  changes: { count: number };
  picks: { x: number; y: number }[];
}

function createHarness(): Harness {
  const windowTarget = createTarget();
  vi.stubGlobal("window", windowTarget);
  // isEditable() 用 instanceof HTMLElement；node 环境里没有 DOM，给个空类即可
  vi.stubGlobal("HTMLElement", class {});
  const { camera, state } = createCamera();
  const changes = { count: 0 };
  const controller = new AvatarController(camera as THREE.PerspectiveCamera, () => {
    changes.count += 1;
  });
  const element = createTarget();
  controller.attach(element as unknown as HTMLElement);
  const picks: { x: number; y: number }[] = [];
  controller.setPickGround((x, y) => {
    picks.push({ x, y });
    return [2, -3];
  });
  return { controller, state, element, windowTarget, changes, picks };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function key(target: FakeTarget, type: "keydown" | "keyup", code: string): void {
  dispatch(target, type, { type, code, key: code, repeat: false, target: null, preventDefault() {} });
}

function run(controller: AvatarController, frames: number): void {
  for (let i = 0; i < frames; i++) controller.update(DT);
}

/** 一次完整拖拽：按下 → 移动 → 推进一帧 → 松开。 */
function drag(
  controller: AvatarController,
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

describe("AvatarController 键盘移动", () => {
  it("W 沿相机朝向前进（起点朝 +Z）", () => {
    const { controller, windowTarget } = createHarness();
    key(windowTarget, "keydown", "KeyW");
    run(controller, 60);
    expect(controller.state.z).toBeGreaterThan(START.z + 1);
    expect(controller.state.x).toBeCloseTo(START.x, 6);
    // 面向前进方向
    expect(controller.state.heading).toBeCloseTo(0, 2);
  });

  it("S 后退、A 左移、D 右移（相机朝 +Z 时右是 -X）", () => {
    const back = createHarness();
    key(back.windowTarget, "keydown", "KeyS");
    run(back.controller, 60);
    expect(back.controller.state.z).toBeLessThan(START.z - 1);

    const left = createHarness();
    key(left.windowTarget, "keydown", "KeyA");
    run(left.controller, 60);
    expect(left.controller.state.x).toBeGreaterThan(1);

    const right = createHarness();
    key(right.windowTarget, "keydown", "KeyD");
    run(right.controller, 60);
    expect(right.controller.state.x).toBeLessThan(-1);
  });

  it("方向键等效于 WASD，Shift 加速", () => {
    const arrow = createHarness();
    key(arrow.windowTarget, "keydown", "ArrowUp");
    run(arrow.controller, 60);
    expect(arrow.controller.state.z).toBeGreaterThan(START.z + 1);

    const walk = createHarness();
    key(walk.windowTarget, "keydown", "KeyW");
    run(walk.controller, 120);
    const walkDistance = walk.controller.state.z - START.z;

    const sprint = createHarness();
    key(sprint.windowTarget, "keydown", "ShiftLeft");
    key(sprint.windowTarget, "keydown", "KeyW");
    run(sprint.controller, 120);
    expect(sprint.controller.state.z - START.z).toBeGreaterThan(walkDistance * 1.5);
  });

  it("松开按键后停下，速度归零", () => {
    const { controller, windowTarget } = createHarness();
    key(windowTarget, "keydown", "KeyW");
    run(controller, 30);
    key(windowTarget, "keyup", "KeyW");
    run(controller, 120);
    expect(controller.state.speed).toBe(0);
    const z = controller.state.z;
    run(controller, 60);
    expect(controller.state.z).toBe(z);
  });

  it("R 回到起点与初始视角", () => {
    const { controller, windowTarget, element, state } = createHarness();
    key(windowTarget, "keydown", "KeyW");
    drag(controller, element, 100, 100, 300, 200);
    run(controller, 60);
    key(windowTarget, "keyup", "KeyW");
    key(windowTarget, "keydown", "KeyR");
    expect(controller.state.x).toBe(START.x);
    expect(controller.state.z).toBe(START.z);
    expect(controller.state.yaw).toBe(CAMERA.yaw);
    expect(controller.state.pitch).toBe(CAMERA.pitch);
    expect(state.ry).toBe(CAMERA.yaw);
  });
});

describe("AvatarController 视角与相机", () => {
  it("拖拽环绕：只转相机，头像不动", () => {
    const { controller, state, element } = createHarness();
    drag(controller, element, 100, 100, 300, 100);
    expect(controller.state.x).toBe(START.x);
    expect(controller.state.z).toBe(START.z);
    expect(controller.state.yaw).toBeCloseTo(CAMERA.yaw - 200 * LOOK, 9);
    expect(state.ry).toBeCloseTo(CAMERA.yaw - 200 * LOOK, 9);
    expect(state.order).toBe("YXZ");
  });

  it("连续多次拖拽都生效", () => {
    const { controller, element } = createHarness();
    drag(controller, element, 100, 100, 300, 100);
    drag(controller, element, 300, 100, 500, 100);
    drag(controller, element, 500, 100, 700, 100);
    expect(controller.state.yaw).toBeCloseTo(CAMERA.yaw - 600 * LOOK, 9);
  });

  it("俯仰夹紧在相机允许的范围内", () => {
    const { controller, element } = createHarness();
    drag(controller, element, 100, 100, 100, -10000);
    expect(controller.state.pitch).toBe(CAMERA.maxPitch);
    drag(controller, element, 100, -10000, 100, 100000);
    expect(controller.state.pitch).toBe(CAMERA.minPitch);
  });

  it("滚轮调相机距离，并夹紧", () => {
    const { controller, element } = createHarness();
    dispatch(element, "wheel", { type: "wheel", deltaY: 300, deltaMode: 0, preventDefault() {} });
    run(controller, 120);
    expect(controller.state.distance).toBeGreaterThan(CAMERA.distance + 0.5);
    for (let i = 0; i < 20; i++) {
      dispatch(element, "wheel", { type: "wheel", deltaY: 300, deltaMode: 0, preventDefault() {} });
    }
    run(controller, 240);
    expect(controller.state.distance).toBeCloseTo(CAMERA.maxDistance, 3);
  });

  it("相机在大厅内：贴近后墙时沿视线拉近", () => {
    const { controller, state, windowTarget } = createHarness();
    key(windowTarget, "keydown", "KeyS");
    run(controller, 600);
    key(windowTarget, "keyup", "KeyS");
    run(controller, 120);
    // 头像停在可走半径上
    expect(Math.hypot(controller.state.x, controller.state.z)).toBeCloseTo(WALK_RADIUS, 3);
    // 相机在头像身后（-Z 方向），但没有穿出后墙
    expect(state.pz).toBeGreaterThan(controller.state.z);
    expect(Math.hypot(state.px, state.pz)).toBeLessThanOrEqual(11.1 + 1e-6);
    expect(controller.cameraDistance).toBeLessThan(controller.state.distance);
  });

  it("鼠标非左键不拖拽；触屏左半屏留给摇杆", () => {
    const { controller, element } = createHarness();
    drag(controller, element, 100, 100, 300, 100, { button: 2 });
    expect(controller.state.yaw).toBe(CAMERA.yaw);
    drag(controller, element, 100, 300, 200, 300, { pointerType: "touch", pointerId: 7 });
    expect(controller.state.yaw).toBe(CAMERA.yaw);
    drag(controller, element, 600, 300, 700, 300, { pointerType: "touch", pointerId: 8 });
    expect(controller.state.yaw).toBeCloseTo(CAMERA.yaw - 100 * LOOK, 9);
  });

  it("detach 之后不再响应事件，且监听器全部移除", () => {
    const { controller, element, windowTarget } = createHarness();
    controller.detach();
    expect(listenerCount(element)).toBe(0);
    expect(listenerCount(windowTarget)).toBe(0);
    key(windowTarget, "keydown", "KeyW");
    run(controller, 60);
    expect(controller.state.z).toBe(START.z);
  });
});

describe("AvatarController 点击地面与摇杆", () => {
  it("点击地面：走过去并停在目标点", () => {
    const { controller, element, picks } = createHarness();
    dispatch(element, "pointerdown", pointerEvent("pointerdown", 400, 300));
    dispatch(element, "pointerup", pointerEvent("pointerup", 400, 300));
    expect(picks).toEqual([{ x: 400, y: 300 }]);
    expect(controller.currentGoal).toEqual([2, -3]);
    run(controller, 600);
    expect(controller.currentGoal).toBeNull();
    expect(controller.state.x).toBeCloseTo(2, 1);
    expect(controller.state.z).toBeCloseTo(-3, 1);
    expect(controller.state.speed).toBe(0);
  });

  it("拖拽不算点击", () => {
    const { controller, element, picks } = createHarness();
    drag(controller, element, 400, 300, 460, 340);
    expect(picks).toEqual([]);
    expect(controller.currentGoal).toBeNull();
  });

  it("键盘输入会取消点击目标", () => {
    const { controller, element, windowTarget } = createHarness();
    dispatch(element, "pointerdown", pointerEvent("pointerdown", 400, 300));
    dispatch(element, "pointerup", pointerEvent("pointerup", 400, 300));
    key(windowTarget, "keydown", "KeyS");
    controller.update(DT);
    expect(controller.currentGoal).toBeNull();
  });

  it("点不到地面时什么都不做", () => {
    const { controller, element } = createHarness();
    controller.setPickGround(() => null);
    dispatch(element, "pointerdown", pointerEvent("pointerdown", 400, 300));
    dispatch(element, "pointerup", pointerEvent("pointerup", 400, 300));
    expect(controller.currentGoal).toBeNull();
  });

  it("摇杆：向前推沿相机朝向前进", () => {
    const { controller } = createHarness();
    controller.setJoystick(0, 1);
    run(controller, 60);
    expect(controller.state.z).toBeGreaterThan(START.z + 1);
    controller.setJoystick(0, 0);
    run(controller, 120);
    expect(controller.state.speed).toBe(0);
  });

  it("不会走进人物包围盒", () => {
    const { controller } = createHarness();
    const box = OBSTACLES[0];
    controller.setGoal((box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2);
    run(controller, 600);
    const inside =
      controller.state.x > box.min[0] - 0.3 &&
      controller.state.x < box.max[0] + 0.3 &&
      controller.state.z > box.min[1] - 0.3 &&
      controller.state.z < box.max[1] + 0.3;
    expect(inside).toBe(false);
  });
});

describe("AvatarController 跳跃", () => {
  it("空格起跳：先升后落，回到地面", () => {
    const { controller, windowTarget } = createHarness();
    const ground = controller.state.y;
    key(windowTarget, "keydown", "Space");
    let peak = ground;
    for (let i = 0; i < 120; i++) {
      controller.update(DT);
      peak = Math.max(peak, controller.state.y);
    }
    // 约 1.25 米
    expect(peak).toBeGreaterThan(ground + 1.1);
    expect(peak).toBeLessThan(ground + 1.45);
    expect(controller.state.airborne).toBe(false);
    expect(controller.state.y).toBeCloseTo(ground, 3);
    expect(controller.state.ground).toBeCloseTo(ground, 3);
  });

  it("空中不能二段跳", () => {
    const { controller, windowTarget } = createHarness();
    key(windowTarget, "keydown", "Space");
    run(controller, 8);
    expect(controller.state.airborne).toBe(true);
    const before = controller.state.y;
    controller.jump();
    controller.update(DT);
    expect(controller.state.y - before).toBeLessThan(JUMP_SPEED * DT);
  });

  it("按住空格（按键重复）不会连跳", () => {
    const { controller, windowTarget } = createHarness();
    const ground = controller.state.y;
    key(windowTarget, "keydown", "Space");
    for (let i = 0; i < 120; i++) {
      // 模拟按住不放时浏览器反复发来的 keydown
      dispatch(windowTarget, "keydown", { type: "keydown", code: "Space", key: " ", repeat: true, target: null, preventDefault() {} });
      controller.update(DT);
    }
    expect(controller.state.airborne).toBe(false);
    expect(controller.state.y).toBeCloseTo(ground, 3);
  });

  it("起跳后仍能水平移动，落地后速度归零", () => {
    const { controller, windowTarget } = createHarness();
    key(windowTarget, "keydown", "Space");
    key(windowTarget, "keydown", "KeyW");
    run(controller, 20);
    expect(controller.state.airborne).toBe(true);
    expect(controller.state.z).toBeGreaterThan(START.z + 0.3);
    key(windowTarget, "keyup", "KeyW");
    run(controller, 120);
    expect(controller.state.airborne).toBe(false);
    expect(controller.state.speed).toBe(0);
  });

  it("起跳前先蓄力下蹲，蹲到底才离地", () => {
    const { controller, windowTarget } = createHarness();
    key(windowTarget, "keydown", "Space");
    controller.update(DT);
    expect(controller.state.airborne).toBe(false);
    expect(controller.state.crouch).toBeGreaterThan(0);
    run(controller, 8);
    expect(controller.state.airborne).toBe(true);
    expect(controller.state.crouch).toBe(0);
  });

  it("蓄力时再按空格不会加长时间", () => {
    const { controller, windowTarget } = createHarness();
    key(windowTarget, "keydown", "Space");
    controller.update(DT);
    const crouch = controller.state.crouch;
    controller.jump();
    controller.update(DT);
    // 蓄力在继续走完，没有被重置成完整的下蹲
    expect(controller.state.crouch).toBeGreaterThan(crouch);
  });

  it("落地有屈膝缓冲，随后归零", () => {
    const { controller, windowTarget } = createHarness();
    key(windowTarget, "keydown", "Space");
    let wasAirborne = false;
    let landed = false;
    for (let i = 0; i < 240 && !landed; i++) {
      controller.update(DT);
      if (controller.state.airborne) wasAirborne = true;
      else if (wasAirborne) landed = true;
    }
    expect(landed).toBe(true);
    expect(controller.state.land).toBeGreaterThan(0.5);
    run(controller, 60);
    expect(controller.state.land).toBe(0);
    expect(controller.state.airborne).toBe(false);
  });

  it("上升时竖直速度为正、下落时为负", () => {
    const { controller, windowTarget } = createHarness();
    key(windowTarget, "keydown", "Space");
    let up = 0;
    let down = 0;
    for (let i = 0; i < 120; i++) {
      controller.update(DT);
      if (controller.state.vy > 0) up++;
      if (controller.state.vy < 0) down++;
    }
    expect(up).toBeGreaterThan(5);
    expect(down).toBeGreaterThan(5);
  });
});

describe("AvatarController 跳跃时的相机", () => {
  it("相机只跟一部分升高：头像在画面里明显往上", () => {
    const { camera, state } = createCamera();
    const controller = new AvatarController(camera as THREE.PerspectiveCamera, () => {}, {
      world: {
        constrain: (_from, to) => [to[0], to[1]],
        groundHeight: () => 0,
        cameraClearance: (_tx, _ty, _tz, _dir, distance) => distance,
      },
      start: { x: 0, z: 0, heading: 0 },
    });
    const base = state.py;
    controller.jump();
    let peak = 0;
    let rise = 0;
    for (let i = 0; i < 120; i++) {
      controller.update(DT);
      const lift = controller.state.y - controller.state.ground;
      if (lift > peak) {
        peak = lift;
        rise = state.py - base;
      }
    }
    expect(peak).toBeGreaterThan(1.1);
    expect(rise).toBeGreaterThan(peak * 0.2);
    expect(rise).toBeLessThan(peak * 0.7);
  });
});

describe("AvatarController WebXR 输入", () => {
  it("setMove 按 moveYaw 的方向移动，不改变相机视角", () => {
    const { controller } = createHarness();
    // moveYaw = 0：水平前向是 -Z
    controller.setMoveYaw(0);
    controller.setMove(1, 0);
    run(controller, 30);
    expect(controller.state.z).toBeLessThan(START.z - 0.5);
    expect(controller.state.yaw).toBeCloseTo(CAMERA.yaw);
    controller.setMove(0, 0);
    controller.setMoveYaw(null);
    run(controller, 120);
    expect(controller.state.speed).toBe(0);
  });

  it("nudgeBy 把世界位移并入下一帧", () => {
    const { controller } = createHarness();
    controller.nudgeBy(0.5, 0.25);
    controller.nudgeBy(0.1, 0);
    controller.update(DT);
    expect(controller.state.x).toBeCloseTo(START.x + 0.6);
    expect(controller.state.z).toBeCloseTo(START.z + 0.25);
    controller.update(DT);
    expect(controller.state.x).toBeCloseTo(START.x + 0.6);
  });

  it("teleport 落到目标点的地面并清掉点击目标", () => {
    const { controller } = createHarness();
    controller.setGoal(3, 3);
    controller.teleport(2, -3);
    expect(controller.state.x).toBeCloseTo(2);
    expect(controller.state.z).toBeCloseTo(-3);
    expect(controller.state.y).toBeCloseTo(groundHeight(2, -3));
    expect(controller.state.ground).toBeCloseTo(groundHeight(2, -3));
    expect(controller.currentGoal).toBeNull();
    expect(controller.state.airborne).toBe(false);
  });

  it("teleport 可以直接落进门洞走廊", () => {
    const { controller } = createHarness();
    controller.teleport(0.5, 12);
    expect(controller.state.x).toBeCloseTo(0.5);
    expect(controller.state.z).toBeCloseTo(12);
    expect(controller.state.y).toBeCloseTo(groundHeight(0.5, 12));
  });
});

describe("AvatarController 按需渲染", () => {
  it("没有输入时不通知重绘", () => {
    const { controller, changes } = createHarness();
    const base = changes.count;
    run(controller, 180);
    expect(changes.count).toBe(base);
    expect(controller.state.speed).toBe(0);
  });

  it("移动时通知重绘；稳定后的速度不超过步行速度", () => {
    const { controller, windowTarget, changes } = createHarness();
    const base = changes.count;
    key(windowTarget, "keydown", "KeyW");
    run(controller, 60);
    expect(changes.count).toBeGreaterThan(base);
    expect(controller.state.speed).toBeLessThanOrEqual(WALK_SPEED + 1e-6);
    expect(controller.state.speed).toBeGreaterThan(WALK_SPEED * 0.9);
  });
});

describe("AvatarController 大位移分段过碰撞", () => {
  /** 一堵薄墙：身体（半径 0.25 米）碰到 x ∈ (0.25, 0.85) 就退回原位；墙后面是可以站的地面 */
  const blocked = (x: number): boolean => x > 0.25 && x < 0.85;

  function createWallHarness(): AvatarController {
    const { camera } = createCamera();
    return new AvatarController(camera as THREE.PerspectiveCamera, () => {}, {
      world: {
        constrain: (from, to) => (blocked(to[0]) ? [from[0], from[1]] : [to[0], to[1]]),
        groundHeight: () => 0,
        cameraClearance: (_tx, _ty, _tz, _dir, distance) => distance,
      },
      start: { x: 0, z: 0, heading: 0 },
    });
  }

  it("单帧位移超过身体半径时不会穿过薄墙", () => {
    const controller = createWallHarness();
    controller.nudgeBy(1, 0);
    controller.update(DT);
    // 停在墙前最后一段走到的位置，而不是墙后的 1 米处
    expect(controller.state.x).toBeLessThanOrEqual(0.25);
    expect(controller.state.x).toBeGreaterThan(0);
  });

  it("被墙挡住后仍能往回走（不会卡死）", () => {
    const controller = createWallHarness();
    controller.nudgeBy(1, 0);
    controller.update(DT);
    const x = controller.state.x;
    controller.nudgeBy(-0.15, 0);
    controller.update(DT);
    expect(controller.state.x).toBeCloseTo(x - 0.15);
  });

  it("小位移与平时一样：一次过碰撞", () => {
    const controller = createWallHarness();
    controller.nudgeBy(0.1, 0);
    controller.update(DT);
    expect(controller.state.x).toBeCloseTo(0.1);
  });
});

describe("AvatarController 不落进死角", () => {
  /** 墙角：进了 x > 1 且 z > 1 的区域就再也走不动 */
  const pocketWorld: AvatarWorld = {
    constrain: (from, to) => (from[0] > 1 && from[1] > 1 ? [from[0], from[1]] : [to[0], to[1]]),
    resolveGoal: (x, z) => [x, z],
    groundHeight: () => 0,
    cameraClearance: (_tx, _ty, _tz, _dir, distance) => distance,
  };

  function createPocketHarness(): AvatarController {
    const { camera } = createCamera();
    return new AvatarController(camera as THREE.PerspectiveCamera, () => {}, {
      world: pocketWorld,
      start: { x: 0, z: 0, heading: 0 },
    });
  }

  it("瞬移不会落到走不出来的死角", () => {
    const controller = createPocketHarness();
    expect(controller.canStandAt(2, 2)).toBe(false);
    controller.teleport(2, 2);
    expect(controller.state.x).toBe(0);
    expect(controller.state.z).toBe(0);
  });

  it("WebXR 位移不会把人拖进死角", () => {
    const controller = createPocketHarness();
    controller.nudgeBy(1.5, 1.5);
    controller.update(DT);
    expect(controller.state.x).toBe(0);
    expect(controller.state.z).toBe(0);
  });

  it("能走开的地方照常瞬移", () => {
    const controller = createPocketHarness();
    expect(controller.canStandAt(0.5, 0.5)).toBe(true);
    controller.teleport(0.5, 0.5);
    expect(controller.state.x).toBeCloseTo(0.5);
    expect(controller.state.z).toBeCloseTo(0.5);
  });
});
