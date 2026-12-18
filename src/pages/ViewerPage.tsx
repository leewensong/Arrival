import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import ConfirmDialog from "../components/ConfirmDialog";
import ErrorView from "../components/ErrorView";
import HelpOverlay from "../components/HelpOverlay";
import {
  ArrowLeftIcon,
  CheckIcon,
  FlipIcon,
  FullscreenExitIcon,
  FullscreenIcon,
  HelpIcon,
  ResetIcon,
  SettingsIcon,
} from "../components/Icons";
import LoadingOverlay from "../components/LoadingOverlay";
import SettingsPanel from "../components/SettingsPanel";
import TouchJoystick from "../components/TouchJoystick";
import { useFileDrop } from "../hooks/useFileDrop";
import { useIsMobile, useIsTouch } from "../hooks/useMediaQuery";
import { useOpenFile } from "../hooks/useOpenFile";
import { useSettings } from "../hooks/useSettings";
import { useTheme } from "../hooks/useTheme";
import { useViewer, type ViewerStatus } from "../hooks/useViewer";
import { COPY } from "../lib/copy";
import { toSceneError, type SceneError } from "../lib/errors";
import { formatBytes } from "../lib/format";
import { peekPendingFile } from "../lib/pendingFile";
import { fileNameFromUrl, resolveRouteSource, type SceneSource } from "../lib/sceneSource";
import { DEFAULT_SETTINGS } from "../lib/settings";

type Panel = "settings" | "help" | null;

interface SourceInfo {
  title: string;
  summary: string;
  license?: string;
  licenseUrl?: string;
}

function describeSource(source: SceneSource): SourceInfo {
  switch (source.kind) {
    case "builtin":
      return {
        title: source.entry.title,
        summary: source.entry.summary,
        license: source.entry.attribution.license,
        licenseUrl: source.entry.attribution.licenseUrl,
      };
    case "file":
      return { title: source.file.name, summary: COPY.viewer.localFile };
    case "url":
      return {
        title: source.title ?? fileNameFromUrl(source.url),
        summary: COPY.viewer.remoteFile + " · " + source.url,
      };
  }
}

/**
 * 查看器页：解析路由得到场景来源（内置 / 本地文件 / 远程 URL），
 * 解析失败时直接显示错误（例如 /space/local 但没有待打开的文件）。
 */
