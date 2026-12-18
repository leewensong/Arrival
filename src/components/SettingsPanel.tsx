import { useEffect, useRef } from "react";
import { COPY } from "../lib/copy";
import {
  EYE_HEIGHT_SCALE_RANGE,
  MOVE_SPEED_SCALE_RANGE,
  type QualityLevel,
  type ThemeSetting,
  type ViewerSettings,
} from "../lib/settings";
import { CloseIcon } from "./Icons";

const QUALITY_ORDER: readonly QualityLevel[] = ["auto", "low", "medium", "high"];
const THEME_ORDER: readonly ThemeSetting[] = ["system", "light", "dark"];

interface Props {
  settings: ViewerSettings;
  onChange: (patch: Partial<ViewerSettings>) => void;
  onReset: () => void;
  onClose: () => void;
}

/** 设置面板：画质、视角高度、移动速度、帧率显示与外观（R6.1、R6.3、R6.5）。 */
export default function SettingsPanel({ settings, onChange, onReset, onClose }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  return (
    <div className="panel-backdrop" onClick={onClose}>
      <div
        className="panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
        ref={panelRef}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="panel-head">
          <h2 id="settings-title">{COPY.settings.title}</h2>
          <button type="button" className="hud-btn" onClick={onClose} aria-label={COPY.settings.close}>
            <CloseIcon />
          </button>
        </div>

        <div className="field">
          <span className="field-label" id="quality-label">
            {COPY.settings.quality}
          </span>
          <div className="choice" role="group" aria-labelledby="quality-label">
            {QUALITY_ORDER.map((level) => (
              <button
                key={level}
                type="button"
                aria-pressed={settings.quality === level}
                onClick={() => onChange({ quality: level })}
              >
                {COPY.settings.qualityOptions[level]}
              </button>
            ))}
          </div>
        </div>

        <label className="field">
          <span className="field-label">
            <span>{COPY.settings.eyeHeight}</span>
            <span className="value">{COPY.settings.times(settings.eyeHeightScale)}</span>
          </span>
          <input
            type="range"
            min={EYE_HEIGHT_SCALE_RANGE.min}
            max={EYE_HEIGHT_SCALE_RANGE.max}
            step={0.05}
            value={settings.eyeHeightScale}
            onChange={(event) => onChange({ eyeHeightScale: Number(event.target.value) })}
          />
        </label>

        <label className="field">
          <span className="field-label">
            <span>{COPY.settings.moveSpeed}</span>
            <span className="value">{COPY.settings.times(settings.moveSpeedScale)}</span>
          </span>
          <input
            type="range"
            min={MOVE_SPEED_SCALE_RANGE.min}
            max={MOVE_SPEED_SCALE_RANGE.max}
            step={0.05}
            value={settings.moveSpeedScale}
            onChange={(event) => onChange({ moveSpeedScale: Number(event.target.value) })}
          />
        </label>

        <label className="switch">
          <span>{COPY.settings.showStats}</span>
          <input
            type="checkbox"
            checked={settings.showStats}
            onChange={(event) => onChange({ showStats: event.target.checked })}
          />
        </label>

        <div className="field">
          <span className="field-label" id="theme-label">
            {COPY.settings.theme}
          </span>
          <div className="choice choice-3" role="group" aria-labelledby="theme-label">
            {THEME_ORDER.map((theme) => (
              <button
                key={theme}
                type="button"
                aria-pressed={settings.theme === theme}
                onClick={() => onChange({ theme })}
              >
                {COPY.settings.themeOptions[theme]}
              </button>
            ))}
          </div>
        </div>

        <div className="dialog-actions">
          <button type="button" className="hud-btn-text" onClick={onReset}>
            {COPY.settings.reset}
          </button>
        </div>
      </div>
    </div>
  );
}
