/**
 * 头像（Unitree G1）的骨架与程序化走路动画：启动房间与 arrival.space 房间共用。
 * 模型没有自带动画，走路姿态完全由步态相位与摆动幅度算出。
 */
import * as THREE from "three";
import { clamp, damp } from "../lib/pose";
import { JUMP_SPEED, WALK_SPEED, type AvatarSnapshot } from "./AvatarController";

/** 走路动画用到的骨骼（Mixamo 命名） */
const BONE_NAMES = [
  "Hips",
  "Spine",
  "LeftUpLeg",
  "RightUpLeg",
  "LeftLeg",
  "RightLeg",
  "LeftArm",
  "RightArm",
  "LeftForeArm",
  "RightForeArm",
] as const;
export type BoneName = (typeof BONE_NAMES)[number];

interface BonePose {
  bone: THREE.Bone;
  rest: THREE.Quaternion;
  restPosition: THREE.Vector3;
  /** 头像的 X 轴（左右）在骨骼局部系里的方向：绕它转 = 前后摆 */
  pitchAxis: THREE.Vector3;
  /** 头像的 Y 轴（竖直）在骨骼局部系里的方向：绕它转 = 转身 */
  yawAxis: THREE.Vector3;
}

export interface AvatarRig {
  root: THREE.Group;
  poses: Record<BoneName, BonePose>;
  /** 步态相位（弧度） */
  phase: number;
  /** 摆动幅度：0 = 站立，1 = 正常步行 */
  amplitude: number;
  /** 腾空姿态的权重：0 = 站在地上，1 = 跳在空中 */
  air: number;
  /** 手臂的腾空权重：比身体慢半拍，起跳后手臂才甩上来 */
  armAir: number;
  /** 下蹲（蓄力 / 落地缓冲）的权重 */
  squash: number;
  /** 平滑后的竖直速度（按起跳速度归一化，-1…1）：区分上升 / 最高点 / 下落 */
  vyN: number;
  /** 大腿、小腿的骨长：下蹲时骨盆要降多少，脚才不会被提离地面 */
  thigh: number;
  shin: number;
}

/** 把模型套上骨架。scale 是头像整体缩放（arrival.space 上是 0.7）。 */
export function createAvatarRig(model: THREE.Object3D, scale = 1): AvatarRig {
  model.traverse((object) => {
    const mesh = object as THREE.SkinnedMesh;
    // 程序化动画会改变骨骼姿态，绑定姿态的包围球不可靠
    if (mesh.isSkinnedMesh) mesh.frustumCulled = false;
  });
  model.updateMatrixWorld(true);

  const poses = {} as Record<BoneName, BonePose>;
  const world = new THREE.Quaternion();
  const inverse = new THREE.Quaternion();
  for (const name of BONE_NAMES) {
    const bone = model.getObjectByName(name);
    if (!bone || !(bone as THREE.Bone).isBone) throw new Error("头像模型缺少骨骼 " + name);
    bone.getWorldQuaternion(world);
    inverse.copy(world).invert();
    poses[name] = {
      bone: bone as THREE.Bone,
      rest: bone.quaternion.clone(),
      restPosition: bone.position.clone(),
      pitchAxis: new THREE.Vector3(1, 0, 0).applyQuaternion(inverse),
      yawAxis: new THREE.Vector3(0, 1, 0).applyQuaternion(inverse),
    };
  }
  const root = new THREE.Group();
  root.add(model);
  root.scale.setScalar(scale);
  // 腿长（骨长）：下蹲时骨盆要降多少，脚才不会被提离地面。
  // 大腿 = 髋关节（LeftUpLeg）到膝关节（LeftLeg），小腿 = 膝关节到脚踝（LeftLeg 的子骨骼）
  const thigh = poses.LeftLeg.bone.position.length();
  const shinBone = poses.LeftLeg.bone.children[0];
  const shin = shinBone ? shinBone.position.length() : thigh;
  return { root, poses, phase: 0, amplitude: 0, air: 0, armAir: 0, squash: 0, vyN: 0, thigh, shin };
}

/**
 * 同步头像位置与走路动画（dt 为秒）。返回动画是否还在进行（停下后的收势阶段也算）。
 * scratch 是调用方复用的临时四元数。
 */
