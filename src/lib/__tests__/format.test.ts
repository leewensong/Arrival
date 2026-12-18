import { describe, expect, it } from "vitest";
import {
  LARGE_FILE_BYTES,
  checkFile,
  detectFormat,
  extensionOf,
  formatBytes,
  formatFromExtension,
  formatFromMagic,
  looksLikeSplat,
} from "../format";
import { SceneError } from "../errors";

const ascii = (text: string) => new Uint8Array([...text].map((c) => c.charCodeAt(0)));

describe("format", () => {
  it("扩展名大小写不敏感，无扩展名返回空串", () => {
    expect(extensionOf("scene.PLY")).toBe(".ply");
    expect(extensionOf("a/b/scene.spz?x=1")).toBe(".spz");
    expect(extensionOf("noext")).toBe("");
    expect(extensionOf(".hidden")).toBe("");
  });

  it("按扩展名判定格式", () => {
    expect(formatFromExtension("a.ply")).toBe("ply");
    expect(formatFromExtension("a.splat")).toBe("splat");
    expect(formatFromExtension("a.ksplat")).toBe("ksplat");
    expect(formatFromExtension("a.spz")).toBe("spz");
    expect(formatFromExtension("a.sog")).toBe("sog");
    expect(formatFromExtension("a.zip")).toBe("sog");
    expect(formatFromExtension("a.glb")).toBeUndefined();
  });

  it("按魔数判定格式", () => {
    expect(formatFromMagic(ascii("ply\nformat binary_little_endian 1.0"))).toBe("ply");
    expect(formatFromMagic(ascii("ply\r\n"))).toBe("ply");
    expect(formatFromMagic(new Uint8Array([0x4e, 0x47, 0x53, 0x50, 0, 0]))).toBe("spz");
    expect(formatFromMagic(new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe("sog");
    expect(formatFromMagic(new Uint8Array(64))).toBeUndefined();
    expect(formatFromMagic(new Uint8Array(2))).toBeUndefined();
  });

  it("splat 长度必须是 32 的整数倍", () => {
    expect(looksLikeSplat(new Uint8Array(64))).toBe(true);
    expect(looksLikeSplat(new Uint8Array(65))).toBe(false);
    expect(looksLikeSplat(new Uint8Array(16))).toBe(false);
  });

  it("魔数优先于扩展名", () => {
    expect(detectFormat("wrong.splat", ascii("ply\n")).format).toBe("ply");
    expect(detectFormat("x.bin", new Uint8Array([0x4e, 0x47, 0x53, 0x50])).format).toBe("spz");
  });

  it("默认朝向：COLMAP 来源翻转，SPZ 不翻转", () => {
    expect(detectFormat("a.ply", ascii("ply\n")).defaultFlipY).toBe(true);
    expect(detectFormat("a.splat", new Uint8Array(32)).defaultFlipY).toBe(true);
    expect(detectFormat("a.ksplat", new Uint8Array(10)).defaultFlipY).toBe(true);
    expect(detectFormat("a.spz", new Uint8Array([0x4e, 0x47, 0x53, 0x50])).defaultFlipY).toBe(false);
  });

  it("长度不对的 .splat 与无法识别的文件被拒绝", () => {
    expect(() => detectFormat("a.splat", new Uint8Array(40))).toThrow(SceneError);
    try {
      detectFormat("a.bin", new Uint8Array(40));
      expect.unreachable();
    } catch (error) {
      expect((error as SceneError).code).toBe("UNSUPPORTED_FORMAT");
    }
  });

  it("checkFile：空文件与不支持的扩展名", () => {
    try {
      checkFile("a.splat", 0);
      expect.unreachable();
    } catch (error) {
      expect((error as SceneError).code).toBe("EMPTY_FILE");
    }
    try {
      checkFile("a.glb", 100);
      expect.unreachable();
    } catch (error) {
      expect((error as SceneError).code).toBe("UNSUPPORTED_FORMAT");
    }
  });

  it("checkFile：超过 1 GB 需要确认", () => {
    expect(checkFile("a.splat", 32).requiresConfirmation).toBe(false);
    expect(checkFile("a.splat", LARGE_FILE_BYTES).requiresConfirmation).toBe(false);
    expect(checkFile("a.splat", LARGE_FILE_BYTES + 1).requiresConfirmation).toBe(true);
  });

  it("formatBytes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(16000000)).toBe("15.3 MB");
  });
});
