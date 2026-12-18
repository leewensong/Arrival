import * as THREE from "three";
import { SparkRenderer, SplatMesh, type SplatFileType } from "@sparkjsdev/spark";
import type { Bounds } from "../lib/bounds";
import { SceneError } from "../lib/errors";
import type { RenderParams } from "./quality";

export interface FrameStats {
  /** 最近半秒实际渲染的帧率 */
  fps: number;
  /** 本帧 CPU 提交耗时（毫秒） */
  frameMs: number;
}

export interface EngineHooks {
  /** Spark 有新结果需要重绘时触发（可能一帧内多次）。 */
  onDirty?: () => void;
  /** 每个动画帧开始时调用，无论本帧是否重绘；WebXR 会话里带上当前帧。 */
  onTick?: (dt: number, frame?: XRFrame) => void;
  /** 实际重绘一帧后调用；WebXR 会话期间不调用（头显里看不到帧率，像素比也不适用）。 */
  onFrame?: (stats: FrameStats) => void;
}

export interface LoadedScene {
  mesh: SplatMesh;
  root: THREE.Group;
  splatCount: number;
  /** 世界坐标包围盒（按 splat 中心） */
  bounds: Bounds;
  /** 加载时施加的扶正旋转；存在时不能再切换翻转（会丢掉校准结果） */
  alignQuat?: readonly [number, number, number, number];
}

export function isWebGL2Available(): boolean {
  try {
    return document.createElement("canvas").getContext("webgl2") !== null;
  } catch {
    return false;
  }
}

function toBounds(box: THREE.Box3): Bounds {
  return { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] };
}

/**
 * three.js + Spark 的薄封装：持有渲染器、相机与当前场景，
 * 负责加载 / 释放、按需渲染、resize 与画质参数。
 */
