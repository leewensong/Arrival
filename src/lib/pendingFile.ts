/**
 * 首页 → 查看器的本地文件交接。
 * File 对象无法放进 URL，所以暂存在模块里；刷新页面后会丢失（查看器会提示重新选择）。
 */
let pending: File | null = null;

export function setPendingFile(file: File): void {
  pending = file;
}

export function peekPendingFile(): File | null {
  return pending;
}

export function clearPendingFile(): void {
  pending = null;
}
