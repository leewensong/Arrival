import { useEffect } from "react";
import type { ThemeSetting } from "../lib/settings";

const THEME_COLORS = { light: "#f5f3ee", dark: "#0e1014" };

/** 把外观设置应用到 <html data-theme>，并同步浏览器 UI 的主题色。 */
export function useTheme(theme: ThemeSetting): void {
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);

    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = theme === "dark" || (theme === "system" && media.matches);
      document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? THEME_COLORS.dark : THEME_COLORS.light);
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);
}
