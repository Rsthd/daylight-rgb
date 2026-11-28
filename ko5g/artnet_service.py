"""The Art-Net bridge inside ko5g.server, configured in the web page.

Settings: ~/.config/ko5g/artnet.json. Net/subnet/universe form the Art-Net port address.
"""
from __future__ import annotations

import json
import os
import socket
import threading
import time

from . import artnet

PATH = os.path.expanduser("~/.config/ko5g/artnet.json")
DEFAULTS = {"enabled": False, "net": 0, "subnet": 0, "universe": 0, "address": 1, "source": ""}
RANGES = {"net": (0, 127), "subnet": (0, 15), "universe": (0, 15), "address": (1, 513 - artnet.CHANNELS)}


def load() -> dict:
    try:
        with open(PATH, encoding="utf-8") as f:
            return {**DEFAULTS, **json.load(f)}
    except (OSError, ValueError):
        return dict(DEFAULTS)


def validate(new: dict) -> dict:
    s = {"enabled": bool(new.get("enabled")), "source": str(new.get("source", "")).strip()}
    for key, (lo, hi) in RANGES.items():
        v = int(new.get(key, DEFAULTS[key]))
        if not lo <= v <= hi:
            raise ValueError(f"{key}: {lo} bis {hi}")
        s[key] = v
    if s["source"]:
        socket.inet_aton(s["source"])
    return s


def port_address(s: dict) -> int:
    return s["net"] << 8 | s["subnet"] << 4 | s["universe"]


class Service:
    def __init__(self, display, lock: threading.Lock, port: int = artnet.ARTNET_PORT, on_shown=None):
        self.on_shown = on_shown          # callback(content, frame, hold) after the console switched
        self.display, self.lock, self.port = display, lock, port
        self.settings = load()
        self._stop = None
        self._reset()
        if self.settings["enabled"]:
            self.start()

    def _reset(self):
        self.bridge, self.values, self.last, self.sender, self.packets, self.message = None, None, 0.0, "", 0, ""
        self._retry = 0.0
        self._handled = None              # last console state that has been carried out

    def save(self, new: dict) -> dict:
        s = validate(new)
        os.makedirs(os.path.dirname(PATH), exist_ok=True)
        with open(PATH, "w", encoding="utf-8") as f:
            json.dump(s, f)
        self.stop()
        self.settings = s
        self._reset()
        if s["enabled"]:
            self.start()
        return self.state()

    def state(self) -> dict:
        return {"settings": self.settings, "port_address": port_address(self.settings), "running": self._stop is not None,
                "values": self.values, "age": time.time() - self.last if self.last else None, "sender": self.sender,
                "packets": self.packets, "message": self.message,
                "spots": len(self.bridge.frames) if self.bridge else None}

    def content_changed(self):
        """Something else was uploaded: ask the sign again, then apply what the console says."""
        self.bridge = self._handled = None

    def overridden(self):
        """The web page switched the sign: the console takes over again with its next change."""
        if self.bridge:
            self.bridge.shown = self.bridge.hold = None

    def _log(self, message: str):
        self.message = message
        print(f"Art-Net: {message}", flush=True)

    def start(self):
        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            if hasattr(socket, "SO_REUSEPORT"):
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
            sock.bind(("", self.port))
            sock.settimeout(0.02)
        except OSError as e:
            self._log(f"Port {self.port} nicht verfügbar: {e}")
            return
        self._stop = threading.Event()
        threading.Thread(target=self._run, args=(sock, self._stop), daemon=True).start()

    def stop(self):
        if self._stop:
            self._stop.set()
            self._stop = None
            time.sleep(0.1)

    def _run(self, sock, stop):
        wanted, since = None, 0.0
        applier = threading.Thread(target=self._apply, args=(stop, lambda: (wanted, since)), daemon=True)
        applier.start()                       # separate, so a slow sign never blocks receiving
        with sock:
            while not stop.is_set():
                try:
                    packet, (sender, _) = sock.recvfrom(2048)
                except OSError:
                    continue
                got = artnet.parse_artnet(packet)
                s = self.settings
                if not got or got[0] != port_address(s) or s["source"] not in ("", sender):
                    continue
                state = artnet.decode(got[1], s["address"])
                if not state:
                    continue
                self.last, self.sender, self.packets = time.time(), sender, self.packets + 1
                self.values = list(got[1][s["address"] - 1:s["address"] - 1 + artnet.CHANNELS])
                if state != wanted:
                    wanted, since = state, time.time()

    def _apply(self, stop, current):
        while not stop.is_set():
            time.sleep(0.01)
            wanted, since = current()
            if wanted is None or wanted == self._handled or time.time() < max(self._retry, since + 0.06):
                continue
            if wanted[0] == 0:                # "leave it as it is"
                self._handled = wanted
                continue
            try:
                with self.lock:
                    if self.bridge is None:
                        self.bridge = artnet.Bridge(self.display, log=self._log)
                    self.bridge.wanted, self.bridge.changed = wanted, since
                    before = self.bridge.shown
                    self.bridge.step()
                    shown = self.bridge.shown
                    if shown != before and shown and len(shown) == 3 and self.on_shown:
                        self.on_shown(shown[0] + 1, shown[1], shown[2])
                    self._handled = wanted
            except Exception as e:  # noqa: BLE001 - keep listening, try again later
                self._log(f"Display: {e}")
                self.bridge, self._retry = None, time.time() + 3
