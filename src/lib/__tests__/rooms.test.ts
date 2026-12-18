import { describe, expect, it } from "vitest";
import { LOBBY, ROOMS, portalAt, roomById, roomPath, type RoomInfo, type RoomPortal } from "../rooms";

function makePortal(over: Partial<RoomPortal> = {}): RoomPortal {
  return {
    id: "gate-x",
    kind: "gate",
    title: "门",
    target: "x",
    position: [0, 1, 0],
    quaternion: [0, 0, 0, 1],
    half: [0.315, 0.753, 0.028],
    ...over,
  };
}

function makeRoom(portals: RoomPortal[]): RoomInfo {
  return {
    id: "r",
    title: "房间",
    platformTitle: "room",
    splatUrl: "https://example.com/a.ply",
    collisionUrl: "/rooms/r/collision.glb",
    transform: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
    start: { position: [0, 0, -7], heading: 0 },
    portals,
    sounds: [],
  };
}

describe("portalAt", () => {
  it("头像中心在触发盒里就触发", () => {
    const room = makeRoom([makePortal()]);
    expect(portalAt(room, 0, 0.6, 0)?.id).toBe("gate-x");
  });

  it("从门的正前方走近：离门 0.25 米算走进，0.4 米还不算", () => {
    const room = makeRoom([makePortal()]);
    expect(portalAt(room, 0, 0.6, 0.25)).not.toBeNull();
    expect(portalAt(room, 0, 0.6, -0.25)).not.toBeNull();
    expect(portalAt(room, 0, 0.6, 0.4)).toBeNull();
  });

  it("从门的侧面走过不触发", () => {
    const room = makeRoom([makePortal()]);
    expect(portalAt(room, 0.6, 0.6, 0)).toBeNull();
  });

  it("脚下的地面比门低太多不触发", () => {
    const room = makeRoom([makePortal()]);
    expect(portalAt(room, 0, 0.57, 0)).not.toBeNull();
    expect(portalAt(room, 0, -0.6, 0)).toBeNull();
  });

  it("门绕 Y 轴转 90°：门的宽度方向变成世界 Z", () => {
    const room = makeRoom([makePortal({ quaternion: [0, Math.SQRT1_2, 0, Math.SQRT1_2] })]);
    expect(portalAt(room, 0, 0.6, -0.3)).not.toBeNull();
    expect(portalAt(room, 0, 0.6, 0.6)).toBeNull();
    expect(portalAt(room, 0.6, 0.6, 0)).toBeNull();
  });

  it("返回第一个命中的门", () => {
    const room = makeRoom([makePortal({ id: "back", kind: "back", target: null }), makePortal({ id: "gate-x" })]);
    expect(portalAt(room, 0, 0.6, 0)?.id).toBe("back");
  });
});

describe("roomPath / roomById", () => {
  it("大厅与空目标都回到启动房间", () => {
    expect(roomPath(LOBBY)).toBe("/");
    expect(roomPath(null)).toBe("/");
    expect(roomPath(undefined)).toBe("/");
  });

  it("房间 id 映射到 /room/:id", () => {
    expect(roomPath("58554684_6873")).toBe("/room/58554684_6873");
  });

  it("未知 id 找不到房间", () => {
    expect(roomById("nope")).toBeUndefined();
    expect(roomById(null)).toBeUndefined();
  });
});

describe("房间清单", () => {
  it("每个房间都有点云、碰撞体、出生点与变换", () => {
    expect(ROOMS.length).toBeGreaterThan(0);
    for (const room of ROOMS) {
      // 点云从站内读取（public/rooms/<id>/），运行时不依赖 arrival.space
      expect(room.splatUrl).toBe("/rooms/" + room.id + "/" + room.splatUrl.split("/").pop());
      expect(room.splatUrl).toMatch(/^\/rooms\/58554684_\d+\/[^/]+\.(ply|sog)$/);
      expect(room.collisionUrl).toBe("/rooms/" + room.id + "/collision.glb");
      expect(room.transform.scale).toBeGreaterThan(0);
      const [qx, qy, qz, qw] = room.transform.quaternion;
      expect(Math.hypot(qx, qy, qz, qw)).toBeCloseTo(1, 3);
      expect(room.start.position).toHaveLength(3);
    }
  });

  it("房间里的声音都是站内路径，位置是三个数", () => {
    let withSound = 0;
    for (const room of ROOMS) {
      expect(Array.isArray(room.sounds)).toBe(true);
      if (room.sounds.length > 0) withSound++;
      for (const sound of room.sounds) {
        expect(sound.url).toMatch(/^\/rooms\/58554684_\d+\/[^/]+\.mp3$/);
        expect(sound.url.startsWith("/rooms/" + room.id + "/")).toBe(true);
        expect(sound.position).toHaveLength(3);
        expect(typeof sound.loop).toBe("boolean");
        if (sound.distance !== undefined) expect(sound.distance).toBeGreaterThan(0);
      }
    }
    expect(withSound).toBeGreaterThan(0);
  });

  it("门的目标要么是大厅，要么在清单里", () => {
    for (const room of ROOMS) {
      for (const portal of room.portals) {
        expect(portal.title.length).toBeGreaterThan(0);
        expect(portal.half[0]).toBeGreaterThan(0);
        if (portal.kind === "back") {
          expect(portal.target).toBeNull();
        } else if (portal.target !== LOBBY) {
          expect(roomById(portal.target)?.id).toBe(portal.target);
        }
      }
    }
  });

  it("同一个房间里没有两个门通向同一个目标", () => {
    for (const room of ROOMS) {
      const targets = room.portals.filter((portal) => portal.kind === "gate").map((portal) => portal.target);
      expect(new Set(targets).size).toBe(targets.length);
    }
  });
});
