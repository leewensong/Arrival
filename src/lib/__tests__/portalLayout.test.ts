import { describe, expect, it } from "vitest";
import {
  BLOCK_HALF_WIDTH,
  BLOCK_START,
  CORRIDOR_HALF_WIDTH,
  CORRIDOR_MAX_DEPTH,
  GATES,
  GATE_DOME_LOCAL,
  PLATFORM_HEIGHT,
  RAMP_END,
  RAMP_PROFILE,
  RAMP_START,
  RAMP_TOP,
  STAGE_RADIUS,
  START,
  TRIGGER_DEPTH,
  WALK_RADIUS,
  constrainPosition,
  constrainToWalkable,
  fromGate,
  gateAt,
  gateDomeQuaternion,
  gateWorld,
  groundHeight,
  isInsideCameraBounds,
  pushOutOfObstacles,
  rampHeight,
  toGate,
} from "../portalLayout";

/** 线上 portal（arrival.space/fxgvr）门屏半球的世界位置与旋转，按 gateNumber 0..6 */
const ONLINE_DOMES: { position: [number, number, number]; quaternion: [number, number, number, number] }[] = [
  { position: [11.466, 2.2716, -6.6199], quaternion: [0.683, 0.683, -0.183, -0.183] },
  { position: [13.0387, 2.2716, 2.2991], quaternion: [0.7044, 0.7044, 0.0616, 0.0616] },
  { position: [8.5104, 2.2716, 10.1423], quaternion: [0.6409, 0.6409, 0.2988, 0.2988] },
  { position: [0, 2.2716, 13.2398], quaternion: [0.5, 0.5, 0.5, 0.5] },
  { position: [-8.5104, 2.2716, 10.1423], quaternion: [0.2988, 0.2988, 0.6409, 0.6409] },
  { position: [-13.0387, 2.2716, 2.2991], quaternion: [0.0616, 0.0616, 0.7044, 0.7044] },
  { position: [-11.466, 2.2716, -6.6199], quaternion: [-0.183, -0.183, 0.683, 0.683] },
];

/** 角度为 0 的门：门轴就是 +Z，局部坐标 = 世界坐标 */
const FRONT = GATES.find((gate) => gate.angleDeg === 0)!;

describe("portalLayout 门", () => {
  it("7 扇门，每 40° 一扇，从 120° 到 -120°", () => {
    expect(GATES).toHaveLength(7);
    expect(GATES.map((gate) => gate.angleDeg)).toEqual([120, 80, 40, 0, -40, -80, -120]);
    expect(new Set(GATES.map((gate) => gate.id)).size).toBe(7);
    for (const gate of GATES) {
      expect(gate.sceneUrl.startsWith("https://")).toBe(true);
      expect(gate.poster).toBe("/portal/posters/" + gate.id + ".jpg");
      expect(gate.title.length).toBeGreaterThan(0);
    }
  });

  it("toGate / fromGate 互逆", () => {
    for (const gate of GATES) {
      const [lx, lz] = toGate(gate, 3.2, -4.7);
      const [x, z] = fromGate(gate, lx, lz);
      expect(x).toBeCloseTo(3.2, 9);
      expect(z).toBeCloseTo(-4.7, 9);
    }
  });

  it("门轴方向：0° 朝 +Z，120° 朝 (sin120°, cos120°)", () => {
    const [x0, z0] = fromGate(FRONT, 0, 10);
    expect(x0).toBeCloseTo(0, 9);
    expect(z0).toBeCloseTo(10, 9);
    const [x1, z1] = fromGate(GATES[0], 0, 10);
    expect(x1).toBeCloseTo(10 * Math.sin((120 * Math.PI) / 180), 9);
    expect(z1).toBeCloseTo(10 * Math.cos((120 * Math.PI) / 180), 9);
  });

  it("门屏半球的世界位置与旋转和线上一致", () => {
    GATES.forEach((gate, index) => {
      const [x, y, z] = gateWorld(gate, ...GATE_DOME_LOCAL.position);
      const online = ONLINE_DOMES[index].position;
      expect(x).toBeCloseTo(online[0], 3);
      expect(y).toBeCloseTo(online[1], 3);
      expect(z).toBeCloseTo(online[2], 3);
      const q = gateDomeQuaternion(gate);
      ONLINE_DOMES[index].quaternion.forEach((value, i) => expect(q[i]).toBeCloseTo(value, 3));
    });
  });
});

