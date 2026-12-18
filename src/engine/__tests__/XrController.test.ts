import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import type { AvatarController } from "../AvatarController";
import type { GridHit } from "../collisionGrid";
import type { SplatEngine } from "../SplatEngine";
import { applyDeadzone, isFist, isPinching, XrController, yawOf, type XrScene } from "../XrController";

describe("applyDeadzone", () => {
  it("死区内输出 0", () => {
    expect(applyDeadzone(0.1, -0.1)).toEqual([0, 0]);
    expect(applyDeadzone(0, 0)).toEqual([0, 0]);
  });

  it("推到边缘保持 1，方向不变", () => {
    const [x, y] = applyDeadzone(1, 0);
    expect(x).toBeCloseTo(1);
    expect(y).toBeCloseTo(0);
    const [dx, dy] = applyDeadzone(0.6, 0.8);
    expect(dx).toBeCloseTo(0.6);
    expect(dy).toBeCloseTo(0.8);
  });

  it("死区外按比例放大到 0–1", () => {
    const [x] = applyDeadzone(0.59, 0);
    expect(x).toBeGreaterThan(0.4);
    expect(x).toBeLessThan(0.6);
    const [near] = applyDeadzone(0.2, 0);
    expect(near).toBeGreaterThan(0);
    expect(near).toBeLessThan(0.05);
  });
});

describe("yawOf", () => {
  const yaw = (axis: THREE.Vector3, angle: number): number =>
    yawOf(new THREE.Quaternion().setFromAxisAngle(axis, angle));
  const Y = new THREE.Vector3(0, 1, 0);
  const X = new THREE.Vector3(1, 0, 0);

  it("朝 -Z 的头：偏航 0", () => {
    expect(yawOf({ x: 0, y: 0, z: 0, w: 1 })).toBeCloseTo(0);
  });

  it("朝 +Z：偏航 π", () => {
    expect(yaw(Y, Math.PI)).toBeCloseTo(Math.PI);
  });

  it("朝 +X：偏航 -π/2；朝 -X：偏航 π/2", () => {
    expect(yaw(Y, -Math.PI / 2)).toBeCloseTo(-Math.PI / 2);
    expect(yaw(Y, Math.PI / 2)).toBeCloseTo(Math.PI / 2);
  });

  it("抬头低头不改变偏航", () => {
    expect(yaw(X, 0.5)).toBeCloseTo(0);
    expect(yaw(X, -0.8)).toBeCloseTo(0);
  });
});

describe("isPinching / isFist", () => {
  const v = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);

  it("拇指尖与食指尖靠近算捏合", () => {
    expect(isPinching(v(0, 0, 0), v(0.01, 0.01, 0))).toBe(true);
    expect(isPinching(v(0, 0, 0), v(0.05, 0, 0))).toBe(false);
  });

  it("四个指尖都收向手腕算握拳", () => {
    const wrist = v(0, 0, 0);
    expect(isFist(wrist, [v(0.05, 0.03, 0), v(0.05, 0, 0), v(0.05, -0.03, 0), v(0.05, -0.06, 0)])).toBe(true);
    // 食指伸直（捏合瞄准的姿势）：不是握拳
    expect(isFist(wrist, [v(0.16, 0.03, 0), v(0.05, 0, 0), v(0.05, -0.03, 0), v(0.05, -0.06, 0)])).toBe(false);
    // 关节缺失时不算
    expect(isFist(wrist, [v(0.05, 0.03, 0), v(0.05, 0, 0)])).toBe(false);
  });
});

// ---- beforeUpdate：把头显 / 手柄 / 手势变成头像的输入 ----

interface Internals {
  session: unknown;
  aiming: string | null;
  target: THREE.Vector3 | null;
  yaw: number;
  grab: { left: THREE.Vector3 | null; right: THREE.Vector3 | null };
  reticle: THREE.Mesh;
  beam: THREE.Line;
}

