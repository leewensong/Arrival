import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

/** arrival-downloads/ 的地址（相对本页所在目录） */
const BASE = new URL("../", document.baseURI).href;
/** 漫游站根地址 */
const SITE = new URL("../../", document.baseURI).href;

function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

/** 把 arrival-downloads 内的相对路径变成可访问的地址（逐段编码，目录名里有中文）。 */
function fileUrl(path) {
  return BASE + path.split("/").map(encodeURIComponent).join("/");
}

/** 漫游站的远程场景路由：只接受绝对 http(s) 地址。 */
function roamUrl(target) {
  return SITE + "space/remote?url=" + encodeURIComponent(target);
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "";
  const mib = bytes / 1024 / 1024;
  return mib >= 1024 ? (mib / 1024).toFixed(2) + " GB" : mib.toFixed(1) + " MB";
}

async function getJson(path) {
  const res = await fetch(fileUrl(path), { cache: "no-cache" });
  if (!res.ok) throw new Error(path + " → HTTP " + res.status);
  return res.json();
}

/** 账号当前正在使用的 avatar（按 s3_key 与 account.json 里的 avatarUrl 对应）。 */
async function currentAvatarId() {
  try {
    const [account, avatars] = await Promise.all([getJson("account.json"), getJson("avatars/avatars.json")]);
    const url = account?.fields?.avatarUrl ?? "";
    const hit = (avatars?.avatars ?? []).find((a) => a.s3_key && url.includes(a.s3_key));
    return hit ? hit.id : null;
  } catch {
    return null;
  }
}

/** 一个空间里可查看的 3DGS 文件：压缩 PLY 直接看，.asat 换成站点生成的 .sog。 */
function targetsFor(space, variants) {
  const dirName = space.dir.split("/").pop();
  const list = [];
  for (const g of space.gaussianFiles ?? []) {
    const ext = (g.file.split(".").pop() ?? "").toLowerCase();
    if (ext === "ply") {
      list.push({ kind: "ply", label: "压缩 PLY", path: space.dir + "/files/" + g.file, bytes: g.bytes });
      continue;
    }
    if (ext === "asat") {
      const variant = variants.find((x) => x.space === dirName && x.original === g.file);
      if (variant?.sogFile) {
        list.push({ kind: "sog", label: "SOG（由 .asat 生成）", path: variant.sogFile, bytes: variant.sogBytes });
      } else {
        list.push({ kind: "none", label: ".asat：本地无法解码，也没有可用的 .sog", path: null, bytes: g.bytes });
      }
    }
  }
  return list;
}

function coverFor(space) {
  const hit = (space.files ?? []).find((x) => (x.file ?? "").endsWith("_SEO.jpeg"));
  return hit ? space.dir + "/files/" + hit.file : null;
}

function sceneCard(space, targets) {
  const cover = coverFor(space);
  const card = h("article", { class: "card" });
  if (cover) {
    const img = h("img", { class: "cover", alt: "", loading: "lazy", src: fileUrl(cover) });
    img.addEventListener("error", () => img.replaceWith(h("div", { class: "cover cover-empty", text: "没有封面" })));
    card.append(img);
  } else {
    card.append(h("div", { class: "cover cover-empty", text: "没有封面" }));
  }

  const body = h(
    "div",
    { class: "body" },
    h(
      "div",
      { class: "title" },
      space.title,
      h("span", { class: "badge", text: space.privacy === "Closed" ? "私有" : "公开" }),
    ),
    h("div", { class: "meta", text: formatBytes(space.bytes) + " · " + (space.entityCount ?? 0) + " 个实体" }),
  );

  if (targets.length === 0) {
    body.append(h("div", { class: "meta", text: "这个空间没有 3DGS 素材，无法漫游。" }));
  }
  for (const target of targets) {
    if (target.path) {
      body.append(
        h("a", { class: "btn", href: roamUrl(fileUrl(target.path)) }, "进入漫游 · " + target.label + " " + formatBytes(target.bytes)),
        h("div", { class: "file", text: target.path.split("/").pop() }),
      );
    } else {
      body.append(h("div", { class: "meta error", text: target.label }));
    }
  }
  card.append(body);
  return card;
}