export class SplatEngine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(60, 1, 0.01, 1000);
  /**
   * WebXR 的定位组：头显与手柄的位姿都相对它，所以把它放在头像脚下就能"走进"场景。
   * 平时保持单位变换，相机照常由控制器摆放。
   */
  readonly xrRig = new THREE.Group();
  readonly spark: SparkRenderer;

  private current: LoadedScene | null = null;
  /** 每次卸载 / 加载都递增：解码完成后若代号已过期，说明这次加载已被取代或取消。 */
  private generation = 0;
  private needsRender = true;
  private disposed = false;
  private width = 1;
  private height = 1;
  private lastTick = 0;
  private frameCount = 0;
  private windowStart = 0;
  private fps = 0;
  private renderedAt = 0;
  private lastParams: RenderParams = { pixelRatio: 1, maxStdDev: Math.sqrt(8) };
  /** 进入 WebXR 之前的渲染参数，退出时恢复 */
  private xrSaved: RenderParams | null = null;

  constructor(canvas: HTMLCanvasElement, private readonly hooks: EngineHooks = {}) {
    // Spark 文档建议关闭多重采样：splat 不受益，开销却很大。
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: "high-performance",
    });
    this.renderer.setClearColor(0x0b0d10, 1);

    this.spark = new SparkRenderer({
      renderer: this.renderer,
      onDirty: () => {
        this.needsRender = true;
        this.hooks.onDirty?.();
      },
    });
    this.scene.add(this.spark);

    const width = canvas.clientWidth || canvas.width || 1;
    const height = canvas.clientHeight || canvas.height || 1;
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    // WebXR：相机挂在定位组下；进入会话前先设好参考空间
    this.xrRig.add(this.camera);
    this.scene.add(this.xrRig);
    this.renderer.xr.enabled = true;
    this.renderer.xr.setReferenceSpaceType("local-floor");
    this.renderer.xr.addEventListener("sessionend", () => {
      // WebXRManager 在会话结束时停掉动画循环：重新挂上，否则退出 VR 后页面不再刷新
      this.renderer.setAnimationLoop(this.tick);
      // 它按进入会话时的画布尺寸恢复；这里把进入前的画质参数重新应用一遍（像素比 / 尺寸）
      this.setRenderParams(this.lastParams);
      this.needsRender = true;
    });

    this.renderer.setAnimationLoop(this.tick);
  }

  private readonly tick = (time: number, frame?: XRFrame): void => {
    if (this.disposed) return;
    const dt = this.lastTick > 0 ? Math.min((time - this.lastTick) / 1000, 0.1) : 0;
    this.lastTick = time;

    this.hooks.onTick?.(dt, frame);
    // WebXR 会话里每一帧都要提交给头显，不能按需渲染
    const presenting = this.renderer.xr.isPresenting;
    if ((!this.needsRender && !presenting) || this.disposed) return;

    this.needsRender = false;
    const started = performance.now();
    this.renderer.render(this.scene, this.camera);
    const frameMs = performance.now() - started;
    this.renderedAt = started;

    this.frameCount++;
    const elapsed = time - this.windowStart;
    if (elapsed >= 500) {
      this.fps = (this.frameCount * 1000) / elapsed;
      this.frameCount = 0;
      this.windowStart = time;
    }
    // WebXR 期间不回调：头显里看不到帧率，像素比也不适用
    // （否则自动画质会按双目的耗时误降档，并在会话中覆盖掉降过的 splat 细节）
    if (!presenting) this.hooks.onFrame?.({ fps: this.fps, frameMs });
  };

  /** 加载并替换当前场景；解码失败时抛出 SceneError(DECODE)。 */
  async load(
    bytes: Uint8Array,
    fileType: SplatFileType | undefined,
    options: { flipY: boolean; alignQuat?: readonly [number, number, number, number] },
  ): Promise<LoadedScene> {
    this.unload();
    const generation = this.generation;

    const root = new THREE.Group();
    if (options.flipY) {
      // COLMAP / RDF → OpenGL：绕 X 轴翻转 180°
      root.quaternion.set(1, 0, 0, 0);
    }
    if (options.alignQuat) {
      // 先翻转、再把场景扶正
      root.quaternion.premultiply(new THREE.Quaternion().fromArray([...options.alignQuat]));
    }
    const mesh = new SplatMesh(fileType ? { fileBytes: bytes, fileType } : { fileBytes: bytes });
    root.add(mesh);

    try {
      await mesh.initialized;
    } catch (error) {
      mesh.dispose();
      throw new SceneError(
        "DECODE",
        "这个文件无法解码为 3DGS 场景",
        error instanceof Error ? error.message : String(error),
      );
    }
    if (this.disposed || generation !== this.generation) {
      mesh.dispose();
      throw new SceneError("CANCELLED", "已取消加载");
    }

    this.scene.add(root);
    root.updateMatrixWorld(true);
    const box = mesh.getBoundingBox(true).applyMatrix4(root.matrixWorld);
    const loaded: LoadedScene = {
      mesh,
      root,
      splatCount: mesh.splats?.getNumSplats() ?? mesh.packedSplats?.numSplats ?? 0,
      bounds: toBounds(box),
      alignQuat: options.alignQuat,
    };
    this.current = loaded;
    this.fitCamera(loaded.bounds);
    this.requestRender();
    return loaded;
  }

  /** 切换当前场景的上下翻转（不重新解码）。 */
  setFlip(flipY: boolean): void {
    const current = this.current;
    // 内置场景的朝向已按清单校正（翻转 + 扶正），再翻转会把校准结果丢掉
    if (!current || current.alignQuat) return;
    current.root.quaternion.set(flipY ? 1 : 0, 0, 0, 0);
    current.root.updateMatrixWorld(true);
    this.requestRender();
  }

  /**
   * 设置当前场景的世界变换（arrival.space 房间：点云与碰撞网格共用同一个变换），
   * 并按新的包围盒重新设置相机裁剪面。
   */
  setSceneTransform(
    position: readonly [number, number, number],
    quaternion: readonly [number, number, number, number],
    scale: number,
  ): void {
    const current = this.current;
    if (!current || this.disposed) return;
    current.root.position.fromArray(position);
    current.root.quaternion.fromArray(quaternion);
    current.root.scale.setScalar(scale);
    current.root.updateMatrixWorld(true);
    current.bounds = toBounds(current.mesh.getBoundingBox(true).applyMatrix4(current.root.matrixWorld));
    this.fitCamera(current.bounds);
    this.requestRender();
  }

  unload(): void {
    // 让仍在解码中的 load() 在完成时发现自己已过期
    this.generation++;
    const current = this.current;
    if (!current) return;
    this.current = null;
    this.scene.remove(current.root);
    current.mesh.dispose();
  }

  get loaded(): LoadedScene | null {
    return this.current;
  }

  /** 最近一次真正重绘的时刻（performance.now()）。 */
  get lastRenderedAt(): number {
    return this.renderedAt;
  }

  private fitCamera(bounds: Bounds): void {
    const dx = bounds.max[0] - bounds.min[0];
    const dy = bounds.max[1] - bounds.min[1];
    const dz = bounds.max[2] - bounds.min[2];
    const diagonal = Math.hypot(dx, dy, dz);
    if (!(diagonal > 0) || !Number.isFinite(diagonal)) return;
    this.camera.near = Math.max(0.01, diagonal * 0.0005);
    this.camera.far = Math.max(100, diagonal * 10);
    this.camera.updateProjectionMatrix();
  }

  setRenderParams(params: RenderParams): void {
    if (this.disposed) return;
    this.lastParams = params;
    this.spark.maxStdDev = params.maxStdDev;
    // WebXR 会话期间 three 不允许改画布尺寸（会告警并忽略）；退出时由 sessionend 重新应用
    if (!this.renderer.xr.isPresenting) {
      this.renderer.setPixelRatio(params.pixelRatio);
      this.renderer.setSize(this.width, this.height, false);
    }
    this.requestRender();
  }

  resize(width: number, height: number): void {
    if (this.disposed || width <= 0 || height <= 0) return;
    this.width = width;
    this.height = height;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    // WebXR 会话期间 three 不允许改画布尺寸：只记下来，退出时按新尺寸恢复
    if (!this.renderer.xr.isPresenting) this.renderer.setSize(width, height, false);
    this.requestRender();
  }

  /**
   * WebXR 里每只眼睛各画一遍：把 splat 的细节降一档（截断半径 √5），
   * 退出后恢复成进入前的参数。
   */
  setXrQuality(enabled: boolean): void {
    if (this.disposed) return;
    if (enabled) {
      if (this.xrSaved) return;
      this.xrSaved = this.lastParams;
      this.setRenderParams({ pixelRatio: 1, maxStdDev: Math.sqrt(5) });
    } else if (this.xrSaved) {
      const saved = this.xrSaved;
      this.xrSaved = null;
      this.setRenderParams(saved);
    }
  }

  requestRender(): void {
    this.needsRender = true;
  }

  /** 立即同步渲染一帧（截图用；之后在同一任务内读取 canvas 即可）。 */
  renderNow(): void {
    if (this.disposed) return;
    this.renderer.render(this.scene, this.camera);
    this.needsRender = false;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    this.unload();
    this.spark.dispose();
    this.renderer.dispose();
  }
}
