import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import ErrorView from "../components/ErrorView";
import HelpOverlay from "../components/HelpOverlay";
import { ArrowLeftIcon, FullscreenExitIcon, FullscreenIcon, HelpIcon, ResetIcon, VrIcon } from "../components/Icons";
import LoadingOverlay from "../components/LoadingOverlay";
import TouchJoystick from "../components/TouchJoystick";
import { useIsMobile, useIsTouch } from "../hooks/useMediaQuery";
import { useRoom } from "../hooks/useRoom";
import { useSettings } from "../hooks/useSettings";
import { useTheme } from "../hooks/useTheme";
import { COPY } from "../lib/copy";
import { roomById, roomPath, type RoomInfo, type RoomPortal } from "../lib/rooms";

/**
 * arrival.space 房间：头像在 3DGS 场景里走动（碰撞体来自线上），
 * 走进传送门就前往相邻房间或回到大厅。
 */
export default function RoomPage() {
  const { roomId } = useParams();
  const navigate = useNavigate();
  const room = roomById(roomId);

  useEffect(() => {
    document.body.classList.add("viewer-open");
    return () => document.body.classList.remove("viewer-open");
  }, []);

  if (!room) {
    return (
      <ErrorView
        message={COPY.room.notFound}
        detail={COPY.room.notFoundDetail}
        actions={[{ label: COPY.nav.backToPortal, onClick: () => navigate("/"), primary: true }]}
      />
    );
  }
  return <RoomView room={room} />;
}

function RoomView({ room }: { room: RoomInfo }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [settings] = useSettings();
  useTheme(settings.theme);
  const isMobile = useIsMobile();
  const isTouch = useIsTouch();
  const [helpOpen, setHelpOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const enterPortal = useCallback(
    (portal: RoomPortal) => {
      if (portal.kind === "back") {
        // 返回上一空间：按浏览历史退回上一个房间或大厅；直接打开的房间没有上一站，回大厅
        const from = (location.state as { from?: string } | null)?.from;
        if (from) navigate(-1);
        else navigate("/");
        return;
      }
      navigate(roomPath(portal.target), { state: { from: room.id } });
    },
    [navigate, location.state, room.id],
  );
  const { canvasRef, labelRef, state, actions, xr } = useRoom(room, settings.quality, isMobile, enterPortal);
  const ready = state.status === "ready";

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
        aria-label={room.title}
      />

      <div className="hud hud-top-left">
        <div className="hud-title hud-glass">
          <h1>{room.title}</h1>
          <p>{COPY.room.subtitle}</p>
        </div>
      </div>

      <div className="hud hud-top-right">
        <Link to="/" className="hud-btn" aria-label={COPY.nav.backToPortal} title={COPY.nav.backToPortal}>
          <ArrowLeftIcon />
        </Link>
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
        {room.portals.map((portal, index) => (
          <div key={portal.id} className="portal-label" ref={labelRef(index)}>
            {portal.title}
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
            { label: COPY.nav.backToPortal, onClick: () => navigate("/"), primary: true },
          ]}
        />
      ) : null}

      {state.status !== "error" ? (
        <LoadingOverlay
          status={state.status === "loading" ? "fetching" : state.status}
          progress={state.progress}
          title={room.title}
          onCancel={() => navigate("/")}
        />
      ) : null}

      {helpOpen ? <HelpOverlay variant="portal" onClose={() => setHelpOpen(false)} /> : null}
    </div>
  );
}
