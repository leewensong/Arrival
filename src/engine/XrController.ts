/**
 * WebXR 沉浸浏览：进入 / 退出 immersive-vr，把头显、手柄与手势变成头像的移动。
 *
 * 手柄（xr-standard 布局）：
 * - 左手摇杆：平移（相对头部朝向）；右手摇杆左右：30° 急转
 * - 右手扳机：按住用射线瞄准地面，松开瞬移
 * - A / X：跳跃；B / Y 长按 0.6 秒：退出
 * 手势（hand-tracking）：
 * - 食指指向 + 拇指捏合：瞄准地面，松开瞬移
 * - 握拳拖动：把"世界"往回拉（平移）
 *
 * 头显在房间里走动时身体跟着走。所有位移都经过头像控制器（碰撞、贴地、传送门），
 * 头像模型在会话期间隐藏——用户自己就是头像。
 */
import * as THREE from "three";
import type { AvatarController } from "./AvatarController";
import type { GridHit } from "./collisionGrid";
import type { SplatEngine } from "./SplatEngine";

export interface XrScene {
  /** 射线与地面求交（只认能站的面） */
  raycastGround(origin: THREE.Vector3, direction: THREE.Vector3, maxDistance: number): GridHit | null;
  setAvatarVisible(visible: boolean): void;
}

export interface XrOptions {
  engine: SplatEngine;
  avatar: AvatarController;
  scene: XrScene;
  onChange?: (presenting: boolean) => void;
}

const SNAP_TURN = Math.PI / 6;
/** 瞬移瞄准射线的最大长度（米） */
const AIM_DISTANCE = 30;
/** 拇指尖与食指尖小于这个距离算捏合 */
const PINCH_DISTANCE = 0.025;
/** 四个指尖都收进手腕这么近算握拳 */
const FIST_DISTANCE = 0.11;
/** 握拳拖拽的增益：手往回拉 1 米，身体前进这么多米 */
const GRAB_GAIN = 1.6;
const EXIT_HOLD = 0.6;
const UP = new THREE.Vector3(0, 1, 0);

/** 摇杆死区：去掉中心漂移，边缘保持 1。 */
export function applyDeadzone(x: number, y: number, deadzone = 0.18): [number, number] {
  const length = Math.hypot(x, y);
  if (length <= deadzone) return [0, 0];
  const scale = Math.min(1, (length - deadzone) / (1 - deadzone)) / length;
  return [x * scale, y * scale];
}

/** 头部朝向（three 的相机朝 -Z）换算成头像控制器的偏航约定。 */
export function yawOf(q: { x: number; y: number; z: number; w: number }): number {
  const forwardX = -2 * (q.x * q.z + q.w * q.y);
  const forwardZ = -(1 - 2 * (q.x * q.x + q.y * q.y));
  return Math.atan2(-forwardX, -forwardZ);
}

export function isPinching(thumb: THREE.Vector3, index: THREE.Vector3): boolean {
  return thumb.distanceTo(index) < PINCH_DISTANCE;
}

/** 四个指尖都收向手腕：握拳。 */
export function isFist(wrist: THREE.Vector3, tips: readonly THREE.Vector3[]): boolean {
  return tips.length >= 4 && tips.every((tip) => tip.distanceTo(wrist) < FIST_DISTANCE);
}

export class XrController {
  private session: XRSession | null = null;
  /** 定位组绕 Y 轴的累计急转角 */
  private yaw = 0;
  private hasHead = false;
  private headX = 0;
  private headZ = 0;
  /** 正在瞄准的输入："controller" 或 "left" / "right" */
  private aiming: string | null = null;
  private target: THREE.Vector3 | null = null;
  private turnArmed = true;
  private readonly jumpHeld = { left: false, right: false };
  private exitHeld = 0;
  /** 抓握拖拽的锚点：手腕在参考空间里的位置（世界坐标会跟着定位组移动，不能用） */
  private readonly grab: { left: THREE.Vector3 | null; right: THREE.Vector3 | null } = { left: null, right: null };
  /** 本帧手腕在参考空间里的位置 */
  private readonly wristRef = new THREE.Vector3();
  private readonly reticle: THREE.Mesh;
  private readonly beam: THREE.Line;
  private readonly origin = new THREE.Vector3();
  private readonly direction = new THREE.Vector3();
  private readonly scratch = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();
  /** 手势用到的关节：手腕、拇指尖、食指尖、食指近节、中指 / 无名指 / 小指尖 */
  private readonly joints = Array.from({ length: 7 }, () => new THREE.Vector3());
  private disposed = false;

