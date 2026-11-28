"""Art-Net / sACN bridge: a lighting console switches between the contents stored on the sign.

    python -m ko5g.artnet --load scenes/a.scene.json scenes/b.scene.json   # store spots, then listen
    python -m ko5g.artnet                                                  # listen only

Four DMX channels (fixture file: fixtures/, made by tools/make_gdtf.py):
    1     content   0 = leave as it is, n = spot n
    2     mode      0-127 play the spot, 128-255 hold one frame
    3+4   frame     16 bit, frame to hold (0 = first)

The controller cannot stream, so pixels, colours and dimming are not controllable.
"""
from __future__ import annotations

import argparse
import select
import socket
import struct
import threading
import time

from . import Display, MODES

ARTNET_PORT, SACN_PORT = 6454, 5568
CHANNELS = 4


def parse_artnet(p: bytes):
    """ArtDMX -> (port address, dmx data) or None."""
    if len(p) < 18 or p[:8] != b"Art-Net\0" or p[8:10] != b"\x00\x50":
        return None
    n = int.from_bytes(p[16:18], "big")
    return p[14] | (p[15] & 0x7F) << 8, p[18:18 + n]


def parse_sacn(p: bytes):
    """E1.31 data packet -> (universe, dmx data) or None."""
    if len(p) < 126 or p[4:13] != b"ASC-E1.17" or p[112] & 0xC0 or p[125] != 0:
        return None                      # preview data, end of stream or not dimmer data
    n = int.from_bytes(p[123:125], "big") - 1
    return int.from_bytes(p[113:115], "big"), p[126:126 + n]


def decode(data: bytes, address: int):
    """DMX slice -> (content, hold, frame) or None if the universe is too short."""
    d = data[address - 1:address - 1 + CHANNELS]
    if len(d) < CHANNELS:
        return None
    return d[0], d[1] >= 128, d[2] << 8 | d[3]


class Bridge:
    def __init__(self, display: Display, log=print):
        self.display, self.log = display, log
        comp = display.conn.read_composition().to_dict()
        self.frames = comp["frames_per_spot"]
        self.wanted, self.changed = None, 0.0
        self.shown, self.hold = None, None

    def want(self, state):
        if state != self.wanted:
            self.wanted, self.changed = state, time.time()

    def step(self, settle: float = 0.06):
        """Bring the sign to the wanted state; only the newest state counts."""
        if self.wanted is None or time.time() - self.changed < settle:
            return
        content, hold, frame = self.wanted
        if content == 0:
            return
        spot = content - 1
        if spot >= len(self.frames):
            if self.shown != ("missing", content):
                self.log(f"content {content}: the sign only holds {len(self.frames)} spot(s)")
                self.shown = ("missing", content)
            return
        frame = min(frame, self.frames[spot] - 1) if hold else 0
        if (spot, frame, hold) == self.shown:
            return
        t0 = time.time()
        if hold != self.hold:
            # not display.set_mode(): that reads the large composition again before every change
            self.display.conn.change_comp_mode(MODES["manual_frames" if hold else "manual_spots"], len(self.frames))
            self.hold = hold
        reply = self.display.goto(spot, frame)
        self.shown = (spot, frame, hold)
        self.log(f"spot {spot + 1} {'hold frame ' + str(frame) if hold else 'play'}: "
                 f"reply {reply[:2].hex(' ') or 'nothing'} after {(time.time() - t0) * 1000:.0f} ms")


def open_sockets(universe_sacn: int, interface: str, artnet_port=ARTNET_PORT, sacn_port=SACN_PORT):
    socks = {}
    for port, parse in ((artnet_port, parse_artnet), (sacn_port, parse_sacn)):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if hasattr(socket, "SO_REUSEPORT"):
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
        s.bind(("", port))
        socks[s] = parse
        if parse is parse_sacn:
            group = socket.inet_aton(f"239.255.{universe_sacn >> 8}.{universe_sacn & 255}")
            try:
                s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP,
                             struct.pack("4s4s", group, socket.inet_aton(interface)))
            except OSError as e:
                print(f"sACN multicast not available ({e}); unicast still works")
    return socks


def listen(socks: dict, bridge: Bridge, universes: dict, address: int, stop: threading.Event):
    while not stop.is_set():
        for s in select.select(list(socks), [], [], 0.2)[0]:
            parse = socks[s]
            got = parse(s.recv(2048))
            if got and got[0] == universes[parse]:
                state = decode(got[1], address)
                if state:
                    bridge.want(state)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--display", help="display IP (default: $KO5G_HOST)")
    ap.add_argument("--load", nargs="+", metavar="SCENE", help="store these scene files first (replaces the content)")
    ap.add_argument("--artnet-universe", type=int, default=0, help="Art-Net port address, 0 = first")
    ap.add_argument("--sacn-universe", type=int, default=1)
    ap.add_argument("--address", type=int, default=1, help="DMX start address, 1-509")
    ap.add_argument("--interface", default="0.0.0.0", help="own IP in the lighting network (sACN multicast)")
    a = ap.parse_args(argv)
    if not 1 <= a.address <= 513 - CHANNELS:
        ap.error("address out of range")
    display = Display(a.display)

    if a.load:
        from .scene import load, to_spots
        spots = []
        for path in a.load:
            spots += to_spots(load(path), display.config)[0]
        display.upload(spots, "manual_spots")
        for i, s in enumerate(spots):
            print(f"content {i + 1}: {s['name']}")

    bridge = Bridge(display)
    socks = open_sockets(a.sacn_universe, a.interface)
    stop = threading.Event()
    threading.Thread(target=listen, daemon=True, args=(
        socks, bridge, {parse_artnet: a.artnet_universe, parse_sacn: a.sacn_universe}, a.address, stop)).start()
    print(f"{len(bridge.frames)} spot(s) on the sign. Listening: Art-Net {a.artnet_universe}, "
          f"sACN {a.sacn_universe}, address {a.address}. Ctrl+C ends.")
    try:
        while True:
            try:
                bridge.step()
            except Exception as e:  # noqa: BLE001 - a show must go on: report and try again
                print(f"sign: {e}; retrying")
                bridge.shown = bridge.hold = None
                time.sleep(1)
            time.sleep(0.01)
    except KeyboardInterrupt:
        stop.set()


if __name__ == "__main__":
    main()
