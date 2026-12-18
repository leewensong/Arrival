import type * as THREE from "three";
import { clamp, damp, flatForward, flatRight, viewDirection, wrapAngle } from "../lib/pose";
import { CAMERA, START, constrainPosition, groundHeight, isInsideCameraBounds } from "../lib/portalLayout";

/** 头像与第三人称相机的状态快照 */
export interface AvatarSnapshot {
  x: number;
  y: number;
  z: number;
  /** 头像朝向（绕 Y 轴；0 = 面向 +Z） */
  heading: number;
  /** 实际位移速度（米/秒），用来驱动走路动画 */
  speed: number;
  /** 相机偏航（站点约定：π = 朝 +Z 看） */
  yaw: number;
  /** 相机俯仰；负值 = 从上往下看 */
  pitch: number;
  /** 期望的相机距离（滚轮调节） */
  distance: number;
  /** 脚下的地面高度（腾空时与 y 不同，影子画在这里） */
  ground: number;
  /** 是否腾空（跳跃中） */
  airborne: boolean;
  /** 起跳前的蓄力下蹲程度：0 = 没有，1 = 蹲到底即将离地 */
  crouch: number;
  /** 落地缓冲程度：刚落地时为 1，随后归零 */
  land: number;
  /** 竖直速度（米/秒，向上为正）；骨架用它区分上升 / 最高点 / 下落 */
  vy: number;
}

/** 把屏幕坐标换成地面上的点；点不到地面时返回 null */
export type PickGround = (clientX: number, clientY: number) => readonly [number, number] | null;

/**
 * 头像所在的世界：能走哪里、地面多高、相机能退多远。
 * 启动房间用解析布局（lib/portalLayout），arrival.space 房间用 3DGS 碰撞网格。
 */
export interface AvatarWorld {
  /**
   * 把从 from 走到 to 的位移收进可走范围，返回实际到达的 [x, z]。
   * airborne 为 true 时（跳跃中）脚下可以悬空，跨过沟坎。
   */
  constrain(from: readonly [number, number], to: readonly [number, number], y: number, airborne?: boolean): [number, number];
  /** 地面高度；y 是头像当前高度，给碰撞查询当参考。airborne 为 true 时往下找得更远（下落） */
  groundHeight(x: number, z: number, y: number, airborne?: boolean): number;
  /**
   * 点击地面时的目标点：可达（不一定一步够得着）就返回收进可走范围的 [x, z]，
   * 点在够不着的地方（墙外、空中）返回 null。不实现时按 constrain 处理。
   */
  resolveGoal?(x: number, z: number, y: number): [number, number] | null;
  /**
   * 相机从注视点沿视线反方向后退时的可用距离：正数 = 在注视点后方，
   * 负数 = 注视点本身被挡住，相机被推到了注视点前方。
   */
  cameraClearance(tx: number, ty: number, tz: number, dir: readonly [number, number, number], distance: number): number;
}

export interface AvatarStart {
  x: number;
  /** 出生点高度（可选）；世界会按自己的地面修正 */
  y?: number;
  z: number;
  heading: number;
}

/** 第三人称相机的初始视角与范围 */
export type AvatarView = { [K in keyof typeof CAMERA]: number };

export interface AvatarOptions {
  world?: AvatarWorld;
  start?: Partial<AvatarStart>;
  /** 缺省用大厅的取值 */
  camera?: Partial<AvatarView>;
}

