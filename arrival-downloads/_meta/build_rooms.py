#!/usr/bin/env python3
"""把 arrival.space 抓取到的房间布局整理成应用用的房间清单。

输入:
  arrival-downloads/rooms/<roomId>.json      运行时布局（capture_rooms.cjs 抓取）
  arrival-downloads/spaces/<dir>/space.json  空间定义（RoomInfo / CenterAsset / DynamicGate）
  arrival-downloads/sog-variants.json        .asat 场景对应的 .sog 地址
输出:
  src/lib/rooms.generated.json               房间清单
  public/rooms/<roomId>/collision.glb        3DGS 碰撞网格

用法: python3 arrival-downloads/_meta/build_rooms.py
"""
import glob
import json
import os
import shutil

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DOWNLOADS = os.path.join(ROOT, "arrival-downloads")

# 大厅 7 扇门的标题（src/lib/portalLayout.ts）对应的房间 ID（arrival.space 的 spaceId）
DOOR_TITLES = {
    "58554684_9244": "章太炎故居",
    "58554684_7672": "佛",
    "58554684_9325": "FXG 金色长廊",
    "58554684_6873": "金陵小城项目",
    "58554684_8730": "小树林",
    "58554684_5432": "郭庄",
    "58554684_8480": "mxxz",
}
LOBBY_ID = "58554684"
# 导航传送门（返回 / 主页 / 推荐）的固定尺寸：门洞碰撞盒的半宽、半高、半厚
NAV_HALF = [0.454, 1.018, 0.15]


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def clean_title(title):
    text = (title or "").strip()
    for suffix in (" - undefined", " - null"):
        if text.endswith(suffix):
            text = text[: -len(suffix)].strip()
    return text


