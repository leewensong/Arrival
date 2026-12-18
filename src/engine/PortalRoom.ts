/**
 * 启动房间（FXG Splatting-portal）的渲染：大厅 + 7 扇门 + 封面屏 + 2 个人物 + 可走动的头像。
 *
 * 几何来自 arrival.space 平台 GLB（public/portal/models），按线上实体的世界变换摆放：
 * GLB 顶点是"原始几何"，节点自身的 TRS 已经被线上实体的世界变换吸收，这里不再叠加。
 * 布局常量、可走范围与门触发区在 lib/portalLayout。
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { SplatFileType, SplatMesh } from "@sparkjsdev/spark";
import { clamp } from "../lib/pose";
import {
  GATES,
  GATE_DOME_LOCAL,
  GATE_LABEL_LOCAL,
  LOBBY_PARTS,
  LOBBY_SCALE,
  gateDomeQuaternion,
  gateQuaternion,
  gateWorld,
  groundHeight,
  type GateInfo,
  type Quat,
  type Vec3,
} from "../lib/portalLayout";
import type { AvatarSnapshot } from "./AvatarController";
import type { GridHit } from "./collisionGrid";
import { createAvatarMarker, createAvatarRig, createAvatarShadow, updateAvatarRig, type AvatarRig } from "./avatarRig";
import type { SplatEngine } from "./SplatEngine";

const MODEL_URLS = {
  ceiling: "/portal/models/ceiling.glb",
  glassFloor: "/portal/models/glass_floor.glb",
  stage: "/portal/models/stage.glb",
  backwall: "/portal/models/backwall.glb",
  gate: "/portal/models/gate_modules.glb",
  dome: "/portal/models/gate_screen_dome.glb",
  avatar: "/portal/avatar/avatar_G1_id8177.glb",
} as const;

interface PersonSpec {
  url: string;
  /** 线上实体的世界变换。SOG 数据本身 Y 朝下，这个变换已经把它扶正，不要再叠加翻转。 */
  position: Vec3;
  quaternion: Quat;
  scale: number;
}

const PEOPLE: readonly PersonSpec[] = [
  { url: "/portal/people/v1425.sog", position: [2.6274, 0.1086, -0.1206], quaternion: [0, 0, 1, 0], scale: 2.8284 },
  { url: "/portal/people/wilson.sog", position: [3.1161, 0.2543, 1.5017], quaternion: [0.9854, 0, 0.1704, 0], scale: 0.7071 },
];

/** 天花板的环形开口（原始半径 6.6–14.9）用一块半透明环盖住 */
const CEILING_RING = { inner: 4.62, outer: 10.43, y: 7.34 } as const;

/**
 * 门屏：封面按球心投影（gnomonic）贴到半球内壁。
 * height 是画面高度对应的正切范围（越大画面越大），center 是画面中心的竖直位置
 * （眼睛低于半球球心，画面要往上移才不会被门洞下沿挡住）。
 */
const DOME_IMAGE = { height: 1.0, aspect: 1200 / 630, center: 0.35 } as const;

/** 门侧说明屏在门模块原始坐标里的范围（面板绕竖轴斜 45°，朝向门洞） */
const INFO_PANEL = { x0: 2.131, z0: 14.327, x1: 3.474, z1: 12.984, y0: 0.675, y1: 4.375 } as const;
const INFO_CANVAS = { width: 512, height: 1000 } as const;
/** 标题标签的锚点高于这个位置（画布 CSS 像素）时不显示，避免钻到顶部 HUD 下面 */
const LABEL_MIN_Y = 96;
const CANVAS_FONT = '"PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif';
/** 不能出现在行首的标点 */
const NO_LINE_START = new Set(["，", "。", "、", "；", "：", "！", "？", "）", "」", "』", ",", ".", ";", ":", "!", "?", ")"]);

const DOME_VERTEX_SHADER = [
  "varying vec2 vUv;",
  "void main() {",
  "  vUv = uv;",
  "  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);",
  "}",
].join("\n");

