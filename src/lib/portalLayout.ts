/**
 * 启动房间（FXG Splatting-portal）的几何布局：常量与纯函数，不依赖 three.js。
 *
 * 坐标：米，Y 向上，大厅中心为原点。门轴角度从 +Z 起算，向 +X 为正。
 * 数值来自 arrival.space 线上 portal 的实体世界变换与平台 GLB 的原始尺寸
 * （线上实体缩放 0.007 × 节点缩放 100 = 0.7；原始尺寸见 arrival-downloads/platform/）。
 * 这里只管"能不能走、站多高、哪扇门"，渲染用的网格在 engine/PortalRoom.ts。
 */
import { clamp } from "./pose";

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export interface GateInfo {
  /** 目标空间 id（arrival.space 空间 id 的后四位） */
  id: string;
  /** 门后房间在房间清单里的 id（58554684_ + id） */
  roomId: string;
  /** 门标题（线上 Gate 实体的 title） */
  title: string;
  /** 门描述（线上 Gate 实体的 description） */
  description: string;
  /** 门轴相对 +Z 的角度（度），向 +X 为正 */
  angleDeg: number;
  /** 门后空间的远程场景地址 */
  sceneUrl: string;
  /** 门屏封面图（站内路径） */
  poster: string;
}

const UGC = "https://ugc.arrival.space/58554684/";

/** 7 扇门，按线上 gateNumber 0..6 排列（角度 120° → -120°，每 40° 一扇）。 */
export const GATES: readonly GateInfo[] = [
  {
    id: "9244",
    roomId: "58554684_9244",
    title: "章太炎故居",
    description: "章太炎故居",
    angleDeg: 120,
    sceneUrl: UGC + "7b7e3aa29f6ef92349a5d48f75adac6b62e706d5d6b77219276c498941a78058_all00_300k.ply",
    poster: "/portal/posters/9244.jpg",
  },
  {
    id: "7672",
    roomId: "58554684_7672",
    title: "佛",
    description: "杭州 佛003",
    angleDeg: 80,
    sceneUrl: UGC + "8948ea7b18df254d5d711eecd0446a257c861491e65f341e0d8b813b93dba268_003s800k.ply",
    poster: "/portal/posters/7672.jpg",
  },
  {
    id: "9325",
    roomId: "58554684_9325",
    title: "FXG 金色长廊",
    description: "梦想小镇 FXG",
    angleDeg: 40,
    sceneUrl: UGC + "b60a293b5cdaf862dc4c95e757232f4db321d54578bb35ae3f4c6f3ae8b66c95_0904_500k.sog",
    poster: "/portal/posters/9325.jpg",
  },
  {
    id: "6873",
    roomId: "58554684_6873",
    title: "金陵小城项目",
    description:
      "金陵小城012桥 一个完整的3D高斯虚拟导览项目。 欢迎用手机/电脑/VR一体机（推荐Vision Pro）沉浸式体验。 数据采集基于 FXG InsideOut splatting，用普通的全景视频快速生成3D高斯大空间。",
    angleDeg: 0,
    sceneUrl: UGC + "49330ef46c4ba15d5cddeab743a972e1bff8a9e3091d50d46058f99ae16b7d1d_splat_0.sog",
    poster: "/portal/posters/6873.jpg",
  },
  {
    id: "8730",
    roomId: "58554684_8730",
    title: "小树林",
    description: "诸暨001 小树林",
    angleDeg: -40,
    sceneUrl: UGC + "a07070c9d3fa407da2828f47afa965ccb79f039ca69adc30067e3f87adb1d791_001_800k.ply",
    poster: "/portal/posters/8730.jpg",
  },
  {
    id: "5432",
    roomId: "58554684_5432",
    title: "郭庄",
    description: "郭庄008 Quest3/Pico4U 优化版，splats 测试优化到500K",
    angleDeg: -80,
    sceneUrl: UGC + "ae5217a1063e429a6d0c0cbb4575e7a55a2beeb3967684530d653b1e56951ff3_008_500k.ply",
    poster: "/portal/posters/5432.jpg",
  },
  {
    id: "8480",
    roomId: "58554684_8480",
    title: "mxxz",
    description: "梦想小镇一角 这个测试面数比较多（3000k），建议用电脑或Vision Pro体验 不推荐普通VR一体机。",
    angleDeg: -120,
    sceneUrl: UGC + "23118a247283bdd69055cc76f102a2c1a2324e016777dca9c0638aef8e4b9206_02outdoor.ply",
    poster: "/portal/posters/8480.jpg",
  },
];