describe("portalLayout 地面高度", () => {
  it("坡道剖面单调上升，两端夹紧", () => {
    let previous = -Infinity;
    for (let z = RAMP_START - 1; z <= RAMP_END + 1; z += 0.05) {
      const y = rampHeight(z);
      expect(y).toBeGreaterThanOrEqual(previous - 1e-9);
      previous = y;
    }
    expect(rampHeight(RAMP_START)).toBeCloseTo(PLATFORM_HEIGHT, 6);
    expect(rampHeight(RAMP_END)).toBeCloseTo(RAMP_TOP, 6);
    expect(rampHeight(RAMP_END + 5)).toBeCloseTo(RAMP_TOP, 6);
    expect(rampHeight(0)).toBeCloseTo(PLATFORM_HEIGHT, 6);
    for (const [z, y] of RAMP_PROFILE) expect(rampHeight(z)).toBeCloseTo(y, 9);
  });

  it("起点在玻璃地面上，舞台与门平台高 0.1225", () => {
    expect(groundHeight(START.x, START.z)).toBe(0);
    expect(groundHeight(0, 0)).toBe(PLATFORM_HEIGHT);
    expect(groundHeight(STAGE_RADIUS - 0.01, 0)).toBe(PLATFORM_HEIGHT);
    expect(groundHeight(STAGE_RADIUS + 0.01, 0)).toBe(0);
    expect(groundHeight(0, 7.9)).toBe(0);
    expect(groundHeight(0, 8.2)).toBe(PLATFORM_HEIGHT);
    // 后墙前的地板条
    expect(groundHeight(0, -10.8)).toBe(0);
    expect(groundHeight(0, -11.0)).toBe(PLATFORM_HEIGHT);
  });

  it("坡道只在自身宽度内抬高", () => {
    expect(groundHeight(0, 9.45)).toBeCloseTo(0.189, 6);
    expect(groundHeight(0, 12.2)).toBeGreaterThan(0.95);
    expect(groundHeight(1.4, 10.5)).toBe(PLATFORM_HEIGHT);
    // 每一扇门的坡道都一样
    for (const gate of GATES) {
      const [x, z] = fromGate(gate, 0.5, 11.2);
      expect(groundHeight(x, z)).toBeCloseTo(rampHeight(11.2), 9);
    }
  });
});

describe("portalLayout 可走范围", () => {
  it("可走范围内的点不变", () => {
    expect(constrainToWalkable(START.x, START.z)).toEqual([START.x, START.z]);
    expect(constrainToWalkable(2.5, 10.5)).toEqual([2.5, 10.5]);
    expect(constrainToWalkable(0, 6)).toEqual([0, 6]);
  });

  it("大厅外的点收进半径 WALK_RADIUS", () => {
    const [x, z] = constrainToWalkable(5, 15);
    expect(Math.hypot(x, z)).toBeCloseTo(WALK_RADIUS, 9);
  });

  it("门轴上超出走廊尽头的点停在走廊尽头", () => {
    expect(constrainToWalkable(0.3, 13)).toEqual([0.3, CORRIDOR_MAX_DEPTH]);
    const [x, z] = constrainToWalkable(0, 20);
    expect(x).toBeCloseTo(0, 9);
    expect(z).toBeCloseTo(CORRIDOR_MAX_DEPTH, 9);
  });

  it("坡道只能从正面踏上：从侧面靠近会被推回占位区外", () => {
    // 侧面 1.4 m 处：离侧面出口（1.61）比离走廊（0.95）近
    const [lx, lz] = toGate(FRONT, ...constrainToWalkable(1.4, 10.5));
    expect(lx).toBeCloseTo(BLOCK_HALF_WIDTH, 9);
    expect(lz).toBeCloseTo(10.5, 9);
    // 靠近坡道起点处：离走廊更近，直接踏上坡道
    const [ex, ez] = constrainToWalkable(1.0, 9.2);
    expect(ex).toBeCloseTo(CORRIDOR_HALF_WIDTH, 9);
    expect(ez).toBeCloseTo(9.2, 9);
    // 坡道起点之前是普通地面
    expect(constrainToWalkable(1.4, BLOCK_START - 0.2)).toEqual([1.4, BLOCK_START - 0.2]);
  });

  it("走廊两侧是墙：走廊里的点不会滑到坡道外", () => {
    const [x, z] = constrainToWalkable(0.96, 11.0);
    expect(x).toBeCloseTo(CORRIDOR_HALF_WIDTH, 9);
    expect(z).toBeCloseTo(11.0, 9);
  });

  it("结果总是落在可走范围内（随机采样）", () => {
    let seed = 12345;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    for (let i = 0; i < 2000; i++) {
      const x = (random() - 0.5) * 30;
      const z = (random() - 0.5) * 30;
      const [cx, cz] = constrainToWalkable(x, z);
      const r = Math.hypot(cx, cz);
      const inLobby = r <= WALK_RADIUS + 1e-9;
      const inCorridor = GATES.some((gate) => {
        const [lx, lz] = toGate(gate, cx, cz);
        return Math.abs(lx) <= CORRIDOR_HALF_WIDTH + 1e-9 && lz <= CORRIDOR_MAX_DEPTH + 1e-9;
      });
      // 圆盘内但不在走廊里的点，不能落在坡道占位区
      const inBlock = GATES.some((gate) => {
        const [lx, lz] = toGate(gate, cx, cz);
        return lz >= BLOCK_START - 1e-9 && Math.abs(lx) < BLOCK_HALF_WIDTH - 1e-9 && Math.abs(lx) > CORRIDOR_HALF_WIDTH + 1e-9;
      });
      expect(inLobby || inCorridor).toBe(true);
      expect(inBlock).toBe(false);
    }
  });
});