interface Pose {
  position: [number, number, number];
}

type Joints = Record<string, [number, number, number]>;

const REF_SPACE = {} as XRReferenceSpace;

const toTransform = (pose: Pose): { transform: { position: { x: number; y: number; z: number }; orientation: { x: number; y: number; z: number; w: number } } } => ({
  transform: {
    position: { x: pose.position[0], y: pose.position[1], z: pose.position[2] },
    orientation: { x: 0, y: 0, z: 0, w: 1 },
  },
});

function makeHarness() {
  const head = { position: new THREE.Vector3(0, 1.6, 0), quaternion: new THREE.Quaternion() };
  const xrState = { isPresenting: true, getReferenceSpace: () => REF_SPACE, getCamera: () => head };
  const engine = {
    scene: new THREE.Scene(),
    xrRig: new THREE.Group(),
    renderer: { xr: xrState },
    setXrQuality: vi.fn(),
  };
  const avatar = {
    nudgeBy: vi.fn(),
    setMove: vi.fn(),
    setMoveYaw: vi.fn(),
    jump: vi.fn(),
    teleport: vi.fn(),
    restoreCamera: vi.fn(),
    canStandAt: vi.fn(() => true),
  };
  const scene = {
    raycastGround: vi.fn<(origin: THREE.Vector3, direction: THREE.Vector3, maxDistance: number) => GridHit | null>(() => null),
    setAvatarVisible: vi.fn(),
  };
  const xr = new XrController({
    engine: engine as unknown as SplatEngine,
    avatar: avatar as unknown as AvatarController,
    scene: scene as unknown as XrScene,
  });
  const session = { inputSources: [] as XRInputSource[], end: vi.fn(), addEventListener: vi.fn() };
  const inside = xr as unknown as Internals;
  inside.session = session;
  const frame = {
    getPose: (space: { pose?: Pose }) => (space.pose ? toTransform(space.pose) : null),
    getJointPose: (space: { pose?: Pose }) => (space.pose ? toTransform(space.pose) : null),
  } as unknown as XRFrame;
  return { xr, head, engine, xrState, avatar, scene, session, frame, inside };
}

function pad(side: "left" | "right", options: { axes?: [number, number]; pressed?: number[] } = {}): XRInputSource {
  const [x, y] = options.axes ?? [0, 0];
  const pressed = options.pressed ?? [];
  return {
    handedness: side,
    targetRaySpace: { pose: { position: [side === "left" ? -0.2 : 0.2, 1.2, -0.2] } },
    gamepad: {
      axes: [0, 0, x, y],
      buttons: Array.from({ length: 7 }, (_, i) => ({ pressed: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 })),
    },
  } as unknown as XRInputSource;
}

function hand(side: "left" | "right", joints: Joints): XRInputSource {
  const map = new Map(Object.entries(joints).map(([id, position]) => [id, { pose: { position } }]));
  return {
    handedness: side,
    hand: map,
    targetRaySpace: { pose: { position: [0, 1.2, -0.2] } },
  } as unknown as XRInputSource;
}

function setJoints(source: XRInputSource, joints: Joints): void {
  const map = (source as unknown as { hand: Map<string, { pose: Pose }> }).hand;
  for (const [id, position] of Object.entries(joints)) {
    const space = map.get(id);
    if (space) space.pose = { position };
  }
}

/** 握拳：四个指尖都收在手腕附近 */
const fistJoints = ([x, y, z]: [number, number, number]): Joints => ({
  wrist: [x, y, z],
  "thumb-tip": [x + 0.03, y + 0.02, z - 0.03],
  "index-finger-tip": [x + 0.05, y, z - 0.05],
  "index-finger-phalanx-proximal": [x + 0.04, y, z - 0.02],
  "middle-finger-tip": [x + 0.05, y, z - 0.04],
  "ring-finger-tip": [x + 0.05, y, z - 0.03],
  "pinky-finger-tip": [x + 0.05, y, z - 0.02],
});

