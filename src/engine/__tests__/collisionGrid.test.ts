import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { CollisionGrid } from "../collisionGrid";

/** 10 × 10 米的平地（两个三角形），高度 y */
function flat(y = 0): Float32Array {
  return new Float32Array([-5, y, -5, 5, y, -5, 5, y, 5, -5, y, -5, 5, y, 5, -5, y, 5]);
}

describe("groundBelow", () => {
  it("平地上返回地面高度", () => {
    const grid = new CollisionGrid(flat(0.5), null);
    expect(grid.groundBelow(0, 0, 1, -1)).toBeCloseTo(0.5);
    expect(grid.groundBelow(-4.9, 4.9, 1, -1)).toBeCloseTo(0.5);
  });

  it("地面不在高度范围内时返回 null", () => {
    const grid = new CollisionGrid(flat(0), null);
    expect(grid.groundBelow(0, 0, 2, 1)).toBeNull();
    expect(grid.groundBelow(0, 0, -1, -2)).toBeNull();
  });

  it("网格范围之外没有地面", () => {
    const grid = new CollisionGrid(flat(0), null);
    expect(grid.groundBelow(20, 20, 1, -1)).toBeNull();
    expect(grid.groundBelow(6, 0, 1, -1)).toBeNull();
  });

  it("斜面按位置插值", () => {
    // 从 (-5, 0) 升到 (5, 2) 的坡：高度 = (x + 5) / 5
    const slope = new Float32Array([-5, 0, -5, 5, 2, -5, 5, 2, 5, -5, 0, -5, 5, 2, 5, -5, 0, 5]);
    const grid = new CollisionGrid(slope, null);
    expect(grid.groundBelow(0, 0, 5, -1)).toBeCloseTo(1);
    expect(grid.groundBelow(-2.5, 2, 5, -1)).toBeCloseTo(0.5);
  });

  it("两层楼板取范围内最高的一层", () => {
    const grid = new CollisionGrid(new Float32Array([...flat(0), ...flat(3)]), null);
    expect(grid.groundBelow(0, 0, 4, 2)).toBeCloseTo(3);
    expect(grid.groundBelow(0, 0, 2, -1)).toBeCloseTo(0);
  });

  it("竖直的墙不算地面", () => {
    const wall = new Float32Array([0, 0, -5, 0, 0, 5, 0, 3, 5, 0, 0, -5, 0, 3, 5, 0, 3, -5]);
    const grid = new CollisionGrid(wall, null);
    expect(grid.groundBelow(0, 0, 4, -1)).toBeNull();
  });

  it("跨度超过格子上限的大三角形也能查到", () => {
    const big = new Float32Array([-50, 1, -50, 50, 1, -50, 50, 1, 50, -50, 1, -50, 50, 1, 50, -50, 1, 50]);
    const grid = new CollisionGrid(big, null);
    expect(grid.groundBelow(30, -20, 2, 0)).toBeCloseTo(1);
    expect(grid.groundBelow(-49, 49, 2, 0)).toBeCloseTo(1);
  });

  it("带索引的网格与展开的顶点结果一致", () => {
    const positions = new Float32Array([-5, 0, -5, 5, 0, -5, 5, 0, 5, -5, 0, 5]);
    const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
    const grid = new CollisionGrid(positions, indices);
    expect(grid.triangleCount).toBe(2);
    expect(grid.groundBelow(1, 1, 1, -1)).toBeCloseTo(0);
  });
});

describe("raycast", () => {
  const v = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);

  it("向下的射线命中地面，法线朝上", () => {
    const grid = new CollisionGrid(flat(0), null);
    const hit = grid.raycast(v(0, 5, 0), v(0, -1, 0), 100);
    expect(hit).not.toBeNull();
    expect(hit!.distance).toBeCloseTo(5);
    expect(hit!.point.y).toBeCloseTo(0);
    expect(hit!.normal.y).toBeCloseTo(1);
  });

  it("斜着射：命中点落在网格内", () => {
    const grid = new CollisionGrid(flat(0), null);
    const hit = grid.raycast(v(-2, 2, 0), v(1, -1, 0).normalize(), 100);
    expect(hit!.point.x).toBeCloseTo(0);
    expect(hit!.point.y).toBeCloseTo(0);
    expect(hit!.point.z).toBeCloseTo(0);
  });

  it("超出最大距离、背离网格都不命中", () => {
    const grid = new CollisionGrid(flat(0), null);
    expect(grid.raycast(v(0, 5, 0), v(0, -1, 0), 4)).toBeNull();
    expect(grid.raycast(v(0, 5, 0), v(0, 1, 0), 100)).toBeNull();
    expect(grid.raycast(v(0, 5, 0), v(1, 0, 0), 100)).toBeNull();
  });

  it("从下往上射：双面命中，法线朝向射线来的方向", () => {
    const grid = new CollisionGrid(flat(0), null);
    const hit = grid.raycast(v(0, -5, 0), v(0, 1, 0), 100);
    expect(hit!.distance).toBeCloseTo(5);
    expect(hit!.normal.y).toBeCloseTo(-1);
  });

  it("起点在网格范围之外：裁剪后仍然命中", () => {
    const grid = new CollisionGrid(flat(0), null);
    const hit = grid.raycast(v(20, 2, 0), v(-1, -0.1, 0).normalize(), 100);
    expect(hit).not.toBeNull();
    expect(hit!.point.x).toBeLessThanOrEqual(5);
    expect(hit!.point.x).toBeGreaterThanOrEqual(-5);
    expect(hit!.point.y).toBeCloseTo(0);
  });

  it("水平射线命中竖直的墙", () => {
    const wall = new Float32Array([1, 0, -5, 1, 0, 5, 1, 3, 5, 1, 0, -5, 1, 3, 5, 1, 3, -5]);
    const grid = new CollisionGrid(wall, null);
    const hit = grid.raycast(v(-3, 1.5, 0), v(1, 0, 0), 100);
    expect(hit!.distance).toBeCloseTo(4);
    expect(hit!.normal.x).toBeCloseTo(-1);
  });

  it("跨度很大的三角形也能命中", () => {
    const big = new Float32Array([-50, 1, -50, 50, 1, -50, 50, 1, 50, -50, 1, -50, 50, 1, 50, -50, 1, 50]);
    const grid = new CollisionGrid(big, null);
    const hit = grid.raycast(v(30, 10, -20), v(0, -1, 0), 100);
    expect(hit!.distance).toBeCloseTo(9);
    expect(hit!.point.y).toBeCloseTo(1);
  });

  it("穿过网格空洞的射线不命中", () => {
    const patch = (x0: number, x1: number): number[] => [x0, 0, -1, x1, 0, -1, x1, 0, 1, x0, 0, -1, x1, 0, 1, x0, 0, 1];
    const grid = new CollisionGrid(new Float32Array([...patch(-6, -1), ...patch(1, 6)]), null);
    expect(grid.raycast(v(0, 5, 0), v(0, -1, 0), 100)).toBeNull();
    expect(grid.raycast(v(-3, 5, 0), v(0, -1, 0), 100)).not.toBeNull();
  });
});

