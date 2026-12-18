import { SceneError } from "./errors";

/** 支持的 3DGS 文件格式。 */
export type SplatFormat = "ply" | "spz" | "splat" | "ksplat" | "sog";

export interface FormatInfo {
  format: SplatFormat;
  /** Spark 的 SplatFileType 字符串值；undefined 表示交给 Spark 按内容自动判定。 */
  sparkFileType: "ply" | "spz" | "splat" | "ksplat" | "pcsogszip" | undefined;
  /** 默认是否绕 X 轴翻转 180°（COLMAP / RDF 坐标约定，y 轴朝下）。 */
  defaultFlipY: boolean;
  /** 未充分验证，仅尽力而为。 */
  bestEffort: boolean;
}

const FORMATS: Record<SplatFormat, FormatInfo> = {
  ply: { format: "ply", sparkFileType: "ply", defaultFlipY: true, bestEffort: false },
  spz: { format: "spz", sparkFileType: "spz", defaultFlipY: false, bestEffort: false },
  splat: { format: "splat", sparkFileType: "splat", defaultFlipY: true, bestEffort: false },
  ksplat: { format: "ksplat", sparkFileType: "ksplat", defaultFlipY: true, bestEffort: false },
  // Spark 不会自己把 zip 认成 SOG：必须显式给出 pcsogszip，否则解码报 "Unknown file type"。
  // SOG 沿用来源的坐标约定：arrival.space 生成的 SOG 与它的 PLY 一样是 y 朝下，需要翻转。
  sog: { format: "sog", sparkFileType: "pcsogszip", defaultFlipY: true, bestEffort: true },
};

export const SUPPORTED_EXTENSIONS = [".ply", ".splat", ".ksplat", ".spz", ".sog", ".zip"];

/** .splat 每条记录的字节数：position f32×3 | scale f32×3 | rgba u8×4 | rotation u8×4 */
export const SPLAT_RECORD_BYTES = 32;

/** 超过这个体积的文件在加载前需要用户确认（R3.4）。 */
export const LARGE_FILE_BYTES = 1024 * 1024 * 1024;

const SUPPORTED_HINT = "支持 .ply / .splat / .ksplat / .spz（以及尽力而为的 .sog / .zip）";

/** 取小写扩展名（含点）；没有扩展名时返回空串。 */
export function extensionOf(fileName: string): string {
  const base = fileName.split(/[?#]/)[0] ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot).toLowerCase();
}

export function formatFromExtension(fileName: string): SplatFormat | undefined {
  switch (extensionOf(fileName)) {
    case ".ply":
      return "ply";
    case ".spz":
      return "spz";
    case ".splat":
      return "splat";
    case ".ksplat":
      return "ksplat";
    case ".sog":
    case ".zip":
      return "sog";
    default:
      return undefined;
  }
}

/** 按文件头判定格式；.splat 与 .ksplat 没有魔数，无法按内容判定。 */
export function formatFromMagic(bytes: Uint8Array): SplatFormat | undefined {
  if (bytes.length < 4) return undefined;
  // "ply\n" 或 "ply\r\n"
  if (bytes[0] === 0x70 && bytes[1] === 0x6c && bytes[2] === 0x79 && (bytes[3] === 0x0a || bytes[3] === 0x0d)) {
    return "ply";
  }
  // SPZ：小端 uint32 0x5053474e，即字节 "NGSP"
  if (bytes[0] === 0x4e && bytes[1] === 0x47 && bytes[2] === 0x53 && bytes[3] === 0x50) {
    return "spz";
  }
  // ZIP 容器（SOG）
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return "sog";
  }
  return undefined;
}

export function looksLikeSplat(bytes: Uint8Array): boolean {
  return bytes.length >= SPLAT_RECORD_BYTES && bytes.length % SPLAT_RECORD_BYTES === 0;
}

/** 综合扩展名与内容判定格式；无法识别时抛出 SceneError。 */
export function detectFormat(fileName: string, bytes: Uint8Array): FormatInfo {
  const byMagic = formatFromMagic(bytes);
  if (byMagic) return FORMATS[byMagic];

  const byExtension = formatFromExtension(fileName);
  if (byExtension) {
    if (byExtension === "splat" && !looksLikeSplat(bytes)) {
      throw new SceneError(
        "UNSUPPORTED_FORMAT",
        "这个 .splat 文件的长度不是 32 字节的整数倍",
        "文件可能不完整，或并不是 .splat 格式",
      );
    }
    return FORMATS[byExtension];
  }

  if (looksLikeSplat(bytes)) return FORMATS.splat;

  throw new SceneError("UNSUPPORTED_FORMAT", "无法识别这个文件的格式", SUPPORTED_HINT);
}

export interface FileCheck {
  format: SplatFormat | undefined;
  /** 文件大于 1 GB，需要用户确认后再加载。 */
  requiresConfirmation: boolean;
}

/** 加载前的体积与扩展名检查（不读文件内容）。 */
export function checkFile(fileName: string, size: number): FileCheck {
  if (size <= 0) {
    throw new SceneError("EMPTY_FILE", "文件是空的（0 字节）");
  }
  const format = formatFromExtension(fileName);
  if (!format) {
    throw new SceneError("UNSUPPORTED_FORMAT", "不支持的文件格式", SUPPORTED_HINT);
  }
  return { format, requiresConfirmation: size > LARGE_FILE_BYTES };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + " GB";
}