const DOME_FRAGMENT_SHADER = [
  "uniform sampler2D map;",
  "uniform vec3 base;",
  "varying vec2 vUv;",
  "void main() {",
  "  vec4 poster = texture2D(map, vUv);",
  "  vec2 edge = smoothstep(vec2(0.0), vec2(0.015), vUv) * smoothstep(vec2(0.0), vec2(0.015), 1.0 - vUv);",
  "  gl_FragColor = vec4(mix(base, poster.rgb, edge.x * edge.y), 1.0);",
  "  #include <colorspace_fragment>",
  "}",
].join("\n");

interface Assets {
  ceiling: THREE.Group;
  glassFloor: THREE.Group;
  stage: THREE.Group;
  backwall: THREE.Group;
  gate: THREE.Group;
  dome: THREE.Group;
  avatar: THREE.Group;
  people: (SplatMesh | null)[];
  posters: THREE.Texture[];
}

export interface PortalLoadOptions {
  signal?: AbortSignal;
  onProgress?: (loaded: number, total: number | undefined) => void;
}

export interface LabelPosition {
  x: number;
  y: number;
  visible: boolean;
}

type Progress = (loaded: number, total: number | undefined) => void;

/** 下载并累加进度；响应头没有 content-length 时 total 为 undefined。 */
async function fetchBytes(url: string, signal: AbortSignal | undefined, onProgress?: Progress): Promise<ArrayBuffer> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(url + "：HTTP " + response.status);
  const total = Number(response.headers.get("content-length")) || undefined;
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = await response.arrayBuffer();
    onProgress?.(buffer.byteLength, buffer.byteLength);
    return buffer;
  }
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress?.(loaded, total);
  }
  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes.buffer as ArrayBuffer;
}

async function fetchGlb(url: string, signal: AbortSignal | undefined, onProgress?: Progress): Promise<THREE.Group> {
  const buffer = await fetchBytes(url, signal, onProgress);
  const gltf = await new GLTFLoader().parseAsync(buffer, "");
  return gltf.scene;
}

async function fetchTexture(url: string, signal: AbortSignal | undefined): Promise<THREE.Texture> {
  const image = await new THREE.ImageLoader().loadAsync(url);
  if (signal?.aborted) throw new DOMException("已取消", "AbortError");
  const texture = new THREE.Texture(image);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/** GLTFLoader 会把节点名里的空格换成下划线；userData.name 里是原始名字。 */
function nodeKey(object: THREE.Object3D): string {
  let current: THREE.Object3D | null = object;
  while (current) {
    const name: unknown = current.userData.name;
    if (typeof name === "string") return name.replace(/[\s_]+/g, "").toLowerCase();
    current = current.parent;
  }
  return object.name.replace(/[\s_]+/g, "").toLowerCase();
}

function collectMeshes(root: THREE.Object3D): Map<string, THREE.Mesh> {
  const found = new Map<string, THREE.Mesh>();
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const key = nodeKey(mesh);
    if (!found.has(key)) found.set(key, mesh);
  });
  return found;
}

