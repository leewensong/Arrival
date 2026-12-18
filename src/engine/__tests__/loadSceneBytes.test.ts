import { afterEach, describe, expect, it, vi } from "vitest";
import { SceneError } from "../../lib/errors";
import { SCENES } from "../../lib/manifest";
import { loadSceneBytes } from "../loadSceneBytes";

function streamResponse(chunks: Uint8Array[], headers: Record<string, string> = {}): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers });
}

const builtin = { kind: "builtin", entry: SCENES[0] } as const;
const signal = () => new AbortController().signal;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loadSceneBytes", () => {
  it("内置场景：拼接分块并汇报进度", async () => {
    const fetchMock = vi.fn(async () =>
      streamResponse([new Uint8Array([1, 2]), new Uint8Array([3])], { "content-length": "3" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const progress: Array<[number, number | undefined]> = [];
    const result = await loadSceneBytes(builtin, {
      signal: signal(),
      onProgress: (loaded, total) => progress.push([loaded, total]),
    });

    expect(fetchMock).toHaveBeenCalledWith(SCENES[0].url, expect.objectContaining({ signal: expect.anything() }));
    expect([...result.bytes]).toEqual([1, 2, 3]);
    expect(result.totalBytes).toBe(3);
    expect(result.fileName).toBe("room.splat");
    expect(progress).toEqual([[2, 3], [3, 3]]);
  });

  it("没有 content-length 时 total 为 undefined", async () => {
    vi.stubGlobal("fetch", async () => streamResponse([new Uint8Array([1])]));
    const progress: Array<[number, number | undefined]> = [];
    await loadSceneBytes(builtin, { signal: signal(), onProgress: (loaded, total) => progress.push([loaded, total]) });
    expect(progress).toEqual([[1, undefined]]);
  });

  it("响应没有 body 时退回 arrayBuffer", async () => {
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array([7, 8]), { status: 200 }));
    const result = await loadSceneBytes(builtin, { signal: signal() });
    expect([...result.bytes]).toEqual([7, 8]);
  });

  it("HTTP 错误 → HTTP_STATUS", async () => {
    vi.stubGlobal("fetch", async () => new Response("not found", { status: 404 }));
    await expect(loadSceneBytes(builtin, { signal: signal() })).rejects.toMatchObject({ code: "HTTP_STATUS" });
  });

  it("200 但返回 HTML（SPA 回退）→ 明确报错，不把网页当场景字节", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response("<!doctype html><html></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    );
    try {
      await loadSceneBytes(builtin, { signal: signal() });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(SceneError);
      expect((error as SceneError).code).toBe("HTTP_STATUS");
      expect((error as SceneError).message).toContain("网页");
    }
  });

  it("fetch 抛出 TypeError → CORS_OR_NETWORK", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    try {
      await loadSceneBytes(builtin, { signal: signal() });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(SceneError);
      expect((error as SceneError).code).toBe("CORS_OR_NETWORK");
    }
  });

  it("已取消 → CANCELLED", async () => {
    const controller = new AbortController();
    controller.abort();
    vi.stubGlobal("fetch", async () => streamResponse([new Uint8Array([1])]));
    await expect(loadSceneBytes(builtin, { signal: controller.signal })).rejects.toMatchObject({ code: "CANCELLED" });
  });

  it("远程 URL 来源", async () => {
    vi.stubGlobal("fetch", async () => streamResponse([new Uint8Array([1])]));
    const result = await loadSceneBytes({ kind: "url", url: "https://example.com/a/b.spz" }, { signal: signal() });
    expect(result.fileName).toBe("b.spz");
  });

  it("本地文件：直接读取，不发起网络请求", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const file = new File([new Uint8Array([1, 2, 3, 4])], "mine.splat");
    const result = await loadSceneBytes({ kind: "file", file }, { signal: signal() });
    expect([...result.bytes]).toEqual([1, 2, 3, 4]);
    expect(result.fileName).toBe("mine.splat");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("本地文件：取消后不返回结果", async () => {
    const controller = new AbortController();
    controller.abort();
    const file = new File([new Uint8Array([1])], "mine.splat");
    await expect(loadSceneBytes({ kind: "file", file }, { signal: controller.signal })).rejects.toMatchObject({
      code: "CANCELLED",
    });
  });
});
