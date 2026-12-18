import { SceneError } from "./errors";
import { getScene, type SceneManifestEntry } from "./manifest";

export const LOCAL_SCENE_ID = "local";
export const REMOTE_SCENE_ID = "remote";

/**
 * 场景来源（R8.1）。后续接入后端分享时只需再加一种 kind，
 * 查看器与引擎不需要改动。
 */
export type SceneSource =
  | { kind: "builtin"; entry: SceneManifestEntry }
  | { kind: "file"; file: File }
  | { kind: "url"; url: string; title?: string };

/** 校验并规范化远程地址：只接受 http / https（R5.2）。 */
export function parseRemoteUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new SceneError("INVALID_URL", "请输入场景文件的地址");
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new SceneError("INVALID_URL", "这不是一个有效的网址");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SceneError("INVALID_URL", "只支持 http / https 地址");
  }
  return url.toString();
}

export function fileNameFromUrl(url: string): string {
  try {
    // 站内路径（/rooms/…/scene.ply）也要能取出文件名：给一个基准地址
    const parsed = url.startsWith("/") ? new URL(url, "http://localhost") : new URL(url);
    const last = parsed.pathname.split("/").pop() ?? "";
    return decodeURIComponent(last) || "remote";
  } catch {
    return "remote";
  }
}

export interface RouteInput {
  sceneId: string | undefined;
  /** location.search，例如 "?url=https%3A%2F%2F..." */
  search: string;
  /** 待打开的本地文件（来自 pendingFile） */
  pendingFile: File | null;
}

/** 把路由解析成场景来源；无法解析时抛出 SceneError。 */
export function resolveRouteSource(input: RouteInput): SceneSource {
  const { sceneId, search, pendingFile } = input;

  if (sceneId === LOCAL_SCENE_ID) {
    if (!pendingFile) {
      throw new SceneError("NOT_FOUND", "没有待打开的本地文件", "请返回画廊选择文件，或直接把文件拖进页面");
    }
    return { kind: "file", file: pendingFile };
  }

  if (sceneId === REMOTE_SCENE_ID) {
    const params = new URLSearchParams(search);
    const url = params.get("url") ?? "";
    const title = params.get("title")?.trim();
    return { kind: "url", url: parseRemoteUrl(url), ...(title ? { title } : {}) };
  }

  const entry = sceneId ? getScene(sceneId) : undefined;
  if (!entry) {
    throw new SceneError("NOT_FOUND", "找不到这个空间", "它可能已被移除，请返回画廊");
  }
  return { kind: "builtin", entry };
}

/** 来源的稳定标识，用作 effect 依赖。 */
export function sourceKey(source: SceneSource): string {
  switch (source.kind) {
    case "builtin":
      return "builtin:" + source.entry.id;
    case "file":
      return "file:" + source.file.name + ":" + source.file.size + ":" + source.file.lastModified;
    case "url":
      return "url:" + source.url;
  }
}

export function sourceFileName(source: SceneSource): string {
  switch (source.kind) {
    case "builtin":
      return source.entry.url.split("/").pop() ?? source.entry.id;
    case "file":
      return source.file.name;
    case "url":
      return fileNameFromUrl(source.url);
  }
}