/** 启动房间：解析布局 */
const LOBBY_WORLD: AvatarWorld = {
  constrain: (_from, to) => constrainPosition(to[0], to[1]),
  groundHeight: (x, z) => groundHeight(x, z),
  cameraClearance: (tx, ty, tz, dir, distance) => {
    if (isInsideCameraBounds(tx, ty, tz)) {
      for (let t = CAMERA_STEP; t <= distance + 1e-9; t += CAMERA_STEP) {
        if (!isInsideCameraBounds(tx - dir[0] * t, ty - dir[1] * t, tz - dir[2] * t)) return Math.max(0, t - CAMERA_STEP);
      }
      return distance;
    }
    // 注视点本身就在边界外（头像贴着墙）：沿视线往前推回边界内
    for (let t = CAMERA_STEP; t <= CAMERA_PUSH_LIMIT; t += CAMERA_STEP) {
      if (isInsideCameraBounds(tx + dir[0] * t, ty + dir[1] * t, tz + dir[2] * t)) return -t;
    }
    return 0;
  },
};

/** 步行速度（米/秒） */
export const WALK_SPEED = 2.2;
const SPRINT_MULTIPLIER = 2.2;
const VELOCITY_DAMPING = 12;
const HEIGHT_DAMPING = 14;
const HEADING_DAMPING = 12;
const ZOOM_DAMPING = 12;
const LOOK_SENSITIVITY = 0.005;
const WHEEL_ZOOM = 0.0012;
/** 位移小于这个像素数、且在这么短时间内松手，算点击而不是拖拽 */
const CLICK_MAX_MOVE = 6;
const CLICK_MAX_MS = 600;
const ARRIVE_DISTANCE = 0.02;
/** 走向点击目标时，离目标越近越慢：期望速度 = 剩余距离 / 这个时间 */
const ARRIVE_TIME = 0.2;
const CAMERA_STEP = 0.1;
/** 注视点本身在边界外时，相机最多沿视线往前推这么远 */
const CAMERA_PUSH_LIMIT = 2;
const EPSILON = 1e-5;
/** 跳跃：起跳速度、重力加速度（跳起约 1.25 米，滞空约 0.75 秒） */
export const JUMP_SPEED = 6.7;
const GRAVITY = 18;
/** 起跳前蓄力下蹲的时长（秒） */
const CROUCH_TIME = 0.09;
/** 落地后屈膝缓冲的时长（秒） */
const LAND_TIME = 0.22;
/** 跳跃时相机只跟这么一部分的升高：头像在画面里明显往上，跳跃才显得高 */
const JUMP_CAMERA_FOLLOW = 0.4;
/** 相机最多按这么高的落差来偏移（长距离下落时不至于把头像甩出画面） */
const CAMERA_LIFT_MAX = 1.4;
/** 相机注视点竖直方向的平滑系数 */
const CAMERA_Y_DAMPING = 12;
/** 地面比脚下低这么多就算悬空（开始下落） */
const FALL_DROP = 1;
/**
 * 单帧位移超过这个值就分段过碰撞。要小于身体半径（0.25 米）：
 * 碰撞只检查终点，一次跨过去会穿过薄墙、停在碰撞体里，之后哪儿都走不动。
 */
const MAX_MOVE_STEP = 0.2;
/** 试探"能不能走开"时每一步走多远：和正常走路的一帧位移同量级，太大会跨过沟坎 */
const LEAVE_STEP = 0.05;
/** 每个方向试这么多步（共 0.4 米），至少走出去一半才算能走开 */
const LEAVE_STEPS = 8;

