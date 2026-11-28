"""Optional (macOS): join the sign's Wi-Fi only while something is uploaded, then go back.

Settings live outside the repository in ~/.config/ko5g/wifi.json (readable by the user only).
macOS does not tell programs the name of the current network, so going back means joining the
configured return network, or else switching Wi-Fi off and on so that macOS picks a known one.
"""
from __future__ import annotations

import contextlib
import json
import os
import socket
import subprocess
import time

PATH = os.path.expanduser("~/.config/ko5g/wifi.json")
DEFAULTS = {"enabled": False, "ssid": "", "password": "", "return_ssid": "", "return_password": ""}


class WifiError(RuntimeError):
    pass


def load() -> dict:
    try:
        with open(PATH, encoding="utf-8") as f:
            return {**DEFAULTS, **json.load(f)}
    except (OSError, ValueError):
        return dict(DEFAULTS)


def public() -> dict:
    """Settings without the passwords."""
    s = load()
    return {"enabled": bool(s["enabled"]), "ssid": s["ssid"], "return_ssid": s["return_ssid"],
            "has_password": bool(s["password"]), "has_return_password": bool(s["return_password"])}


def save(new: dict) -> dict:
    s = load()
    s["enabled"] = bool(new.get("enabled"))
    for key, secret in (("ssid", "password"), ("return_ssid", "return_password")):
        name = str(new.get(key, s[key])).strip()
        if name != s[key]:
            s[secret] = ""                    # a password belongs to one network
        s[key] = name
        if new.get(secret):                   # empty field = keep the stored one
            s[secret] = str(new[secret])
    if s["enabled"] and not s["ssid"]:
        raise ValueError("Name des Schild-WLANs fehlt")
    os.makedirs(os.path.dirname(PATH), exist_ok=True)
    with open(os.open(PATH, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as f:
        json.dump(s, f)
    return public()


def reachable(host: str, port: int = 2101, timeout: float = 1.5) -> bool:
    try:
        socket.create_connection((host, port), timeout=timeout).close()
        return True
    except OSError:
        return False


def _run(*args: str) -> str:
    return subprocess.run(["networksetup", *args], capture_output=True, text=True, timeout=45).stdout


def _device() -> str:
    lines = _run("-listallhardwareports").splitlines()
    for i, line in enumerate(lines):
        if line.strip() == "Hardware Port: Wi-Fi":
            return lines[i + 1].split(":", 1)[1].strip()
    raise WifiError("kein WLAN-Adapter gefunden")


def _join(device: str, ssid: str, password: str) -> str:
    """networksetup exits with 0 even when joining fails; the text says why."""
    return _run("-setairportnetwork", device, ssid, *([password] if password else [])).strip()


def _wait(check, seconds: float) -> bool:
    end = time.time() + seconds
    while time.time() < end:
        if check():
            return True
        time.sleep(1)
    return False


def _online(device: str) -> bool:
    ip = subprocess.run(["ipconfig", "getifaddr", device], capture_output=True, text=True).stdout.strip()
    return bool(ip) and not ip.startswith("169.254.")


def _go_back(device: str, s: dict, host: str, log):
    if s["return_ssid"]:
        log(f"Wi-Fi: back to {s['return_ssid']}")
        _join(device, s["return_ssid"], s["return_password"])
        if _wait(lambda: _online(device), 15) and not reachable(host):
            return
        log("Wi-Fi: that did not work, switching Wi-Fi off and on")
    log("Wi-Fi: restarting to get back")
    _run("-setairportpower", device, "off")
    time.sleep(2)
    _run("-setairportpower", device, "on")
    if not _wait(lambda: _online(device), 25):
        log("Wi-Fi: not connected again yet, please check the Wi-Fi menu")
    elif reachable(host):
        log("Wi-Fi: macOS joined the sign's network again, please switch in the Wi-Fi menu")


@contextlib.contextmanager
def session(host: str, log=print):
    """Make the sign reachable for the duration of the block."""
    s = load()
    if not s["enabled"] or reachable(host):   # off, or already there (cable, same network)
        yield
        return
    device = _device()
    log(f"Wi-Fi: joining {s['ssid']}")
    try:
        message = _join(device, s["ssid"], s["password"])
        if not _wait(lambda: reachable(host), 30):
            raise WifiError(f"Schild unter {host} im WLAN {s['ssid']} nicht erreichbar. {message}".strip())
        yield
    finally:
        _go_back(device, s, host, log)
