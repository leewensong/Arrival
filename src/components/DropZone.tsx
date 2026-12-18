import { COPY } from "../lib/copy";
import { UploadIcon } from "./Icons";

/** 拖放区：点击等同于打开文件选择框，键盘可用（R1.4）。 */
export default function DropZone({ onPick }: { onPick: () => void }) {
  return (
    <button type="button" className="dropzone" onClick={onPick}>
      <UploadIcon />
      <span className="dropzone-title">{COPY.drop.title}</span>
      <span className="dropzone-hint">{COPY.drop.hint}</span>
    </button>
  );
}
