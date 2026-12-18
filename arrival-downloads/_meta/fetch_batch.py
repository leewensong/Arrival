#!/usr/bin/env python3
"""读取一批空间清单（由内置浏览器在已登录页面内读取），把每个空间的素材下载到工作区。

用法: python3 fetch_batch.py <batch.json>
清单格式: [{"roomId","room","title","privacy","entityCount","types","urls":[...],"jsonGzB64"}]
"""
import base64
import gzip
import json
import os
import sys
import time
import urllib.parse
import urllib.request

UA = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"}
ALLOWED_HOSTS = {"ugc.arrival.space", "dzrmwng2ae8bq.cloudfront.net"}
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def slug(title, room_id):
    bad = set('/\\:*?"<>|')
    s = "".join("_" if (c in bad or c.isspace()) else c for c in (title or "").strip())
    s = s.strip("._")
    return room_id + "__" + s if s else room_id


def fetch(url, dst, tries=4):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=300) as r, open(dst + ".part", "wb") as f:
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    f.write(chunk)
            os.replace(dst + ".part", dst)
            return os.path.getsize(dst), None
        except Exception as e:
            last = e
            time.sleep(2 * (i + 1))
    return 0, str(last)


def main(payload_path):
    with open(payload_path, encoding="utf-8") as f:
        batch = json.load(f)
    summary = []
    for sp in batch:
        name = slug(sp.get("title"), sp["roomId"])
        d = os.path.join(ROOT, "spaces", name)
        os.makedirs(os.path.join(d, "files"), exist_ok=True)
        space = json.loads(gzip.decompress(base64.b64decode(sp["jsonGzB64"])).decode("utf-8"))
        meta = {
            "source": "arrival.space",
            "account": {"id": "58554684", "uniqueName": "wensong-li", "name": "FXGVR"},
            "roomId": sp["roomId"],
            "room": sp.get("room"),
            "title": sp.get("title"),
            "privacy": sp.get("privacy"),
            "entityCount": sp.get("entityCount"),
            "entityTypes": sp.get("types"),
            "assetUrls": sp.get("urls"),
            "space": space,
        }
        with open(os.path.join(d, "space.json"), "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False, indent=2)
        files = []
        total = 0
        used = set()
        for u in sp.get("urls", []):
            host = urllib.parse.urlparse(u).netloc
            base = u.rsplit("/", 1)[-1].split("?")[0] or "file"
            if base in used:
                base = str(len(used)) + "_" + base
            used.add(base)
            if host not in ALLOWED_HOSTS:
                files.append({"url": u, "file": None, "bytes": 0, "error": "host not in allowlist: " + host})
                continue
            dst = os.path.join(d, "files", base)
            if os.path.exists(dst) and os.path.getsize(dst) > 0:
                size, err = os.path.getsize(dst), None
            else:
                size, err = fetch(u, dst)
            files.append({"url": u, "file": base, "bytes": size, "error": err})
            total += size
        with open(os.path.join(d, "download-report.json"), "w", encoding="utf-8") as f:
            json.dump({"space": name, "bytes": total, "files": files}, f, ensure_ascii=False, indent=2)
        no_seo = sum(x["bytes"] for x in files if not x["file"] or "_SEO." not in x["file"])
        summary.append({
            "space": name,
            "title": sp.get("title"),
            "files": len(files),
            "failed": [x["file"] or x["url"] for x in files if x["error"]],
            "bytes": total,
            "mib_without_seo": round(no_seo / 1048576, 1),
        })
    print(json.dumps(summary, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main(sys.argv[1])
