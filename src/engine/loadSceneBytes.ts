import { SceneError } from "../lib/errors";
import { sourceFileName, type SceneSource } from "../lib/sceneSource";

export interface LoadBytesOptions {
  signal: AbortSignal;
  /** 已读取的字节数；total 在无法获知长度时为 undefined。 */
  onProgress?: (loaded: number, total: number | undefined) => void;
}

export interface SceneBytes {
  bytes: Uint8Array;
  fileName: string;
  totalBytes: number;
}

/**
 * 把场景来源读成字节。
 * 远程与内置走 fetch（带进度与取消），本地文件直接读 ArrayBuffer，全程不上传（R3.5）。
 */
export async function loadSceneBytes(source: SceneSource, options: LoadBytesOptions): Promise<SceneBytes> {
  if (source.kind === "file") {
    throwIfAborted(options.signal);
    const buffer = await source.file.arrayBuffer();
    throwIfAborted(options.signal);
    options.onProgress?.(buffer.byteLength, buffer.byteLength);
    return { bytes: new Uint8Array(buffer), fileName: source.file.name, totalBytes: buffer.byteLength };
  }

  const url = source.kind === "builtin" ? source.entry.url : source.url;
  const bytes = await fetchBytes(url, options);
  return { bytes, fileName: sourceFileName(source), totalBytes: bytes.byteLength };
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new SceneError("CANCELLED", "已取消加载");
  }
}

async function fetchBytes(url: string, options: LoadBytesOptions): Promise<Uint8Array> {
  let response: Response;
  try {
    response = await fetch(url, { signal: options.signal });
  } catch {
    throwIfAborted(options.signal);
    // fetch 的 TypeError 无法区分跨域与网络问题（R5.3）
    throw new SceneError(
      "CORS_OR_NETWORK",
      "无法读取这个地址",
      "可能是对方的跨域（CORS）限制或网络问题；可以下载到本地后拖入页面",
    );
  }

  // 不依赖 fetch 一定以异常拒绝：拿到响应后再确认一次是否已取消
  throwIfAborted(options.signal);

  if (!response.ok) {
    throw new SceneError("HTTP_STATUS", "场景文件下载失败（HTTP " + response.status + "）", url);
  }

  // 配置了 SPA 回退的服务器（开发服务器、部分静态托管）会把不存在的路径返回成首页 HTML，状态码仍是 200。
  // 不加这道判断的话，HTML 会被当成场景字节，报出让人摸不着头脑的格式错误。
  const contentType = response.headers.get("content-type") ?? "";
  if (/^\s*text\/html\s*(;|$)/i.test(contentType)) {
    throw new SceneError(
      "HTTP_STATUS",
      "这个地址返回的是网页，不是场景文件",
      "地址可能不正确（服务器把请求转到了首页）；请确认链接直接指向 .ply / .splat / .spz 文件",
    );
  }

  const lengthHeader = response.headers.get("content-length");
  const total = lengthHeader ? Number(lengthHeader) : undefined;

  try {
    if (!response.body) {
      const buffer = await response.arrayBuffer();
      throwIfAborted(options.signal);
      options.onProgress?.(buffer.byteLength, total ?? buffer.byteLength);
      return new Uint8Array(buffer);
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      chunks.push(value);
      loaded += value.byteLength;
      options.onProgress?.(loaded, total);
    }
    throwIfAborted(options.signal);

    const bytes = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } catch (error) {
    throwIfAborted(options.signal);
    throw error;
  }
}
