import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import ErrorView from "../components/ErrorView";
import HelpOverlay from "../components/HelpOverlay";
import { FullscreenExitIcon, FullscreenIcon, GridIcon, HelpIcon, ResetIcon, VrIcon } from "../components/Icons";
import LoadingOverlay from "../components/LoadingOverlay";
import TouchJoystick from "../components/TouchJoystick";
import { useIsMobile, useIsTouch } from "../hooks/useMediaQuery";
import { usePortal } from "../hooks/usePortal";
import { useSettings } from "../hooks/useSettings";
import { useTheme } from "../hooks/useTheme";
import { COPY } from "../lib/copy";
import { GATES, type GateInfo } from "../lib/portalLayout";
import { LOBBY, roomById } from "../lib/rooms";

/**
 * 启动房间：FXG Splatting-portal 大厅。头像可走动（键盘 / 鼠标 / 触屏），
 * 走进任意一扇门就进入对应的房间（/room/:roomId），房间里可以返回大厅。
 */
export default function PortalPage() {
  const navigate = useNavigate();
  const [settings] = useSettings();
  useTheme(settings.theme);
  const isMobile = useIsMobile();
  const isTouch = useIsTouch();
  const [helpOpen, setHelpOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const enterGate = useCallback(
    (gate: GateInfo) => {
      // 门后是 arrival.space 房间；清单里没有这个房间时退回旧的第一人称查看器
      if (roomById(gate.roomId)) {
        navigate("/room/" + gate.roomId, { state: { from: LOBBY } });
        return;
      }
      navigate("/space/remote?url=" + encodeURIComponent(gate.sceneUrl) + "&title=" + encodeURIComponent(gate.title));
    },
    [navigate],
  );
  const { canvasRef, labelRef, state, actions, xr } = usePortal(settings.quality, isMobile, enterGate);
  const ready = state.status === "ready";

  useEffect(() => {
    document.body.classList.add("viewer-open");
    return () => document.body.classList.remove("viewer-open");
  }, []);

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

  // Esc 关闭帮助，F 切换全屏
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName)) {
        return;
      }
      if (event.code === "Escape") {
        setHelpOpen(false);
      } else if (event.code === "KeyF" && !event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey) {
        toggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleFullscreen]);

  return (
    <div className={"viewer portal" + (xr.supported ? " has-xr" : "")}>
      <canvas
        ref={canvasRef}
        className={"viewer-canvas" + (state.status === "loading" ? " is-loading" : "")}
        aria-label={COPY.portal.title}
      />

      <div className="hud hud-top-left">
        <div className="hud-title hud-glass">
          <h1>{COPY.portal.title}</h1>
          <p>{COPY.portal.subtitle}</p>
        </div>
      </div>

      <div className="hud hud-top-right">
        <button type="button" className="hud-btn" onClick={actions.reset} aria-label={COPY.portal.reset} title={COPY.portal.reset}>
          <ResetIcon />
        </button>
        <button
          type="button"
          className="hud-btn"
          aria-pressed={helpOpen}
          onClick={() => setHelpOpen((open) => !open)}
          aria-label={COPY.viewer.help}
          title={COPY.viewer.help}
        >
          <HelpIcon />
        </button>
        <Link to="/gallery" className="hud-btn" aria-label={COPY.nav.gallery} title={COPY.nav.gallery}>
          <GridIcon />
        </Link>
        {xr.supported ? (
          <button type="button" className="hud-btn" onClick={xr.enter} aria-label={COPY.xr.enter} title={COPY.xr.enter}>
            <VrIcon />
          </button>
        ) : null}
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

      <div className="portal-labels" aria-hidden="true">
        {GATES.map((gate, index) => (
          <div key={gate.id} className="portal-label" ref={labelRef(index)}>
            {gate.title}
          </div>
        ))}
      </div>

      {ready ? <p className="portal-hint hud-glass">{isTouch ? COPY.portal.hintTouch : COPY.portal.hintDesktop}</p> : null}

      {isTouch && ready ? <TouchJoystick onChange={actions.setJoystick} /> : null}

      {state.error ? (
        <ErrorView
          message={state.error.message}
          detail={state.error.detail}
          actions={[
            { label: COPY.viewer.error.retry, onClick: actions.reload },
            { label: COPY.nav.backToGallery, onClick: () => navigate("/gallery"), primary: true },
          ]}
        />
      ) : null}

      {state.status !== "error" ? (
        <LoadingOverlay
          status={state.status === "loading" ? "fetching" : state.status}
          progress={state.progress}
          title={COPY.portal.title}
          onCancel={() => navigate("/gallery")}
        />
      ) : null}

      {helpOpen ? <HelpOverlay variant="portal" onClose={() => setHelpOpen(false)} /> : null}
    </div>
  );
}