describe("portalLayout 人物与门触发", () => {
  it("人物包围盒内的点被推到最近的边外", () => {
    expect(pushOutOfObstacles(0, -6)).toEqual([0, -6]);
    // 第一个包围盒 x[1.527,3.612] z[-0.987,-0.09]，外扩 0.35
    const [x, z] = pushOutOfObstacles(1.6, -0.5);
    expect(x).toBeCloseTo(1.527 - 0.35, 9);
    expect(z).toBeCloseTo(-0.5, 9);
    const [x2, z2] = pushOutOfObstacles(2.5, -1.1);
    expect(x2).toBeCloseTo(2.5, 9);
    expect(z2).toBeCloseTo(-0.987 - 0.35, 9);
  });

  it("constrainPosition 同时避开人物与边界", () => {
    const [x, z] = constrainPosition(1.6, -0.5);
    expect(x).toBeCloseTo(1.527 - 0.35, 9);
    expect(z).toBeCloseTo(-0.5, 9);
    // 大厅外、不在门轴上的点收进圆盘
    const [ox, oz] = constrainPosition(5, 15);
    expect(Math.hypot(ox, oz)).toBeLessThanOrEqual(WALK_RADIUS + 1e-9);
    // 门轴上超出走廊尽头的点停在走廊尽头
    const [gx, gz] = constrainPosition(0, 30);
    expect(gx).toBeCloseTo(0, 9);
    expect(gz).toBeCloseTo(CORRIDOR_MAX_DEPTH, 9);
  });

  it("走进触发深度才算进门", () => {
    expect(gateAt(START.x, START.z)).toBeNull();
    expect(gateAt(0, TRIGGER_DEPTH - 0.1)).toBeNull();
    expect(gateAt(0, TRIGGER_DEPTH + 0.1)).toBe(FRONT);
    expect(gateAt(CORRIDOR_HALF_WIDTH + 0.2, TRIGGER_DEPTH + 0.1)).toBeNull();
    for (const gate of GATES) {
      const [x, z] = fromGate(gate, 0.4, TRIGGER_DEPTH + 0.2);
      expect(gateAt(x, z)).toBe(gate);
    }
  });
});

describe("portalLayout 相机范围", () => {
  it("相机留在大厅圆盘或门洞走廊内", () => {
    expect(isInsideCameraBounds(0, 2, 0)).toBe(true);
    expect(isInsideCameraBounds(0, 2, 13)).toBe(false);
    expect(isInsideCameraBounds(0, 8, 0)).toBe(false);
    expect(isInsideCameraBounds(0, 0.1, 0)).toBe(false);
    expect(isInsideCameraBounds(0, 2.5, 12.5)).toBe(true);
    expect(isInsideCameraBounds(1.5, 2.5, 12.5)).toBe(false);
    // 走廊里：至少高出坡道面 0.3 m，不超过门洞顶
    expect(isInsideCameraBounds(0, 2, 12)).toBe(true);
    expect(isInsideCameraBounds(0, 1.0, 12)).toBe(false);
    expect(isInsideCameraBounds(0, 4.2, 12)).toBe(false);
  });
});
