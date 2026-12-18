/** 位姿数学：相机 = 位置 + 偏航（绕 Y）+ 俯仰（绕 X），欧拉顺序 YXZ，无滚转。 */

export type Vec3 = [number, number, number];

export interface CameraPose {
  position: Vec3;
  /** 偏航，弧度；正值向左转。 */
  yaw: number;
  /** 俯仰，弧度；正值向上看。 */
  pitch: number;
}

export type MoveMode = "walk" | "fly";

export interface MoveInput {
  /** 前进(+)/后退(-) */
  forward: number;
  /** 右移(+)/左移(-) */
  right: number;
  /** 上升(+)/下降(-)，仅飞行模式生效 */
  up: number;
}

const DEG = Math.PI / 180;

/** 俯仰上限 ±89°（R2.10） */
export const MAX_PITCH = 89 * DEG;

export function degToRad(deg: number): number {
  return deg * DEG;
}

export function radToDeg(rad: number): number {
  return rad / DEG;
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function clampPitch(pitch: number): number {
  return clamp(pitch, -MAX_PITCH, MAX_PITCH);
}

/** 把角度折回 (-π, π]。 */
export function wrapAngle(angle: number): number {
  const twoPi = 2 * Math.PI;
  let wrapped = (angle + Math.PI) % twoPi;
  if (wrapped <= 0) wrapped += twoPi;
  return wrapped - Math.PI;
}

/** 视线方向（单位向量）。three.js 相机朝 -Z，YXZ 欧拉下 R = Ry(yaw) · Rx(pitch)。 */
export function viewDirection(yaw: number, pitch: number): Vec3 {
  const cosPitch = Math.cos(pitch);
  return [-Math.sin(yaw) * cosPitch, Math.sin(pitch), -Math.cos(yaw) * cosPitch];
}

/** 水平前向（单位向量）。 */
export function flatForward(yaw: number): Vec3 {
  return [-Math.sin(yaw), 0, -Math.cos(yaw)];
}

/** 水平右向（单位向量）。 */
export function flatRight(yaw: number): Vec3 {
  return [Math.cos(yaw), 0, -Math.sin(yaw)];
}

/** 输入方向对应的位移方向（未乘速度）。漫游模式只在水平面移动。 */
export function moveDirection(input: MoveInput, yaw: number, pitch: number, mode: MoveMode): Vec3 {
  const f = mode === "walk" ? flatForward(yaw) : viewDirection(yaw, pitch);
  const r = flatRight(yaw);
  const up = mode === "walk" ? 0 : input.up;
  return [
    f[0] * input.forward + r[0] * input.right,
    f[1] * input.forward + r[1] * input.right + up,
    f[2] * input.forward + r[2] * input.right,
  ];
}

/** 指数平滑：经过同样的时间，无论分成多少步，结果相同（与帧率无关）。 */
export function damp(current: number, target: number, lambda: number, dt: number): number {
  return target + (current - target) * Math.exp(-lambda * dt);
}

export function applyLook(pose: CameraPose, deltaYaw: number, deltaPitch: number): CameraPose {
  return {
    position: pose.position,
    yaw: wrapAngle(pose.yaw + deltaYaw),
    pitch: clampPitch(pose.pitch + deltaPitch),
  };
}

/** 站在 (fromX, fromZ) 面向 (toX, toZ) 所需的偏航。 */
export function yawToward(fromX: number, fromZ: number, toX: number, toZ: number): number {
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  if (dx === 0 && dz === 0) return 0;
  return Math.atan2(-dx, -dz);
}

export function posesEqual(a: CameraPose, b: CameraPose, epsilon = 1e-6): boolean {
  return (
    Math.abs(a.position[0] - b.position[0]) <= epsilon &&
    Math.abs(a.position[1] - b.position[1]) <= epsilon &&
    Math.abs(a.position[2] - b.position[2]) <= epsilon &&
    Math.abs(a.yaw - b.yaw) <= epsilon &&
    Math.abs(a.pitch - b.pitch) <= epsilon
  );
}
