# Hardware and network setup

## The display

The project was developed with an RGB Technology colour LED sign:

| Item | Tested device |
|---|---|
| Controller | product "Ko5G", hardware "GIGG", firmware 01.25 |
| Resolution | 288 x 16 px, 8-bit RGB |
| Physical layout | three separate panels driven by three ports: 128, 64 and 96 px wide |
| Modules | board type 4 (32 x 16 px, four 16 x 8 address fragments each) |
| Storage | SD card, 916 MB |
| Interfaces | 100 Mbit Ethernet, Wi-Fi (access point or client), web interface |
| Sensors | temperature, ambient light |

Other sizes and panel arrangements should work as long as the controller speaks the same protocol: all
geometry is read from the device configuration (`python -m ko5g status`).

## Connecting a computer

The controller has a fixed IP address and no DHCP server on its Ethernet port. Connect it directly to a
computer (a USB Ethernet adapter is fine) or to a switch, and give the computer a static address in the
same subnet.

macOS example (replace the service name and addresses with yours):

```sh
networksetup -listallnetworkservices          # find the adapter, e.g. "USB 10/100/1000 LAN"
sudo networksetup -setmanual "<service>" <computer-ip> <netmask>
```

Windows example (PowerShell as administrator):

```powershell
Get-NetAdapter                                # find the adapter, e.g. "Ethernet 2"
New-NetIPAddress -InterfaceAlias "<adapter>" -IPAddress <computer-ip> -PrefixLength 24
```

Alternatively: Settings → Network & internet → Ethernet → IP assignment → Edit → Manual.

`<computer-ip>` is a free address in the display's subnet (e.g. the display's address with a different
last number) and `<netmask>` usually `255.255.255.0` (prefix length 24).

Leave the router field empty so that the computer keeps using its normal connection for the internet.

Check the connection:

```sh
ping <display-ip>
nc -z <display-ip> 2101 && echo "data port open"
```

On Windows: `Test-NetConnection <display-ip> -Port 2101` (the data port is open if `TcpTestSucceeded`
is `True`).

If you don't know the display's address, look at the label or documentation of the installation, or ask
the installer. The controller also offers its own Wi-Fi access point; its settings are shown in the web
interface.

## Web interface

`http://<display-ip>/` (HTTP Basic authentication; the credentials are set by the installer). It shows
network settings, status (clock, temperature, ambient light, firmware) and the current mode, and lets you
change network settings, the password and the firmware. This project only reads from it (see
[protocol.md §10](protocol.md#10-web-interface-port-80)).

## Software

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
export KO5G_HOST=<display-ip>
.venv/bin/python -m ko5g status
```

On Windows (PowerShell):

```powershell
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
$env:KO5G_HOST = "<display-ip>"
.venv\Scripts\python -m ko5g status
```

`status` prints the size, the panels and the current composition. If it works, the setup is complete.

## Setting up another computer (Ethernet)

Starting from a fresh clone. Replace the placeholders as in [Connecting a computer](#connecting-a-computer).
Use an address for the computer that neither the display nor another computer on that link uses.

1. Get the project:

   ```sh
   git clone https://github.com/henriSchulz/daylight-rgb.git
   cd daylight-rgb
   python3 -m venv .venv
   .venv/bin/pip install -r requirements.txt
   ```

2. Plug in the cable and give the adapter a static address, without a router/gateway. First check
   whether it already has one in the display's subnet; the setting is kept, so this is only needed once
   per computer and adapter:

   | System | Check | Set (only if missing) |
   |---|---|---|
   | macOS | `networksetup -getinfo "<service>"` | `sudo networksetup -setmanual "<service>" <computer-ip> <netmask>` |
   | Linux | `ip -4 addr show <interface>` | `sudo ip addr add <computer-ip>/24 dev <interface>` (lasts until reboot) |
   | Windows | `Get-NetIPAddress -InterfaceAlias "<adapter>" -AddressFamily IPv4` | see below |

   An address starting with `169.254.` means the adapter has no static address yet: the display has no
   DHCP server, so Windows and macOS fall back to such an automatic address, which cannot reach the sign.

   On Windows, find the adapter with `Get-NetAdapter` (for example "Ethernet" for a USB Ethernet
   adapter) and run in a PowerShell **as administrator**:

   ```powershell
   New-NetIPAddress -InterfaceAlias "<adapter>" -IPAddress <computer-ip> -PrefixLength 24
   ```

   or use Settings → Network & internet → Ethernet → IP assignment → Edit → Manual, switch on IPv4 and
   enter `<computer-ip>` and the subnet mask `255.255.255.0`; leave gateway and DNS empty.

3. Check the connection. `status` should print the size of the sign:

   ```sh
   ping <display-ip>
   KO5G_HOST=<display-ip> .venv/bin/python -m ko5g status
   ```

   On Windows: `Test-NetConnection <display-ip> -Port 2101` must show `TcpTestSucceeded : True`. In a test
   on Windows 11 the ping failed although the data port was open, so trust the port test.

4. Start the server and open <http://127.0.0.1:8080>:

   ```sh
   KO5G_HOST=<display-ip> .venv/bin/python -m ko5g.server --bind 127.0.0.1
   ```

On Windows set the variable separately (PowerShell: `$env:KO5G_HOST = "<display-ip>"`) and use
`.venv\Scripts\python`. Tested on Windows 11 with a USB Ethernet adapter; not tested on Linux.

What a clone does not bring along:

- Wi-Fi switching settings are stored per computer in `~/.config/ko5g/`. Over Ethernet leave switching off.
- Switching Wi-Fi automatically and `tools/video.py` need macOS; the video tool also needs the Xcode
  command line tools.
- Generating animations needs the Claude CLI, installed and signed in ([ai-generation.md](ai-generation.md)).

