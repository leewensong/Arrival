import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  loadSettings,
  sanitizeSettings,
  saveSettings,
  type SettingsStorage,
} from "../settings";

function memoryStorage(initial: Record<string, string> = {}): SettingsStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe("settings", () => {
  it("非对象输入回退默认值", () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings("x")).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings(42)).toEqual(DEFAULT_SETTINGS);
  });

  it("保留合法字段", () => {
    const raw = { quality: "high", eyeHeightScale: 2, moveSpeedScale: 0.5, showStats: false, theme: "dark" };
    expect(sanitizeSettings(raw)).toEqual(raw);
  });

  it("非法枚举回退默认值，数值夹到范围", () => {
    const result = sanitizeSettings({ quality: "ultra", theme: 1, eyeHeightScale: 100, moveSpeedScale: -1, showStats: "yes" });
    expect(result.quality).toBe(DEFAULT_SETTINGS.quality);
    expect(result.theme).toBe(DEFAULT_SETTINGS.theme);
    expect(result.eyeHeightScale).toBe(4);
    expect(result.moveSpeedScale).toBe(0.25);
    expect(result.showStats).toBe(DEFAULT_SETTINGS.showStats);
  });

  it("NaN / Infinity 回退默认值", () => {
    expect(sanitizeSettings({ eyeHeightScale: NaN }).eyeHeightScale).toBe(1);
    expect(sanitizeSettings({ moveSpeedScale: Infinity }).moveSpeedScale).toBe(1);
  });

  it("读写 localStorage；损坏的 JSON 回退默认值", () => {
    const storage = memoryStorage();
    expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS);
    saveSettings(storage, { ...DEFAULT_SETTINGS, quality: "low" });
    expect(JSON.parse(storage.data[SETTINGS_STORAGE_KEY]).quality).toBe("low");
    expect(loadSettings(storage).quality).toBe("low");

    const broken = memoryStorage({ [SETTINGS_STORAGE_KEY]: "{not json" });
    expect(loadSettings(broken)).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings(null)).toEqual(DEFAULT_SETTINGS);
  });

  it("存储写入失败时不抛出", () => {
    const failing: SettingsStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(() => saveSettings(failing, DEFAULT_SETTINGS)).not.toThrow();
  });
});
