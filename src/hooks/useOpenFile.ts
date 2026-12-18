import { useCallback, useRef, useState, type ChangeEvent, type RefObject } from "react";
import { useNavigate } from "react-router-dom";
import { toSceneError, type SceneError } from "../lib/errors";
import { checkFile, SUPPORTED_EXTENSIONS } from "../lib/format";
import { setPendingFile } from "../lib/pendingFile";
import { LOCAL_SCENE_ID } from "../lib/sceneSource";

export interface OpenFile {
  /** 打开一个本地文件；体积超过 1 GB 时先进入确认状态（R3.4）。 */
  open: (file: File) => void;
  /** 触发文件选择框 */
  pick: () => void;
  /** 隐藏的 <input type="file"> 需要的属性 */
  inputProps: {
    ref: RefObject<HTMLInputElement | null>;
    type: "file";
    accept: string;
    hidden: boolean;
    onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  };
  error: SceneError | null;
  dismissError: () => void;
  /** 等待确认的大文件 */
  large: { name: string; size: number } | null;
  confirmLarge: () => void;
  cancelLarge: () => void;
}

/**
 * 打开本地 3DGS 文件：校验扩展名与体积 → 暂存 File → 跳到 /space/local。
 * 文件内容始终在浏览器本地读取，不上传（R3.5）。
 */
export function useOpenFile(from: "gallery" | "portal" = "gallery"): OpenFile {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const largeRef = useRef<File | null>(null);
  const [error, setError] = useState<SceneError | null>(null);
  const [large, setLarge] = useState<OpenFile["large"]>(null);

  const go = useCallback(
    (file: File) => {
      setPendingFile(file);
      setError(null);
      setLarge(null);
      largeRef.current = null;
      navigate("/space/" + LOCAL_SCENE_ID, { state: { from } });
    },
    [navigate, from],
  );

  const open = useCallback(
    (file: File) => {
      try {
        const check = checkFile(file.name, file.size);
        if (check.requiresConfirmation) {
          largeRef.current = file;
          setLarge({ name: file.name, size: file.size });
          return;
        }
        go(file);
      } catch (caught) {
        setError(toSceneError(caught));
      }
    },
    [go],
  );

  const pick = useCallback(() => inputRef.current?.click(), []);

  const onChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      // 清空以便再次选择同一个文件
      event.target.value = "";
      if (file) open(file);
    },
    [open],
  );

  const confirmLarge = useCallback(() => {
    const file = largeRef.current;
    if (file) go(file);
  }, [go]);

  const cancelLarge = useCallback(() => {
    largeRef.current = null;
    setLarge(null);
  }, []);

  const dismissError = useCallback(() => setError(null), []);

  return {
    open,
    pick,
    inputProps: {
      ref: inputRef,
      type: "file",
      accept: SUPPORTED_EXTENSIONS.join(","),
      hidden: true,
      onChange,
    },
    error,
    dismissError,
    large,
    confirmLarge,
    cancelLarge,
  };
}
