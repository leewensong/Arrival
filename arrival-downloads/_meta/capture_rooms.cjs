#!/usr/bin/env node
/**
 * 从 arrival.space 读取每个房间的运行时布局：导航传送门、动态门、出生点、碰撞体与点云的变换。
 * 用法: node capture_rooms.cjs <roomId> [<roomId> ...]
 * 输出: arrival-downloads/rooms/<roomId>.json
 *
 * 房间页面是公开的；这里用无头浏览器以访客身份打开，并拦截点云 / 碰撞网格 / 贴图等大文件，
 * 只读取场景节点树（PlayCanvas: window.pc.app），避免下载上 GB 的素材。
 */
const fs = require("fs");
const path = require("path");
const { chromium } = require("/opt/homebrew/lib/node_modules/playwright");

const ROOT = path.dirname(path.dirname(__filename));
const OUT = path.join(ROOT, "rooms");

const CAPTURE = () => {
  const app = window.pc.app;
  const r4 = (v) => Math.round(v * 10000) / 10000;
  const base = (s) => {
    if (!s || typeof s !== "string") return null;
    const parts = s.split("?")[0].split("/");
    return parts[parts.length - 1] || null;
  };
  const decompose = (m) => {
    const p = [m[12], m[13], m[14]];
    const sx = Math.hypot(m[0], m[1], m[2]) || 1;
    const sy = Math.hypot(m[4], m[5], m[6]) || 1;
    const sz = Math.hypot(m[8], m[9], m[10]) || 1;
    const m00 = m[0] / sx, m10 = m[1] / sx, m20 = m[2] / sx;
    const m01 = m[4] / sy, m11 = m[5] / sy, m21 = m[6] / sy;
    const m02 = m[8] / sz, m12 = m[9] / sz, m22 = m[10] / sz;
    const tr = m00 + m11 + m22;
    let qx, qy, qz, qw;
    if (tr > 0) {
      const s = Math.sqrt(tr + 1) * 2;
      qw = 0.25 * s; qx = (m21 - m12) / s; qy = (m02 - m20) / s; qz = (m10 - m01) / s;
    } else if (m00 > m11 && m00 > m22) {
      const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
      qw = (m21 - m12) / s; qx = 0.25 * s; qy = (m01 + m10) / s; qz = (m02 + m20) / s;
    } else if (m11 > m22) {
      const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
      qw = (m02 - m20) / s; qx = (m01 + m10) / s; qy = 0.25 * s; qz = (m12 + m21) / s;
    } else {
      const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
      qw = (m10 - m01) / s; qx = (m02 + m20) / s; qy = (m12 + m21) / s; qz = 0.25 * s;
    }
    return { p: p.map(r4), q: [r4(qx), r4(qy), r4(qz), r4(qw)], s: [r4(sx), r4(sy), r4(sz)] };
  };
  const assetInfo = (id) => {
    try {
      const a = app.assets.get(id);
      if (!a) return null;
      const data = a.data || {};
      if (data.containerAsset) {
        const c = app.assets.get(data.containerAsset);
        if (c) return { file: (c.file ? base(c.file.url || c.file.filename) : null) || c.name, url: c.file ? c.file.url || null : null };
      }
      return { file: (a.file ? base(a.file.url || a.file.filename) : null) || a.name, url: a.file ? a.file.url || null : null };
    } catch (e) {
      return null;
    }
  };
  const describe = (e) => {
    const d = decompose(e.getWorldTransform().data);
    let render = null;
    let gsplat = null;
    for (const key of ["render", "model", "gsplat", "splat"]) {
      const c = e[key];
      if (!c) continue;
      const info = typeof c.asset === "number" ? assetInfo(c.asset) : { file: c.type || "?", url: null };
      if (key === "gsplat" || key === "splat") gsplat = info;
      else if (!render) render = info;
    }
    let collision = null;
    if (e.collision) {
      const c = e.collision;
      const he = c.halfExtents || (c.data && c.data.halfExtents);
      collision = {
        type: c.type || "?",
        half: he ? [r4(he.x), r4(he.y), r4(he.z)] : null,
        radius: c.radius || (c.data && c.data.radius) || null,
        height: c.height || (c.data && c.data.height) || null,
      };
    }
    return { n: e.name || "", en: e.enabled ? 1 : 0, p: d.p, q: d.q, s: d.s, render, gsplat, collision };
  };
  const findAll = (pred) => {
    const out = [];
    const walk = (e, chain) => {
      const next = chain.concat([e.name || ""]);
      if (pred(e, next)) out.push({ e, chain: next });
      for (const c of e.children) walk(c, next);
    };
    for (const c of app.root.children) walk(c, []);
    return out;
  };
  const find = (pred) => {
    const all = findAll(pred);
    return all.length ? all[0] : null;
  };
  let room = null;
  try { room = JSON.parse(JSON.stringify(app.customTravelCenter.roomData)); } catch (e) { room = { err: String(e) }; }
  const res = { url: location.href, room };

  const start = find((e) => /Player Start Position/i.test(e.name || ""));
  res.start = start ? describe(start.e) : null;

  const nav = find((e) => e.name === "NavigationPortals");
  res.nav = [];
  if (nav) {
    for (const group of nav.e.children) {
      if (!/^portal-/.test(group.name || "")) continue;
      const variants = group.children.filter((c) => c.enabled).map((c) => c.name);
      const rigid = find((e, chain) => chain.indexOf(group.name) >= 0 && e.collision && e.collision.type === "box");
      res.nav.push({
        name: group.name,
        en: group.enabled ? 1 : 0,
        variants,
        ...describe(group),
        door: rigid ? describe(rigid.e) : null,
      });
    }
  }

  res.gates = findAll((e, chain) => e.name === "DynamicGate" && chain.indexOf("GateTemplate") < 0 && chain.length <= 2)
    .map(({ e }) => {
      const root = e.children.find((c) => c.name === "root") || null;
      const trigger = root ? root.children.find((c) => c.name === "Trigger") || null : null;
      const frame = e.children.find((c) => c.name === "gate_modules") || null;
      return { node: describe(e), root: root ? describe(root) : null, trigger: trigger ? describe(trigger) : null, frame: frame ? describe(frame) : null };
    });

  const collider = find((e) => e.collision && e.collision.type === "mesh" && /GLBCollider|build_collision_mesh/i.test((e.name || "") + (e.parent ? e.parent.name || "" : "")));
  const colliderAsset = find((e, chain) => chain.indexOf("CenterCollisionMesh") >= 0 && e.render && /plycollision/i.test(e.render.file || ""));
  res.collision = {
    node: collider ? describe(collider.e) : null,
    asset: colliderAsset ? describe(colliderAsset.e) : null,
    url: colliderAsset && colliderAsset.e.render ? colliderAsset.e.render.url : null,
  };

  res.splats = findAll((e) => e.gsplat && e.enabled && /\.(sog|ply|asat)$/i.test(e.gsplat.file || "")).map(({ e, chain }) => ({ chain: chain.slice(-3), ...describe(e) }));

  const avatar = find((e) => e.name === "CharacterController");
  res.avatar = avatar ? describe(avatar.e) : null;
  const cyl = avatar ? find((e, chain) => chain.indexOf("CharacterController") >= 0 && e.name === "Collision Cyl") : null;
  res.avatarCapsule = cyl ? describe(cyl.e) : null;
  const pivot = avatar ? find((e, chain) => chain.indexOf("CharacterController") >= 0 && e.name === "Third Camera Pivot") : null;
  const camPos = pivot ? find((e, chain) => chain.indexOf("Third Camera Pivot") >= 0 && e.name === "Camera Pos") : null;
  res.camera = { pivot: pivot ? describe(pivot.e) : null, pos: camPos ? describe(camPos.e) : null };

  const sound = find((e) => e.name === "CustomSoundEntity");
  res.sound = sound ? describe(sound.e) : null;
  return res;
};

