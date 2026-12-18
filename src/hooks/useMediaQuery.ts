import { useEffect, useState } from "react";

/** 订阅媒体查询，随窗口变化更新。 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia(query).matches,
  );

  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);

  return matches;
}

/** 主要输入是触屏（手机、平板）。 */
export function useIsTouch(): boolean {
  return useMediaQuery("(pointer: coarse)");
}

/** 移动端：小屏或触屏。用于画质上限与默认像素比（R7.3）。 */
export function useIsMobile(): boolean {
  return useMediaQuery("(max-width: 767px), (pointer: coarse)");
}
