import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { AvatarController } from "../engine/AvatarController";
import type { LabelPosition } from "../engine/PortalRoom";
import type { RoomScene } from "../engine/RoomScene";
import type { SplatEngine } from "../engine/SplatEngine";
import type { XrController } from "../engine/XrController";
import { AutoQualityController, autoPixelRatioCap, renderParamsFor } from "../engine/quality";
import { toSceneError } from "../lib/errors";
import type { RoomInfo, RoomPortal } from "../lib/rooms";
import type { QualityLevel } from "../lib/settings";

export type RoomStatus = "loading" | "ready" | "error";

export interface RoomState {
  status: RoomStatus;
  progress: { loaded: number; total: number | undefined } | null;
  error: { message: string; detail: string | undefined } | null;
}

export interface RoomActions {
  /** 回到出生点与初始视角 */
  reset: () => void;
  /** 触屏摇杆输入：x 右为正，y 前为正，范围 [-1, 1] */
  setJoystick: (x: number, y: number) => void;
  reload: () => void;
}

export interface Room {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  /** 第 index 个传送门的标题标签元素 */
  labelRef: (index: number) => (element: HTMLDivElement | null) => void;
  state: RoomState;
  actions: RoomActions;
  /** WebXR：设备支持沉浸式 VR 时才显示入口 */
  xr: { supported: boolean; enter: () => void };
}

const LOADING: RoomState = { status: "loading", progress: null, error: null };
/** 进度条最多每这么多毫秒更新一次 */
const PROGRESS_INTERVAL = 80;
/** 房间里的第三人称相机：比线上略远、略俯视，走路时更容易看清地面 */
const ROOM_CAMERA = {
  yaw: Math.PI,
  pitch: -0.16,
  distance: 2.6,
  minDistance: 1,
  maxDistance: 6,
  targetHeight: 1,
  minPitch: -1.2,
  maxPitch: 0.35,
} as const;

/**
 * arrival.space 房间的状态：按需加载引擎 / 控制器 / 房间，
 * 每个动画帧驱动控制器与头像动画，头像走进传送门触发区时调用 onEnterPortal（只触发一次）。
 * 引擎与房间只在画布挂载期间存在；切换房间时整个重建。
 */