/** 用顶点的两个坐标轴做平面投影 UV（原始坐标 × scale），地面网格据此获得连续的世界纹理。 */
function planarUV(
  geometry: THREE.BufferGeometry,
  uIndex: number,
  vIndex: number,
  uSign: number,
  vSign: number,
  scale: number,
): void {
  const position = geometry.getAttribute("position");
  const uv = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i++) {
    uv[i * 2] = position.getComponent(i, uIndex) * uSign * scale;
    uv[i * 2 + 1] = position.getComponent(i, vIndex) * vSign * scale;
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

/** 门屏半球的 UV：原始顶点 (x, y, z) 经门屏旋转后是门局部方向 (z, x, y)，其中 y 是进门方向。 */
function setDomeUV(geometry: THREE.BufferGeometry): void {
  const position = geometry.getAttribute("position");
  const uv = new Float32Array(position.count * 2);
  const width = DOME_IMAGE.height * DOME_IMAGE.aspect;
  for (let i = 0; i < position.count; i++) {
    const depth = Math.max(position.getY(i), 1e-4);
    // 从大厅看向门里时，门的 +X 在画面左边
    uv[i * 2] = 0.5 - position.getZ(i) / depth / width;
    uv[i * 2 + 1] = DOME_IMAGE.center + position.getX(i) / depth / DOME_IMAGE.height;
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

/** 门侧说明屏的 UV：沿面板宽度方向展开，文字从门洞一侧读向另一侧。 */
function setInfoPanelUV(geometry: THREE.BufferGeometry): void {
  const position = geometry.getAttribute("position");
  const uv = new Float32Array(position.count * 2);
  const ax = INFO_PANEL.x1 - INFO_PANEL.x0;
  const az = INFO_PANEL.z1 - INFO_PANEL.z0;
  const length2 = ax * ax + az * az;
  for (let i = 0; i < position.count; i++) {
    const t = ((position.getX(i) - INFO_PANEL.x0) * ax + (position.getZ(i) - INFO_PANEL.z0) * az) / length2;
    uv[i * 2] = 1 - t;
    uv[i * 2 + 1] = (position.getY(i) - INFO_PANEL.y0) / (INFO_PANEL.y1 - INFO_PANEL.y0);
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

/** 地面网格纹理：每米一格，头像移动时能看出位移。 */
function makeGridTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#22262d";
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = "#2d323a";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(size / 2, 0);
    ctx.lineTo(size / 2, size);
    ctx.moveTo(0, size / 2);
    ctx.lineTo(size, size / 2);
    ctx.stroke();
    ctx.strokeStyle = "#454b56";
    ctx.lineWidth = 4;
    ctx.strokeRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** 把文字按宽度折行；连续的英文 / 数字不拆开，标点不放行首。返回最后一行的下一行位置。 */
function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
): number {
  const tokens: string[] = [];
  let word = "";
  for (const char of text) {
    if (/[A-Za-z0-9./+-]/.test(char)) {
      word += char;
      continue;
    }
    if (word) tokens.push(word);
    word = "";
    tokens.push(char);
  }
  if (word) tokens.push(word);

  let line = "";
  let cursor = y;
  const flush = (): void => {
    ctx.fillText(line, x, cursor);
    line = "";
    cursor += lineHeight;
  };
  for (const token of tokens) {
    if (token === "\n") {
      flush();
      continue;
    }
    if (token === " " && line === "") continue;
    const candidate = line + token;
    if (line !== "" && ctx.measureText(candidate).width > maxWidth && !NO_LINE_START.has(token)) {
      flush();
      line = token === " " ? "" : token;
    } else {
      line = candidate;
    }
  }
  if (line !== "") flush();
  return cursor;
}

/** 门侧说明屏：标题 + 描述。 */
function makeInfoTexture(gate: GateInfo): THREE.CanvasTexture {
  const { width, height } = INFO_CANVAS;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const pad = 44;
    ctx.fillStyle = "#0d1015";
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
    ctx.lineWidth = 4;
    ctx.strokeRect(10, 10, width - 20, height - 20);
    ctx.textBaseline = "top";
    ctx.fillStyle = "#ff8a66";
    ctx.fillRect(pad, 66, 72, 8);
    ctx.fillStyle = "#f3f2ed";
    ctx.font = "600 64px " + CANVAS_FONT;
    let y = wrapText(ctx, gate.title, pad, 106, width - pad * 2, 78);
    y += 22;
    ctx.fillStyle = "rgba(243, 242, 237, 0.74)";
    ctx.font = "400 32px " + CANVAS_FONT;
    wrapText(ctx, gate.description, pad, y, width - pad * 2, 48);
    ctx.fillStyle = "#ff8a66";
    ctx.font = "600 30px " + CANVAS_FONT;
    ctx.fillText("走进门进入空间", pad, height - 88);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** 门屏材质：封面范围内显示封面，其余是深色底（不拉伸边缘像素）。 */
function makeDomeMaterial(poster: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      map: { value: poster },
      base: { value: new THREE.Color(0x0c0f14) },
    },
    vertexShader: DOME_VERTEX_SHADER,
    fragmentShader: DOME_FRAGMENT_SHADER,
    side: THREE.DoubleSide,
  });
}

/** 地面法线（坡道是斜的，脚下的影子和点击标记要贴着坡面）。台阶处按最大坡度夹紧。 */
function groundNormal(x: number, z: number, out: THREE.Vector3): THREE.Vector3 {
  const step = 0.12;
  const dx = clamp((groundHeight(x + step, z) - groundHeight(x - step, z)) / (2 * step), -0.6, 0.6);
  const dz = clamp((groundHeight(x, z + step) - groundHeight(x, z - step)) / (2 * step), -0.6, 0.6);
  return out.set(-dx, 1, -dz).normalize();
}

/**
 * 启动房间的场景内容。不自己开渲染循环：每帧由 usePortal 在引擎的 onTick 里调用
 * updateAvatar / updateMarker，标签位置用 projectLabels 投影到屏幕。
 */
export class PortalRoom {
  private readonly root = new THREE.Group();
  private readonly disposables = new Set<{ dispose(): void }>();
  private readonly splats: SplatMesh[] = [];
  private readonly pickables: THREE.Object3D[] = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly scratch = new THREE.Vector3();
  private readonly scratchQuat = new THREE.Quaternion();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private avatar: AvatarRig | null = null;
  private shadow: THREE.Mesh | null = null;
  private marker: THREE.Mesh | null = null;
  private environment: THREE.WebGLRenderTarget | null = null;
  private avatarVisible = true;
  private markerVisible = false;
  private disposed = false;

  constructor(private readonly engine: SplatEngine) {}

  /** 下载全部素材并搭好场景；任何模型加载失败都会抛出。 */
  async load(options: PortalLoadOptions = {}): Promise<void> {
    const signal = options.signal;
    let loadedBytes = 0;
    let knownTotal = 0;
    const report = (delta: number, total: number | undefined): void => {
      loadedBytes += delta;
      if (total) knownTotal += total;
      options.onProgress?.(loadedBytes, Math.max(knownTotal, loadedBytes));
    };
    const tracker = (): Progress => {
      let previous = 0;
      return (loaded, total) => {
        report(loaded - previous, total);
        previous = loaded;
      };
    };

    const [ceiling, glassFloor, stage, backwall, gate, dome, avatar, peopleBytes, posters] = await Promise.all([
      fetchGlb(MODEL_URLS.ceiling, signal, tracker()),
      fetchGlb(MODEL_URLS.glassFloor, signal, tracker()),
      fetchGlb(MODEL_URLS.stage, signal, tracker()),
      fetchGlb(MODEL_URLS.backwall, signal, tracker()),
      fetchGlb(MODEL_URLS.gate, signal, tracker()),
      fetchGlb(MODEL_URLS.dome, signal, tracker()),
      fetchGlb(MODEL_URLS.avatar, signal, tracker()),
      Promise.all(PEOPLE.map((person) => fetchBytes(person.url, signal, tracker()))),
      Promise.all(GATES.map((info) => fetchTexture(info.poster, signal))),
    ]);
    if (this.disposed || signal?.aborted) throw new DOMException("已取消", "AbortError");

    // 人物解码失败不影响大厅：记一条警告继续
    const people = await Promise.all(
      peopleBytes.map(async (bytes, index) => {
        const spec = PEOPLE[index];
        const mesh = new SplatMesh({ fileBytes: new Uint8Array(bytes), fileType: SplatFileType.PCSOGSZIP });
        mesh.position.fromArray(spec.position);
        mesh.quaternion.fromArray(spec.quaternion);
        mesh.scale.setScalar(spec.scale);
        try {
          await mesh.initialized;
          return mesh as SplatMesh | null;
        } catch (error) {
          console.warn("人物模型解码失败：" + spec.url, error);
          mesh.dispose();
          return null;
        }
      }),
    );
    if (this.disposed || signal?.aborted) throw new DOMException("已取消", "AbortError");

    this.build({ ceiling, glassFloor, stage, backwall, gate, dome, avatar, people, posters });
    this.engine.scene.add(this.root);
    this.engine.requestRender();
  }

  private track<T extends { dispose(): void }>(item: T): T {
    this.disposables.add(item);
    return item;
  }

  private take(root: THREE.Object3D, key: string): THREE.Mesh {
    const mesh = collectMeshes(root).get(key);
    if (!mesh) throw new Error("模型缺少部件 " + key);
    return mesh;
  }

  private addStatic(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    transform: { position?: Vec3; quaternion: Quat; scale: number },
    pickable: boolean,
  ): THREE.Mesh {
    this.track(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    if (transform.position) mesh.position.fromArray(transform.position);
    mesh.quaternion.fromArray(transform.quaternion);
    mesh.scale.setScalar(transform.scale);
    this.root.add(mesh);
    if (pickable) this.pickables.push(mesh);
    return mesh;
  }

  private build(assets: Assets): void {
    // 光照：环境贴图给金属头像和门框提供反射，半球光 + 顶部点光给墙面明暗
    const pmrem = new THREE.PMREMGenerator(this.engine.renderer);
    const environmentScene = new RoomEnvironment();
    this.environment = pmrem.fromScene(environmentScene, 0.04);
    environmentScene.dispose();
    pmrem.dispose();
    this.engine.scene.environment = this.environment.texture;
    this.engine.scene.environmentIntensity = 0.7;
    this.root.add(new THREE.HemisphereLight(0xffffff, 0x8b919c, 0.6));
    const keyLight = new THREE.PointLight(0xfff2e2, 110, 0, 2);
    keyLight.position.set(0, 6.2, 0);
    this.root.add(keyLight);

    const grid = this.track(makeGridTexture());
    const materials = {
      floor: this.track(new THREE.MeshStandardMaterial({ map: grid, roughness: 0.86, metalness: 0 })),
      stage: this.track(new THREE.MeshStandardMaterial({ map: grid, color: 0xc4c9d2, roughness: 0.72, metalness: 0.05 })),
      ramp: this.track(new THREE.MeshStandardMaterial({ map: grid, color: 0xaeb4be, roughness: 0.8, metalness: 0 })),
      wall: this.track(new THREE.MeshStandardMaterial({ color: 0xc9cdd3, roughness: 0.92, metalness: 0 })),
      frame: this.track(new THREE.MeshStandardMaterial({ color: 0x70767f, roughness: 0.42, metalness: 0.6 })),
      board: this.track(new THREE.MeshStandardMaterial({ color: 0x30353d, roughness: 0.55, metalness: 0.1 })),
    };

    // 大厅：天花板、玻璃地面、舞台、后墙
    this.addStatic(this.take(assets.ceiling, "ceiling").geometry, materials.wall, LOBBY_PARTS.ceiling, false);
    const glass = this.take(assets.glassFloor, "glass").geometry;
    // 玻璃地面是 Z 朝上的原始几何：世界 z = -y
    planarUV(glass, 0, 1, 1, -1, LOBBY_SCALE);
    this.addStatic(glass, materials.floor, LOBBY_PARTS.glassFloor, true);
    const stage = this.take(assets.stage, "stage").geometry;
    planarUV(stage, 0, 2, 1, 1, LOBBY_SCALE);
    this.addStatic(stage, materials.stage, LOBBY_PARTS.stage, true);
    this.addStatic(this.take(assets.backwall, "wallbackground").geometry, materials.wall, LOBBY_PARTS.backwall, true);
    this.addStatic(this.take(assets.backwall, "wallboarddisplay").geometry, materials.board, LOBBY_PARTS.backwall, true);
    const boardFloor = this.take(assets.backwall, "wallboardfloor").geometry;
    planarUV(boardFloor, 0, 2, 1, 1, LOBBY_SCALE);
    this.addStatic(boardFloor, materials.floor, LOBBY_PARTS.backwall, true);

    // 天花板开口的半透明环：先于 splat 绘制，splat 才会正确叠在它前面
    const ringGeometry = this.track(new THREE.RingGeometry(CEILING_RING.inner, CEILING_RING.outer, 96, 1));
    ringGeometry.rotateX(Math.PI / 2);
    const ringMaterial = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xa9bdd0,
        transparent: true,
        opacity: 0.2,
        roughness: 0.12,
        metalness: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    const ring = new THREE.Mesh(ringGeometry, ringMaterial);
    ring.position.y = CEILING_RING.y;
    ring.renderOrder = -1;
    this.root.add(ring);

    // 7 扇门：同一套几何，按门的角度旋转
    const gateParts = collectMeshes(assets.gate);
    const part = (key: string): THREE.BufferGeometry => {
      const mesh = gateParts.get(key);
      if (!mesh) throw new Error("门模型缺少部件 " + key);
      return mesh.geometry;
    };
    const gateWall = part("wallon");
    const gateFrame = part("wallonframe");
    const gateRamp = part("wallonramp");
    const gateFloor = part("flooron");
    const gateScreen = part("wallonscreen");
    planarUV(gateRamp, 0, 2, 1, 1, LOBBY_SCALE);
    planarUV(gateFloor, 0, 2, 1, 1, LOBBY_SCALE);
    setInfoPanelUV(gateScreen);

    const domeGeometry = this.take(assets.dome, "icosphere").geometry;
    setDomeUV(domeGeometry);
    this.track(domeGeometry);
    this.track(gateWall);
    this.track(gateFrame);
    this.track(gateRamp);
    this.track(gateFloor);
    this.track(gateScreen);

    GATES.forEach((info, index) => {
      const rotation = gateQuaternion(info);
      const place = { quaternion: rotation, scale: LOBBY_SCALE };
      this.addStatic(gateWall, materials.wall, place, true);
      this.addStatic(gateFrame, materials.frame, place, true);
      this.addStatic(gateRamp, materials.ramp, place, true);
      this.addStatic(gateFloor, materials.floor, place, true);
      const infoTexture = this.track(makeInfoTexture(info));
      const screenMaterial = this.track(
        new THREE.MeshBasicMaterial({ map: infoTexture, toneMapped: false, side: THREE.DoubleSide }),
      );
      this.addStatic(gateScreen, screenMaterial, place, true);

      const domeMaterial = this.track(makeDomeMaterial(this.track(assets.posters[index])));
      const dome = this.addStatic(
        domeGeometry,
        domeMaterial,
        {
          position: gateWorld(info, GATE_DOME_LOCAL.position[0], GATE_DOME_LOCAL.position[1], GATE_DOME_LOCAL.position[2]),
          quaternion: gateDomeQuaternion(info),
          scale: GATE_DOME_LOCAL.scale,
        },
        true,
      );
      dome.name = "gate-dome-" + info.id;
    });

    // 头像
    assets.avatar.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      this.track(mesh.geometry);
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) this.track(material);
    });
    this.avatar = createAvatarRig(assets.avatar);
    this.root.add(this.avatar.root);

    // 人物（splat）
    for (const mesh of assets.people) {
      if (!mesh) continue;
      this.root.add(mesh);
      this.splats.push(mesh);
    }

    // 脚下的圆影与点击标记：先于 splat 绘制
    const shadow = this.track(createAvatarShadow());
    this.shadow = shadow.mesh;
    this.root.add(shadow.mesh);

    const marker = this.track(createAvatarMarker());
    this.marker = marker.mesh;
    this.root.add(marker.mesh);
  }

  /** 同步头像位置与走路动画（dt 为秒）。返回动画是否还在进行（停下后的收势阶段也算）。 */
  updateAvatar(snapshot: AvatarSnapshot, dt: number): boolean {
    const rig = this.avatar;
    if (!rig) return false;
    const animating = updateAvatarRig(rig, snapshot, dt, this.scratchQuat);

    const shadow = this.shadow;
    if (shadow) {
      // 影子留在地面上，跳得越高越小
      groundNormal(snapshot.x, snapshot.z, this.scratch);
      const lift = clamp((snapshot.y - snapshot.ground) / 1.5, 0, 0.5);
      shadow.position.set(snapshot.x, snapshot.ground, snapshot.z).addScaledVector(this.scratch, 0.015);
      shadow.quaternion.setFromUnitVectors(this.up, this.scratch);
      shadow.scale.setScalar(1 - lift);
      // 越高越淡：影子是判断高度的主要线索
      (shadow.material as THREE.MeshBasicMaterial).opacity = 1 - lift * 0.8;
      shadow.visible = this.avatarVisible;
    }
    return animating;
  }

  /** WebXR 里用户就是头像：把自己的模型和影子藏起来。 */
  setAvatarVisible(visible: boolean): void {
    this.avatarVisible = visible;
    if (this.avatar) this.avatar.root.visible = visible;
    if (this.shadow) this.shadow.visible = visible;
    if (this.marker) this.marker.visible = visible && this.markerVisible;
  }

  /** 射线与大厅地面求交（WebXR 瞬移瞄准）：只认朝上的面。 */
  raycastGround(origin: THREE.Vector3, direction: THREE.Vector3, maxDistance: number): GridHit | null {
    this.raycaster.set(origin, direction);
    this.raycaster.far = maxDistance;
    const hit = this.raycaster.intersectObjects(this.pickables, false)[0];
    if (!hit || !hit.face) return null;
    const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
    if (normal.y < 0.3) return null;
    return { distance: hit.distance, point: hit.point.clone(), normal };
  }

  /** 点击标记：goal 为 null 时隐藏；time 是 performance.now()，用来做呼吸动画。 */
  updateMarker(goal: readonly [number, number] | null, time: number): void {
    const marker = this.marker;
    if (!marker) return;
    this.markerVisible = goal !== null;
    marker.visible = goal !== null && this.avatarVisible;
    if (!goal) return;
    groundNormal(goal[0], goal[1], this.scratch);
    marker.position.set(goal[0], groundHeight(goal[0], goal[1]), goal[1]).addScaledVector(this.scratch, 0.02);
    marker.quaternion.setFromUnitVectors(this.up, this.scratch);
    marker.scale.setScalar(1 + 0.12 * Math.sin(time * 0.006));
  }

  /** 屏幕坐标 → 地面上的点（点不到任何大厅表面时返回 null）。 */
  pickGround(clientX: number, clientY: number): readonly [number, number] | null {
    const rect = this.engine.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.pointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      1 - ((clientY - rect.top) / rect.height) * 2,
    );
    const camera = this.engine.camera;
    camera.updateMatrixWorld();
    this.raycaster.setFromCamera(this.pointer, camera);
    const hit = this.raycaster.intersectObjects(this.pickables, false)[0];
    return hit ? [hit.point.x, hit.point.z] : null;
  }

  /** 把 7 扇门的标题锚点投影到画布的 CSS 像素坐标。 */
  projectLabels(out: LabelPosition[]): void {
    const canvas = this.engine.renderer.domElement;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const camera = this.engine.camera;
    camera.updateMatrixWorld();
    for (let i = 0; i < GATES.length; i++) {
      const [x, y, z] = gateWorld(GATES[i], GATE_LABEL_LOCAL[0], GATE_LABEL_LOCAL[1], GATE_LABEL_LOCAL[2]);
      const point = this.scratch.set(x, y, z).project(camera);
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
    for (const mesh of this.splats) mesh.dispose();
    for (const item of this.disposables) item.dispose();
    this.disposables.clear();
    this.splats.length = 0;
    this.pickables.length = 0;
    this.avatar = null;
    this.shadow = null;
    this.marker = null;
    this.root.clear();
  }
}
