/**
 * 碰撞网格的空间索引：把三角形按 XZ 平面分格，支持两种查询——
 * 脚下地面高度（竖直向下的射线）与球体推出（身体、相机避让）。
 *
 * 只用类型化数组：几十万个三角形建索引只要几十毫秒，查询是微秒级。
 * three 自带的 Octree 对这种"大片共面三角形"的网格会重复存储二十倍，不适合这里。
 */
import * as THREE from "three";

/** 格子边长（米） */
const CELL = 0.5;
/** 一个三角形最多登记到这么多个格子，超出就放进"大三角形"表，每次查询都检查 */
const MAX_CELLS_PER_TRIANGLE = 64;
/** 命中判定里允许的浮点误差 */
const EPSILON = 1e-9;

export interface GridHit {
  /** 沿射线的距离 */
  distance: number;
  point: THREE.Vector3;
  /** 命中面的法线（朝向射线来的方向） */
  normal: THREE.Vector3;
}

export class CollisionGrid {
  /** 每个三角形 9 个数：世界坐标下的三个顶点 (ax, ay, az, bx, by, bz, cx, cy, cz) */
  private readonly tris: Float32Array;
  private readonly minX: number;
  private readonly minZ: number;
  private readonly cols: number;
  private readonly rows: number;
  private readonly maxX: number;
  private readonly maxZ: number;
  /** 兜底平面的高度；null = 不补 */
  private fallback: number | null = null;
  /** 每个格子里三角形索引的起始位置，长度 cols × rows + 1 */
  private readonly starts: Uint32Array;
  private readonly items: Uint32Array;
  /** 跨度过大的三角形 */
  private readonly big: Uint32Array;

  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly c = new THREE.Vector3();
  private readonly triangle = new THREE.Triangle();
  private readonly closest = new THREE.Vector3();
  private readonly center = new THREE.Vector3();
  private readonly ray = new THREE.Ray();

  /**
   * @param positions 世界坐标下的顶点（xyz 连续存放）
   * @param indices 三角形索引；没有时按每三个顶点一个三角形处理
   */
  constructor(positions: ArrayLike<number>, indices: ArrayLike<number> | null) {
    const triangleCount = indices ? Math.floor(indices.length / 3) : Math.floor(positions.length / 9);
    const tris = new Float32Array(triangleCount * 9);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let t = 0; t < triangleCount; t++) {
      for (let k = 0; k < 3; k++) {
        const source = indices ? indices[t * 3 + k] * 3 : (t * 3 + k) * 3;
        const x = positions[source];
        const y = positions[source + 1];
        const z = positions[source + 2];
        const o = t * 9 + k * 3;
        tris[o] = x;
        tris[o + 1] = y;
        tris[o + 2] = z;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
    }
    this.tris = tris;
    if (triangleCount === 0) {
      minX = minZ = 0;
      maxX = maxZ = 0;
    }
    this.minX = minX;
    this.minZ = minZ;
    this.maxX = maxX;
    this.maxZ = maxZ;
    this.cols = Math.max(1, Math.ceil((maxX - minX) / CELL));
    this.rows = Math.max(1, Math.ceil((maxZ - minZ) / CELL));

    // 第一遍：数每个格子里有几个三角形
    const cellCount = this.cols * this.rows;
    const counts = new Uint32Array(cellCount + 1);
    const big: number[] = [];
    for (let t = 0; t < triangleCount; t++) {
      const range = this.cellRange(t, 0);
      if (range.cells > MAX_CELLS_PER_TRIANGLE) {
        big.push(t);
        continue;
      }
      for (let row = range.row0; row <= range.row1; row++) {
        for (let col = range.col0; col <= range.col1; col++) counts[row * this.cols + col + 1]++;
      }
    }
    for (let i = 0; i < cellCount; i++) counts[i + 1] += counts[i];
    this.starts = counts;

    // 第二遍：把三角形索引填进各自的格子
    const items = new Uint32Array(counts[cellCount]);
    const cursor = counts.slice(0, cellCount);
    for (let t = 0; t < triangleCount; t++) {
      const range = this.cellRange(t, 0);
      if (range.cells > MAX_CELLS_PER_TRIANGLE) continue;
      for (let row = range.row0; row <= range.row1; row++) {
        for (let col = range.col0; col <= range.col1; col++) {
          const cell = row * this.cols + col;
          items[cursor[cell]++] = t;
        }
      }
    }
    this.items = items;
    this.big = Uint32Array.from(big);
  }

  get triangleCount(): number {
    return this.tris.length / 9;
  }

  /**
   * 兜底平面：网格在 XZ 范围内没有三角形覆盖的地方，按这个高度补一块平面
   * （个别房间的碰撞网格在出生点附近是空的，没有它头像寸步难行）。null = 不补。
   */
  setFallbackPlane(height: number | null): void {
    this.fallback = height;
  }