const DEG = Math.PI / 180;

/** 平台 GLB 的原始尺寸统一乘以这个缩放。 */
export const LOBBY_SCALE = 0.7;

/** 头像身体的碰撞半径 */
export const AVATAR_RADIUS = 0.35;

/** 玻璃地面半径 = 门墙正面弧面半径 = 后墙半径（16.5 × 0.7） */
export const HALL_RADIUS = 11.55;
/** 头像中心能到达的最大半径 */
export const WALK_RADIUS = HALL_RADIUS - AVATAR_RADIUS;

/** 中央舞台：半径 4.636、高 0.1225 */
export const STAGE_RADIUS = 4.636;
export const PLATFORM_HEIGHT = 0.1225;

/** 每扇门的地面平台：半径 8.05 以外、门轴两侧各 20° 的扇区，高 0.1225 */
export const GATE_FLOOR_RADIUS = 8.05;
export const GATE_SECTOR_HALF_DEG = 20;

/** 坡道：半宽 1.26，从 z=8.925 升到 z=11.9，之后是 0.9625 高的平台，直到 z=12.698 */
export const RAMP_HALF_WIDTH = 1.26;
export const RAMP_START = 8.925;
export const RAMP_END = 12.698;
export const RAMP_TOP = 0.9625;

/** 坡道顶面高度剖面（门局部坐标 [z, y]），分段线性；由 GLB 竖直射线采样得到。 */
export const RAMP_PROFILE: readonly (readonly [number, number])[] = [
  [8.925, 0.1225],
  [9.1, 0.133],
  [9.275, 0.154],
  [9.45, 0.189],
  [9.625, 0.238],
  [9.8, 0.308],
  [9.975, 0.371],
  [10.15, 0.434],
  [10.325, 0.504],
  [10.5, 0.567],
  [10.675, 0.637],
  [10.85, 0.7],
  [11.025, 0.763],
  [11.2, 0.833],
  [11.375, 0.889],
  [11.55, 0.924],
  [11.725, 0.952],
  [11.9, 0.959],
  [12.698, 0.9625],
];

/** 门洞走廊：头像中心可走的范围（门局部坐标） */
export const CORRIDOR_HALF_WIDTH = 0.95;
/** 走廊最深处（坡道平台的尽头） */
export const CORRIDOR_MAX_DEPTH = 12.4;
/** 走进这个深度就触发穿越 */
export const TRIGGER_DEPTH = 11.5;
/** 坡道占位区：z ≥ BLOCK_START 且 |x| ≤ BLOCK_HALF_WIDTH。只能从正面踏上坡道，侧面是墙。 */
export const BLOCK_START = RAMP_START - 0.05;
export const BLOCK_HALF_WIDTH = RAMP_HALF_WIDTH + AVATAR_RADIUS;
/** 占位区的边界算作可走。判定时留一点容差，避免浮点误差把边界上的点算进占位区。 */
const BLOCK_EPSILON = 1e-6;
/** 从占位区正面被推回时，停在坡道起点前这么远。 */
const BLOCK_FRONT_MARGIN = 0.01;

