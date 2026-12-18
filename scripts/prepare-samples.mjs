#!/usr/bin/env node
/**
 * 准备内置示例素材。
 *
 * 来源：Inria 3D Gaussian Splatting 项目数据集的 .splat 转换文件
 *       （HuggingFace cakewalk/splat-data）。
 * 许可：Gaussian-Splatting License —— 仅限非商业的研究与评估用途。
 *       全文见 public/samples/LICENSE-Gaussian-Splatting.md。
 *       任何商业用途前必须移除或替换这些素材。
 *
 * 做法：.splat 每条记录 32 字节，且按"重要性"(scale × opacity) 降序排列，
 *       所以只取文件前 N 条记录，就等于保留最重要的 N 个 splat。
 *       用 HTTP Range 只下载需要的部分，并抽样验证排序假设。
 *
 * 用法：npm run samples              # 生成全部场景
 *       npm run samples -- room      # 只生成指定场景
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "public", "samples");
const GEN_JSON = path.join(ROOT, "src", "lib", "samples.generated.json");
const LICENSE_URL =
  "https://raw.githubusercontent.com/graphdeco-inria/gaussian-splatting/main/LICENSE.md";
const LICENSE_FILE = path.join(OUT_DIR, "LICENSE-Gaussian-Splatting.md");
const RECORD_BYTES = 32;
const TAIL_SAMPLES = 20_000;

const BASE = "https://huggingface.co/cakewalk/splat-data/resolve/main/";
/** keep：保留的 splat 数（= 字节数 / 32）。 */
const SOURCES = [
  { id: "room", keep: 500_000, url: BASE + "room.splat" },
  { id: "garden", keep: 500_000, url: BASE + "garden.splat" },
  { id: "bicycle", keep: 500_000, url: BASE + "bicycle.splat" },
];

async function fetchRange(url, start, end) {
  const res = await fetch(url, { headers: { Range: "bytes=" + start + "-" + end } });
  if (res.status !== 206 && !res.ok) {
    throw new Error("HTTP " + res.status + " " + res.statusText);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const contentRange = res.headers.get("content-range"); // 形如 "bytes 0-15999999/50988032"
  const total = contentRange ? Number(contentRange.split("/")[1]) : buf.length;
  return { buf, total };
}

/** 每条记录：position f32×3 | scale f32×3 | rgba u8×4 | rotation u8×4 */
function importance(view, offset) {
  const sx = view.getFloat32(offset + 12, true);
  const sy = view.getFloat32(offset + 16, true);
  const sz = view.getFloat32(offset + 20, true);
  const alpha = view.getUint8(offset + 27) / 255;
  return Math.exp(Math.max(sx, sy, sz)) * alpha;
}

function meanImportance(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const n = Math.floor(buf.length / RECORD_BYTES);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += importance(view, i * RECORD_BYTES);
  return n ? sum / n : 0;
}

function validate(buf, id) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.length === 0 || buf.length % RECORD_BYTES !== 0) {
    throw new Error(id + ": 字节数 " + buf.length + " 不是 " + RECORD_BYTES + " 的整数倍");
  }
  const n = buf.length / RECORD_BYTES;
  for (let i = 0; i < n; i++) {
    const o = i * RECORD_BYTES;
    for (let k = 0; k < 3; k++) {
      if (!Number.isFinite(view.getFloat32(o + k * 4, true))) {
        throw new Error(id + ": 第 " + i + " 条记录的位置不是有限数");
      }
    }
  }
  return n;
}

async function prepareOne(src) {
  const wantBytes = src.keep * RECORD_BYTES;
  const first = await fetchRange(src.url, 0, wantBytes - 1);
  const raw = first.buf;
  const total = first.total;
  const buf = raw.length > wantBytes ? raw.subarray(0, wantBytes) : raw;
  const splatCount = validate(buf, src.id);

  // 验证"按重要性降序"：比较前缀与文件末尾的平均重要性。
  let ratio = NaN;
  if (total > buf.length) {
    const tailBytes = Math.min(total - buf.length, TAIL_SAMPLES * RECORD_BYTES);
    const tail = await fetchRange(src.url, total - tailBytes, total - 1);
    const headMean = meanImportance(buf);
    const tailMean = meanImportance(tail.buf);
    ratio = tailMean > 0 ? headMean / tailMean : NaN;
    if (!(ratio > 1)) {
      throw new Error(
        src.id + ": 前缀的平均重要性 (" + headMean.toExponential(2) + ") 未高于文件末尾 (" +
          tailMean.toExponential(2) + ")，排序假设不成立",
      );
    }
  }

  await writeFile(path.join(OUT_DIR, src.id + ".splat"), buf);
  const sha256 = createHash("sha256").update(buf).digest("hex");
  console.log(
    src.id.padEnd(8) + " " + splatCount.toLocaleString() + " splats  " +
      (buf.length / 1048576).toFixed(1) + " MB  (源文件 " + (total / 1048576).toFixed(1) +
      " MB)  前缀/末尾重要性 = " + ratio.toFixed(1) + "×",
  );
  return { url: src.url, bytes: buf.length, splatCount, sha256 };
}

async function main() {
  const only = process.argv.slice(2);
  const todo = only.length ? SOURCES.filter((s) => only.includes(s.id)) : SOURCES;
  if (todo.length === 0) {
    throw new Error("未知的场景 id：" + only.join(", ") + "（可选：" + SOURCES.map((s) => s.id).join(", ") + "）");
  }
  await mkdir(OUT_DIR, { recursive: true });
  await mkdir(path.dirname(GEN_JSON), { recursive: true });

  let generated = {};
  try {
    generated = JSON.parse(await readFile(GEN_JSON, "utf8"));
  } catch {
    // 首次运行
  }
  for (const src of todo) {
    generated[src.id] = await prepareOne(src);
  }
  await writeFile(GEN_JSON, JSON.stringify(generated, null, 2) + "\n");

  const license = await fetch(LICENSE_URL);
  if (license.ok) {
    await writeFile(LICENSE_FILE, await license.text());
    console.log("许可全文已写入 " + path.relative(ROOT, LICENSE_FILE));
  } else {
    console.warn("警告：下载许可全文失败（HTTP " + license.status + "），请手动放入 " + LICENSE_FILE);
  }
}

main().catch((error) => {
  console.error("素材准备失败：" + (error instanceof Error ? error.message : String(error)));
  process.exit(1);
});