export function useRoom(
  room: RoomInfo,
  quality: QualityLevel,
  isMobile: boolean,
  onEnterPortal: (portal: RoomPortal) => void,
): Room {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<SplatEngine | null>(null);
  const controllerRef = useRef<AvatarController | null>(null);
  const sceneRef = useRef<RoomScene | null>(null);
  const autoRef = useRef<AutoQualityController | null>(null);
  const labelElements = useRef<(HTMLDivElement | null)[]>([]);
  const labelRefs = useRef<((element: HTMLDivElement | null) => void)[]>([]);
  if (labelRefs.current.length !== room.portals.length) {
    labelRefs.current = room.portals.map((_, index) => (element) => {
      labelElements.current[index] = element;
    });
    labelElements.current.length = room.portals.length;
  }

  const xrRef = useRef<XrController | null>(null);
  const [state, setState] = useState<RoomState>(LOADING);
  const [engineReady, setEngineReady] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [xrSupported, setXrSupported] = useState(false);

  const onEnterPortalRef = useRef(onEnterPortal);
  onEnterPortalRef.current = onEnterPortal;
  const qualityRef = useRef(quality);
  qualityRef.current = quality;
  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;

  // 1) 引擎、控制器与房间的生命周期
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let disposed = false;
    let observer: ResizeObserver | null = null;
    let labelsDirty = true;
    let markerVisible = false;
    let entered = false;
    let lastProgressAt = 0;
    const abort = new AbortController();
    const labels: LabelPosition[] = room.portals.map(() => ({ x: 0, y: 0, visible: false }));

    const publishLabels = (scene: RoomScene): void => {
      scene.projectLabels(labels);
      for (let i = 0; i < labels.length; i++) {
        const element = labelElements.current[i];
        if (!element) continue;
        const label = labels[i];
        element.style.transform =
          "translate(" + label.x.toFixed(1) + "px," + label.y.toFixed(1) + "px) translate(-50%,-100%)";
        element.style.opacity = label.visible ? "1" : "0";
      }
    };

    void (async () => {
      const [{ SplatEngine, isWebGL2Available }, { AvatarController }, { RoomScene }, { XrController }] = await Promise.all([
        import("../engine/SplatEngine"),
        import("../engine/AvatarController"),
        import("../engine/RoomScene"),
        import("../engine/XrController"),
      ]);
      if (disposed) return;

      if (!isWebGL2Available()) {
        setState({
          status: "error",
          progress: null,
          error: {
            message: "当前浏览器不支持 WebGL2，无法显示这个房间",
            detail: "请使用新版 Chrome / Edge / Firefox / Safari",
          },
        });
        return;
      }

      const engine = new SplatEngine(canvas, {
        onTick: (dt, frame) => {
          const controller = controllerRef.current;
          const scene = sceneRef.current;
          if (!controller || !scene) return;
          xrRef.current?.beforeUpdate(dt, frame);
          controller.update(dt);
          xrRef.current?.afterUpdate();
          const animating = scene.updateAvatar(controller.state, dt);
          const goal = controller.currentGoal;
          if (goal || markerVisible) {
            scene.updateMarker(goal, performance.now());
            markerVisible = goal !== null;
          }
          // 走路动画的收势与点击标记的呼吸动画需要持续重绘
          if (animating || goal) engine.requestRender();

          if (!entered) {
            const portal = scene.portalAt(controller.state.x, controller.state.y, controller.state.z);
            if (portal) {
              entered = true;
              onEnterPortalRef.current(portal);
            }
          }
          if (labelsDirty) {
            labelsDirty = false;
            publishLabels(scene);
          }
        },
        onFrame: () => {
          const auto = autoRef.current;
          if (!auto) return;
          const next = auto.recordFrame();
          if (next !== undefined) {
            engine.setRenderParams({
              pixelRatio: next,
              maxStdDev: renderParamsFor("auto", window.devicePixelRatio, isMobileRef.current).maxStdDev,
            });
          }
        },
      });

      const scene = new RoomScene(engine, room);
      const controller = new AvatarController(engine.camera, () => {
        labelsDirty = true;
        engine.requestRender();
      }, {
        world: scene.world,
        start: { x: room.start.position[0], y: room.start.position[1], z: room.start.position[2], heading: room.start.heading },
        camera: ROOM_CAMERA,
      });
      controller.attach(canvas);
      controller.setPickGround((x, y) => scene.pickGround(x, y));
      controllerRef.current = controller;
      sceneRef.current = scene;
      engineRef.current = engine;
      const xr = new XrController({ engine, avatar: controller, scene });
      xrRef.current = xr;
      void XrController.isSupported().then((supported) => {
        if (!disposed) setXrSupported(supported);
      });
      if (import.meta.env.DEV) {
        // 开发时在控制台里查看状态用
        (window as unknown as { __room?: unknown }).__room = { engine, controller, scene, xr };
      }

      const applySize = () => {
        engine.resize(canvas.clientWidth, canvas.clientHeight);
        labelsDirty = true;
      };
      observer = new ResizeObserver(applySize);
      observer.observe(canvas);
      applySize();

      const params = renderParamsFor(qualityRef.current, window.devicePixelRatio, isMobileRef.current);
      engine.setRenderParams(params);
      autoRef.current =
        qualityRef.current === "auto"
          ? new AutoQualityController(autoPixelRatioCap(window.devicePixelRatio, isMobileRef.current), params.pixelRatio)
          : null;
      setEngineReady(true);

      try {
        await scene.load({
          signal: abort.signal,
          onProgress: (loaded, total) => {
            const now = performance.now();
            if (disposed || now - lastProgressAt < PROGRESS_INTERVAL) return;
            lastProgressAt = now;
            setState({ status: "loading", progress: { loaded, total }, error: null });
          },
        });
        if (disposed) return;
        scene.updateAvatar(controller.state, 0);
        labelsDirty = true;
        setState({ status: "ready", progress: null, error: null });
      } catch (error) {
        if (disposed || abort.signal.aborted) return;
        const sceneError = toSceneError(error);
        setState({
          status: "error",
          progress: null,
          error: {
            message: sceneError.code === "UNKNOWN" ? "房间加载失败" : sceneError.message,
            detail: error instanceof Error ? error.message : String(error),
          },
        });
      }
    })();

    return () => {
      disposed = true;
      abort.abort();
      observer?.disconnect();
      xrRef.current?.dispose();
      xrRef.current = null;
      controllerRef.current?.dispose();
      sceneRef.current?.dispose();
      engineRef.current?.dispose();
      controllerRef.current = null;
      sceneRef.current = null;
      engineRef.current = null;
      autoRef.current = null;
      setEngineReady(false);
    };
  }, [room, reloadToken]);

  // 2) 画质
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !engineReady) return;
    const params = renderParamsFor(quality, window.devicePixelRatio, isMobile);
    engine.setRenderParams(params);
    autoRef.current =
      quality === "auto"
        ? new AutoQualityController(autoPixelRatioCap(window.devicePixelRatio, isMobile), params.pixelRatio)
        : null;
  }, [quality, isMobile, engineReady]);

  // 3) 操作
  const reset = useCallback(() => controllerRef.current?.reset(), []);
  const setJoystick = useCallback((x: number, y: number) => controllerRef.current?.setJoystick(x, y), []);
  const reload = useCallback(() => setReloadToken((n) => n + 1), []);
  const labelRef = useCallback((index: number) => labelRefs.current[index], []);
  const enterXr = useCallback(() => {
    void xrRef.current?.enter();
  }, []);

  return { canvasRef, labelRef, state, actions: { reset, setJoystick, reload }, xr: { supported: xrSupported, enter: enterXr } };
}