/** 后墙前的地板条：半径 10.9 以外、-Z 方向两侧各 40° 的扇区，高 0.1225 */
export const BACK_BOARD_RADIUS = 10.9;
export const BACK_SECTOR_HALF_DEG = 40;
/** 地板条两端的窄边（世界坐标 x ≥ 0 一侧；另一侧镜像） */
export const BACK_BOARD_LEG: readonly [Vec2, Vec2] = [
  [5.04, -6.44],
  [7.42, -8.68],
];
export const BACK_BOARD_LEG_HALF_WIDTH = 0.2;

/** 两个 splat 人物的碰撞包围盒（世界坐标 XZ 平面，来自线上碰撞网格） */
export interface Obstacle {
  min: Vec2;
  max: Vec2;
}
export const OBSTACLES: readonly Obstacle[] = [
  { min: [1.527, -0.987], max: [3.612, -0.09] },
  { min: [2.827, 0.601], max: [3.545, 2.376] },
];

/** 起点：站在后墙与舞台之间，面向 +Z（7 扇门在前方） */
export const START = { x: 0, z: -6, heading: 0 } as const;

/** 第三人称相机：yaw 用站点约定（π = 朝 +Z 看），pitch 为负 = 俯视 */
export const CAMERA = {
  yaw: Math.PI,
  pitch: -0.22,
  distance: 4.2,
  minDistance: 1.6,
  maxDistance: 9,
  /** 相机注视点离地高度 */
  targetHeight: 1.45,
  minPitch: -1.25,
  maxPitch: 0.3,
} as const;

/** 相机必须留在大厅内 */
export const CAMERA_BOUNDS = { radius: 11.1, minY: 0.35, maxY: 6.9 } as const;
/** 门洞走廊里相机能待的空间：门洞宽 2.9 m、高到 3.955 m，坡道顶面最高 0.9625 m */
export const CAMERA_CORRIDOR = { halfWidth: 1.2, minDepth: 8, maxDepth: 12.8, maxY: 3.9, clearance: 0.3 } as const;

/** 渲染用：大件网格的世界变换（GLB 原始几何 + 线上实体变换） */
export const Z_UP_TO_Y_UP: Quat = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
export const LOBBY_PARTS = {
  ceiling: { position: [0, 0, 0] as Vec3, quaternion: Z_UP_TO_Y_UP, scale: LOBBY_SCALE },
  glassFloor: { position: [0, 0, 0] as Vec3, quaternion: Z_UP_TO_Y_UP, scale: LOBBY_SCALE },
  stage: { position: [0, 0, 0] as Vec3, quaternion: [0, 0.8660254, 0, 0.5] as Quat, scale: LOBBY_SCALE },
  backwall: { position: [0, 0, 0] as Vec3, quaternion: [0, 0, 0, 1] as Quat, scale: LOBBY_SCALE },
} as const;

/** 门屏半球在门局部坐标里的变换（门模块原始坐标 × 0.7 之前的比例已折算进 scale） */
export const GATE_DOME_LOCAL = {
  position: [0, 2.2716, 13.2398] as Vec3,
  quaternion: [0.5, 0.5, 0.5, 0.5] as Quat,
  scale: 3.5,
} as const;

/** 门上方标题标签的锚点（门局部坐标） */
export const GATE_LABEL_LOCAL: Vec3 = [0, 4.45, 11.2];

/** 门的世界旋转（绕 Y 轴转 angleDeg） */
export function gateQuaternion(gate: GateInfo): Quat {
  const half = (gate.angleDeg * DEG) / 2;
  return [0, Math.sin(half), 0, Math.cos(half)];
}

/** 世界坐标 → 门局部坐标 [x, z] */
export function toGate(gate: GateInfo, x: number, z: number): Vec2 {
  const a = gate.angleDeg * DEG;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [x * c - z * s, x * s + z * c];
}

/** 门局部坐标 [x, z] → 世界坐标 */
export function fromGate(gate: GateInfo, lx: number, lz: number): Vec2 {
  const a = gate.angleDeg * DEG;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [lx * c + lz * s, -lx * s + lz * c];
}