/** 捏合：拇指尖与食指尖贴在一起，其余手指伸直 */
const pinchJoints = ([x, y, z]: [number, number, number]): Joints => ({
  wrist: [x, y, z],
  "thumb-tip": [x + 0.06, y, z - 0.115],
  "index-finger-tip": [x + 0.06, y + 0.01, z - 0.12],
  "index-finger-phalanx-proximal": [x + 0.05, y, z - 0.03],
  "middle-finger-tip": [x + 0.05, y, z - 0.14],
  "ring-finger-tip": [x + 0.05, y, z - 0.13],
  "pinky-finger-tip": [x + 0.05, y, z - 0.12],
});

/** 张开：既不捏合也不握拳 */
const openJoints = ([x, y, z]: [number, number, number]): Joints => ({
  wrist: [x, y, z],
  "thumb-tip": [x + 0.08, y, z - 0.06],
  "index-finger-tip": [x + 0.04, y, z - 0.18],
  "index-finger-phalanx-proximal": [x + 0.04, y, z - 0.04],
  "middle-finger-tip": [x + 0.02, y, z - 0.19],
  "ring-finger-tip": [x, y, z - 0.18],
  "pinky-finger-tip": [x - 0.02, y, z - 0.16],
});

const hit = (x: number, y: number, z: number): GridHit => ({
  distance: 3,
  point: new THREE.Vector3(x, y, z),
  normal: new THREE.Vector3(0, 1, 0),
});