const MOVE_KEYS = new Set([
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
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
 * 第三人称头像控制：WASD / 方向键按相机朝向移动，Shift 加速；
 * 鼠标左键拖拽环绕，滚轮调距离，点击地面走过去；触屏左下摇杆 + 右半屏拖拽 + 点地。
 * 位置被限制在启动房间的可走范围内（见 lib/portalLayout），相机被限制在大厅内。
 * 只在状态真正变化时通知外部重绘。
 */
export class AvatarController {
  readonly state: AvatarSnapshot;

  /** 相机到注视点的实际距离（被世界边界压缩后） */
  cameraDistance: number = CAMERA.distance;

  private readonly world: AvatarWorld;
  private readonly start: AvatarStart;
  private readonly view: AvatarView;
  private readonly velocity: [number, number] = [0, 0];
  private zoomTarget: number;
  private goal: [number, number] | null = null;
  /** 朝目标走了很久却几乎没动（被挡住）的时间 */
  private stuck = 0;
  private readonly keys = new Set<string>();
  private readonly joystick = { x: 0, y: 0 };
  /** WebXR 手柄的输入（相对 moveYaw） */
  private readonly external = { forward: 0, right: 0 };
  /** WebXR 里按头部朝向移动；null = 按第三人称相机的朝向 */
  private moveYaw: number | null = null;
  /** WebXR 里头部 / 抓握带来的世界坐标位移，在下一帧并入 */
  private readonly nudge: [number, number] = [0, 0];
  private jumpQueued = false;
  private airborne = false;
  private vy = 0;
  /** 起跳前蓄力下蹲的剩余时间 */
  private crouch = 0;
  /** 落地缓冲的剩余时间 */
  private land = 0;
  /** 相机注视点的竖直位置（平滑后；跳跃时不直接跟着头像升满） */
  private cameraY = 0;
  private cameraYSynced = false;
  private readonly lookDelta = { x: 0, y: 0 };
  private pointerId: number | null = null;
  /** 正在拖拽的指针类型（mouse / touch / pen），用来判断陈旧的拖拽状态 */
  private pointerType: string | null = null;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private travelled = 0;
  private downAt = 0;
  private element: HTMLElement | null = null;
  private pickGround: PickGround | null = null;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly onChange: () => void,
    options: AvatarOptions = {},
  ) {
    this.world = options.world ?? LOBBY_WORLD;
    this.start = { ...START, ...options.start };
    this.view = { ...CAMERA, ...options.camera };
    this.state = {
      x: this.start.x,
      y: this.world.groundHeight(this.start.x, this.start.z, this.start.y ?? 0),
      z: this.start.z,
      heading: this.start.heading,
      speed: 0,
      yaw: this.view.yaw,
      pitch: this.view.pitch,
      distance: this.view.distance,
      ground: 0,
      airborne: false,
      crouch: 0,
      land: 0,
      vy: 0,
    };
    this.state.ground = this.state.y;
    this.zoomTarget = this.view.distance;
    this.applyCamera();
  }

  /** 当前要走去的目标点（点击地面时设置） */
  get currentGoal(): readonly [number, number] | null {
    return this.goal;
  }

  /** 点击地面时用来拾取地面点的回调 */
  setPickGround(pick: PickGround | null): void {
    this.pickGround = pick;
  }

  /** 走向某个点（会被收进可走范围） */
  setGoal(x: number, z: number): readonly [number, number] | null {
    const resolved = this.world.resolveGoal
      ? this.world.resolveGoal(x, z, this.state.y)
      : this.world.constrain([this.state.x, this.state.z], [x, z], this.state.y);
    this.goal = resolved ? [resolved[0], resolved[1]] : null;
    this.stuck = 0;
    return this.goal;
  }

  clearGoal(): void {
    this.goal = null;
  }

  /** 触屏摇杆：x 右为正，y 前为正，范围 [-1, 1]。 */
  setJoystick(x: number, y: number): void {
    this.joystick.x = clamp(x, -1, 1);
    this.joystick.y = clamp(y, -1, 1);
  }

  /** 跳一下（站在地面上时生效；空中不能二段跳，蓄力时再按不会加长时间）。 */
  jump(): void {
    if (!this.airborne && this.crouch <= 0) this.jumpQueued = true;
  }

  /** WebXR 手柄的移动输入：forward / right 相对 moveYaw，范围 [-1, 1]。 */
  setMove(forward: number, right: number): void {
    this.external.forward = clamp(forward, -1, 1);
    this.external.right = clamp(right, -1, 1);
  }

  /** WebXR 里按头部朝向移动；传 null 恢复成按相机朝向。 */
  setMoveYaw(yaw: number | null): void {
    this.moveYaw = yaw;
  }

  /** 世界坐标下的位移（WebXR：头部走动、抓握拖拽），下一帧经过碰撞与贴地。 */
  nudgeBy(dx: number, dz: number): void {
    this.nudge[0] += dx;
    this.nudge[1] += dz;
  }

  /**
   * 瞬移到 (x, z)。yHint 是目标处地面的高度；够不着、或者落点四面都被挡住（走不出来）时原地不动。
   */
  teleport(x: number, z: number, yHint?: number): void {
    const s = this.state;
    const y = yHint ?? s.y;
    const target = this.world.resolveGoal
      ? this.world.resolveGoal(x, z, y)
      : this.world.constrain([s.x, s.z], [x, z], y);
    if (!target) return;
    const ground = this.world.groundHeight(target[0], target[1], y, true);
    // 落点必须能走开：VR 里没有"回到起点"按钮，落进死角就再也出不来
    if (!this.canLeave(target[0], target[1], ground)) return;
    s.x = target[0];
    s.z = target[1];
    s.y = ground;
    s.ground = ground;
    s.airborne = this.airborne = false;
    s.crouch = s.land = s.vy = 0;
    this.vy = 0;
    this.crouch = 0;
    this.land = 0;
    this.goal = null;
    this.stuck = 0;
    this.velocity[0] = this.velocity[1] = 0;
    this.nudge[0] = this.nudge[1] = 0;
    this.applyCamera();
    this.onChange();
  }

  /**
   * 从 (x, z) 出发能不能走开：八个方向各按正常步长走一小段，至少有一个方向能走出去才算可停留。
   * 一步迈太大不行——会跨过沟坎，判成"能走开"，人却困在原地。
   */
  private canLeave(x: number, z: number, y: number): boolean {
    const reach = LEAVE_STEP * LEAVE_STEPS * 0.5;
    for (let i = 0; i < 8; i++) {
      const angle = (i * Math.PI) / 4;
      const dx = Math.cos(angle) * LEAVE_STEP;
      const dz = Math.sin(angle) * LEAVE_STEP;
      let cx = x;
      let cz = z;
      for (let step = 0; step < LEAVE_STEPS; step++) {
        const to = this.world.constrain([cx, cz], [cx + dx, cz + dz], y, false);
        cx = to[0];
        cz = to[1];
      }
      if (Math.hypot(cx - x, cz - z) > reach) return true;
    }
    return false;
  }

  /** (x, z) 处能不能站人并且走开（瞬移瞄准用）：够不着或走不出来的地方不算。 */
  canStandAt(x: number, z: number, yHint?: number): boolean {
    const y = yHint ?? this.state.y;
    const target = this.world.resolveGoal
      ? this.world.resolveGoal(x, z, y)
      : this.world.constrain([this.state.x, this.state.z], [x, z], y);
    if (!target) return false;
    return this.canLeave(target[0], target[1], this.world.groundHeight(target[0], target[1], y, true));
  }

  /** WebXR 会话结束后把相机放回第三人称位置。 */
  restoreCamera(): void {
    this.applyCamera();
    this.onChange();
  }

  /** 回到起点，相机回到初始视角 */
  reset(): void {
    const s = this.state;
    s.x = this.start.x;
    s.z = this.start.z;
    s.y = this.world.groundHeight(this.start.x, this.start.z, this.start.y ?? 0);
    s.heading = this.start.heading;
    s.speed = 0;
    s.yaw = this.view.yaw;
    s.pitch = this.view.pitch;
    s.distance = this.view.distance;
    this.zoomTarget = this.view.distance;
    this.velocity[0] = this.velocity[1] = 0;
    this.nudge[0] = this.nudge[1] = 0;
    this.goal = null;
    this.stuck = 0;
    this.vy = 0;
    this.jumpQueued = false;
    this.crouch = 0;
    this.land = 0;
    s.crouch = s.land = s.vy = 0;
    this.airborne = s.airborne = false;
    this.lookDelta.x = this.lookDelta.y = 0;
    this.applyCamera();
    this.onChange();
  }

  attach(element: HTMLElement): void {
    this.detach();
    this.element = element;
    element.addEventListener("pointerdown", this.onPointerDown);
    element.addEventListener("pointermove", this.onPointerMove);
    element.addEventListener("pointerup", this.onPointerUp);
    element.addEventListener("pointercancel", this.onPointerCancel);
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
    element.removeEventListener("pointercancel", this.onPointerCancel);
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
    if (event.code === "Space") {
      if (!event.repeat) this.jump();
      event.preventDefault();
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
    // 只清按键；正在进行的拖拽不打断（结束事件丢了由 onPointerDown 的陈旧判定恢复）
    this.keys.clear();
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    // 另一个指针正在拖拽（多指）时忽略。但下面两种情况说明上一次拖拽的结束事件丢了：
    //   1. 同一个指针 id 再次按下（鼠标）；
    //   2. 同类指针的"主指针"再次按下（触屏 / 手写笔）。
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
    this.travelled = 0;
    this.downAt = performance.now();
    try {
      this.element?.setPointerCapture(event.pointerId);
    } catch {
      // 指针已释放，或是自动化工具发出的合成事件：没有可捕获的指针
    }
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId) return;
    const dx = event.clientX - this.lastPointerX;
    const dy = event.clientY - this.lastPointerY;
    this.lookDelta.x += dx;
    this.lookDelta.y += dy;
    this.travelled += Math.abs(dx) + Math.abs(dy);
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
    // 没怎么移动就松手 = 点击地面
    if (this.travelled < CLICK_MAX_MOVE && performance.now() - this.downAt < CLICK_MAX_MS) {
      const hit = this.pickGround?.(event.clientX, event.clientY);
      if (hit) {
        this.setGoal(hit[0], hit[1]);
        this.onChange();
      }
    }
  };

  private readonly onPointerCancel = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId) return;
    this.pointerId = null;
    this.pointerType = null;
  };

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? 400 : 1;
    this.zoomTarget = clamp(
      this.zoomTarget * Math.exp(event.deltaY * unit * WHEEL_ZOOM),
      this.view.minDistance,
      this.view.maxDistance,
    );
  };

  private readInput(): { forward: number; right: number; sprint: boolean } {
    const keys = this.keys;
    let forward =
      (keys.has("KeyW") || keys.has("ArrowUp") ? 1 : 0) - (keys.has("KeyS") || keys.has("ArrowDown") ? 1 : 0);
    let right =
      (keys.has("KeyD") || keys.has("ArrowRight") ? 1 : 0) - (keys.has("KeyA") || keys.has("ArrowLeft") ? 1 : 0);
    forward = clamp(forward + this.joystick.y + this.external.forward, -1, 1);
    right = clamp(right + this.joystick.x + this.external.right, -1, 1);
    const length = Math.hypot(forward, right);
    if (length > 1) {
      forward /= length;
      right /= length;
    }
    return { forward, right, sprint: keys.has("ShiftLeft") || keys.has("ShiftRight") };
  }

  /** 每个动画帧调用；dt 为秒。状态有变化时返回 true。 */
  update(dt: number): boolean {
    if (dt <= 0) {
      this.lookDelta.x = this.lookDelta.y = 0;
      return false;
    }
    const s = this.state;
    const before = [s.x, s.y, s.z, s.heading, s.yaw, s.pitch, s.distance];

    // 视角：向右拖 → 相机绕到右边；向下拖 → 相机升高俯视
    if (this.lookDelta.x !== 0 || this.lookDelta.y !== 0) {
      s.yaw = wrapAngle(s.yaw - this.lookDelta.x * LOOK_SENSITIVITY);
      s.pitch = clamp(s.pitch - this.lookDelta.y * LOOK_SENSITIVITY, this.view.minPitch, this.view.maxPitch);
      this.lookDelta.x = this.lookDelta.y = 0;
    }
    if (Math.abs(this.zoomTarget - s.distance) > EPSILON) {
      s.distance = damp(s.distance, this.zoomTarget, ZOOM_DAMPING, dt);
    }

    // 期望速度：键盘 / 摇杆优先，其次是点击目标
    const input = this.readInput();
    const speed = WALK_SPEED * (input.sprint ? SPRINT_MULTIPLIER : 1);
    const yaw = this.moveYaw ?? s.yaw;
    let wantX = 0;
    let wantZ = 0;
    if (input.forward !== 0 || input.right !== 0) {
      this.goal = null;
      const f = flatForward(yaw);
      const r = flatRight(yaw);
      wantX = (f[0] * input.forward + r[0] * input.right) * speed;
      wantZ = (f[2] * input.forward + r[2] * input.right) * speed;
    } else if (this.goal) {
      const dx = this.goal[0] - s.x;
      const dz = this.goal[1] - s.z;
      const distance = Math.hypot(dx, dz);
      if (distance <= ARRIVE_DISTANCE) {
        // 到了：立刻停下，不让残余速度把头像带过目标点
        this.goal = null;
        this.velocity[0] = this.velocity[1] = 0;
      } else {
        const v = Math.min(speed, distance / ARRIVE_TIME);
        wantX = (dx / distance) * v;
        wantZ = (dz / distance) * v;
      }
    }

    // 指数阻尼逼近目标速度（与帧率无关）
    const k = 1 - Math.exp(-VELOCITY_DAMPING * dt);
    this.velocity[0] += (wantX - this.velocity[0]) * k;
    this.velocity[1] += (wantZ - this.velocity[1]) * k;
    if (Math.abs(this.velocity[0]) < EPSILON) this.velocity[0] = 0;
    if (Math.abs(this.velocity[1]) < EPSILON) this.velocity[1] = 0;

    // 走向点击目标时，最后一步不越过目标点
    if (this.goal) {
      const remaining = Math.hypot(this.goal[0] - s.x, this.goal[1] - s.z);
      const step = Math.hypot(this.velocity[0], this.velocity[1]) * dt;
      if (step > remaining) {
        const scale = remaining / step;
        this.velocity[0] *= scale;
        this.velocity[1] *= scale;
      }
    }

    // 水平位移 = 速度 + WebXR 头部 / 抓握带来的位移，分小段过碰撞
    const nudged = this.nudge[0] !== 0 || this.nudge[1] !== 0;
    const stepX = this.velocity[0] * dt + this.nudge[0];
    const stepZ = this.velocity[1] * dt + this.nudge[1];
    this.nudge[0] = this.nudge[1] = 0;
    const parts = Math.max(1, Math.ceil(Math.hypot(stepX, stepZ) / MAX_MOVE_STEP));
    let nx = s.x;
    let nz = s.z;
    for (let i = 0; i < parts; i++) {
      [nx, nz] = this.world.constrain([nx, nz], [nx + stepX / parts, nz + stepZ / parts], s.y, this.airborne);
    }
    // WebXR 的位移（头部走动、握拳拖拽）不能把人拖进走不出来的死角
    if (nudged && !this.canLeave(nx, nz, s.y)) {
      nx = s.x;
      nz = s.z;
    }
    const moved = Math.hypot(nx - s.x, nz - s.z);
    s.speed = moved / dt;
    if (moved > EPSILON) {
      const want = Math.atan2(nx - s.x, nz - s.z);
      s.heading = wrapAngle(s.heading + wrapAngle(want - s.heading) * (1 - Math.exp(-HEADING_DAMPING * dt)));
    }
    s.x = nx;
    s.z = nz;

    // 竖直方向：站在地面时贴地（台阶与坡道用阻尼过渡）；起跳或脚下悬空后受重力下落
    const ground = this.world.groundHeight(nx, nz, s.y, this.airborne);
    // 起跳前先蓄力下蹲，蹲到底才离地（骨架用 crouch 做预备动作）
    if (this.jumpQueued && !this.airborne && this.crouch <= 0) this.crouch = CROUCH_TIME;
    this.jumpQueued = false;
    if (this.crouch > 0 && !this.airborne) {
      this.crouch = Math.max(0, this.crouch - dt);
      if (this.crouch === 0) {
        this.vy = JUMP_SPEED;
        this.airborne = true;
      }
    }
    if (this.airborne) {
      this.vy -= GRAVITY * dt;
      let y = s.y + this.vy * dt;
      if (this.vy <= 0 && y <= ground) {
        y = ground;
        this.vy = 0;
        this.airborne = false;
        this.land = LAND_TIME;
      }
      s.y = y;
    } else if (ground < s.y - FALL_DROP) {
      // 脚下突然没有地面（走出边缘）：开始下落
      this.airborne = true;
      this.vy = 0;
      this.crouch = 0;
    } else {
      const nextY = damp(s.y, ground, HEIGHT_DAMPING, dt);
      s.y = Math.abs(nextY - ground) < 1e-4 ? ground : nextY;
    }
    if (this.land > 0) this.land = Math.max(0, this.land - dt);
    s.ground = ground;
    s.airborne = this.airborne;
    s.crouch = this.crouch > 0 ? 1 - this.crouch / CROUCH_TIME : 0;
    s.land = this.land > 0 ? this.land / LAND_TIME : 0;
    s.vy = this.vy;

    // 点击目标被挡住走不到：放弃（接近目标时的减速不算被挡住）
    if (this.goal) {
      const remaining = Math.hypot(this.goal[0] - s.x, this.goal[1] - s.z);
      if (remaining > 0.3 && s.speed < 0.25 * speed) {
        this.stuck += dt;
        if (this.stuck > 0.5) this.goal = null;
      } else {
        this.stuck = 0;
      }
    }

    const after = [s.x, s.y, s.z, s.heading, s.yaw, s.pitch, s.distance];
    // 相机高度还在追上（起跳 / 落地后的收尾）也算有变化，否则会被截断在半路
    const changed =
      before.some((value, i) => value !== after[i]) || Math.abs(this.cameraY - this.cameraTargetY()) > 1e-3;
    if (changed) {
      this.applyCamera(dt);
      this.onChange();
    }
    return changed;
  }

  /** 相机注视点的目标高度：跳跃时只跟一部分升高，头像才会在画面里明显往上 */
  private cameraTargetY(): number {
    const s = this.state;
    const lift = clamp(s.y - s.ground, 0, CAMERA_LIFT_MAX);
    return s.y + this.view.targetHeight - lift * (1 - JUMP_CAMERA_FOLLOW);
  }

  /** 相机放在注视点后方；视线被大厅边界挡住时沿视线拉近。dt <= 0 时直接到位（瞬移 / 回到起点） */
  private applyCamera(dt = 0): void {
    const s = this.state;
    const dir = viewDirection(s.yaw, s.pitch);
    const tx = s.x;
    const ty = this.cameraTargetY();
    const tz = s.z;
    if (!this.cameraYSynced || dt <= 0) {
      this.cameraY = ty;
      this.cameraYSynced = true;
    } else {
      this.cameraY = damp(this.cameraY, ty, CAMERA_Y_DAMPING, dt);
    }
    // 相机 = 注视点 − 视线方向 × offset；offset 为负表示相机被推到了注视点前方
    const offset = this.world.cameraClearance(tx, this.cameraY, tz, dir, s.distance);
    this.cameraDistance = Math.abs(offset);
    this.camera.position.set(tx - dir[0] * offset, this.cameraY - dir[1] * offset, tz - dir[2] * offset);
    this.camera.rotation.set(s.pitch, s.yaw, 0, "YXZ");
  }
}