describe("pushOut", () => {
  const out = new THREE.Vector3();

  it("球不碰网格时返回 false", () => {
    const grid = new CollisionGrid(flat(0), null);
    out.set(9, 9, 9);
    expect(grid.pushOut(0, 1, 0, 0.25, out)).toBe(false);
    expect(out.toArray()).toEqual([9, 9, 9]);
  });

  it("球陷进地面：沿地面法线推出，深度 = 半径 − 球心到地面的距离", () => {
    const grid = new CollisionGrid(flat(0), null);
    expect(grid.pushOut(0, 0.1, 0, 0.25, out)).toBe(true);
    expect(out.y).toBeCloseTo(0.15);
    expect(Math.hypot(out.x, out.z)).toBeLessThan(1e-9);
  });

  it("球贴着竖直的墙：水平推出", () => {
    // x = 1 处的墙，法线朝 -x
    const wall = new Float32Array([1, 0, -5, 1, 0, 5, 1, 3, 5, 1, 0, -5, 1, 3, 5, 1, 3, -5]);
    const grid = new CollisionGrid(wall, null);
    expect(grid.pushOut(0.9, 1.5, 0, 0.25, out)).toBe(true);
    expect(out.x).toBeCloseTo(-0.15);
    expect(Math.abs(out.y)).toBeLessThan(1e-9);
    expect(grid.pushOut(0.7, 1.5, 0, 0.25, out)).toBe(false);
  });

  it("墙外的球不会被往墙里推", () => {
    const wall = new Float32Array([1, 0, -5, 1, 0, 5, 1, 3, 5, 1, 0, -5, 1, 3, 5, 1, 3, -5]);
    const grid = new CollisionGrid(wall, null);
    expect(grid.pushOut(1.1, 1.5, 0, 0.25, out)).toBe(true);
    expect(out.x).toBeCloseTo(0.15);
  });

  it("兜底平面：网格范围内没覆盖到的地方按给定高度补地面，范围外不补", () => {
    // 两块不相连的地面：x ∈ [-1, 1] 与 x ∈ [5, 6]，中间是空的
    const patch = (x0: number, x1: number): number[] => [x0, 0, -1, x1, 0, -1, x1, 0, 1, x0, 0, -1, x1, 0, 1, x0, 0, 1];
    const grid = new CollisionGrid(new Float32Array([...patch(-1, 1), ...patch(5, 6)]), null);
    expect(grid.groundBelow(0, 0, 1, -1)).toBeCloseTo(0);
    // 中间的空洞：没有地面
    expect(grid.groundBelow(3, 0, 1, -1)).toBeNull();
    grid.setFallbackPlane(0.25);
    expect(grid.groundBelow(3, 0, 1, -1)).toBeCloseTo(0.25);
    // 有三角形的地方仍然用三角形
    expect(grid.groundBelow(0, 0, 1, -1)).toBeCloseTo(0);
    // 网格范围之外不补
    expect(grid.groundBelow(10, 0, 1, -1)).toBeNull();
    // 高度不在查询范围内时兜底平面也不算
    expect(grid.groundBelow(3, 0, 0.1, -1)).toBeNull();
    grid.setFallbackPlane(null);
    expect(grid.groundBelow(3, 0, 1, -1)).toBeNull();
  });

  it("空网格不命中", () => {
    const grid = new CollisionGrid(new Float32Array(0), null);
    expect(grid.triangleCount).toBe(0);
    expect(grid.groundBelow(0, 0, 1, -1)).toBeNull();
    expect(grid.pushOut(0, 0, 0, 1, out)).toBe(false);
  });
});