describe("XrController.beforeUpdate", () => {
  it("头部在参考空间走动 → 头像跟着走", () => {
    const h = makeHarness();
    h.session.inputSources = [pad("left"), pad("right")];
    h.xr.beforeUpdate(0.016, h.frame);
    h.avatar.nudgeBy.mockClear();
    h.head.position.set(0.5, 1.6, -0.2);
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.avatar.nudgeBy).toHaveBeenCalledTimes(1);
    const [dx, dz] = h.avatar.nudgeBy.mock.calls[0];
    expect(dx).toBeCloseTo(0.5);
    expect(dz).toBeCloseTo(-0.2);
  });

  it("定位组跟着头像移动、头部不动 → 不产生位移（不会回授）", () => {
    const h = makeHarness();
    h.session.inputSources = [pad("left"), pad("right")];
    h.xr.beforeUpdate(0.016, h.frame);
    h.avatar.nudgeBy.mockClear();
    h.engine.xrRig.position.set(3, 0, -4);
    h.engine.xrRig.updateMatrixWorld();
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.avatar.nudgeBy).not.toHaveBeenCalled();
  });

  it("左手摇杆前推 → 按头部朝向前进", () => {
    const h = makeHarness();
    h.session.inputSources = [pad("left", { axes: [0, -1] }), pad("right")];
    h.head.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.avatar.setMove).toHaveBeenCalledWith(1, 0);
    expect(h.avatar.setMoveYaw).toHaveBeenCalledWith(yawOf(h.head.quaternion));
  });

  it("右手摇杆推到头急转 30°，回中后才能再转", () => {
    const h = makeHarness();
    const right = pad("right", { axes: [1, 0] });
    const axes = (right as unknown as { gamepad: { axes: number[] } }).gamepad.axes;
    h.session.inputSources = [pad("left"), right];
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.inside.yaw).toBeCloseTo(-Math.PI / 6);
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.inside.yaw).toBeCloseTo(-Math.PI / 6);
    axes[2] = 0;
    h.xr.beforeUpdate(0.016, h.frame);
    axes[2] = 1;
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.inside.yaw).toBeCloseTo(-Math.PI / 3);
  });

  it("右手扳机按住瞄准、松开瞬移", () => {
    const h = makeHarness();
    const right = pad("right", { pressed: [0] });
    const buttons = (right as unknown as { gamepad: { buttons: { pressed: boolean; value: number }[] } }).gamepad.buttons;
    h.session.inputSources = [pad("left"), right];
    h.scene.raycastGround.mockReturnValue(hit(1, 0, -3));
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.inside.aiming).toBe("controller");
    expect(h.inside.reticle.visible).toBe(true);
    expect(h.inside.target?.toArray()).toEqual([1, 0, -3]);
    buttons[0] = { pressed: false, value: 0 };
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.avatar.teleport).toHaveBeenCalledWith(1, -3, 0);
    expect(h.inside.reticle.visible).toBe(false);
  });

  it("落点走不出去时不显示落点标记，也不瞬移", () => {
    const h = makeHarness();
    const right = pad("right", { pressed: [0] });
    const buttons = (right as unknown as { gamepad: { buttons: { pressed: boolean; value: number }[] } }).gamepad.buttons;
    h.session.inputSources = [pad("left"), right];
    h.scene.raycastGround.mockReturnValue(hit(1, 0, -3));
    h.avatar.canStandAt.mockReturnValue(false);
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.inside.aiming).toBe("controller");
    expect(h.inside.target).toBeNull();
    expect(h.inside.reticle.visible).toBe(false);
    buttons[0] = { pressed: false, value: 0 };
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.avatar.teleport).not.toHaveBeenCalled();
  });

  it("A 键跳跃只触发一次（按住不连跳）", () => {
    const h = makeHarness();
    h.session.inputSources = [pad("left"), pad("right", { pressed: [4] })];
    h.xr.beforeUpdate(0.016, h.frame);
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.avatar.jump).toHaveBeenCalledTimes(1);
  });

  it("任意一只手柄长按 B / Y 0.6 秒退出会话", () => {
    const h = makeHarness();
    h.session.inputSources = [pad("left", { pressed: [5] }), pad("right")];
    for (let i = 0; i < 40; i++) h.xr.beforeUpdate(0.016, h.frame);
    expect(h.session.end).toHaveBeenCalled();
  });

  it("握拳拖拽按参考空间位移计算，定位组移动不会放大", () => {
    const h = makeHarness();
    const source = hand("right", fistJoints([0.15, 1.35, -0.35]));
    h.session.inputSources = [source];
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.inside.grab.right).not.toBeNull();
    h.avatar.nudgeBy.mockClear();
    setJoints(source, fistJoints([0.15, 1.35, -0.05]));
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.avatar.nudgeBy).toHaveBeenCalledTimes(1);
    const [dx, dz] = h.avatar.nudgeBy.mock.calls[0];
    expect(dx).toBeCloseTo(0);
    expect(dz).toBeCloseTo(-0.48);
    // 头像因此移动 → 定位组移动；手没动，不应再产生位移
    h.avatar.nudgeBy.mockClear();
    h.engine.xrRig.position.set(0, 0, -0.48);
    h.engine.xrRig.updateMatrixWorld();
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.avatar.nudgeBy).not.toHaveBeenCalled();
  });

  it("捏合瞄准、松开瞬移", () => {
    const h = makeHarness();
    const source = hand("right", pinchJoints([0.15, 1.35, -0.35]));
    h.session.inputSources = [source];
    h.scene.raycastGround.mockReturnValue(hit(0, 0, -9));
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.inside.aiming).toBe("right");
    expect(h.inside.reticle.visible).toBe(true);
    setJoints(source, openJoints([0.15, 1.35, -0.35]));
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.avatar.teleport).toHaveBeenCalledWith(0, -9, 0);
  });

  it("不在 XR 会话里什么都不做", () => {
    const h = makeHarness();
    h.session.inputSources = [pad("left", { axes: [0, -1] })];
    h.xrState.isPresenting = false;
    h.xr.beforeUpdate(0.016, h.frame);
    expect(h.avatar.setMove).not.toHaveBeenCalled();
    expect(h.avatar.nudgeBy).not.toHaveBeenCalled();
  });
});
