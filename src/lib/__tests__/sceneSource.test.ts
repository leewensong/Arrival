import { describe, expect, it } from "vitest";
import { SceneError } from "../errors";
import { SCENES } from "../manifest";
import {
  LOCAL_SCENE_ID,
  REMOTE_SCENE_ID,
  fileNameFromUrl,
  parseRemoteUrl,
  resolveRouteSource,
  sourceFileName,
  sourceKey,
} from "../sceneSource";

describe("sceneSource", () => {
  it("parseRemoteUrl 只接受 http / https", () => {
    expect(parseRemoteUrl(" https://example.com/a.spz ")).toBe("https://example.com/a.spz");
    expect(parseRemoteUrl("http://example.com/a.ply")).toBe("http://example.com/a.ply");
    for (const bad of ["", "   ", "not a url", "file:///etc/passwd", "javascript:alert(1)", "ftp://example.com/a.splat"]) {
      expect(() => parseRemoteUrl(bad)).toThrow(SceneError);
    }
  });

  it("fileNameFromUrl", () => {
    expect(fileNameFromUrl("https://example.com/a/b/my%20scene.spz")).toBe("my scene.spz");
    expect(fileNameFromUrl("https://example.com/")).toBe("remote");
    expect(fileNameFromUrl("nonsense")).toBe("remote");
    // 站内路径（房间点云从 public/rooms/<id>/ 读）
    expect(fileNameFromUrl("/rooms/58554684_8730/a07070c9_001_800k.ply")).toBe("a07070c9_001_800k.ply");
  });

  it("内置场景", () => {
    const source = resolveRouteSource({ sceneId: "room", search: "", pendingFile: null });
    expect(source).toEqual({ kind: "builtin", entry: SCENES[0] });
    expect(sourceKey(source)).toBe("builtin:room");
    expect(sourceFileName(source)).toBe("room.splat");
  });

  it("未知 id 抛出 NOT_FOUND", () => {
    try {
      resolveRouteSource({ sceneId: "nope", search: "", pendingFile: null });
      expect.unreachable();
    } catch (error) {
      expect((error as SceneError).code).toBe("NOT_FOUND");
    }
  });

  it("本地文件：没有待打开文件时抛出 NOT_FOUND", () => {
    try {
      resolveRouteSource({ sceneId: LOCAL_SCENE_ID, search: "", pendingFile: null });
      expect.unreachable();
    } catch (error) {
      expect((error as SceneError).code).toBe("NOT_FOUND");
    }
    const file = new File([new Uint8Array(4)], "mine.splat");
    const source = resolveRouteSource({ sceneId: LOCAL_SCENE_ID, search: "", pendingFile: file });
    expect(source).toEqual({ kind: "file", file });
    expect(sourceKey(source)).toContain("file:mine.splat:4:");
  });

  it("远程 URL：从查询参数读取并校验", () => {
    const search = "?url=" + encodeURIComponent("https://example.com/a.spz");
    expect(resolveRouteSource({ sceneId: REMOTE_SCENE_ID, search, pendingFile: null })).toEqual({
      kind: "url",
      url: "https://example.com/a.spz",
    });
    // 门后空间会带上标题
    const titled = resolveRouteSource({
      sceneId: REMOTE_SCENE_ID,
      search: search + "&title=" + encodeURIComponent("金陵小城项目"),
      pendingFile: null,
    });
    expect(titled).toEqual({ kind: "url", url: "https://example.com/a.spz", title: "金陵小城项目" });
    expect(sourceKey(titled)).toBe("url:https://example.com/a.spz");
    expect(() => resolveRouteSource({ sceneId: REMOTE_SCENE_ID, search: "", pendingFile: null })).toThrow(SceneError);
    expect(() => resolveRouteSource({ sceneId: REMOTE_SCENE_ID, search: "?url=ftp://x/y", pendingFile: null })).toThrow(
      SceneError,
    );
  });
});
