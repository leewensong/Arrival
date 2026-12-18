import { useCallback, useEffect, useState } from "react";
import {
  loadSettings,
  saveSettings,
  type SettingsStorage,
  type ViewerSettings,
} from "../lib/settings";

function safeStorage(): SettingsStorage | null {
  try {
    return window.localStorage;
  } catch {
    // 隐私模式等场景下访问 localStorage 会抛错
    return null;
  }
}

/** 读取并持久化查看器设置（R6.4）。 */
export function useSettings(): [ViewerSettings, (patch: Partial<ViewerSettings>) => void] {
  const [settings, setSettings] = useState<ViewerSettings>(() => loadSettings(safeStorage()));

  useEffect(() => {
    saveSettings(safeStorage(), settings);
  }, [settings]);

  const update = useCallback((patch: Partial<ViewerSettings>) => {
    setSettings((previous) => ({ ...previous, ...patch }));
  }, []);

  return [settings, update];
}
