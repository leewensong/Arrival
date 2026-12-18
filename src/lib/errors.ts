/** 场景加载过程中的错误类型：稳定的 code 便于界面分类提示（R4.5）。 */

export type SceneErrorCode =
  | "UNSUPPORTED_FORMAT"
  | "EMPTY_FILE"
  | "INVALID_URL"
  | "HTTP_STATUS"
  | "CORS_OR_NETWORK"
  | "DECODE"
  | "NO_WEBGL2"
  | "CANCELLED"
  | "NOT_FOUND"
  | "UNKNOWN";

export class SceneError extends Error {
  readonly code: SceneErrorCode;
  /** 补充说明（技术细节），界面可折叠展示 */
  readonly detail: string | undefined;

  constructor(code: SceneErrorCode, message: string, detail?: string) {
    super(message);
    this.name = "SceneError";
    this.code = code;
    this.detail = detail;
  }
}

export function isSceneError(error: unknown): error is SceneError {
  return error instanceof SceneError;
}

export function toSceneError(error: unknown): SceneError {
  if (isSceneError(error)) return error;
  if (error instanceof DOMException && error.name === "AbortError") {
    return new SceneError("CANCELLED", "已取消加载");
  }
  if (error instanceof Error) {
    return new SceneError("UNKNOWN", error.message || "发生了未知错误");
  }
  return new SceneError("UNKNOWN", "发生了未知错误", String(error));
}
