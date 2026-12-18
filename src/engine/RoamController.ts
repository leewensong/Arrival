import type * as THREE from "three";
import { clampToBounds, type Bounds } from "../lib/bounds";
import { sampleFloorInBand, type FloorMap } from "../lib/floorMap";
import {
  applyLook,
  clamp,
  damp,
  moveDirection,
  viewDirection,
  type CameraPose,
  type MoveInput,
  type MoveMode,
} from "../lib/pose";

export interface RoamScene {
  start: CameraPose;
  /** 漫游范围（稳健包围盒，已外扩） */
  walkBounds: Bounds;
  /** 飞行范围（完整包围盒，已外扩） */
  flyBounds: Bounds;
  floor: FloorMap | null;
  floorReliable: boolean;
  /** 自动估算（或清单指定）的视角高度，场景单位 */
  eyeHeight: number;
  /** 平整地面的高度；指定后漫游时用它代替逐格地面图（清单里的室内场景）。 */
  floorY?: number;
}

export interface RoamScales {
  eyeHeightScale: number;
  moveSpeedScale: number;
}

/** 速度：视角高度 / 秒。1.6 m 视角高度下漫游约 1.4 m/s。 */
const WALK_SPEED = 0.9;
const FLY_SPEED = 2.5;
/** R2.4 */
const SPRINT_MULTIPLIER = 3;
const VELOCITY_DAMPING = 12;
const HEIGHT_DAMPING = 10;
const DOLLY_DAMPING = 10;
const WHEEL_STEP = 0.005;
const LOOK_SENSITIVITY = 0.0025;
const POSITION_EPSILON = 1e-6;