export function updateAvatarRig(rig: AvatarRig, snapshot: AvatarSnapshot, dt: number, scratch: THREE.Quaternion): boolean {
  rig.root.position.set(snapshot.x, snapshot.y, snapshot.z);
  rig.root.rotation.y = snapshot.heading;

  // 腾空时不再迈步
  const target = snapshot.airborne ? 0 : clamp(snapshot.speed / WALK_SPEED, 0, 1.3);
  const vyN = snapshot.airborne ? clamp(snapshot.vy / JUMP_SPEED, -1, 1) : 0;
  const squashTarget = Math.max(snapshot.crouch, snapshot.land);
  if (dt > 0) {
    rig.amplitude = damp(rig.amplitude, target, 10, dt);
    rig.air = damp(rig.air, snapshot.airborne ? 1 : 0, 16, dt);
    // 手臂起跳时慢半拍跟上，落地时很快放下（不然会一直举着）
    rig.armAir = damp(rig.armAir, snapshot.airborne ? 1 : 0, snapshot.airborne ? 9 : 24, dt);
    rig.squash = damp(rig.squash, squashTarget, 26, dt);
    rig.vyN = damp(rig.vyN, vyN, 18, dt);
  }
  if (target === 0 && rig.amplitude < 0.002) rig.amplitude = 0;
  if (rig.air < 0.002) rig.air = 0;
  if (rig.armAir < 0.002) rig.armAir = 0;
  if (rig.squash < 0.002) rig.squash = 0;
  if (Math.abs(rig.vyN) < 0.002) rig.vyN = 0;
  // 步幅随速度略增，跑起来时脚不至于打滑得那么明显
  const stride = 1.7 + 0.6 * rig.amplitude;
  rig.phase = (rig.phase + (snapshot.speed * dt * Math.PI * 2) / stride) % (Math.PI * 2);

  const a = rig.amplitude;
  const air = rig.air;
  const squash = rig.squash;
  const rise = Math.max(0, rig.vyN);
  const fall = Math.max(0, -rig.vyN);
  const apex = 1 - Math.abs(rig.vyN);
  const swing = Math.sin(rig.phase);
  const pass = Math.cos(rig.phase);
  const poses = rig.poses;
  const rotate = (pose: BonePose, axis: THREE.Vector3, angle: number): void => {
    pose.bone.quaternion.copy(pose.rest).multiply(scratch.setFromAxisAngle(axis, angle));
  };
  const rotate2 = (pose: BonePose, first: THREE.Vector3, a1: number, second: THREE.Vector3, a2: number): void => {
    pose.bone.quaternion
      .copy(pose.rest)
      .multiply(scratch.setFromAxisAngle(first, a1))
      .multiply(scratch.setFromAxisAngle(second, a2));
  };
  // 绕头像 X 轴：负角 = 向前摆，正角 = 向后摆
  // 大腿：走路摆动；腾空时最高点收腿，下落时伸腿找地面；下蹲时前屈
  const thigh = air * (0.3 + 0.5 * apex - 0.2 * fall) + 0.6 * squash;
  rotate(poses.LeftUpLeg, poses.LeftUpLeg.pitchAxis, -0.55 * a * swing - thigh);
  rotate(poses.RightUpLeg, poses.RightUpLeg.pitchAxis, 0.55 * a * swing - thigh);
  // 膝盖：只在腿向前摆的那半个周期里弯曲；腾空时收腿，下蹲时深屈
  const knee = air * (0.3 + 0.8 * apex - 0.15 * fall) + 1.15 * squash;
  rotate(poses.LeftLeg, poses.LeftLeg.pitchAxis, 0.9 * a * Math.max(0, pass) + knee);
  rotate(poses.RightLeg, poses.RightLeg.pitchAxis, 0.9 * a * Math.max(0, -pass) + knee);
  // 手臂：与同侧腿反向；蓄力时后摆，起跳时上甩，最高点前收，下落时张开保持平衡
  const arm = rig.armAir * (1.6 * rise + 0.9 * apex + 0.55 * fall) - 0.6 * snapshot.crouch + 0.45 * snapshot.land;
  rotate(poses.LeftArm, poses.LeftArm.pitchAxis, 0.4 * a * swing - arm);
  rotate(poses.RightArm, poses.RightArm.pitchAxis, -0.4 * a * swing - arm);
  // 肘：腾空与下蹲时弯曲
  const elbow = -0.25 * a - 0.55 * rig.armAir - 0.5 * squash;
  rotate(poses.LeftForeArm, poses.LeftForeArm.pitchAxis, elbow);
  rotate(poses.RightForeArm, poses.RightForeArm.pitchAxis, elbow);
  // 躯干：随步态轻微扭转；下蹲 / 落地时前倾，上升时略后仰
  rotate2(
    poses.Spine,
    poses.Spine.yawAxis,
    0.08 * a * swing,
    poses.Spine.pitchAxis,
    -0.3 * squash + 0.12 * air * rise - 0.1 * air * fall,
  );
  // 骨盆：两腿并拢时最高；站在地上时按大腿与膝盖的实际角度降下去，脚才不会被提离地面。
  // 落地那一刻腾空姿势还没褪干净、腿还是弯的——不算进去脚会悬在半空
  // 腿的弯曲本身是连续变化的（蓄力渐深、落地渐屈），所以不需要再平滑
  const reach = rig.thigh * Math.cos(thigh) + rig.shin * Math.cos(thigh - knee);
  const drop = snapshot.airborne ? 0 : rig.thigh + rig.shin - reach;
  poses.Hips.bone.position.copy(poses.Hips.restPosition);
  poses.Hips.bone.position.y += 0.02 * a * Math.cos(2 * rig.phase) - drop;

  // 蓄力、腾空、落地缓冲、手臂收势都算"动画还在进行"，调用方要继续重绘
  return rig.amplitude > 0 || rig.air > 0 || rig.armAir > 0 || rig.squash > 0;
}

function makeShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, "rgba(0, 0, 0, 0.6)");
    gradient.addColorStop(0.55, "rgba(0, 0, 0, 0.32)");
    gradient.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export interface AvatarShadow {
  mesh: THREE.Mesh;
  dispose(): void;
}

/** 脚下的圆影。半透明，要先于 splat 绘制（renderOrder = -1）。 */
export function createAvatarShadow(radius = 0.46): AvatarShadow {
  const geometry = new THREE.CircleGeometry(radius, 28);
  geometry.rotateX(-Math.PI / 2);
  const map = makeShadowTexture();
  const material = new THREE.MeshBasicMaterial({
    map,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = -1;
  mesh.visible = false;
  return {
    mesh,
    dispose: () => {
      geometry.dispose();
      material.dispose();
      map.dispose();
    },
  };
}

export interface AvatarMarker {
  mesh: THREE.Mesh;
  dispose(): void;
}

/** 点击地面的目标标记（圆环）。 */
export function createAvatarMarker(): AvatarMarker {
  const geometry = new THREE.RingGeometry(0.2, 0.3, 40);
  geometry.rotateX(-Math.PI / 2);
  const material = new THREE.MeshBasicMaterial({
    color: 0xff8a66,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = -1;
  mesh.visible = false;
  return {
    mesh,
    dispose: () => {
      geometry.dispose();
      material.dispose();
    },
  };
}
