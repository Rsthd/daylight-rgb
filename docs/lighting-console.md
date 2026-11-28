# Lighting console (grandMA3, Art-Net / sACN)

The sign has no DMX input and cannot stream. `python -m ko5g.artnet` is a bridge: you store the
contents on the sign before the show, and the console switches between them.

**Not yet tested with a console or on the sign.**

## In the web page

Start `ko5g.server` and open the tab **Art-Net**: switch the bridge on, set net, subnet, universe, start
address and optionally the only allowed sender, watch the incoming values, and load scenes onto the
sign. Settings are kept in `~/.config/ko5g/artnet.json`. Do not run the command line bridge at the same
time.

### Projects

A project is a named, ordered list of library animations. Put one together by clicking animations,
save it, and load it onto the sign with one click; the content numbers stay the same every time.
Projects are kept in `~/.config/ko5g/projects.json`.

## Prepare (command line instead)

```sh
KO5G_HOST=<display-ip> python -m ko5g.artnet --load scenes/race.scene.json scenes/walkers.scene.json
```

`--load` replaces everything on the sign. Each scene of each file becomes one content number, printed
in order. Without `--load` the bridge uses what is already stored.

## Fixture

Import `fixtures/daylight-rgb@Ko5G_Sign.gdtf` (rebuild it with `python tools/make_gdtf.py`) and patch it
with one DMX mode of four channels:

| Channel | Name | Values |
|---|---|---|
| 1 | Content | 0 = leave as it is, n = content n |
| 2 | Mode | 0-127 play, 128-255 hold one frame |
| 3 + 4 | Frame | 16 bit, frame to hold, 0 = first |

## Network

Send Art-Net or sACN to the computer that runs the bridge. Defaults: Art-Net port address 0
(`--artnet-universe`), sACN universe 1 (`--sacn-universe`), start address 1 (`--address`). The computer
needs a connection to the console and one to the sign.

The bridge prints how long the sign takes to answer each switch. Measure this before relying on it for
timed cues. Dimming, colours and pixel mapping are not possible.