def main():
    spaces = {}
    for path in glob.glob(os.path.join(DOWNLOADS, "spaces", "*", "space.json")):
        meta = load(path)
        spaces[meta["roomId"]] = (os.path.dirname(path), meta)

    sog = {}
    variants = load(os.path.join(DOWNLOADS, "sog-variants.json"))
    for item in variants.get("variants", []):
        if item.get("sogUrl"):
            sog[os.path.basename(item.get("original") or "")] = item["sogUrl"]

    rooms = []
    skipped = []
    for path in sorted(glob.glob(os.path.join(DOWNLOADS, "rooms", "58554684_*.json"))):
        cap = load(path)
        room_id = cap.get("roomId")
        if not cap.get("ok") or room_id not in spaces:
            skipped.append((room_id, "抓取失败或没有空间定义"))
            continue
        space_dir, meta = spaces[room_id]
        info = {}
        center = None
        gates = []
        sounds = []
        for entity in meta["space"]["entities"]:
            data = json.loads(entity.get("data") or "{}")
            if entity["id"] == "RoomInfo":
                info = data
            elif entity["type"] == "CenterAsset":
                center = data
            elif entity["type"] == "DynamicGate":
                gates.append(data)
            elif entity["type"] == "CustomSoundEntity":
                sounds.append(data)
        if not center or not center.get("assetURL"):
            skipped.append((room_id, "没有点云"))
            continue
        node = (cap.get("collision") or {}).get("node")
        if not node:
            skipped.append((room_id, "没有碰撞体节点"))
            continue

        asset_url = center["assetURL"]
        if asset_url.lower().endswith(".asat"):
            splat_url = sog.get(os.path.basename(asset_url))
            if not splat_url:
                skipped.append((room_id, "没有 .sog 版本"))
                continue
        else:
            splat_url = asset_url

        # 点云从站内读取：把文件复制到 public/rooms/<id>/，清单里只写站内路径（运行时不依赖 arrival.space）
        splat_name = os.path.basename(splat_url)
        splat_src = os.path.join(space_dir, "files", splat_name)
        if not os.path.exists(splat_src):
            skipped.append((room_id, "本地点云文件缺失：" + splat_name))
            continue
        splat_dst = os.path.join(ROOT, "public", "rooms", room_id, splat_name)
        os.makedirs(os.path.dirname(splat_dst), exist_ok=True)
        shutil.copyfile(splat_src, splat_dst)
        splat_url = "/rooms/" + room_id + "/" + splat_name

        # 声音资产同样放本地：复制 mp3 到 public/rooms/<id>/，并记下它在空间里的位置
        room_sounds = []
        for sound in sounds:
            sound_url = sound.get("audioUrl") or sound.get("soundURL") or ""
            if not sound_url:
                continue
            sound_name = os.path.basename(sound_url)
            sound_src = os.path.join(space_dir, "files", sound_name)
            if not os.path.exists(sound_src):
                skipped.append((room_id, "本地声音文件缺失：" + sound_name))
                continue
            sound_dst = os.path.join(ROOT, "public", "rooms", room_id, sound_name)
            os.makedirs(os.path.dirname(sound_dst), exist_ok=True)
            shutil.copyfile(sound_src, sound_dst)
            pos = sound.get("position") or {}
            entry = {
                "url": "/rooms/" + room_id + "/" + sound_name,
                "position": [pos.get("x", 0), pos.get("y", 0), pos.get("z", 0)],
                "loop": sound.get("loop") is True,
            }
            if isinstance(sound.get("distance"), (int, float)):
                entry["distance"] = sound["distance"]
            room_sounds.append(entry)

        collision_src = None
        for name in os.listdir(os.path.join(space_dir, "files")):
            if name.endswith("collision.glb"):
                collision_src = os.path.join(space_dir, "files", name)
        if not collision_src:
            skipped.append((room_id, "没有碰撞网格文件"))
            continue
        collision_dst = os.path.join(ROOT, "public", "rooms", room_id, "collision.glb")
        os.makedirs(os.path.dirname(collision_dst), exist_ok=True)
        shutil.copyfile(collision_src, collision_dst)

        portals = []
        for nav in cap.get("nav") or []:
            if not nav.get("variants"):
                continue
            kind = nav["name"].replace("portal-", "")
            if kind == "featured":
                # 推荐门在 arrival.space 上指向站点推荐位，这里没有对应空间，不做
                continue
            door = nav.get("door") or nav
            portals.append(
                {
                    "id": kind,
                    "kind": kind,
                    "title": "返回上一空间" if kind == "back" else "回到大厅",
                    "target": None if kind == "back" else "lobby",
                    "position": door["p"],
                    "quaternion": door["q"],
                    "half": (door.get("collision") or {}).get("half") or NAV_HALF,
                }
            )
        for gate in gates:
            spec = gate.get("dynamicGate") or {}
            position = spec.get("position") or {}
            rotation = spec.get("rotation") or {}
            match = None
            for captured in cap.get("gates") or []:
                node_p = captured["node"]["p"]
                if abs(node_p[0] - position.get("x", 0)) < 0.05 and abs(node_p[2] - position.get("z", 0)) < 0.05:
                    match = captured
                    break
            if not match or not match.get("trigger"):
                skipped.append((room_id, "动态门 %s 没有匹配到触发区" % gate.get("title")))
                continue
            trigger = match["trigger"]
            link = (gate.get("link") or "").strip()
            target = "lobby" if link in ("", LOBBY_ID) else link
            title = clean_title(gate.get("title")) or target
            portals.append(
                {
                    "id": "gate-" + link,
                    "kind": "gate",
                    "title": title,
                    "target": target,
                    "position": trigger["p"],
                    "quaternion": trigger["q"],
                    "half": (trigger.get("collision") or {}).get("half") or [0.315, 0.753, 0.028],
                }
            )

        spawn = info.get("spawnPoint")
        start = [spawn["x"], spawn["y"], spawn["z"]] if spawn else cap["start"]["p"]
        rooms.append(
            {
                "id": room_id,
                "title": DOOR_TITLES.get(room_id) or info.get("roomTitle") or room_id,
                "platformTitle": info.get("roomTitle") or "",
                "splatUrl": splat_url,
                "collisionUrl": "/rooms/" + room_id + "/collision.glb",
                "transform": {"position": node["p"], "quaternion": node["q"], "scale": node["s"][0]},
                "start": {"position": start, "heading": 0},
                "portals": portals,
                "sounds": room_sounds,
            }
        )

    out = {
        "source": "arrival.space（FXGVR / 58554684）",
        "note": "由 arrival-downloads/_meta/build_rooms.py 生成；transform 是点云与碰撞网格共用的世界变换，坐标与 arrival.space 一致",
        "rooms": rooms,
    }
    target = os.path.join(ROOT, "src", "lib", "rooms.generated.json")
    with open(target, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print("rooms:", len(rooms), "->", os.path.relpath(target, ROOT))
    for room in rooms:
        print(" ", room["id"], room["title"], "| portals:", [(p["kind"], p["target"]) for p in room["portals"]])
    for item in skipped:
        print("  skipped:", item)


if __name__ == "__main__":
    main()