const MOVE_KEYS = new Set([
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
  "KeyQ",
  "KeyE",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"]);

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/**
 * 第一人称漫游：把键盘 / 指针 / 滚轮 / 摇杆输入变成相机位姿。
 * 漫游模式贴合地面并保持视角高度；飞行模式沿视线自由移动。
 * 只在位姿真正变化时通知外部重绘（R2.12）。
 */
export class RoamController {
  private pose: CameraPose = { position: [0, 0, 0], yaw: 0, pitch: 0 };
  private mode: MoveMode = "walk";
  private scene: RoamScene | null = null;
  private readonly velocity: [number, number, number] = [0, 0, 0];
  private dolly = 0;
  private groundY = 0;
  private readonly keys = new Set<string>();
  private readonly joystick = { x: 0, y: 0 };
  private readonly lookDelta = { x: 0, y: 0 };
  private pointerId: number | null = null;
  /** 正在拖拽的指针类型（mouse / touch / pen），用来判断陈旧的拖拽状态 */
  private pointerType: string | null = null;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private element: HTMLElement | null = null;
  private scales: RoamScales = { eyeHeightScale: 1, moveSpeedScale: 1 };

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly onChange: () => void,
  ) {}

  get currentMode(): MoveMode {
    return this.mode;
  }

  get currentPose(): CameraPose {
    return this.pose;
  }

  private eyeHeight(): number {
    return (this.scene?.eyeHeight ?? 1) * this.scales.eyeHeightScale;
  }

  setScene(scene: RoamScene, mode: MoveMode): void {
    this.scene = scene;
    this.mode = scene.floorReliable ? mode : "fly";
    this.reset();
  }

  setMode(mode: MoveMode): void {
    if (!this.scene || this.mode === mode) return;
    if (mode === "walk" && !this.scene.floorReliable) return;
    this.mode = mode;
    if (mode === "walk") {
      this.groundY = this.pose.position[1] - this.eyeHeight();
    }
    this.onChange();
  }

  setScales(scales: RoamScales): void {
    const heightChanged = scales.eyeHeightScale !== this.scales.eyeHeightScale;
    this.scales = scales;
    if (heightChanged && this.mode === "walk") {
      // 视角高度变化时立刻重新贴地
      this.groundY = this.pose.position[1] - this.eyeHeight();
      this.onChange();
    }
  }

  /** 回到起始位姿（R2.5）。 */
  reset(): void {
    const scene = this.scene;
    if (!scene) return;
    this.pose = { position: [...scene.start.position], yaw: scene.start.yaw, pitch: scene.start.pitch };
    this.velocity[0] = this.velocity[1] = this.velocity[2] = 0;
    this.dolly = 0;
    this.lookDelta.x = this.lookDelta.y = 0;
    this.groundY = this.pose.position[1] - this.eyeHeight();
    this.applyToCamera();
    this.onChange();
  }

  /** 触屏摇杆：x 右为正，y 前为正，范围 [-1, 1]。 */
  setJoystick(x: number, y: number): void {
    this.joystick.x = clamp(x, -1, 1);
    this.joystick.y = clamp(y, -1, 1);
  }

  attach(element: HTMLElement): void {
    this.detach();
    this.element = element;
    element.addEventListener("pointerdown", this.onPointerDown);
    element.addEventListener("pointermove", this.onPointerMove);
    element.addEventListener("pointerup", this.onPointerUp);
    element.addEventListener("pointercancel", this.onPointerUp);
    element.addEventListener("lostpointercapture", this.onPointerUp);
    element.addEventListener("wheel", this.onWheel, { passive: false });
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
  }

  detach(): void {
    const element = this.element;
    if (!element) return;
    element.removeEventListener("pointerdown", this.onPointerDown);
    element.removeEventListener("pointermove", this.onPointerMove);
    element.removeEventListener("pointerup", this.onPointerUp);
    element.removeEventListener("pointercancel", this.onPointerUp);
    element.removeEventListener("lostpointercapture", this.onPointerUp);
    element.removeEventListener("wheel", this.onWheel);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    this.element = null;
    this.pointerId = null;
    this.pointerType = null;
    this.keys.clear();
  }

  dispose(): void {
    this.detach();
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (isEditable(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.code === "KeyR") {
      if (!event.repeat) this.reset();
      return;
    }
    if (event.code === "ShiftLeft" || event.code === "ShiftRight") {
      this.keys.add(event.code);
      return;
    }
    if (!MOVE_KEYS.has(event.code)) return;
    this.keys.add(event.code);
    if (SCROLL_KEYS.has(event.code)) event.preventDefault();
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    this.keys.delete(event.code);
  };

  private readonly onBlur = (): void => {
    // 只清按键。正在进行的拖拽不能被打断：窗口失焦可能发生在拖拽中途
    // （自动化工具、通知弹窗等），清掉 pointerId 会让后半段位移全部丢失。
    // 指针状态的恢复交给 pointerup / pointercancel / lostpointercapture，以及 onPointerDown 里的陈旧判定。
    this.keys.clear();
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    // 另一个指针正在拖拽（多指）时忽略。但下面两种情况说明上一次拖拽的结束事件丢了，
    // 直接开始新一次拖拽，否则之后所有拖拽都会被忽略：
    //   1. 同一个指针 id 再次按下（鼠标）；
    //   2. 同类指针的"主指针"再次按下（触屏 / 手写笔：主指针只会在上一根手指抬起之后重新出现）。
    if (this.pointerId !== null) {
      const samePointer = this.pointerId === event.pointerId;
      const newPrimary = event.isPrimary && event.pointerType === this.pointerType;
      if (!samePointer && !newPrimary) return;
    }
    if (event.pointerType === "mouse" && event.button !== 0) return;
    // 触屏左半屏留给虚拟摇杆
    if (event.pointerType === "touch" && event.clientX < window.innerWidth / 2) return;
    this.pointerId = event.pointerId;
    this.pointerType = event.pointerType;
    this.lastPointerX = event.clientX;
    this.lastPointerY = event.clientY;
    try {
      this.element?.setPointerCapture(event.pointerId);
    } catch {
      // 指针已释放，或是自动化工具发出的合成事件：没有可捕获的指针
    }
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId) return;
    this.lookDelta.x += event.clientX - this.lastPointerX;
    this.lookDelta.y += event.clientY - this.lastPointerY;
    this.lastPointerX = event.clientX;
    this.lastPointerY = event.clientY;
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId) return;
    this.pointerId = null;
    this.pointerType = null;
    if (this.element?.hasPointerCapture(event.pointerId)) {
      this.element.releasePointerCapture(event.pointerId);
    }
  };

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? 400 : 1;
    this.dolly += -event.deltaY * unit * WHEEL_STEP * this.eyeHeight();
  };

  private readInput(): MoveInput & { sprint: boolean } {
    const keys = this.keys;
    let forward =
      (keys.has("KeyW") || keys.has("ArrowUp") ? 1 : 0) - (keys.has("KeyS") || keys.has("ArrowDown") ? 1 : 0);
    let right =
      (keys.has("KeyD") || keys.has("ArrowRight") ? 1 : 0) - (keys.has("KeyA") || keys.has("ArrowLeft") ? 1 : 0);
    const up = (keys.has("KeyE") ? 1 : 0) - (keys.has("KeyQ") ? 1 : 0);
    forward = clamp(forward + this.joystick.y, -1, 1);
    right = clamp(right + this.joystick.x, -1, 1);
    const length = Math.hypot(forward, right);
    if (length > 1) {
      forward /= length;
      right /= length;
    }
    return { forward, right, up, sprint: keys.has("ShiftLeft") || keys.has("ShiftRight") };
  }

  /** 每个动画帧调用；dt 为秒。 */
  update(dt: number): void {
    const scene = this.scene;
    if (!scene || dt <= 0) {
      this.lookDelta.x = this.lookDelta.y = 0;
      return;
    }

    // 本帧的起始位姿：下面的视角更新会直接替换 this.pose，
    // 末尾必须拿结果与它比较，否则"只有视角变化"永远检测不到。
    const before = this.pose;

    // 视角：向右拖 → 向右看；向下拖 → 向下看
    if (this.lookDelta.x !== 0 || this.lookDelta.y !== 0) {
      const next = applyLook(
        this.pose,
        -this.lookDelta.x * LOOK_SENSITIVITY,
        -this.lookDelta.y * LOOK_SENSITIVITY,
      );
      this.lookDelta.x = this.lookDelta.y = 0;
      this.pose = next;
    }

    // 移动：指数阻尼逼近目标速度（与帧率无关，R2.11）
    const input = this.readInput();
    const eye = this.eyeHeight();
    const speed =
      (this.mode === "walk" ? WALK_SPEED : FLY_SPEED) * eye * this.scales.moveSpeedScale * (input.sprint ? SPRINT_MULTIPLIER : 1);
    const direction = moveDirection(input, this.pose.yaw, this.pose.pitch, this.mode);
    const k = 1 - Math.exp(-VELOCITY_DAMPING * dt);
    for (let i = 0; i < 3; i++) {
      this.velocity[i] += (direction[i] * speed - this.velocity[i]) * k;
      if (Math.abs(this.velocity[i]) < POSITION_EPSILON * eye) this.velocity[i] = 0;
    }

    let x = this.pose.position[0] + this.velocity[0] * dt;
    let y = this.pose.position[1] + this.velocity[1] * dt;
    let z = this.pose.position[2] + this.velocity[2] * dt;

    // 滚轮：沿视线方向前进 / 后退
    if (Math.abs(this.dolly) > POSITION_EPSILON * eye) {
      const step = this.dolly * (1 - Math.exp(-DOLLY_DAMPING * dt));
      this.dolly -= step;
      const view = viewDirection(this.pose.yaw, this.pose.pitch);
      x += view[0] * step;
      y += view[1] * step;
      z += view[2] * step;
    } else {
      this.dolly = 0;
    }

    // 边界（R2.9）：水平方向在漫游模式下限制在可走范围内，飞行模式下用完整包围盒；
    // 高度方向始终用完整包围盒 —— 可走范围的竖向区间是按默认视角高度抬升的地面高度带，
    // 用它夹相机会让"视角高度"设置（R6.3）几乎失效
    const clamped = clampToBounds([x, y, z], this.mode === "walk" ? scene.walkBounds : scene.flyBounds);
    x = clamped[0];
    z = clamped[2];
    y = clamp(y, scene.flyBounds.min[1], scene.flyBounds.max[1]);

    // 漫游：贴合地面并保持视角高度（R2.6）
    if (this.mode === "walk" && scene.floor) {
      this.groundY = scene.floorY ?? sampleFloorInBand(scene.floor, x, z, this.groundY);
      const targetY = clamp(this.groundY + eye, scene.flyBounds.min[1], scene.flyBounds.max[1]);
      const nextY = damp(y, targetY, HEIGHT_DAMPING, dt);
      y = Math.abs(nextY - targetY) < POSITION_EPSILON * eye ? targetY : nextY;
    }

    const next: CameraPose = { position: [x, y, z], yaw: this.pose.yaw, pitch: this.pose.pitch };
    // 位置或视角任一变化都要落到相机上并通知重绘（R2.12）。
    const epsilon = POSITION_EPSILON * Math.max(1, eye);
    const moved =
      Math.abs(x - before.position[0]) > epsilon ||
      Math.abs(y - before.position[1]) > epsilon ||
      Math.abs(z - before.position[2]) > epsilon;
    const turned = next.yaw !== before.yaw || next.pitch !== before.pitch;
    if (moved || turned) {
      this.pose = next;
      this.applyToCamera();
      this.onChange();
    }
  }

  private applyToCamera(): void {
    const { position, yaw, pitch } = this.pose;
    this.camera.position.set(position[0], position[1], position[2]);
    this.camera.rotation.set(pitch, yaw, 0, "YXZ");
  }
}
