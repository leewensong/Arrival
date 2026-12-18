/**
 * arrival.space 房间：点云 + 3DGS 碰撞网格 + 可走动的头像 + 传送门。
 *
 * 坐标与 arrival.space 一致：点云与碰撞网格套用清单里的同一个世界变换（transform），
 * 传送门与出生点直接用线上抓取到的世界坐标。
 * 行走靠碰撞网格：脚下取正下方最高的表面贴地，身体用几个球体与网格求交后水平推出。
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import type { SplatFileType } from "@sparkjsdev/spark";
import { detectFormat } from "../lib/format";
import { clamp } from "../lib/pose";
import { portalAt, type RoomInfo, type RoomPortal } from "../lib/rooms";
import type { AvatarSnapshot, AvatarWorld } from "./AvatarController";
import {
  createAvatarMarker,
  createAvatarRig,
  createAvatarShadow,
  updateAvatarRig,
  type AvatarMarker,
  type AvatarRig,
  type AvatarShadow,
} from "./avatarRig";
import { CollisionGrid, type GridHit } from "./collisionGrid";
import { RoomSounds } from "./RoomSounds";
import { loadSceneBytes } from "./loadSceneBytes";
import type { LabelPosition } from "./PortalRoom";
import type { SplatEngine } from "./SplatEngine";

const AVATAR_URL = "/portal/avatar/avatar_G1_id8177.glb";
/** arrival.space 上头像的缩放（Unitree G1，约 1.3 米高） */
const AVATAR_SCALE = 0.7;
/**
 * 身体碰撞：半径与球心离脚底的高度。最低的球底在脚底上方 0.55 米，
 * 比能跨上的台阶（STEP_UP）高，台阶的立面才不会把人往回推。
 */
const BODY_RADIUS = 0.25;
const BODY_HEIGHTS = [0.8, 1.1] as const;
/** 贴地：脚下一米内能跨上的高度（台阶）与能跨下的高度（矮坎）；超出就不迈出去 */
const STEP_UP = 0.5;
const STEP_DOWN = 1.0;
/** 腾空（跳跃）时往下找地面的最大距离：可以跃过沟坎落到更低的地方 */
const FALL_RANGE = 30;
/** 相机避让：沿视线每隔这么远放一个球，离碰撞体的最小距离 */
const CAMERA_STEP = 0.4;
const CAMERA_RADIUS = 0.2;
/** 点击地面：最远能点到的距离 */
const PICK_MAX_DISTANCE = 60;
/** 点击目标：命中点正下方这么高以内要有地面，否则算点在墙上或空中 */
const GOAL_ABOVE = 3;
const GOAL_BELOW = 8;
/** 标题标签的锚点高于这个位置（画布 CSS 像素）时不显示，避免钻到顶部 HUD 下面 */
const LABEL_MIN_Y = 96;

export interface RoomLoadOptions {
  signal?: AbortSignal;
  onProgress?: (loaded: number, total: number | undefined) => void;
}

type Progress = (loaded: number, total: number | undefined) => void;

async function fetchGlb(url: string, signal: AbortSignal | undefined, onProgress?: Progress): Promise<THREE.Group> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(url + "：HTTP " + response.status);
  const buffer = await response.arrayBuffer();
  onProgress?.(buffer.byteLength, buffer.byteLength);
  const gltf = await new GLTFLoader().parseAsync(buffer, "");
  return gltf.scene;
}

/** 传送门的外观尺寸（门局部坐标）：门洞宽、高，以及门洞中心相对触发盒中心的高度 */
function portalFrame(portal: RoomPortal): { width: number; height: number; centerY: number } {
  // 动态门：线上门洞 1 × 2 米，触发盒中心比门洞中心低 0.1246 米
  if (portal.kind === "gate") return { width: 1, height: 2, centerY: 0.1246 };
  return { width: portal.half[0] * 2 + 0.2, height: portal.half[1] * 2, centerY: 0 };
}

