import { useCallback, useEffect, useRef, useState } from "react";
import { expandBounds, type Bounds } from "../lib/bounds";
import { toSceneError, type SceneErrorCode } from "../lib/errors";
import { detectFormat, type SplatFormat } from "../lib/format";
import type { MoveMode } from "../lib/pose";
import type { SceneManifestEntry } from "../lib/manifest";
import { sourceKey, type SceneSource } from "../lib/sceneSource";
import type { ViewerSettings } from "../lib/settings";
import {
  AutoQualityController,
  autoPixelRatioCap,
  renderParamsFor,
} from "../engine/quality";
import type { LoadedScene, SplatEngine } from "../engine/SplatEngine";
import type { RoamController, RoamScene } from "../engine/RoamController";
import type { AnalysisOptions, SceneAnalysis } from "../engine/sceneAnalysis";
import type { SplatFileType } from "@sparkjsdev/spark";

export type ViewerStatus =
  | "idle"
  | "fetching"
  | "decoding"
  | "analyzing"
  | "ready"
  | "error"
  | "cancelled";

export interface ViewerError {
  code: SceneErrorCode;
  message: string;
  detail: string | undefined;
}

export interface SceneSummary {
  fileName: string;
  format: SplatFormat;
  bytes: number;
  splatCount: number;
  flipY: boolean;
  mode: MoveMode;
  floorReliable: boolean;
  /** 地面坡度（度）；大于 12° 时不贴地行走 */
  tiltDeg: number;
  /** 自动估算或清单指定的视角高度（场景单位） */
  eyeHeight: number;
}

export interface ViewerState {
  status: ViewerStatus;
  progress: { loaded: number; total: number | undefined } | null;
  error: ViewerError | null;
  scene: SceneSummary | null;
  fps: number;
}

export interface ViewerActions {
  reload: () => void;
  cancel: () => void;
  setMode: (mode: MoveMode) => void;
  reset: () => void;
  setFlipY: (flipY: boolean) => void;
  /** 触屏摇杆输入：x 右为正，y 前为正，范围 [-1, 1] */
  setJoystick: (x: number, y: number) => void;
}

const IDLE_STATE: ViewerState = {
  status: "idle",
  progress: null,
  error: null,
  scene: null,
  fps: 0,
};

const BOUNDS_MARGIN = 0.1;

/** 把"地面高度带"整体抬高一个视角高度：相机在地面之上，漫游范围的竖向边界要跟着抬。 */
function liftBounds(bounds: Bounds, dy: number): Bounds {
  return {
    min: [bounds.min[0], bounds.min[1] + dy, bounds.min[2]],
    max: [bounds.max[0], bounds.max[1] + dy, bounds.max[2]],
  };
}

function toRoamScene(analysis: SceneAnalysis, entry?: SceneManifestEntry): RoamScene {
  const autoWalk = analysis.walkBounds ? liftBounds(analysis.walkBounds, analysis.eyeHeight) : undefined;
  return {
    start: analysis.start,
    walkBounds: entry?.walkBounds ?? autoWalk ?? expandBounds(analysis.robustBounds, BOUNDS_MARGIN),
    flyBounds: expandBounds(analysis.bounds, BOUNDS_MARGIN),
    floor: analysis.floor,
    floorReliable: analysis.floorReliable,
    eyeHeight: analysis.eyeHeight,
    floorY: entry?.floorY,
  };
}

/** 让出主线程一帧，使"分析中"状态有机会渲染出来；后台标签页里 rAF 不触发，所以加超时兜底。 */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    requestAnimationFrame(done);
    window.setTimeout(done, 120);
  });
}

/**
 * 查看器状态机：解析来源 → 读字节 → 解码 → 分析 → 就绪。
 * 引擎与控制器只在画布挂载期间存在；场景来源变化或重新加载时中止上一次加载。
 */