/** 门局部坐标 [x, y, z] → 世界坐标 */
export function gateWorld(gate: GateInfo, lx: number, ly: number, lz: number): Vec3 {
  const [x, z] = fromGate(gate, lx, lz);
  return [x, ly, z];
}

/** 两个四元数相乘（a 之后应用 b），与 three.js 的 a.multiply(b) 一致 */
export function multiplyQuat(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/** 门屏半球的世界旋转 = 门的旋转 × 局部旋转 */
export function gateDomeQuaternion(gate: GateInfo): Quat {
  return multiplyQuat(gateQuaternion(gate), GATE_DOME_LOCAL.quaternion);
}

/** 坡道顶面高度（门局部 z） */
export function rampHeight(lz: number): number {
  const profile = RAMP_PROFILE;
  if (lz <= profile[0][0]) return profile[0][1];
  for (let i = 1; i < profile.length; i++) {
    const [z1, y1] = profile[i];
    if (lz <= z1) {
      const [z0, y0] = profile[i - 1];
      return y0 + ((y1 - y0) * (lz - z0)) / (z1 - z0);
    }
  }
  return profile[profile.length - 1][1];
}

function distanceToSegment(px: number, pz: number, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const length2 = dx * dx + dz * dz;
  const t = length2 > 0 ? clamp(((px - a[0]) * dx + (pz - a[1]) * dz) / length2, 0, 1) : 0;
  return Math.hypot(px - (a[0] + dx * t), pz - (a[1] + dz * t));
}

/** 地面高度（世界坐标）：舞台、门平台、坡道、后墙地板条；其余是 y=0 的玻璃地面。 */
export function groundHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);
  let h = 0;
  if (r <= STAGE_RADIUS) h = PLATFORM_HEIGHT;

  if (z < 0) {
    if (r >= BACK_BOARD_RADIUS && Math.atan2(Math.abs(x), -z) <= BACK_SECTOR_HALF_DEG * DEG) {
      h = Math.max(h, PLATFORM_HEIGHT);
    }
    if (distanceToSegment(Math.abs(x), z, BACK_BOARD_LEG[0], BACK_BOARD_LEG[1]) <= BACK_BOARD_LEG_HALF_WIDTH) {
      h = Math.max(h, PLATFORM_HEIGHT);
    }
  }

  for (const gate of GATES) {
    const [lx, lz] = toGate(gate, x, z);
    if (lz <= 0) continue;
    if (Math.hypot(lx, lz) >= GATE_FLOOR_RADIUS && Math.atan2(Math.abs(lx), lz) <= GATE_SECTOR_HALF_DEG * DEG) {
      h = Math.max(h, PLATFORM_HEIGHT);
    }
    if (Math.abs(lx) <= RAMP_HALF_WIDTH && lz >= RAMP_START) {
      h = Math.max(h, rampHeight(lz));
    }
  }
  return h;
}

function clampToDisc(x: number, z: number, radius: number): Vec2 {
  const r = Math.hypot(x, z);
  if (r <= radius) return [x, z];
  const k = radius / r;
  return [x * k, z * k];
}

function inBlock(x: number, z: number): boolean {
  for (const gate of GATES) {
    const [lx, lz] = toGate(gate, x, z);
    if (lz >= BLOCK_START - BLOCK_EPSILON && Math.abs(lx) < BLOCK_HALF_WIDTH - BLOCK_EPSILON) return true;
  }
  return false;
}

/**
 * 把一个点收进可走范围，返回离它最近的可走点。
 * 可走范围 = 半径 WALK_RADIUS 的圆盘（扣掉每条坡道的占位区）∪ 7 条门洞走廊。
 * 坡道只能从正面踏上：占位区内的点会被推到最近的侧面或正面。
 */