  constructor(private readonly options: XrOptions) {
    const ring = new THREE.RingGeometry(0.28, 0.4, 40);
    ring.rotateX(-Math.PI / 2);
    this.reticle = new THREE.Mesh(
      ring,
      new THREE.MeshBasicMaterial({
        color: 0xff8a66,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      }),
    );
    this.reticle.renderOrder = 1;
    this.reticle.visible = false;
    this.beam = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
      new THREE.LineBasicMaterial({ color: 0xff8a66, transparent: true, opacity: 0.55, depthTest: false, toneMapped: false }),
    );
    this.beam.renderOrder = 2;
    this.beam.frustumCulled = false;
    this.beam.visible = false;
    options.engine.scene.add(this.reticle, this.beam);
  }

  /** 这台设备能不能进入沉浸式 VR（没有 WebXR，或不是安全上下文时为 false）。 */
  static async isSupported(): Promise<boolean> {
    if (typeof navigator === "undefined" || !navigator.xr) return false;
    try {
      return await navigator.xr.isSessionSupported("immersive-vr");
    } catch {
      return false;
    }
  }

  get presenting(): boolean {
    return this.session !== null;
  }

  /** 进入沉浸式 VR。必须在用户手势（点击按钮）里调用。 */
  async enter(): Promise<void> {
    if (this.session || this.disposed || typeof navigator === "undefined" || !navigator.xr) return;
    const session = await navigator.xr.requestSession("immersive-vr", {
      optionalFeatures: ["local-floor", "bounded-floor", "hand-tracking"],
    });
    this.session = session;
    session.addEventListener("end", this.onEnd);
    this.options.engine.setXrQuality(true);
    await this.options.engine.renderer.xr.setSession(session);
    this.yaw = 0;
    this.hasHead = false;
    this.aiming = null;
    this.turnArmed = true;
    this.exitHeld = 0;
    this.grab.left = this.grab.right = null;
    this.hideAim();
    this.options.scene.setAvatarVisible(false);
    this.options.onChange?.(true);
  }

  /** 退出沉浸式 VR（等同头显的系统退出键）。 */
  exit(): void {
    this.session?.end();
  }

  /** 头像控制器更新之前：读入这一帧的头显 / 手柄 / 手势，变成头像的输入。 */
  beforeUpdate(dt: number, frame: XRFrame | undefined): void {
    const { engine, avatar } = this.options;
    const renderer = engine.renderer;
    const session = this.session;
    if (!frame || !session || !renderer.xr.isPresenting) return;
    const refSpace = renderer.xr.getReferenceSpace();
    if (!refSpace) return;
    const rig = engine.xrRig;
    rig.updateMatrixWorld();
    const head = renderer.xr.getCamera();

    // 头部在房间里走动：身体跟着走（位移转到世界坐标后交给控制器过碰撞）
    const hx = head.position.x;
    const hz = head.position.z;
    if (this.hasHead) {
      const dx = hx - this.headX;
      const dz = hz - this.headZ;
      if (dx !== 0 || dz !== 0) {
        const c = Math.cos(this.yaw);
        const s = Math.sin(this.yaw);
        avatar.nudgeBy(dx * c + dz * s, -dx * s + dz * c);
      }
    }
    this.headX = hx;
    this.headZ = hz;
    this.hasHead = true;

    let forward = 0;
    let right = 0;
    let turn = 0;
    let exitPressed = false;
    for (const source of session.inputSources) {
      if (source.hand) {
        this.readHand(source, source.hand, frame, refSpace);
        continue;
      }
      const pad = source.gamepad;
      if (!pad) continue;
      const side = source.handedness === "left" ? "left" : "right";
      const [sx, sy] = applyDeadzone(pad.axes[2] ?? 0, pad.axes[3] ?? 0);
      if (side === "left") {
        right += sx;
        forward -= sy;
      } else {
        turn += sx;
        this.aimWithController(source, frame, refSpace, pad.buttons[0]?.value ?? 0);
      }
      const jump = pad.buttons[4]?.pressed ?? false;
      if (jump && !this.jumpHeld[side]) avatar.jump();
      this.jumpHeld[side] = jump;
      // 任意一只手柄按住 B / Y 都算：不能按输入源逐个清零，否则另一只会把计时抹掉
      if (pad.buttons[5]?.pressed) exitPressed = true;
    }

    // B / Y 长按退出
    this.exitHeld = exitPressed ? this.exitHeld + dt : 0;
    if (this.exitHeld > EXIT_HOLD) {
      session.end();
      return;
    }

    // 右手摇杆左右：30° 急转（推到头触发一次，回中后才能再转）
    if (Math.abs(turn) > 0.7 && this.turnArmed) {
      this.yaw -= Math.sign(turn) * SNAP_TURN;
      this.turnArmed = false;
    } else if (Math.abs(turn) < 0.3) {
      this.turnArmed = true;
    }

    avatar.setMoveYaw(this.yaw + yawOf(head.quaternion));
    avatar.setMove(forward, right);
  }

  /** 头像控制器更新之后：把定位组放到头像脚下。 */
  afterUpdate(): void {
    if (!this.session) return;
    const { engine, avatar } = this.options;
    const rig = engine.xrRig;
    rig.position.set(avatar.state.x, avatar.state.y, avatar.state.z);
    rig.rotation.set(0, this.yaw, 0);
    rig.updateMatrixWorld();
  }

  private readonly onEnd = (): void => {
    const { engine, avatar, scene } = this.options;
    this.session = null;
    this.aiming = null;
    this.hasHead = false;
    this.hideAim();
    avatar.setMove(0, 0);
    avatar.setMoveYaw(null);
    const rig = engine.xrRig;
    rig.position.set(0, 0, 0);
    rig.rotation.set(0, 0, 0);
    rig.updateMatrixWorld();
    scene.setAvatarVisible(true);
    avatar.restoreCamera();
    engine.setXrQuality(false);
    this.options.onChange?.(false);
  };

  /** 手柄：扳机按住瞄准，松开瞬移。 */
  private aimWithController(source: XRInputSource, frame: XRFrame, refSpace: XRReferenceSpace, trigger: number): void {
    const pose = frame.getPose(source.targetRaySpace, refSpace);
    if (!pose) return;
    const rig = this.options.engine.xrRig;
    const p = pose.transform.position;
    const o = pose.transform.orientation;
    this.origin.set(p.x, p.y, p.z).applyMatrix4(rig.matrixWorld);
    this.quat.set(o.x, o.y, o.z, o.w).premultiply(rig.quaternion);
    this.direction.set(0, 0, -1).applyQuaternion(this.quat);
    if (trigger > 0.5) {
      this.aiming = "controller";
      this.updateAim();
    } else if (this.aiming === "controller" && trigger < 0.25) {
      this.commitAim();
    }
  }

  /** 手势：捏合瞄准、松开瞬移；握拳拖动平移。 */
  private readHand(source: XRInputSource, hand: XRHand, frame: XRFrame, refSpace: XRReferenceSpace): void {
    const rig = this.options.engine.xrRig;
    const [wrist, thumb, index, knuckle, middle, ring, pinky] = this.joints;
    const joint = (id: XRHandJoint, out: THREE.Vector3, refOut?: THREE.Vector3): boolean => {
      const space = hand.get(id);
      // 设备不支持手部追踪时没有 getJointPose
      if (!space || !frame.getJointPose) return false;
      const pose = frame.getJointPose(space, refSpace);
      if (!pose) return false;
      const p = pose.transform.position;
      if (refOut) refOut.set(p.x, p.y, p.z);
      out.set(p.x, p.y, p.z).applyMatrix4(rig.matrixWorld);
      return true;
    };
    if (!joint("wrist", wrist, this.wristRef) || !joint("thumb-tip", thumb) || !joint("index-finger-tip", index)) return;
    if (!joint("index-finger-phalanx-proximal", knuckle)) return;
    const side = source.handedness === "left" ? "left" : "right";
    const tips: THREE.Vector3[] = [index];
    if (joint("middle-finger-tip", middle)) tips.push(middle);
    if (joint("ring-finger-tip", ring)) tips.push(ring);
    if (joint("pinky-finger-tip", pinky)) tips.push(pinky);

    if (isFist(wrist, tips)) {
      // 抓住"世界"往回拉：手往回走，身体往前走。
      // 位移必须在参考空间里算：定位组跟着头像移动，用世界坐标会回授放大
      const last = this.grab[side];
      if (last) {
        const dx = this.wristRef.x - last.x;
        const dz = this.wristRef.z - last.z;
        if (dx !== 0 || dz !== 0) {
          const c = Math.cos(this.yaw);
          const s = Math.sin(this.yaw);
          this.options.avatar.nudgeBy(-(dx * c + dz * s) * GRAB_GAIN, -(-dx * s + dz * c) * GRAB_GAIN);
        }
      }
      (this.grab[side] ??= new THREE.Vector3()).copy(this.wristRef);
      if (this.aiming === side) {
        this.aiming = null;
        this.hideAim();
      }
      return;
    }
    this.grab[side] = null;

    if (isPinching(thumb, index)) {
      this.direction.copy(index).sub(knuckle);
      if (this.direction.lengthSq() < 1e-8) return;
      this.origin.copy(index);
      this.direction.normalize();
      this.aiming = side;
      this.updateAim();
    } else if (this.aiming === side) {
      this.commitAim();
    }
  }

  /** 沿 this.origin / this.direction 找地面，更新落点标记与瞄准线。 */
  private updateAim(): void {
    const hit = this.options.scene.raycastGround(this.origin, this.direction, AIM_DISTANCE);
    // 落点必须站得住并且走得开，否则不显示落点标记（瞬移过去会被困住）
    if (hit && this.options.avatar.canStandAt(hit.point.x, hit.point.z, hit.point.y)) {
      (this.target ??= new THREE.Vector3()).copy(hit.point);
      this.reticle.position.copy(hit.point).addScaledVector(hit.normal, 0.03);
      this.reticle.quaternion.setFromUnitVectors(UP, hit.normal);
      this.reticle.visible = true;
    } else {
      this.target = null;
      this.reticle.visible = false;
    }
    const end = hit ? hit.point : this.scratch.copy(this.origin).addScaledVector(this.direction, AIM_DISTANCE);
    const attribute = this.beam.geometry.getAttribute("position") as THREE.BufferAttribute;
    attribute.setXYZ(0, this.origin.x, this.origin.y, this.origin.z);
    attribute.setXYZ(1, end.x, end.y, end.z);
    attribute.needsUpdate = true;
    this.beam.visible = true;
  }

  private commitAim(): void {
    this.aiming = null;
    if (this.target) this.options.avatar.teleport(this.target.x, this.target.z, this.target.y);
    this.hideAim();
  }

  private hideAim(): void {
    this.target = null;
    this.reticle.visible = false;
    this.beam.visible = false;
  }

  dispose(): void {
    this.disposed = true;
    this.session?.end();
    this.session = null;
    this.options.engine.scene.remove(this.reticle, this.beam);
    this.reticle.geometry.dispose();
    (this.reticle.material as THREE.Material).dispose();
    this.beam.geometry.dispose();
    (this.beam.material as THREE.Material).dispose();
  }
}
