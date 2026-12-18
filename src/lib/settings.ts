import { clamp } from "./pose";

export type QualityLevel = "auto" | "low" | "medium" | "high";
export type ThemeSetting = "system" | "light" | "dark";

export interface ViewerSettings {
  quality: QualityLevel;
  /** 视角高度倍率（相对自动估算值） */
  eyeHeightScale: number;
  /** 移动速度倍率 */
  moveSpeedScale: number;
  showStats: boolean;
  theme: ThemeSetting;
}

export const DEFAULT_SETTINGS: ViewerSettings = {
  quality: "auto",
  eyeHeightScale: 1,
  moveSpeedScale: 1,
  showStats: true,
  theme: "system",
};

export const SETTINGS_STORAGE_KEY = "arrival.viewer-settings.v1";

/** R6.3：视角高度与移动速度的可调范围（倍率） */
export const EYE_HEIGHT_SCALE_RANGE = { min: 0.25, max: 4 };
export const MOVE_SPEED_SCALE_RANGE = { min: 0.25, max: 4 };

const QUALITY_LEVELS: readonly QualityLevel[] = ["auto", "low", "medium", "high"];
const THEMES: readonly ThemeSetting[] = ["system", "light", "dark"];

function numberInRange(value: unknown, fallback: number, range: { min: number; max: number }): number {
  return typeof value === "number" && Number.isFinite(value) ? clamp(value, range.min, range.max) : fallback;
}

/** 把任意输入收敛成合法设置：未知字段回退默认值，数值夹到合法范围。 */
export function sanitizeSettings(raw: unknown): ViewerSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_SETTINGS };
  const record = raw as Record<string, unknown>;
  return {
    quality: QUALITY_LEVELS.includes(record.quality as QualityLevel)
      ? (record.quality as QualityLevel)
      : DEFAULT_SETTINGS.quality,
    eyeHeightScale: numberInRange(record.eyeHeightScale, DEFAULT_SETTINGS.eyeHeightScale, EYE_HEIGHT_SCALE_RANGE),
    moveSpeedScale: numberInRange(record.moveSpeedScale, DEFAULT_SETTINGS.moveSpeedScale, MOVE_SPEED_SCALE_RANGE),
    showStats: typeof record.showStats === "boolean" ? record.showStats : DEFAULT_SETTINGS.showStats,
    theme: THEMES.includes(record.theme as ThemeSetting) ? (record.theme as ThemeSetting) : DEFAULT_SETTINGS.theme,
  };
}

export interface SettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function loadSettings(storage: SettingsStorage | null): ViewerSettings {
  if (!storage) return { ...DEFAULT_SETTINGS };
  try {
    const raw = storage.getItem(SETTINGS_STORAGE_KEY);
    return raw ? sanitizeSettings(JSON.parse(raw)) : { ...DEFAULT_SETTINGS };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(storage: SettingsStorage | null, settings: ViewerSettings): void {
  try {
    storage?.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // 存储已满或被禁用：设置只在本次会话内生效
  }
}