export function useViewer(
  source: SceneSource | null,
  settings: ViewerSettings,
  isMobile: boolean,
): { canvasRef: React.RefObject<HTMLCanvasElement | null>; state: ViewerState; actions: ViewerActions } {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<SplatEngine | null>(null);
  const controllerRef = useRef<RoamController | null>(null);
  const loadedRef = useRef<LoadedScene | null>(null);
  const analysisOptionsRef = useRef<AnalysisOptions>({});
  const analyzeRef = useRef<((scene: LoadedScene, options: AnalysisOptions) => SceneAnalysis) | null>(null);
  const autoRef = useRef<AutoQualityController | null>(null);
  const loadTokenRef = useRef<{ cancelled: boolean; abort: AbortController } | null>(null);

  const [engineReady, setEngineReady] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [state, setState] = useState<ViewerState>(IDLE_STATE);

  const sourceRef = useRef(source);
  sourceRef.current = source;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;

  // 1) 引擎生命周期：three + Spark 单独分包，只在查看器挂载时加载（R8.4）
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let disposed = false;
    let controller: RoamController | null = null;
    let observer: ResizeObserver | null = null;
    let idleTimer = 0;

    void (async () => {
      const [{ SplatEngine, isWebGL2Available }, { RoamController }] = await Promise.all([
        import("../engine/SplatEngine"),
        import("../engine/RoamController"),
      ]);
      if (disposed) return;

      if (!isWebGL2Available()) {
        setState((previous) => ({
          ...previous,
          status: "error",
          error: {
            code: "NO_WEBGL2",
            message: "当前浏览器不支持 WebGL2，无法显示 3D 场景",
            detail: "请使用新版 Chrome / Edge / Firefox / Safari",
          },
        }));
        return;
      }

      let lastStatsAt = 0;
      const engine = new SplatEngine(canvas, {
        onTick: (dt) => controllerRef.current?.update(dt),
        onFrame: (stats) => {
          const auto = autoRef.current;
          if (auto) {
            const next = auto.recordFrame();
            if (next !== undefined) {
              engine.setRenderParams({
                pixelRatio: next,
                maxStdDev: renderParamsFor("auto", window.devicePixelRatio, isMobileRef.current).maxStdDev,
              });
            }
          }
          const now = performance.now();
          if (now - lastStatsAt >= 500) {
            lastStatsAt = now;
            setState((previous) => (previous.fps === stats.fps ? previous : { ...previous, fps: stats.fps }));
          }
        },
      });

      controller = new RoamController(engine.camera, () => engine.requestRender());
      controller.attach(canvas);
      controller.setScales({
        eyeHeightScale: settingsRef.current.eyeHeightScale,
        moveSpeedScale: settingsRef.current.moveSpeedScale,
      });
      if (import.meta.env.DEV) {
        // 开发时在控制台里调起始位姿用
        (window as unknown as { __arrival?: unknown }).__arrival = { engine, controller };
      }
      engineRef.current = engine;
      controllerRef.current = controller;

      const applySize = () => engine.resize(canvas.clientWidth, canvas.clientHeight);
      observer = new ResizeObserver(applySize);
      observer.observe(canvas);
      applySize();

      const params = renderParamsFor(settingsRef.current.quality, window.devicePixelRatio, isMobileRef.current);
      engine.setRenderParams(params);
      autoRef.current =
        settingsRef.current.quality === "auto"
          ? new AutoQualityController(autoPixelRatioCap(window.devicePixelRatio, isMobileRef.current), params.pixelRatio)
          : null;

      // 超过 1.2 秒没有重绘就把帧率显示归零（按需渲染，R2.12）
      idleTimer = window.setInterval(() => {
        const current = engineRef.current;
        if (!current || performance.now() - current.lastRenderedAt < 1200) return;
        setState((previous) => (previous.fps === 0 ? previous : { ...previous, fps: 0 }));
      }, 1000);

      setEngineReady(true);
    })();

    return () => {
      disposed = true;
      window.clearInterval(idleTimer);
      observer?.disconnect();
      controller?.detach();
      engineRef.current?.dispose();
      engineRef.current = null;
      controllerRef.current = null;
      loadedRef.current = null;
      autoRef.current = null;
      setEngineReady(false);
    };
  }, []);

  // 2) 加载场景
  const key = source ? sourceKey(source) : null;

  useEffect(() => {
    const engine = engineRef.current;
    const controller = controllerRef.current;
    if (!engine || !controller || !source) return;

    const token = { cancelled: false, abort: new AbortController() };
    loadTokenRef.current = token;
    loadedRef.current = null;

    const run = async () => {
      const isCancelled = () => token.cancelled || token.abort.signal.aborted;
      try {
        setState({ ...IDLE_STATE, status: "fetching" });
        const { loadSceneBytes } = await import("../engine/loadSceneBytes");
        const loaded = await loadSceneBytes(source, {
          signal: token.abort.signal,
          onProgress: (loadedBytes, total) => {
            if (!isCancelled()) {
              setState((previous) => ({ ...previous, progress: { loaded: loadedBytes, total } }));
            }
          },
        });
        if (isCancelled()) return;

        const format = detectFormat(loaded.fileName, loaded.bytes);
        const entry = source.kind === "builtin" ? source.entry : undefined;
        const flipY = entry ? entry.flipY : format.defaultFlipY;

        setState((previous) => ({ ...previous, status: "decoding", progress: null }));
        const scene = await engine.load(loaded.bytes, format.sparkFileType as SplatFileType | undefined, {
          flipY,
          alignQuat: entry?.alignQuat,
        });
        if (isCancelled()) {
          engine.unload();
          return;
        }

        setState((previous) => ({ ...previous, status: "analyzing" }));
        await nextFrame();
        if (isCancelled()) {
          engine.unload();
          return;
        }

        const { analyzeScene } = await import("../engine/sceneAnalysis");
        analyzeRef.current = (target, options) => analyzeScene(target.mesh, target.root, options);
        const options: AnalysisOptions = entry ? { eyeHeight: entry.eyeHeight, start: entry.start } : {};
        const analysis = analyzeScene(scene.mesh, scene.root, options);
        if (isCancelled()) {
          engine.unload();
          return;
        }

        loadedRef.current = scene;
        analysisOptionsRef.current = options;
        controller.setScene(toRoamScene(analysis, entry), analysis.floorReliable ? "walk" : "fly");
        engine.requestRender();

        setState({
          status: "ready",
          progress: null,
          error: null,
          fps: 0,
          scene: {
            fileName: loaded.fileName,
            format: format.format,
            bytes: loaded.totalBytes,
            splatCount: scene.splatCount,
            flipY,
            mode: controller.currentMode,
            floorReliable: analysis.floorReliable,
            tiltDeg: analysis.tiltDeg,
            eyeHeight: analysis.eyeHeight,
          },
        });
      } catch (error) {
        if (isCancelled()) return;
        const sceneError = toSceneError(error);
        setState((previous) => ({
          ...previous,
          status: sceneError.code === "CANCELLED" ? "cancelled" : "error",
          progress: null,
          error: { code: sceneError.code, message: sceneError.message, detail: sceneError.detail },
        }));
      }
    };

    void run();

    return () => {
      token.cancelled = true;
      token.abort.abort();
    };
  }, [key, reloadToken, engineReady]);

  // 3) 设置
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !engineReady) return;
    const params = renderParamsFor(settings.quality, window.devicePixelRatio, isMobile);
    engine.setRenderParams(params);
    autoRef.current =
      settings.quality === "auto"
        ? new AutoQualityController(autoPixelRatioCap(window.devicePixelRatio, isMobile), params.pixelRatio)
        : null;
  }, [settings.quality, isMobile, engineReady]);

  useEffect(() => {
    controllerRef.current?.setScales({
      eyeHeightScale: settings.eyeHeightScale,
      moveSpeedScale: settings.moveSpeedScale,
    });
  }, [settings.eyeHeightScale, settings.moveSpeedScale, engineReady]);

  // 4) 操作
  const reload = useCallback(() => setReloadToken((n) => n + 1), []);

  const cancel = useCallback(() => {
    const token = loadTokenRef.current;
    // 引擎还没就绪时还没有加载令牌：只改状态即可，引擎初始化会在卸载后自行退出
    if (token) {
      token.cancelled = true;
      token.abort.abort();
    }
    // 加载流程的每个阶段在取消后都会提前返回，不会再更新状态；
    // 这里直接把状态置为"已取消"，查看器据此回到画廊（R4.4）。
    // 就绪或出错时取消按钮已经淡出，不改动状态。
    setState((previous) =>
      previous.status === "ready" || previous.status === "error" || previous.status === "cancelled"
        ? previous
        : { ...IDLE_STATE, status: "cancelled" },
    );
  }, []);

  const setMode = useCallback((mode: MoveMode) => {
    const controller = controllerRef.current;
    if (!controller) return;
    controller.setMode(mode);
    setState((previous) =>
      previous.scene ? { ...previous, scene: { ...previous.scene, mode: controller.currentMode } } : previous,
    );
  }, []);

  const reset = useCallback(() => {
    controllerRef.current?.reset();
  }, []);

  const setFlipY = useCallback((flipY: boolean) => {
    const engine = engineRef.current;
    const controller = controllerRef.current;
    const scene = loadedRef.current;
    const analyze = analyzeRef.current;
    if (!engine || !controller || !scene || !analyze) return;
    // 内置场景的朝向已按清单校正，不提供翻转
    if (sourceRef.current?.kind === "builtin") return;

    engine.setFlip(flipY);
    // 翻转后清单里的起始位姿不再适用，重新自动选择
    const analysis = analyze(scene, { eyeHeight: analysisOptionsRef.current.eyeHeight });
    controller.setScene(toRoamScene(analysis), analysis.floorReliable ? "walk" : "fly");
    engine.requestRender();
    setState((previous) =>
      previous.scene
        ? {
            ...previous,
            scene: {
              ...previous.scene,
              flipY,
              mode: controller.currentMode,
              floorReliable: analysis.floorReliable,
              tiltDeg: analysis.tiltDeg,
              eyeHeight: analysis.eyeHeight,
            },
          }
        : previous,
    );
  }, []);

  const setJoystick = useCallback((x: number, y: number) => {
    controllerRef.current?.setJoystick(x, y);
  }, []);

  return { canvasRef, state, actions: { reload, cancel, setMode, reset, setFlipY, setJoystick } };
}