export default function ViewerPage() {
  const { sceneId } = useParams<{ sceneId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  // 从画廊进来的返回画廊，从启动房间（门后）进来的返回大厅
  const fromGallery = (location.state as { from?: string } | null)?.from === "gallery";
  const backPath = fromGallery ? "/gallery" : "/";
  const back = useCallback(() => navigate(backPath), [navigate, backPath]);
  const openFile = useOpenFile(fromGallery ? "gallery" : "portal");
  const dragging = useFileDrop(openFile.open);

  // location.key：在同一路径上再次打开文件时也要重新解析
  const resolved = useMemo(() => {
    try {
      const source: SceneSource = resolveRouteSource({
        sceneId,
        search: location.search,
        pendingFile: peekPendingFile(),
      });
      return { source, error: null as SceneError | null };
    } catch (caught) {
      return { source: null as SceneSource | null, error: toSceneError(caught) };
    }
  }, [sceneId, location.search, location.key]);

  useEffect(() => {
    document.body.classList.add("viewer-open");
    return () => document.body.classList.remove("viewer-open");
  }, []);

  return (
    <div className="viewer">
      {resolved.source ? (
        <ViewerShell
          source={resolved.source}
          back={back}
          backPath={backPath}
          backLabel={fromGallery ? COPY.nav.backToGallery : COPY.nav.backToPortal}
        />
      ) : (
        <ErrorView
          message={resolved.error?.message ?? ""}
          detail={resolved.error?.detail}
          actions={[{ label: COPY.viewer.error.back, onClick: back, primary: true }]}
        />
      )}
      <input {...openFile.inputProps} />
      <ConfirmDialog
        variant="panel"
        open={openFile.large !== null}
        title={COPY.confirm.largeTitle}
        body={openFile.large ? COPY.confirm.largeBody(formatBytes(openFile.large.size)) : ""}
        confirmLabel={COPY.confirm.continue}
        onConfirm={openFile.confirmLarge}
        onCancel={openFile.cancelLarge}
      />
      {dragging ? <div className="drop-overlay">{COPY.drop.overlay}</div> : null}
    </div>
  );
}

/** 画布与叠层。引擎只在挂载期间存在，场景来源变化时重新加载。 */
function ViewerShell({
  source,
  back,
  backPath,
  backLabel,
}: {
  source: SceneSource;
  back: () => void;
  backPath: string;
  backLabel: string;
}) {
  const [settings, updateSettings] = useSettings();
  useTheme(settings.theme);
  const isMobile = useIsMobile();
  const isTouch = useIsTouch();
  const { canvasRef, state, actions } = useViewer(source, settings, isMobile);

  const [panel, setPanel] = useState<Panel>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [readyHint, setReadyHint] = useState(false);
  const previousStatus = useRef<ViewerStatus>(state.status);

  const info = useMemo(() => describeSource(source), [source]);
  const scene = state.scene;
  const loading =
    state.status === "idle" ||
    state.status === "fetching" ||
    state.status === "decoding" ||
    state.status === "analyzing";

  // 取消加载后回到来源页（R4.4）
  useEffect(() => {
    if (state.status === "cancelled") back();
  }, [state.status, back]);

  // 就绪提示（R4.3）
  useEffect(() => {
    const justReady = state.status === "ready" && previousStatus.current !== "ready";
    previousStatus.current = state.status;
    if (!justReady) {
      // 开始下一次加载或出错时立刻收起上一次的提示，否则它会一直留在错误页上
      if (state.status !== "ready") setReadyHint(false);
      return;
    }
    setReadyHint(true);
    const timer = window.setTimeout(() => setReadyHint(false), 900);
    return () => window.clearTimeout(timer);
  }, [state.status]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
      return;
    }
    const root = document.documentElement;
    if (root.requestFullscreen) root.requestFullscreen().catch(() => {});
  }, []);

  // Esc 关闭面板，F 切换全屏
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName)) {
        return;
      }
      if (event.code === "Escape") {
        setPanel(null);
      } else if (event.code === "KeyF" && !event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey) {
        toggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleFullscreen]);

  return (
    <>
      <canvas ref={canvasRef} className={"viewer-canvas" + (loading ? " is-loading" : "")} aria-label={info.title} />

      <div className="hud hud-top-left">
        <Link to={backPath} className="hud-btn" aria-label={backLabel} title={backLabel}>
          <ArrowLeftIcon />
        </Link>
        <div className="hud-title hud-glass">
          <h1>{info.title}</h1>
          <p>{info.summary}</p>
          {info.licenseUrl ? (
            <p>
              <a href={info.licenseUrl} target="_blank" rel="noreferrer noopener">
                {info.license}
              </a>
            </p>
          ) : null}
        </div>
      </div>

      {scene ? (
        <div className="hud hud-top-right">
          <div className="segmented hud-glass mode-switch" role="group" aria-label={COPY.viewer.modeLabel}>
            <button
              type="button"
              aria-pressed={scene.mode === "walk"}
              disabled={!scene.floorReliable}
              title={scene.floorReliable ? undefined : COPY.viewer.walkDisabled}
              onClick={() => actions.setMode("walk")}
            >
              {COPY.viewer.walk}
            </button>
            <button type="button" aria-pressed={scene.mode === "fly"} onClick={() => actions.setMode("fly")}>
              {COPY.viewer.fly}
            </button>
          </div>
          <button type="button" className="hud-btn" onClick={actions.reset} aria-label={COPY.viewer.reset} title={COPY.viewer.reset}>
            <ResetIcon />
          </button>
          {source.kind !== "builtin" ? (
            <button
              type="button"
              className="hud-btn"
              aria-pressed={scene.flipY}
              onClick={() => actions.setFlipY(!scene.flipY)}
              aria-label={COPY.viewer.flip}
              title={COPY.viewer.flip}
            >
              <FlipIcon />
            </button>
          ) : null}
          <button
            type="button"
            className="hud-btn"
            aria-pressed={panel === "settings"}
            onClick={() => setPanel(panel === "settings" ? null : "settings")}
            aria-label={COPY.viewer.settings}
            title={COPY.viewer.settings}
          >
            <SettingsIcon />
          </button>
          <button
            type="button"
            className="hud-btn"
            aria-pressed={panel === "help"}
            onClick={() => setPanel(panel === "help" ? null : "help")}
            aria-label={COPY.viewer.help}
            title={COPY.viewer.help}
          >
            <HelpIcon />
          </button>
          <button
            type="button"
            className="hud-btn"
            onClick={toggleFullscreen}
            aria-label={fullscreen ? COPY.viewer.exitFullscreen : COPY.viewer.fullscreen}
            title={fullscreen ? COPY.viewer.exitFullscreen : COPY.viewer.fullscreen}
          >
            {fullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
          </button>
        </div>
      ) : null}

      {settings.showStats && scene ? (
        <div className="hud hud-bottom-left">
          <div className="stats hud-glass">
            <span>{scene.mode === "walk" ? COPY.viewer.walk : COPY.viewer.fly}</span>
            <span>
              <b>{state.fps > 0 ? state.fps.toFixed(0) : COPY.viewer.statsIdle}</b>
              {state.fps > 0 ? " FPS" : ""}
            </span>
            <span>
              <b>{scene.splatCount.toLocaleString("en-US")}</b> splats
            </span>
          </div>
        </div>
      ) : null}

      {scene && !scene.floorReliable ? (
        <div className="notice hud-glass" role="status">
          {COPY.viewer.noFloor}
        </div>
      ) : null}

      {isTouch && state.status === "ready" ? <TouchJoystick onChange={actions.setJoystick} /> : null}

      {readyHint ? (
        <div className="toast hud-glass" role="status">
          <CheckIcon />
          {COPY.viewer.ready}
        </div>
      ) : null}

      {state.error ? (
        <ErrorView
          message={state.error.message}
          detail={state.error.detail}
          actions={[
            { label: COPY.viewer.error.retry, onClick: actions.reload },
            { label: backLabel, onClick: back, primary: true },
          ]}
        />
      ) : null}

      {loading || state.status === "ready" ? (
        <LoadingOverlay status={state.status} progress={state.progress} title={info.title} onCancel={actions.cancel} />
      ) : null}

      {panel === "settings" ? (
        <SettingsPanel
          settings={settings}
          onChange={updateSettings}
          onReset={() => updateSettings({ ...DEFAULT_SETTINGS })}
          onClose={() => setPanel(null)}
        />
      ) : null}
      {panel === "help" ? <HelpOverlay onClose={() => setPanel(null)} /> : null}
    </>
  );
}