function avatarCard(avatar, isCurrent) {
  const name = (avatar.detectedModel ?? "Avatar").replace("Unitree", "宇树");
  const canvas = h("canvas", { class: "avatar-canvas" });
  const status = h("div", { class: "status", text: "正在加载 " + formatBytes(avatar.bytes) + "…" });
  const card = h(
    "article",
    { class: "card" },
    canvas,
    h(
      "div",
      { class: "body" },
      h("div", { class: "title" }, name, isCurrent ? h("span", { class: "badge", text: "当前头像" }) : null),
      status,
      h("a", { class: "file", href: fileUrl(avatar.file) }, avatar.file.split("/").pop()),
    ),
  );
  return { card, canvas, status };
}

/** 用 three.js 渲染一个 GLB avatar：自动取景、拖拽旋转、滚轮缩放。 */
function createAvatarViewer(canvas, url, status) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  } catch (error) {
    status.className = "status error";
    status.textContent = "无法创建 WebGL 上下文：" + (error?.message ?? error);
    return;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x14171c);
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
  } catch {
    // 环境贴图只是锦上添花，失败时退回普通灯光
  }
  scene.environmentIntensity = 0.55;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x2a2e36, 0.55));
  const key = new THREE.DirectionalLight(0xffffff, 1.3);
  key.position.set(1.5, 2.5, 3);
  scene.add(key);

  const camera = new THREE.PerspectiveCamera(38, 1, 0.01, 100);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 1.6;
  controls.addEventListener("start", () => {
    controls.autoRotate = false;
  });

  const resize = () => {
    const width = canvas.clientWidth || 1;
    const height = canvas.clientHeight || 1;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };
  new ResizeObserver(resize).observe(canvas);
  resize();

  new GLTFLoader().load(
    url,
    (gltf) => {
      const root = gltf.scene;
      scene.add(root);
      const box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const radius = Math.max(size.x, size.y, size.z) * 0.5 || 1;
      controls.target.copy(center);
      // 让包围球在竖直、水平方向都落在画面内，再留一点余量
      const halfV = THREE.MathUtils.degToRad(camera.fov / 2);
      const halfH = Math.atan(Math.tan(halfV) * camera.aspect);
      const distance = (radius / Math.sin(Math.min(halfV, halfH))) * 1.12;
      camera.position.copy(center).addScaledVector(new THREE.Vector3(0.45, 0.12, 0.89).normalize(), distance);
      camera.near = Math.max(0.001, radius * 0.02);
      camera.far = radius * 60;
      camera.updateProjectionMatrix();
      controls.minDistance = radius * 0.6;
      controls.maxDistance = radius * 12;
      controls.update();
      status.textContent =
        "高 " + size.y.toFixed(2) + " · 宽 " + size.x.toFixed(2) + " · 深 " + size.z.toFixed(2) + "（glTF 单位，通常为米）";
    },
    undefined,
    (error) => {
      status.className = "status error";
      status.textContent = "加载失败：" + (error?.message ?? error);
    },
  );

  renderer.setAnimationLoop(() => {
    controls.update();
    renderer.render(scene, camera);
  });
}

async function main() {
  const summary = document.getElementById("summary");
  const [manifest, sog, currentId] = await Promise.all([
    getJson("manifest.json"),
    getJson("sog-variants.json").catch(() => ({ variants: [] })),
    currentAvatarId(),
  ]);
  const variants = sog.variants ?? [];

  const avatarRoot = document.getElementById("avatars");
  for (const avatar of manifest.avatars ?? []) {
    const { card, canvas, status } = avatarCard(avatar, avatar.configId === currentId);
    avatarRoot.append(card);
    createAvatarViewer(canvas, fileUrl(avatar.file), status);
  }

  const sceneRoot = document.getElementById("scenes");
  let ply = 0;
  let sogCount = 0;
  let empty = 0;
  for (const space of manifest.spaces ?? []) {
    const targets = targetsFor(space, variants);
    if (targets.length === 0) empty += 1;
    for (const target of targets) {
      if (target.kind === "ply") ply += 1;
      if (target.kind === "sog") sogCount += 1;
    }
    sceneRoot.append(sceneCard(space, targets));
  }

  summary.textContent =
    (manifest.spaces?.length ?? 0) +
    " 个空间：" +
    ply +
    " 个压缩 PLY、" +
    sogCount +
    " 个 SOG（由 .asat 生成）可直接漫游，" +
    empty +
    " 个没有 3DGS 素材；另有 " +
    (manifest.avatars?.length ?? 0) +
    " 个 avatar。";
}

main().catch((error) => {
  const summary = document.getElementById("summary");
  summary.className = "lede error";
  summary.textContent = "读取清单失败：" + (error?.message ?? error);
});