  /**
   * (x, z) 正下方、yTop 与 yBottom 之间最高的表面高度；这一段里没有表面时返回 null。
   * 竖直的墙面（XZ 投影退化成线）不算地面。
   */
  groundBelow(x: number, z: number, yTop: number, yBottom: number): number | null {
    let best: number | null = null;
    const visit = (t: number): void => {
      const o = t * 9;
      const ax = this.tris[o];
      const az = this.tris[o + 2];
      const bx = this.tris[o + 3];
      const bz = this.tris[o + 5];
      const cx = this.tris[o + 6];
      const cz = this.tris[o + 8];
      // (x, z) 在三角形 XZ 投影里的重心坐标
      const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(det) < EPSILON) return;
      const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / det;
      const v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / det;
      const w = 1 - u - v;
      if (u < -EPSILON || v < -EPSILON || w < -EPSILON) return;
      const y = u * this.tris[o + 1] + v * this.tris[o + 4] + w * this.tris[o + 7];
      if (y > yTop + EPSILON || y < yBottom - EPSILON) return;
      if (best === null || y > best) best = y;
    };

    const col = Math.floor((x - this.minX) / CELL);
    const row = Math.floor((z - this.minZ) / CELL);
    if (col >= 0 && col < this.cols && row >= 0 && row < this.rows) {
      const cell = row * this.cols + col;
      for (let i = this.starts[cell]; i < this.starts[cell + 1]; i++) visit(this.items[i]);
    }
    for (let i = 0; i < this.big.length; i++) visit(this.big[i]);
    if (best !== null) return best;
    if (this.fallback === null || this.fallback > yTop || this.fallback < yBottom) return null;
    if (x < this.minX || x > this.maxX || z < this.minZ || z > this.maxZ) return null;
    return this.fallback;
  }

  /**
   * 球体与网格求交。相交时把"把球推出网格"的最深位移写进 out 并返回 true；
   * 不相交返回 false，out 不变。
   */
  pushOut(cx: number, cy: number, cz: number, radius: number, out: THREE.Vector3): boolean {
    this.center.set(cx, cy, cz);
    let deepest = 0;
    const visit = (t: number): void => {
      const o = t * 9;
      this.a.set(this.tris[o], this.tris[o + 1], this.tris[o + 2]);
      this.b.set(this.tris[o + 3], this.tris[o + 4], this.tris[o + 5]);
      this.c.set(this.tris[o + 6], this.tris[o + 7], this.tris[o + 8]);
      this.triangle.set(this.a, this.b, this.c);
      this.triangle.closestPointToPoint(this.center, this.closest);
      const distance = this.closest.distanceTo(this.center);
      const depth = radius - distance;
      if (depth <= deepest) return;
      deepest = depth;
      if (distance > 1e-6) {
        out.copy(this.center).sub(this.closest).multiplyScalar(depth / distance);
      } else {
        // 球心正好落在三角形上：沿三角形法线推出
        this.triangle.getNormal(out).multiplyScalar(radius);
      }
    };

    const col0 = Math.max(0, Math.floor((cx - radius - this.minX) / CELL));
    const col1 = Math.min(this.cols - 1, Math.floor((cx + radius - this.minX) / CELL));
    const row0 = Math.max(0, Math.floor((cz - radius - this.minZ) / CELL));
    const row1 = Math.min(this.rows - 1, Math.floor((cz + radius - this.minZ) / CELL));
    for (let row = row0; row <= row1; row++) {
      for (let col = col0; col <= col1; col++) {
        const cell = row * this.cols + col;
        for (let i = this.starts[cell]; i < this.starts[cell + 1]; i++) visit(this.items[i]);
      }
    }
    for (let i = 0; i < this.big.length; i++) visit(this.big[i]);
    return deepest > 0;
  }

  /**
   * 射线与网格求交（双面），返回最近的命中；没有命中返回 null。
   * direction 必须是单位向量，结果里的 distance 是沿射线的距离。
   */
  raycast(origin: THREE.Vector3, direction: THREE.Vector3, maxDistance: number): GridHit | null {
    this.ray.origin.copy(origin);
    this.ray.direction.copy(direction);
    let bestT = maxDistance;
    let bestTri = -1;
    const test = (t: number): void => {
      const o = t * 9;
      this.a.set(this.tris[o], this.tris[o + 1], this.tris[o + 2]);
      this.b.set(this.tris[o + 3], this.tris[o + 4], this.tris[o + 5]);
      this.c.set(this.tris[o + 6], this.tris[o + 7], this.tris[o + 8]);
      if (!this.ray.intersectTriangle(this.a, this.b, this.c, false, this.closest)) return;
      const distance = this.closest.sub(origin).dot(direction);
      if (distance >= 0 && distance < bestT) {
        bestT = distance;
        bestTri = t;
      }
    };

    for (let i = 0; i < this.big.length; i++) test(this.big[i]);

    // 沿射线的 XZ 投影逐格前进（Amanatides–Woo）；起点在网格外时先裁到包围盒
    let col = Math.floor((origin.x - this.minX) / CELL);
    let row = Math.floor((origin.z - this.minZ) / CELL);
    if (col < 0 || col >= this.cols || row < 0 || row >= this.rows) {
      const enter = this.clipToBounds(origin.x, origin.z, direction.x, direction.z, bestT);
      if (enter === null) return bestTri >= 0 ? this.hit(bestTri, bestT, origin, direction) : null;
      col = Math.min(this.cols - 1, Math.max(0, Math.floor((origin.x + direction.x * enter - this.minX) / CELL)));
      row = Math.min(this.rows - 1, Math.max(0, Math.floor((origin.z + direction.z * enter - this.minZ) / CELL)));
    }
    const stepCol = direction.x > 0 ? 1 : -1;
    const stepRow = direction.z > 0 ? 1 : -1;
    const tDeltaX = direction.x !== 0 ? CELL / Math.abs(direction.x) : Infinity;
    const tDeltaZ = direction.z !== 0 ? CELL / Math.abs(direction.z) : Infinity;
    let tMaxX =
      direction.x !== 0 ? (this.minX + (col + (direction.x > 0 ? 1 : 0)) * CELL - origin.x) / direction.x : Infinity;
    let tMaxZ =
      direction.z !== 0 ? (this.minZ + (row + (direction.z > 0 ? 1 : 0)) * CELL - origin.z) / direction.z : Infinity;

    for (let guard = this.cols + this.rows + 2; guard > 0; guard--) {
      if (col < 0 || col >= this.cols || row < 0 || row >= this.rows) break;
      const cell = row * this.cols + col;
      for (let i = this.starts[cell]; i < this.starts[cell + 1]; i++) test(this.items[i]);
      // 下一个格子的起点比已有命中还远：后面的格子不可能更近
      if (Math.min(tMaxX, tMaxZ) > bestT) break;
      if (tMaxX < tMaxZ) {
        col += stepCol;
        tMaxX += tDeltaX;
      } else {
        row += stepRow;
        tMaxZ += tDeltaZ;
      }
    }
    return bestTri >= 0 ? this.hit(bestTri, bestT, origin, direction) : null;
  }

  private hit(t: number, distance: number, origin: THREE.Vector3, direction: THREE.Vector3): GridHit {
    const o = t * 9;
    this.triangle.set(
      this.a.set(this.tris[o], this.tris[o + 1], this.tris[o + 2]),
      this.b.set(this.tris[o + 3], this.tris[o + 4], this.tris[o + 5]),
      this.c.set(this.tris[o + 6], this.tris[o + 7], this.tris[o + 8]),
    );
    const normal = this.triangle.getNormal(new THREE.Vector3());
    // 双面求交：法线统一朝向射线的反方向
    if (normal.dot(direction) > 0) normal.negate();
    return { distance, point: origin.clone().addScaledVector(direction, distance), normal };
  }

  /** 射线（XZ 投影）进入网格范围的参数；进不去返回 null。 */
  private clipToBounds(ox: number, oz: number, dx: number, dz: number, maxDistance: number): number | null {
    let t0 = 0;
    let t1 = maxDistance;
    const axis = (o: number, d: number, min: number, max: number): boolean => {
      if (d === 0) return o >= min && o <= max;
      let a = (min - o) / d;
      let b = (max - o) / d;
      if (a > b) [a, b] = [b, a];
      t0 = Math.max(t0, a);
      t1 = Math.min(t1, b);
      return t0 <= t1;
    };
    if (!axis(ox, dx, this.minX, this.maxX) || !axis(oz, dz, this.minZ, this.maxZ)) return null;
    return t0;
  }

  /** 三角形 t 在 XZ 平面上覆盖的格子范围；pad 是向外扩的米数。 */
  private cellRange(t: number, pad: number): { col0: number; col1: number; row0: number; row1: number; cells: number } {
    const o = t * 9;
    const x0 = Math.min(this.tris[o], this.tris[o + 3], this.tris[o + 6]) - pad;
    const x1 = Math.max(this.tris[o], this.tris[o + 3], this.tris[o + 6]) + pad;
    const z0 = Math.min(this.tris[o + 2], this.tris[o + 5], this.tris[o + 8]) - pad;
    const z1 = Math.max(this.tris[o + 2], this.tris[o + 5], this.tris[o + 8]) + pad;
    const col0 = Math.max(0, Math.floor((x0 - this.minX) / CELL));
    const col1 = Math.min(this.cols - 1, Math.floor((x1 - this.minX) / CELL));
    const row0 = Math.max(0, Math.floor((z0 - this.minZ) / CELL));
    const row1 = Math.min(this.rows - 1, Math.floor((z1 - this.minZ) / CELL));
    return { col0, col1, row0, row1, cells: (col1 - col0 + 1) * (row1 - row0 + 1) };
  }
}