export function constrainToWalkable(x: number, z: number): Vec2 {
  let best: Vec2 = [0, 0];
  let bestDistance = Number.POSITIVE_INFINITY;
  const consider = (cx: number, cz: number): void => {
    const d = Math.hypot(cx - x, cz - z);
    if (d < bestDistance) {
      bestDistance = d;
      best = [cx, cz];
    }
  };

  // 走廊
  for (const gate of GATES) {
    const [lx, lz] = toGate(gate, x, z);
    if (lz < BLOCK_START - 1) continue;
    const [cx, cz] = fromGate(
      gate,
      clamp(lx, -CORRIDOR_HALF_WIDTH, CORRIDOR_HALF_WIDTH),
      Math.min(lz, CORRIDOR_MAX_DEPTH),
    );
    consider(cx, cz);
  }

  // 大厅
  const [qx, qz] = clampToDisc(x, z, WALK_RADIUS);
  if (!inBlock(qx, qz)) {
    consider(qx, qz);
  } else {
    for (const gate of GATES) {
      const [lx, lz] = toGate(gate, qx, qz);
      if (lz < BLOCK_START || Math.abs(lx) > BLOCK_HALF_WIDTH) continue;
      const [fx, fz] = fromGate(gate, lx, BLOCK_START - BLOCK_FRONT_MARGIN);
      consider(fx, fz);
      const [sx, sz] = clampToDisc(...fromGate(gate, lx < 0 ? -BLOCK_HALF_WIDTH : BLOCK_HALF_WIDTH, lz), WALK_RADIUS);
      if (!inBlock(sx, sz)) consider(sx, sz);
    }
  }
  return best;
}

/** 把一个点推出人物包围盒（按半径外扩） */
export function pushOutOfObstacles(x: number, z: number, radius: number = AVATAR_RADIUS): Vec2 {
  let px = x;
  let pz = z;
  for (const obstacle of OBSTACLES) {
    const minX = obstacle.min[0] - radius;
    const maxX = obstacle.max[0] + radius;
    const minZ = obstacle.min[1] - radius;
    const maxZ = obstacle.max[1] + radius;
    if (px <= minX || px >= maxX || pz <= minZ || pz >= maxZ) continue;
    const left = px - minX;
    const right = maxX - px;
    const back = pz - minZ;
    const front = maxZ - pz;
    const nearest = Math.min(left, right, back, front);
    if (nearest === left) px = minX;
    else if (nearest === right) px = maxX;
    else if (nearest === back) pz = minZ;
    else pz = maxZ;
  }
  return [px, pz];
}

/** 头像中心的位置约束：先避开人物，再收进可走范围，最后再避开一次人物。 */
export function constrainPosition(x: number, z: number): Vec2 {
  const [ax, az] = pushOutOfObstacles(x, z);
  const [bx, bz] = constrainToWalkable(ax, az);
  return pushOutOfObstacles(bx, bz);
}

/** 这个位置是否已经走进某扇门的触发区 */
export function gateAt(x: number, z: number): GateInfo | null {
  for (const gate of GATES) {
    const [lx, lz] = toGate(gate, x, z);
    if (
      lz >= TRIGGER_DEPTH &&
      lz <= CORRIDOR_MAX_DEPTH + 1e-6 &&
      Math.abs(lx) <= CORRIDOR_HALF_WIDTH + 1e-6
    ) {
      return gate;
    }
  }
  return null;
}

/** 相机位置是否在大厅的可见空间内（圆盘，或门洞走廊里） */
export function isInsideCameraBounds(x: number, y: number, z: number): boolean {
  if (y < CAMERA_BOUNDS.minY || y > CAMERA_BOUNDS.maxY) return false;
  if (Math.hypot(x, z) <= CAMERA_BOUNDS.radius) return true;
  for (const gate of GATES) {
    const [lx, lz] = toGate(gate, x, z);
    if (
      lz >= CAMERA_CORRIDOR.minDepth &&
      lz <= CAMERA_CORRIDOR.maxDepth &&
      Math.abs(lx) <= CAMERA_CORRIDOR.halfWidth &&
      y <= CAMERA_CORRIDOR.maxY &&
      y >= groundHeight(x, z) + CAMERA_CORRIDOR.clearance
    ) {
      return true;
    }
  }
  return false;
}
