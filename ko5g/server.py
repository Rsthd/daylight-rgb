"""HTTP API for the Ko5G display.  Run:  .venv/bin/python -m ko5g.server --display <display-ip> [--port 8080]

Serves web/ at /  and JSON endpoints under /api/ (see README.md).
"""
from __future__ import annotations

import argparse
import base64
import contextlib
import io
import json
import os
import re
import socket
import threading
import time
import traceback
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from PIL import Image

from . import Display, MODES
from . import frames as fr
from . import projects
from . import wifi
from . import artnet_service

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "web")
SCENES = os.path.join(ROOT, "scenes")
NAME_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def _scene_path(name: str) -> str:
    if not NAME_RE.match(name):
        raise ValueError("invalid name (allowed: letters, digits, _ and -)")
    return os.path.join(SCENES, f"{name}.scene.json")


def scenes_api(method: str, parts: list, body):
    """/api/scenes[/<name>[/play]]"""
    from .scene import Renderer, SceneError
    if len(parts) == 0 and method == "GET":
        out = []
        for fn in sorted(os.listdir(SCENES)) if os.path.isdir(SCENES) else []:
            if fn.endswith(".scene.json"):
                try:
                    with open(os.path.join(SCENES, fn), encoding="utf-8") as f:
                        doc = json.load(f)
                    kind = doc.get("kind") or ("text" if list(doc.get("sprites", {})) == ["text"] else "animation")
                    out.append({"name": fn[:-11], "title": doc.get("title", fn[:-11]), "kind": kind,
                                "scenes": len(doc.get("scenes", [])),
                                "frames": sum(int(s.get("frames", 0)) for s in doc.get("scenes", []))})
                except (OSError, ValueError):
                    out.append({"name": fn[:-11], "error": "unreadable"})
        return {"scenes": out}
    name = parts[0] if parts else ""
    path = _scene_path(name)
    if len(parts) == 1 and method == "GET":
        with open(path, encoding="utf-8") as f:
            return {"scene": json.load(f)}
    if len(parts) == 1 and method == "POST":
        Renderer(body)  # validates format/version
        for sc in body.get("scenes", []):
            if int(sc.get("frames", 0)) <= 0 or "layers" not in sc:
                raise SceneError("each scene needs frames > 0 and layers")
        os.makedirs(SCENES, exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(body, f, ensure_ascii=False, indent=1)
        return {"saved": name}
    if len(parts) == 1 and method == "DELETE":
        os.remove(path)
        return {"deleted": name}
    if len(parts) == 2 and parts[1] == "play" and method == "POST":
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
        _step("Bilder werden berechnet")
        return {"composition": display.play_scene(doc, progress=_sent, log=lambda *_: None).to_dict()}
    raise KeyError("/api/scenes/" + "/".join(parts))
LOCK = threading.Lock()          # the controller handles one connection at a time
display: Display | None = None
ALLOW_REMOTE_GENERATE = False    # /api/generate runs the Claude CLI at the user's expense: localhost only
MODEL_RE = re.compile(r"^[a-z][a-z0-9.\-\[\]]{0,63}$")


PROGRESS = {"id": 0, "active": False, "text": "", "spot": 0, "frame": 0, "frames": 0, "error": None, "start": 0.0}


ARTNET: artnet_service.Service | None = None
LAST_CHECK = None   # result of the last time the sign was needed: {ok, error, at}


def _step(text: str, spot: int = 0, frame: int = 0, frames: int = 0):
    PROGRESS.update(text=text, spot=spot, frame=frame, frames=frames)


def _sent(spot: int, i: int, n: int):
    if i == n:
        _step("Display speichert")
    else:
        _step("Übertragen", spot, i, n)


STORED_PATH = os.path.expanduser("~/.config/ko5g/stored.json")
# SD card of the tested sign as shown in its web interface; sizes here are the bytes sent to it
CAPACITY = 916_000_000
MAX_FRAMES_PER_SPOT, MAX_SPOTS = 65535, 512
_SIZES: dict = {}   # (path, mtime) -> [(name, pictures, bytes)] per content


def _measure(name: str) -> list:
    """Render a library file the way it would be sent, without sending it."""
    from .frames import build_spot, merge_frames, rle_encode
    from .scene import Renderer, load, to_spots
    path = _scene_path(name)
    key = (path, os.path.getmtime(path))
    if key not in _SIZES:
        doc = load(path)
        if display._cfg is not None:
            _SIZES[key] = [(s["name"], len(s["frames"]), sum(map(len, s["frames"]))) for s in to_spots(doc, display._cfg)[0]]
        else:       # configuration not read yet: compress the pictures in plain order, nearly the same size
            r, out = Renderer(doc), []
            for i, sc in enumerate(doc["scenes"]):
                pictures = merge_frames(r.frames(sc), r.duration_units(sc))
                size = sum(8 + min(len(im.tobytes()), len(rle_encode(im.tobytes()))) for im, _ in pictures)
                out.append((sc.get("name", f"Szene {i + 1}"), len(pictures), size))
            return out
    return _SIZES[key]


def _estimate(names: list) -> dict:
    missing = [n for n in names if not os.path.exists(_scene_path(n))]
    contents = [c for n in names if n not in missing for c in _measure(n)]
    size = sum(c[2] for c in contents)
    problems = []
    if missing:
        problems.append("nicht mehr in der Bibliothek: " + ", ".join(missing))
    if size > CAPACITY:
        problems.append("größer als der Speicher")
    if len(contents) > MAX_SPOTS:
        problems.append(f"mehr als {MAX_SPOTS} Inhalte")
    if any(c[1] > MAX_FRAMES_PER_SPOT for c in contents):
        problems.append(f"ein Inhalt hat mehr als {MAX_FRAMES_PER_SPOT} Bilder")
    notes = ["das Lichtpult erreicht nur die Inhalte 1 bis 255"] if len(contents) > 255 else []
    return {"contents": len(contents), "frames": sum(c[1] for c in contents), "bytes": size, "capacity": CAPACITY,
            "fits": not problems, "problems": problems, "notes": notes}


CURRENT = None   # what this server last switched to: {content, frame, hold, source, at}


def _now_showing(content: int, frame: int = 0, hold: bool = False, source: str = "Art-Net"):
    global CURRENT
    CURRENT = {"content": content, "frame": frame, "hold": hold, "source": source, "at": time.time()}


def _show(content: int) -> dict:
    """Switch the sign to one of its stored contents (chosen in the web page)."""
    if not wifi.reachable(display.conn.host):   # say why, instead of "timed out" after many seconds
        raise ValueError(f"Display unter {display.conn.host} nicht erreichbar. Kabel prüfen; nach dem Umstecken "
                         "braucht der Computer wieder seine Adresse im Netz des Displays.")
    count = len(_stored()["items"]) or display.conn.read_composition().to_dict()["spot_count"]
    if not 1 <= content <= count:
        raise ValueError(f"Inhalt {content} gibt es nicht (1 bis {count})")
    display.conn.change_comp_mode(MODES["manual_spots"], count)
    reply = display.goto(content - 1, 0)
    if reply[:2] != b"\xaa\xaa":
        raise ValueError(f"Das Display hat den Wechsel nicht bestätigt ({reply[:2].hex(' ') or 'keine Antwort'})")
    if ARTNET:
        ARTNET.overridden()
    _now_showing(content, source="Website")
    return {"current": CURRENT}


def _remember(spots: list):
    """The sign cannot be read back, so note what was sent, with a small picture per content."""
    items = []
    for spot in spots:
        images, png = spot.get("images") or [], None
        if images:
            buf = io.BytesIO()
            images[len(images) // 3].save(buf, "PNG")
            png = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()
        items.append({"title": spot.get("name", "Spot"), "frames": len(spot.get("frames", [])),
                      "bytes": sum(map(len, spot.get("frames", []))), "png": png})
    _now_showing(1, source="Upload")
    try:
        os.makedirs(os.path.dirname(STORED_PATH), exist_ok=True)
        with open(STORED_PATH, "w", encoding="utf-8") as f:
            json.dump({"at": time.time(), "items": items}, f)
    except OSError as e:
        print(f"could not note the stored content: {e}")


def _stored() -> dict:
    try:
        with open(STORED_PATH, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {"at": 0, "items": []}


def _checked(error):
    global LAST_CHECK
    LAST_CHECK = {"ok": error is None, "error": error, "at": time.time()}


def _wifi_log(message: str):
    print(message, flush=True)
    _step(message.replace("Wi-Fi: joining", "WLAN: verbinde mit").replace("Wi-Fi: back to", "WLAN: zurück zu")
          if "joining" in message or "back to" in message else "WLAN: zurück ins vorherige Netz")


def _network() -> dict:
    """What the status screen shows. Never touches the display while it is busy."""
    host = display.conn.host
    local_ip = target = None
    try:
        target = socket.gethostbyname(host)
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:   # sends nothing, only picks the route
            s.connect((target, 2101))
            local_ip = s.getsockname()[0]
    except OSError:
        pass
    busy, reachable = PROGRESS["active"], False
    # another short request (e.g. /api/status) may hold the lock: wait for it instead of calling that "busy"
    if not busy and LOCK.acquire(timeout=5):
        try:
            reachable = wifi.reachable(host)
        finally:
            LOCK.release()
    else:
        busy = True
    same = bool(local_ip and target) and local_ip.rsplit(".", 1)[0] == target.rsplit(".", 1)[0]
    return {"host": host, "local_ip": local_ip, "same_subnet": same, "reachable": reachable,
            "busy": busy, "wifi": wifi.public(), "last_check": LAST_CHECK}


def _spot_from_rgb(spot: dict) -> dict:
    cfg = display.config
    images, durations = [], []
    for i, f in enumerate(spot.get("frames", [])):
        raw = base64.b64decode(f["rgb"])
        if len(raw) != cfg.width * cfg.height * 3:
            raise ValueError(f"frame {i}: expected {cfg.width * cfg.height * 3} bytes, got {len(raw)}")
        images.append(Image.frombytes("RGB", (cfg.width, cfg.height), raw))
        durations.append(int(f.get("duration", 100)))
    if not images:
        raise ValueError("spot without frames")
    return fr.build_spot(cfg, images, durations, spot.get("name", "Spot"))


def api(path: str, body: dict, method: str = "POST"):
    d = display
    if path == "/api/scenes" or path.startswith("/api/scenes/"):
        return scenes_api(method, [p for p in path[len("/api/scenes"):].split("/") if p], body)
    if path == "/api/scene/play" and method == "POST":
        _step("Bilder werden berechnet")
        return {"composition": d.play_scene(body, progress=_sent, log=lambda *_: None).to_dict()}
    if path == "/api/estimate" and method == "POST":
        return _estimate(body["names"])
    if path == "/api/show" and method == "POST":
        return _show(int(body["content"]))
    if path == "/api/projects":
        if method == "POST":
            return {"projects": projects.save(body.get("name", ""), body.get("scenes"),
                                              lambda n: bool(NAME_RE.match(n)) and os.path.exists(_scene_path(n)))}
        return {"projects": projects.load()}
    if path == "/api/projects/delete":
        return {"projects": projects.delete(body.get("name", ""))}
    if path == "/api/artnet/load":
        from .scene import load, to_spots
        _step("Bilder werden berechnet")
        spots = []
        missing = [n for n in body["names"] if not os.path.exists(_scene_path(n))]
        if missing:
            raise ValueError("nicht mehr in der Bibliothek: " + ", ".join(missing))
        for name in body["names"]:
            spots += to_spots(load(_scene_path(name)), d.config)[0]
        if not spots:
            raise ValueError("nichts ausgewählt")
        d.upload(spots, "manual_spots", progress=_sent, log=lambda *_: None)
        return {"contents": [s["name"] for s in spots]}
    if path == "/api/wifi/test":
        if not wifi.load()["enabled"]:
            raise ValueError("Der WLAN-Wechsel ist ausgeschaltet")
        _step("Display gefunden")
        return {}
    if path == "/api/status":
        if not wifi.reachable(d.conn.host):   # answer quickly instead of running into long timeouts
            return {"offline": True, **({"config": d._cfg.to_dict()} if d._cfg else {})}
        return d.info()
    if path == "/api/upload":
        spots = [_spot_from_rgb(s) for s in body["spots"]]
        comp = d.upload(spots, body.get("mode", "manual_spots"), body.get("params"), progress=_sent,
                        log=lambda *_: None)
        return {"composition": comp.to_dict()}
    if path == "/api/text":
        spot = d.make_text_spot(body["text"], color=body.get("color", "ff0000"),
                                background=body.get("background", "000000"), scroll=bool(body.get("scroll")),
                                layout=body.get("layout", "panels"), step=int(body.get("step", 1)),
                                duration=body.get("duration"))
        return {"composition": d.upload([spot], progress=_sent, log=lambda *_: None).to_dict()}
    if path == "/api/datetime":
        d.set_time()
        return {}
    if path == "/api/brightness":
        level = int(body["level"])
        if not 0 <= level <= 11:
            raise ValueError("level 0..11")
        block = bytearray(d.conn.read_config().brightness)
        block[0:168] = bytes([level]) * 168
        d.conn.write_brightness_block(bytes(block))
        return {"experimental": True}
    if path == "/api/mode":
        d.set_mode(body["mode"], body.get("params"), body.get("disabled"))
        return {"composition": d.conn.read_composition().to_dict()}
    if path == "/api/switch":
        action = body["action"]
        fn = {"next_spot": d.next_spot, "prev_spot": d.prev_spot, "next_frame": d.next_frame,
              "prev_frame": d.prev_frame}.get(action)
        r = fn() if fn else d.goto(int(body.get("spot", 1)), int(body.get("frame", 1)))
        return {"reply": r[:8].hex(" ")}
    raise KeyError(path)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=WEB, **kw)

    def _json(self, code: int, obj: dict):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _handle_api(self, body, method="POST"):
        try:
            path = self.path.split("?")[0]
            # library file access never talks to the display, so it must not wait behind a slow device request
            library = (path in ("/api/scenes", "/api/projects", "/api/projects/delete", "/api/estimate")
                       or path.startswith("/api/scenes/")) and not path.endswith("/play")
            uploads = method == "POST" and (path in ("/api/upload", "/api/text", "/api/scene/play", "/api/wifi/test",
                                                      "/api/artnet/load")
                                            or path.startswith("/api/scenes/") and path.endswith("/play"))
            if path == "/api/progress":
                result = {**PROGRESS, "seconds": time.time() - PROGRESS["start"]}
            elif path == "/api/stored":
                result = {**_stored(), "current": CURRENT, "capacity": CAPACITY}
            elif path == "/api/network":
                result = _network()
            elif path == "/api/wifi":
                result = self._wifi(body, method)
            elif path == "/api/artnet":
                if method == "POST":
                    self._only_local()
                result = ARTNET.save(body) if method == "POST" else ARTNET.state()
            else:
                with contextlib.nullcontext() if library else LOCK:
                    if not uploads:
                        result = api(path, body, method)
                    else:
                        PROGRESS.update(id=PROGRESS["id"] + 1, active=True, error=None, start=time.time())
                        _step("Vorbereiten")
                        try:
                            if not wifi.load()["enabled"] and not wifi.reachable(display.conn.host, timeout=5):
                                raise wifi.WifiError("Display nicht erreichbar. Verbinde den Computer mit dem WLAN des "
                                                     "Displays oder schalte unter Status den WLAN-Wechsel ein.")
                            with wifi.session(display.conn.host, log=_wifi_log):
                                result = api(path, body, method)
                            _checked(None)
                            if ARTNET and path != "/api/wifi/test":
                                ARTNET.content_changed()
                        except Exception as e:
                            _checked(str(e))
                            PROGRESS["error"] = str(e)
                            raise
                        finally:
                            PROGRESS["active"] = False
            self._json(200, {"ok": True, **result})
        except FileNotFoundError:
            self._json(404, {"ok": False, "error": "not found"})
        except KeyError as e:
            self._json(404 if str(e).strip("'").startswith("/api") else 400, {"ok": False, "error": f"missing {e}"})
        except Exception as e:  # noqa: BLE001 - report every device/protocol error to the client
            traceback.print_exc()
            self._json(500, {"ok": False, "error": str(e)})

    def _only_local(self):
        """Settings of this computer: only from this computer, and only as real JSON
        (other web sites cannot send that content type without permission)."""
        if self.client_address[0] not in ("127.0.0.1", "::1") or \
                not self.headers.get("Content-Type", "").startswith("application/json"):
            raise PermissionError("Einstellungen nur von diesem Computer aus änderbar")

    def _wifi(self, body, method):
        if method != "POST":
            return wifi.public()
        self._only_local()
        return wifi.save(body)

    def end_headers(self):
        # always revalidate: a cached app.js next to a new index.html leaves parts of the page dead
        self.send_header("Cache-Control", "no-cache")
        if self.path.split("?")[0] in ("/", "/index.html"):
            self.send_header("Clear-Site-Data", '"cache"')   # drop files cached before no-cache was sent
        super().end_headers()

    def log_request(self, code="-", size="-"):
        quiet = self.path.startswith(("/api/progress", "/api/network")) or self.command == "GET" and self.path in ("/api/artnet", "/api/stored")
        if not quiet:   # polled all the time
            super().log_request(code, size)

    def do_GET(self):
        if self.path.startswith("/api/"):
            return self._handle_api({}, "GET")
        if self.path.split("?")[0] in ("/", "/index.html"):
            del self.headers["If-Modified-Since"]   # always a full answer, so the header above takes effect
        return super().do_GET()

    def do_DELETE(self):
        if not self.path.startswith("/api/"):
            return self._json(404, {"ok": False, "error": "not found"})
        return self._handle_api({}, "DELETE")

    def do_POST(self):
        if not self.path.startswith("/api/"):
            return self._json(404, {"ok": False, "error": "not found"})
        n = int(self.headers.get("Content-Length", 0) or 0)
        try:
            body = json.loads(self.rfile.read(n) or b"{}")
        except json.JSONDecodeError as e:
            return self._json(400, {"ok": False, "error": f"bad JSON: {e}"})
        if self.path.split("?")[0] == "/api/generate":
            return self._generate(body)
        return self._handle_api(body, "POST")

    def _generate(self, body):
        """POST /api/generate {prompt, scene?, model?} -> {scene, attempts, cost_usd, seconds, frames}.
        Runs outside LOCK (a CLI call takes up to minutes) and never talks to the display."""
        from .ai import GenerateError, generate
        if not ALLOW_REMOTE_GENERATE and self.client_address[0] not in ("127.0.0.1", "::1", "::ffff:127.0.0.1"):
            return self._json(403, {"ok": False, "error": "AI generation is only allowed from this computer "
                                                          "(start the server with --allow-remote-generate)"})
        model = body.get("model")
        if model is not None and not (isinstance(model, str) and MODEL_RE.match(model)):
            return self._json(400, {"ok": False, "error": "invalid model name"})
        current = body.get("scene")
        if current is not None and not isinstance(current, dict):
            return self._json(400, {"ok": False, "error": "scene must be an object"})
        try:
            with LOCK:  # short: the config may be read from the device on first access
                cfg = display.config
                panels, width, height = cfg.panels(), cfg.width, cfg.height
            res = generate(str(body.get("prompt", "")), current, panels, width, height, model=model)
            self._json(200, {"ok": True, **res})
        except GenerateError as e:
            self._json(409 if str(e).startswith("busy") else 422, {"ok": False, "error": str(e)})
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            self._json(500, {"ok": False, "error": str(e)})


def main():
    global display
    ap = argparse.ArgumentParser()
    ap.add_argument("--display", default=os.environ.get("KO5G_HOST"),
                    help="display IP or host name (default: $KO5G_HOST)")
    ap.add_argument("--bind", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--allow-remote-generate", action="store_true",
                    help="allow /api/generate (Claude CLI, costs money) from other computers, not only localhost")
    a = ap.parse_args()
    global ALLOW_REMOTE_GENERATE, ARTNET
    ALLOW_REMOTE_GENERATE = a.allow_remote_generate
    if not a.display:
        ap.error("no display address: use --display <ip> or set KO5G_HOST")
    display = Display(a.display)
    os.makedirs(WEB, exist_ok=True)
    display.on_stored = _remember
    ARTNET = artnet_service.Service(display, LOCK, on_shown=_now_showing)
    print(f"ko5g API on http://{a.bind}:{a.port}  ->  display {a.display}")
    ThreadingHTTPServer((a.bind, a.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
