# Sentinela

A GNOME Shell extension for quick firewall management — switch between zones, build custom profiles, and inspect active network connections without leaving the desktop.

Built for **GNOME Shell 50 and 51** with the modern ES module extension API.

![Popup preview](screenshots/popup-grid.png)

---

## Features

- **Panel indicator** with live firewall status (safe / public / disabled / custom zone)
- **One-click switching** between `home` and `public` zones
- **Custom zones** with per-zone icon colors, allowed services, and arbitrary ports
- **firewalld and ufw** backends, with automatic detection and manual override
- **Network Monitor** companion app for inspecting local IPs, DNS, public IP, and active TCP/UDP sockets
- **Configuration file monitoring** — zones added externally via `zones.json` appear in the menu automatically
- **Per-zone service presets** for common workloads (web, SSH, databases, media servers, game streaming, WireGuard, Home Assistant, and more)

![Preferences preview](screenshots/preferences.png)

---

## Requirements

- **GNOME Shell 50 or 51**
- **firewalld** _or_ **ufw** installed and configured
- `pkexec` (polkit) available for privileged operations
- For the Network Monitor: `ip`, `ss`, and optionally `resolvectl` and `curl`

Sentinela does not bundle any binaries. All privileged operations are performed through `pkexec` with a clear polkit prompt.

---

## Installation

### From extensions.gnome.org

Once published, install directly from [extensions.gnome.org](https://extensions.gnome.org).

### From source (development)

```bash
git clone https://github.com/phaleixo/sentinela-phaleixo.dev.git
cd sentinela-phaleixo.dev
ln -s "$PWD" ~/.local/share/gnome-shell/extensions/sentinela@phaleixo.dev
```

Then restart GNOME Shell:

- **X11:** `Alt+F2` → `r` → Enter
- **Wayland:** log out and back in

Enable the extension:

```bash
gnome-extensions enable sentinela@phaleixo.dev
```

---

## Usage

### Panel menu

Click the Sentinela icon in the top bar to:

- See the current firewall state and active zone
- Switch to **Secure network (home)** or **Public network**
- Disable the firewall (not recommended — a confirmation is shown in the menu subtitle)
- Select any **custom zone** you created
- Open the **Network Monitor** or **Settings**

### Preferences

Open **Extensions → Sentinela → Settings** to:

- Adjust the polling interval (5–300 seconds)
- Force a specific firewall backend (`auto`, `firewalld`, `ufw`)
- Browse all available zones (built-in + custom)
- Create a custom zone with a name, icon color, services, and custom ports

### Custom zones

Custom zones are stored in:

```
$XDG_CONFIG_HOME/sentinela/zones.json
```

They are watched by the extension, so changes made by external tools or scripts appear in the menu within milliseconds — no need to reload.

Custom zone names are validated against `^[a-z0-9_-]{1,32}$` to keep them safe as `firewalld` zone names and `ufw` application profile names.

---

## Architecture

Sentinela is intentionally split into two parts.

### 1. The GNOME Shell extension (`extension.js`, `prefs.js`)

Runs inside the GNOME Shell process. It only handles the panel indicator, the popup menu, and the preferences window. **It never spawns long-running subprocesses** — all firewall state is queried via short, asynchronous `Gio.Subprocess` calls (`firewall-cmd`, `ufw`, `systemctl`) that return immediately.

### 2. The Network Monitor (`network-monitor.mjs`)

A standalone `Adw.Application` that displays network information. It is **not launched by the extension directly**. Instead:

1. On `enable()`, the extension writes a D-Bus service file to
   `$XDG_DATA_HOME/dbus-1/services/dev.phaleixo.sentinela.netmon.service`
2. When the user selects **Monitor network** from the menu, the extension calls the standard `org.freedesktop.Application.Activate` method on the session bus
3. The D-Bus daemon reads the `.service` file and starts
   `gjs -m network-monitor.mjs`
4. The monitor registers its name and shows its window
5. When the user closes the window, the process exits on its own

This follows the GNOME extensions review guidelines, which recommend **D-Bus activation** over launching external scripts from within the extension process. The lifecycle of the monitor is owned by the session bus, not by the Shell.

The `.service` file is removed automatically on `disable()`.

---

## Privacy

### Public IP lookup

The Network Monitor queries your **public IP address** from
[api.ipify.org](https://www.ipify.org/) or [ifconfig.me](https://ifconfig.me/),
whichever responds first. No other information is sent — the request is a
plain `GET` to a public endpoint, and only the returned IP string is
displayed locally.

**This request only happens while the Network Monitor window is open and
the user presses Refresh.** If you prefer to avoid external network calls
entirely, do not open the Network Monitor, or block those domains at the
DNS/firewall level.

No telemetry, no analytics, no data collection of any kind.

### Privileged operations

Firewall changes (switching zones, creating/deleting zones, enabling/disabling)
are executed through `pkexec`, which triggers a polkit authentication prompt.
The extension never runs anything as root silently.

---

## Configuration files

| Path | Purpose |
|---|---|
| `$XDG_CONFIG_HOME/sentinela/zones.json` | Custom zones (name → color, services) |
| `$XDG_DATA_HOME/dbus-1/services/dev.phaleixo.sentinela.netmon.service` | D-Bus activation file (auto-managed) |
| `org.gnome.shell.extensions.sentinela` (GSettings) | Extension preferences |

---

## Development

### Running the Network Monitor standalone

```bash
gjs -m network-monitor.mjs
```

### Testing D-Bus activation without the extension

```bash
# Ensure the .service file exists (created automatically on extension enable)
cat ~/.local/share/dbus-1/services/dev.phaleixo.sentinela.netmon.service

# Trigger activation
gdbus call --session \
  --dest dev.phaleixo.sentinela.netmon \
  --object-path /dev/phaleixo/sentinela/netmon \
  --method org.freedesktop.Application.Activate \
  {}
```

### Checking logs

```bash
# Extension logs (Shell process)
journalctl -f -o cat /usr/bin/gnome-shell | grep -i sentinela

# Network Monitor logs (D-Bus activation, user session)
journalctl --user -f -o cat | grep -iE "netmon|sentinela|JS ERROR"
```

---

## Translations

Sentinela uses `gettext` for all user-facing strings. To contribute a
translation:

1. Copy `po/sentinela.pot` to `po/<lang>.po`
2. Translate the strings
3. Open a pull request

---

## License

This project is licensed under the **GPL-3.0-or-later**.
See the [LICENSE](LICENSE) file for the full text.

---

## Acknowledgements

- The GNOME Shell and GJS teams for the ES module extension API
- The libadwaita team for the modern GNOME design language
- Everyone who filed issues and tested early builds

---

## Links

- **Issues:** https://github.com/phaleixo/sentinela-phaleixo.dev/issues
- **Source:** https://github.com/phaleixo/sentinela-phaleixo.dev
- **Changelog:** [CHANGELOG.md](CHANGELOG.md)