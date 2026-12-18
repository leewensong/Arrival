import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { AvatarController } from "../engine/AvatarController";
import type { LabelPosition, PortalRoom } from "../engine/PortalRoom";
import type { SplatEngine } from "../engine/SplatEngine";
import type { XrController } from "../engine/XrController";
import { AutoQualityController, autoPixelRatioCap, renderParamsFor } from "../engine/quality";
import { toSceneError } from "../lib/errors";
import { GATES, gateAt, type GateInfo } from "../lib/portalLayout";
import type { QualityLevel } from "../lib/settings";

export type PortalStatus = "loading" | "ready" | "error";

export interface PortalState {
  status: PortalStatus;
  progress: { loaded: number; total: number | undefined } | null;
  error: { message: string; detail: string | undefined } | null;
}

export interface PortalActions {
  /** 回到起点与初始视角 */
  reset: () => void;
  /** 触屏摇杆输入：x 右为正，y 前为正，范围 [-1, 1] */
  setJoystick: (x: number, y: number) => void;
  reload: () => void;
}

export interface Portal {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  /** 第 index 扇门的标题标签元素 */
  labelRef: (index: number) => (element: HTMLDivElement | null) => void;
  state: PortalState;
  actions: PortalActions;
  /** WebXR：设备支持沉浸式 VR 时才显示入口 */
  xr: { supported: boolean; enter: () => void };
}

const LOADING: PortalState = { status: "loading", progress: null, error: null };
/** 进度条最多每这么多毫秒更新一次 */
const PROGRESS_INTERVAL = 80;

/**
 * 启动房间的状态：按需加载引擎 / 控制器 / 房间（three + Spark 单独分包），
 * 每个动画帧驱动控制器与头像动画，头像走进门触发区时调用 onEnterGate（只触发一次）。
 * 引擎与房间只在画布挂载期间存在。
 */
export function usePortal(quality: QualityLevel, isMobile: boolean, onEnterGate: (gate: GateInfo) => void): Portal {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<SplatEngine | null>(null);
  const controllerRef = useRef<AvatarController | null>(null);
  const roomRef = useRef<PortalRoom | null>(null);
  const autoRef = useRef<AutoQualityController | null>(null);
  const labelElements = useRef<(HTMLDivElement | null)[]>([]);
  const labelRefs = useRef<((element: HTMLDivElement | null) => void)[]>([]);
  if (labelRefs.current.length !== GATES.length) {
    labelRefs.current = GATES.map((_, index) => (element) => {
      labelElements.current[index] = element;
    });
  }

  const xrRef = useRef<XrController | null>(null);
  const [state, setState] = useState<PortalState>(LOADING);
  const [engineReady, setEngineReady] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [xrSupported, setXrSupported] = useState(false);

  const onEnterGateRef = useRef(onEnterGate);
  onEnterGateRef.current = onEnterGate;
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
    const labels: LabelPosition[] = GATES.map(() => ({ x: 0, y: 0, visible: false }));

    const publishLabels = (room: PortalRoom): void => {
      room.projectLabels(labels);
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
      const [{ SplatEngine, isWebGL2Available }, { AvatarController }, { PortalRoom }, { XrController }] = await Promise.all([
        import("../engine/SplatEngine"),
        import("../engine/AvatarController"),
        import("../engine/PortalRoom"),
        import("../engine/XrController"),
      ]);
      if (disposed) return;

      if (!isWebGL2Available()) {
        setState({
          status: "error",
          progress: null,
          error: {
            message: "当前浏览器不支持 WebGL2，无法显示启动房间",
            detail: "请使用新版 Chrome / Edge / Firefox / Safari",
          },
        });
        return;
      }

      const engine = new SplatEngine(canvas, {
        onTick: (dt, frame) => {
          const controller = controllerRef.current;
          const room = roomRef.current;
          if (!controller || !room) return;
          xrRef.current?.beforeUpdate(dt, frame);
          controller.update(dt);
          xrRef.current?.afterUpdate();
          const animating = room.updateAvatar(controller.state, dt);
          const goal = controller.currentGoal;
          if (goal || markerVisible) {
            room.updateMarker(goal, performance.now());
            markerVisible = goal !== null;
          }
          // 走路动画的收势与点击标记的呼吸动画需要持续重绘
          if (animating || goal) engine.requestRender();

          if (!entered) {
            const gate = gateAt(controller.state.x, controller.state.z);
            if (gate) {
              entered = true;
              onEnterGateRef.current(gate);
            }
          }
          if (labelsDirty) {
            labelsDirty = false;
            publishLabels(room);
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

      const controller = new AvatarController(engine.camera, () => {
        labelsDirty = true;
        engine.requestRender();
      });
      const room = new PortalRoom(engine);
      controller.attach(canvas);
      controller.setPickGround((x, y) => room.pickGround(x, y));
      controllerRef.current = controller;
      roomRef.current = room;
      engineRef.current = engine;
      const xr = new XrController({ engine, avatar: controller, scene: room });
      xrRef.current = xr;
      void XrController.isSupported().then((supported) => {
        if (!disposed) setXrSupported(supported);
      });
      if (import.meta.env.DEV) {
        // 开发时在控制台里查看状态用
        (window as unknown as { __portal?: unknown }).__portal = { engine, controller, room, xr };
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
        await room.load({
          signal: abort.signal,
          onProgress: (loaded, total) => {
            const now = performance.now();
            if (disposed || now - lastProgressAt < PROGRESS_INTERVAL) return;
            lastProgressAt = now;
            setState({ status: "loading", progress: { loaded, total }, error: null });
          },
        });
        if (disposed) return;
        room.updateAvatar(controller.state, 0);
        labelsDirty = true;
        setState({ status: "ready", progress: null, error: null });
      } catch (error) {
        if (disposed || abort.signal.aborted) return;
        const sceneError = toSceneError(error);
        setState({
          status: "error",
          progress: null,
          error: {
            message: sceneError.code === "UNKNOWN" ? "启动房间加载失败" : sceneError.message,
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
      roomRef.current?.dispose();
      engineRef.current?.dispose();
      controllerRef.current = null;
      roomRef.current = null;
      engineRef.current = null;
      autoRef.current = null;
      setEngineReady(false);
    };
  }, [reloadToken]);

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
