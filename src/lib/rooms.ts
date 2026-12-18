/**
 * arrival.space 房间清单：每个房间的点云、3DGS 碰撞体、出生点与传送门。
 * 数据由 arrival-downloads/_meta/build_rooms.py 从 arrival.space 抓取结果生成（rooms.generated.json）。
 *
 * 坐标与 arrival.space 一致（米，Y 向上）。transform 是点云与碰撞网格共用的世界变换：
 * 加载时原样套用，不再做 COLMAP 式的上下翻转。
 */
import data from "./rooms.generated.json";

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export interface RoomPortal {
  id: string;
  /** back = 返回上一空间，home = 回到大厅，gate = 通往另一个房间的门 */
  kind: "back" | "home" | "gate";
  title: string;
  /** 目标房间 id；"lobby" 表示启动房间（大厅）；back 没有固定目标 */
  target: string | null;
  /** 触发盒中心（世界坐标） */
  position: Vec3;
  /** 触发盒朝向（世界坐标） */
  quaternion: Quat;
  /** 触发盒半宽、半高、半厚（门局部坐标：x 宽、y 高、z 厚） */
  half: Vec3;
}

/** 房间里的一处声音（arrival.space 的 CustomSoundEntity） */
export interface RoomSound {
  /** 站内音频路径 */
  url: string;
  /** 声音在空间里的位置（与点云同一坐标系，加载时按房间的世界变换换算） */
  position: Vec3;
  /** 可听半径（米）：越远越轻，到这个距离就听不见；没有这一项表示一直可听 */
  distance?: number;
  /** 是否循环播放 */
  loop: boolean;
}

export interface RoomInfo {
  /** arrival.space 空间 id，如 58554684_6873 */
  id: string;
  title: string;
  /** arrival.space 上的房间标题 */
  platformTitle: string;
  splatUrl: string;
  /** 3DGS 碰撞网格（站内路径） */
  collisionUrl: string;
  /** 点云与碰撞网格共用的世界变换 */
  transform: { position: Vec3; quaternion: Quat; scale: number };
  start: { position: Vec3; heading: number };
  portals: RoomPortal[];
  /** 房间里的声音 */
  sounds: RoomSound[];
}

/** 启动房间（FXG Splatting-portal 大厅）在传送门目标里的名字 */
export const LOBBY = "lobby";

export const ROOMS: readonly RoomInfo[] = data.rooms as RoomInfo[];

export function roomById(id: string | null | undefined): RoomInfo | undefined {
  return id ? ROOMS.find((room) => room.id === id) : undefined;
}

/** 传送门目标 → 站内路径 */
export function roomPath(id: string | null | undefined): string {
  return !id || id === LOBBY ? "/" : "/room/" + id;
}

/**
 * 触发盒在厚度方向的最小半厚。线上触发盒只有几厘米厚，
 * 头像一帧能走出十几厘米，薄盒子会被直接跨过去。
 */
const MIN_TRIGGER_DEPTH = 0.3;
/** 头像中心（脚底上方 0.6 米）离触发盒的竖直容差 */
const TRIGGER_HEIGHT_SLACK = 0.1;
const TRIGGER_WIDTH_SLACK = 0.1;

/** 头像（脚底在 x, y, z）是否走进了房间里某个传送门的触发盒。 */
export function portalAt(room: RoomInfo, x: number, y: number, z: number): RoomPortal | null {
  for (const portal of room.portals) {
    const dx = x - portal.position[0];
    const dy = y + 0.6 - portal.position[1];
    const dz = z - portal.position[2];
    // 用共轭四元数把位移转到门的局部坐标：v' = v + w·t + u×t，t = 2·(u×v)
    const ux = -portal.quaternion[0];
    const uy = -portal.quaternion[1];
    const uz = -portal.quaternion[2];
    const w = portal.quaternion[3];
    const tx = 2 * (uy * dz - uz * dy);
    const ty = 2 * (uz * dx - ux * dz);
    const tz = 2 * (ux * dy - uy * dx);
    const lx = dx + w * tx + (uy * tz - uz * ty);
    const ly = dy + w * ty + (uz * tx - ux * tz);
    const lz = dz + w * tz + (ux * ty - uy * tx);
    if (
      Math.abs(lx) <= portal.half[0] + TRIGGER_WIDTH_SLACK &&
      Math.abs(ly) <= portal.half[1] + TRIGGER_HEIGHT_SLACK &&
      Math.abs(lz) <= Math.max(portal.half[2], MIN_TRIGGER_DEPTH)
    ) {
      return portal;
    }
  }
  return null;
}