function makePortalTexture(accent: string): THREE.CanvasTexture {
  const width = 128;
  const height = 256;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const gradient = ctx.createLinearGradient(0, height, 0, 0);
    gradient.addColorStop(0, accent + "cc");
    gradient.addColorStop(0.55, accent + "55");
    gradient.addColorStop(1, accent + "22");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, width - 6, height - 6);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export class RoomScene {
  /** 交给 AvatarController 的世界：碰撞网格上的行走、贴地与相机避让 */
  readonly world: AvatarWorld;

  private readonly root = new THREE.Group();
  private readonly disposables = new Set<{ dispose(): void }>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly scratch = new THREE.Vector3();
  private readonly scratch2 = new THREE.Vector3();
  private readonly scratchQuat = new THREE.Quaternion();
  private readonly portalQuat = new THREE.Quaternion();
  private grid: CollisionGrid | null = null;
  private collisionRoot: THREE.Object3D | null = null;
  private avatar: AvatarRig | null = null;
  private shadow: AvatarShadow | null = null;
  private marker: AvatarMarker | null = null;
  private environment: THREE.WebGLRenderTarget | null = null;
  private sounds: RoomSounds | null = null;
  private readonly listenerPos = new THREE.Vector3();
  private avatarVisible = true;
  private markerVisible = false;
  private lastY = 0;
  private disposed = false;

  constructor(
    private readonly engine: SplatEngine,
    readonly room: RoomInfo,
  ) {
    this.world = {
      constrain: (from, to, y, airborne) => {
        const grid = this.grid;
        if (!grid) return [to[0], to[1]];
        // 目标位置的地面：太高（墙、跨不上的台阶）或太低（悬崖）都不迈出去；腾空时可以悬空
        const ground = grid.groundBelow(to[0], to[1], y + STEP_UP, y - (airborne ? FALL_RANGE : STEP_DOWN));
        if (ground === null) return [from[0], from[1]];
        // 身体与碰撞体求交，沿推出方向只取水平分量
        let x = to[0];
        let z = to[1];
        for (let i = 0; i < 3; i++) {
          if (!this.pushBody(grid, x, ground, z, this.scratch)) break;
          x += this.scratch.x;
          z += this.scratch.z;
        }
        return [x, z];
      },
      groundHeight: (x, z, y, airborne) =>
        this.grid?.groundBelow(x, z, y + STEP_UP, y - (airborne ? FALL_RANGE : STEP_DOWN)) ?? y,
      resolveGoal: (x, z, y) => {
        const grid = this.grid;
        if (!grid) return null;
        // 命中点正下方要有地面（不管多高多低：走不到的话会停在边缘）
        const ground = grid.groundBelow(x, z, y + GOAL_ABOVE, y - GOAL_BELOW);
        if (ground === null) return null;
        let gx = x;
        let gz = z;
        for (let i = 0; i < 3; i++) {
          if (!this.pushBody(grid, gx, ground, gz, this.scratch)) break;
          gx += this.scratch.x;
          gz += this.scratch.z;
        }
        return [gx, gz];
      },
      cameraClearance: (tx, ty, tz, dir, distance) => {
        const grid = this.grid;
        if (!grid) return distance;
        const steps = Math.max(1, Math.ceil(distance / CAMERA_STEP));
        for (let i = 1; i <= steps; i++) {
          const t = (distance * i) / steps;
          if (grid.pushOut(tx - dir[0] * t, ty - dir[1] * t, tz - dir[2] * t, CAMERA_RADIUS, this.scratch)) {
            return Math.max(0, t - CAMERA_STEP);
          }
        }
        return distance;
      },
    };
  }

  /** 下载点云、碰撞网格与头像并搭好场景；任何一步失败都会抛出。 */
  async load(options: RoomLoadOptions = {}): Promise<void> {
    const signal = options.signal;
    let splatLoaded = 0;
    let splatTotal = 0;
    let collisionLoaded = 0;
    let collisionTotal = 0;
    let avatarLoaded = 0;
    let avatarTotal = 0;
    const report = (): void => {
      const total = splatTotal + collisionTotal + avatarTotal;
      options.onProgress?.(splatLoaded + collisionLoaded + avatarLoaded, total || undefined);
    };

    const [scene, collision, avatar] = await Promise.all([
      loadSceneBytes(
        { kind: "url", url: this.room.splatUrl },
        {
          signal: signal ?? new AbortController().signal,
          onProgress: (loaded, total) => {
            splatLoaded = loaded;
            if (total) splatTotal = total;
            report();
          },
        },
      ),
      fetchGlb(this.room.collisionUrl, signal, (loaded, total) => {
        collisionLoaded = loaded;
        if (total) collisionTotal = total;
        report();
      }),
      fetchGlb(AVATAR_URL, signal, (loaded, total) => {
        avatarLoaded = loaded;
        if (total) avatarTotal = total;
        report();
      }),
    ]);
    if (this.disposed || signal?.aborted) throw new DOMException("已取消", "AbortError");

    const format = detectFormat(scene.fileName, scene.bytes);
    await this.engine.load(scene.bytes, format.sparkFileType as SplatFileType | undefined, { flipY: false });
    if (this.disposed || signal?.aborted) {
      this.engine.unload();
      throw new DOMException("已取消", "AbortError");
    }
    const { position, quaternion, scale } = this.room.transform;
    this.engine.setSceneTransform(position, quaternion, scale);
    // 声音：位置按房间的世界变换换算到世界坐标
    this.sounds = new RoomSounds(this.room.sounds, { transform: { position, quaternion, scale } });

    // 碰撞网格：与点云同一个世界变换；烘成空间索引，不参与渲染
    collision.position.fromArray(position);
    collision.quaternion.fromArray(quaternion);
    collision.scale.setScalar(scale);
    collision.updateMatrixWorld(true);
    this.collisionRoot = collision;
    this.bakeCollision(collision);

    this.build(avatar);
    this.engine.scene.add(this.root);
    this.engine.requestRender();
  }

  private track<T extends { dispose(): void }>(item: T): T {
    this.disposables.add(item);
    return item;
  }

  /** 把碰撞模型烘成世界坐标三角形（空间索引）。 */
  private bakeCollision(root: THREE.Object3D): void {
    const chunks: Float32Array[] = [];
    let total = 0;
    const vertex = new THREE.Vector3();
    root.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const position = mesh.geometry.getAttribute("position");
      const index = mesh.geometry.getIndex();
      const count = index ? index.count : position.count;
      const out = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        vertex.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
        out[i * 3] = vertex.x;
        out[i * 3 + 1] = vertex.y;
        out[i * 3 + 2] = vertex.z;
      }
      chunks.push(out);
      total += count * 3;
    });
    const positions = new Float32Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      positions.set(chunk, offset);
      offset += chunk.length;
    }
    this.grid = new CollisionGrid(positions, null);
    // 出生点正下方没有碰撞面（个别房间的碰撞网格有洞）：按出生点高度补一块平面，否则一步也走不了
    const [sx, sy, sz] = this.room.start.position;
    if (this.grid.groundBelow(sx, sz, sy + STEP_UP, sy - STEP_DOWN) === null) this.grid.setFallbackPlane(sy);
  }

  /** 身体（脚底在 x, y, z）被碰撞体挡住时，把最深的水平推出位移写进 out 并返回 true。 */
  private pushBody(grid: CollisionGrid, x: number, y: number, z: number, out: THREE.Vector3): boolean {
    let blocked = false;
    for (const height of BODY_HEIGHTS) {
      if (!grid.pushOut(x, y + height, z, BODY_RADIUS, this.scratch2)) continue;
      if (!blocked || this.scratch2.x * this.scratch2.x + this.scratch2.z * this.scratch2.z > out.x * out.x + out.z * out.z) {
        out.copy(this.scratch2);
      }
      blocked = true;
    }
    return blocked;
  }

  private build(avatar: THREE.Group): void {
    // 光照只作用于头像与门框（点云自带光照）
    const pmrem = new THREE.PMREMGenerator(this.engine.renderer);
    const environmentScene = new RoomEnvironment();
    this.environment = pmrem.fromScene(environmentScene, 0.04);
    environmentScene.dispose();
    pmrem.dispose();
    this.engine.scene.environment = this.environment.texture;
    this.engine.scene.environmentIntensity = 0.7;
    this.root.add(new THREE.HemisphereLight(0xffffff, 0x8b919c, 0.9));

    avatar.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      this.track(mesh.geometry);
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) this.track(material);
    });
    this.avatar = createAvatarRig(avatar, AVATAR_SCALE);
    this.root.add(this.avatar.root);

    this.shadow = this.track(createAvatarShadow(0.46 * AVATAR_SCALE));
    this.root.add(this.shadow.mesh);
    this.marker = this.track(createAvatarMarker());
    this.root.add(this.marker.mesh);

    const frameMaterial = this.track(new THREE.MeshStandardMaterial({ color: 0x2a2f37, roughness: 0.45, metalness: 0.7 }));
    for (const portal of this.room.portals) {
      const group = new THREE.Group();
      group.position.fromArray(portal.position);
      group.quaternion.fromArray(portal.quaternion);
      const { width, height, centerY } = portalFrame(portal);
      const depth = 0.12;
      const post = this.track(new THREE.BoxGeometry(0.08, height + 0.08, depth));
      const beam = this.track(new THREE.BoxGeometry(width + 0.16, 0.08, depth));
      for (const side of [-1, 1]) {
        const mesh = new THREE.Mesh(post, frameMaterial);
        mesh.position.set(side * (width / 2 + 0.04), centerY, 0);
        group.add(mesh);
      }
      const top = new THREE.Mesh(beam, frameMaterial);
      top.position.set(0, centerY + height / 2 + 0.04, 0);
      group.add(top);
      const sill = new THREE.Mesh(beam, frameMaterial);
      sill.position.set(0, centerY - height / 2 - 0.04, 0);
      group.add(sill);

      // 门洞里的光幕：半透明，在 splat 之后绘制，被挡住的 splat 会透出来
      const texture = this.track(makePortalTexture(portal.kind === "gate" ? "#ff8a66" : "#8fb8ff"));
      const glow = this.track(
        new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }),
      );
      const panel = new THREE.Mesh(this.track(new THREE.PlaneGeometry(width, height)), glow);
      panel.position.set(0, centerY, 0);
      panel.renderOrder = 1;
      group.add(panel);
      this.root.add(group);
    }
  }

  /** 同步头像位置与走路动画（dt 为秒）。返回动画是否还在进行。 */
  updateAvatar(snapshot: AvatarSnapshot, dt: number): boolean {
    const rig = this.avatar;
    if (!rig) return false;
    const animating = updateAvatarRig(rig, snapshot, dt, this.scratchQuat);
    this.lastY = snapshot.y;
    // 声音按听者（头像）的位置调音量
    this.sounds?.update(this.listenerPos.set(snapshot.x, snapshot.y, snapshot.z));
    const shadow = this.shadow;
    if (shadow) {
      // 影子留在地面上，跳得越高越小
      const lift = clamp((snapshot.y - snapshot.ground) / 1.5, 0, 0.5);
      shadow.mesh.position.set(snapshot.x, snapshot.ground + 0.02, snapshot.z);
      shadow.mesh.scale.setScalar(1 - lift);
      // 越高越淡：影子是判断高度的主要线索
      (shadow.mesh.material as THREE.MeshBasicMaterial).opacity = 1 - lift * 0.8;
      shadow.mesh.visible = this.avatarVisible;
    }
    return animating;
  }

  /** 点击标记：goal 为 null 时隐藏；time 是 performance.now()，用来做呼吸动画。 */
  updateMarker(goal: readonly [number, number] | null, time: number): void {
    const marker = this.marker;
    if (!marker) return;
    this.markerVisible = goal !== null;
    marker.mesh.visible = goal !== null && this.avatarVisible;
    if (!goal) return;
    const y = this.grid?.groundBelow(goal[0], goal[1], this.lastY + GOAL_ABOVE, this.lastY - GOAL_BELOW) ?? this.lastY;
    marker.mesh.position.set(goal[0], y + 0.03, goal[1]);
    marker.mesh.scale.setScalar(1 + 0.12 * Math.sin(time * 0.006));
  }

  /** WebXR 里用户就是头像：把自己的模型和影子藏起来。 */
  setAvatarVisible(visible: boolean): void {
    this.avatarVisible = visible;
    if (this.avatar) this.avatar.root.visible = visible;
    if (this.shadow) this.shadow.mesh.visible = visible;
    if (this.marker) this.marker.mesh.visible = visible && this.markerVisible;
  }

  /** 射线与地面求交（WebXR 瞬移瞄准）：只认朝上的面。 */
  raycastGround(origin: THREE.Vector3, direction: THREE.Vector3, maxDistance: number): GridHit | null {
    const hit = this.grid?.raycast(origin, direction, maxDistance) ?? null;
    return hit && hit.normal.y >= 0.5 ? hit : null;
  }

  /** 头像（脚底在 x, y, z）是否走进了某个传送门。 */
  portalAt(x: number, y: number, z: number): RoomPortal | null {
    return portalAt(this.room, x, y, z);
  }

  /** 屏幕坐标 → 碰撞网格上的点（点不到任何表面时返回 null；够不够得着由世界的 resolveGoal 判断）。 */
  pickGround(clientX: number, clientY: number): readonly [number, number] | null {
    const grid = this.grid;
    if (!grid) return null;
    const rect = this.engine.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.pointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      1 - ((clientY - rect.top) / rect.height) * 2,
    );
    const camera = this.engine.camera;
    camera.updateMatrixWorld();
    this.raycaster.setFromCamera(this.pointer, camera);
    const hit = grid.raycast(this.raycaster.ray.origin, this.raycaster.ray.direction, PICK_MAX_DISTANCE);
    return hit ? [hit.point.x, hit.point.z] : null;
  }

  /** 把每个传送门的标题锚点投影到画布的 CSS 像素坐标。 */
  projectLabels(out: LabelPosition[]): void {
    const canvas = this.engine.renderer.domElement;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const camera = this.engine.camera;
    camera.updateMatrixWorld();
    for (let i = 0; i < this.room.portals.length; i++) {
      const portal = this.room.portals[i];
      const frame = portalFrame(portal);
      this.portalQuat.fromArray(portal.quaternion);
      const point = this.scratch
        .set(0, frame.centerY + frame.height / 2 + 0.3, 0)
        .applyQuaternion(this.portalQuat)
        .add(this.scratch2.fromArray(portal.position))
        .project(camera);
      const target = out[i];
      if (!target) continue;
      target.x = (point.x * 0.5 + 0.5) * width;
      target.y = (-point.y * 0.5 + 0.5) * height;
      // 顶部的 HUD 会盖住太靠上的标签
      target.visible =
        point.z > -1 &&
        point.z < 1 &&
        Math.abs(point.x) < 1.05 &&
        Math.abs(point.y) < 1.05 &&
        target.y > LABEL_MIN_Y;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const scene = this.engine.scene;
    scene.remove(this.root);
    if (this.environment && scene.environment === this.environment.texture) scene.environment = null;
    this.environment?.dispose();
    for (const item of this.disposables) item.dispose();
    this.disposables.clear();
    this.collisionRoot?.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) material.dispose();
    });
    this.grid = null;
    this.collisionRoot = null;
    this.avatar = null;
    this.sounds?.dispose();
    this.sounds = null;
    this.shadow = null;
    this.marker = null;
    this.root.clear();
  }
}