async function main() {
  const ids = process.argv.slice(2);
  if (!ids.length) {
    console.error("usage: node capture_rooms.cjs <roomId> [<roomId> ...]");
    process.exit(1);
  }
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  await page.route("**/*", (route) => {
    const url = route.request().url();
    // ALLOW_SPLAT=1 时放行点云（个别房间不加载点云就不会进入就绪态）
    const heavy = process.env.ALLOW_SPLAT ? /\.(jpe?g|png|webp|mp3|ogg|wav|ktx2|bin)(\?|$)/i : /\.(ply|asat|sog|jpe?g|png|webp|mp3|ogg|wav|ktx2|bin)(\?|$)/i;
    if (heavy.test(url)) return route.abort();
    return route.continue();
  });
  for (const roomId of ids) {
    const t0 = Date.now();
    let record = { roomId, ok: false };
    try {
      await page.goto("https://arrival.space/" + roomId, { waitUntil: "load", timeout: 120000 });
      // 房间"就绪"的标志：玩家控制器被启用（角色已经落到碰撞体地面上）
      await page.waitForFunction(
        () => {
          const app = window.pc && window.pc.app;
          if (!app || !app.root) return false;
          let found = false;
          const walk = (e, d) => {
            if (found || d > 8) return;
            if (e.name === "CharacterController" && e.enabled) found = true;
            for (const c of e.children) walk(c, d + 1);
          };
          for (const c of app.root.children) walk(c, 0);
          return found;
        },
        null,
        { timeout: 200000 },
      );
      await page.waitForTimeout(5000);
      const data = await page.evaluate(CAPTURE);
      record = { roomId, ok: true, ...data };
    } catch (error) {
      record = { roomId, ok: false, error: String(error && error.message).slice(0, 300) };
    }
    fs.writeFileSync(path.join(OUT, roomId + ".json"), JSON.stringify(record, null, 1));
    const summary = record.ok
      ? {
          url: record.url,
          start: record.start ? record.start.p : null,
          nav: (record.nav || []).map((n) => n.name + (n.variants.length ? ":" + n.variants.join("|") : ":hidden")),
          gates: (record.gates || []).length,
          collision: record.collision && record.collision.node ? record.collision.node.p : null,
          splats: (record.splats || []).length,
        }
      : record.error;
    console.log(roomId, JSON.stringify(summary), (Date.now() - t0) + "ms");
  }
  await browser.close();
}

main().catch((e) => {
  console.error("FAILED", e && e.message);
  process.exit(1);
});
