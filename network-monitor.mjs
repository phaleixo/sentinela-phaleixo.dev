import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

const APP_ID = 'dev.phaleixo.sentinela.netmon';

const CUSTOM_CSS = `
.netmon-mono {
    font-family: monospace;
}

.netmon-pill {
    border-radius: 999px;
    padding: 2px 9px;
    font-size: 0.8em;
    font-weight: 700;
    letter-spacing: 0.02em;
}
.netmon-pill-listen {
    background-color: alpha(@accent_color, 0.16);
    color: @accent_color;
}
.netmon-pill-estab {
    background-color: alpha(@success_color, 0.16);
    color: @success_color;
}
.netmon-pill-udp {
    background-color: alpha(@warning_color, 0.18);
    color: @warning_color;
}
.netmon-pill-other {
    background-color: alpha(@window_fg_color, 0.10);
    color: @window_fg_color;
}
.netmon-pill-unreplied {
    background-color: alpha(@error_color, 0.16);
    color: @error_color;
}
`;

function loadStylesheets() {
    const display = Gdk.Display.get_default();
    if (!display)
        return;

    const provider = new Gtk.CssProvider();
    try {
        provider.load_from_string(CUSTOM_CSS);
    } catch (error) {
        printerr(`Sentinela: failed to load CSS: ${error.message}`);
        return;
    }

    Gtk.StyleContext.add_provider_for_display(
        display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
    );
}

function runCmd(argv) {
    try {
        const proc = Gio.Subprocess.new(
            argv,
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
        );
        const [, stdout] = proc.communicate_utf8(null, null);
        return proc.get_successful() && stdout ? stdout.trim() : '';
    } catch (error) {
        return `Error: ${error.message}`;
    }
}

function getLocalIps() {
    const out = runCmd(['ip', '-4', '-o', 'addr', 'show']);
    const items = [];
    for (const line of out.split('\n')) {
        const parts = line.trim().split(/\s+/);
        if (parts.length >= 4 && parts[1] !== 'lo')
            items.push(`${parts[1]}: ${parts[3]}`);
    }
    return items.length > 0 ? items.join(', ') : 'No local IP detected';
}

function getDns() {
    const dns = new Set();
    try {
        const [, bytes] = GLib.file_get_contents('/etc/resolv.conf');
        const text = new TextDecoder('utf-8').decode(bytes);
        for (const line of text.split('\n')) {
            const m = line.match(/^\s*nameserver\s+(\S+)/);
            if (m)
                dns.add(m[1]);
        }
    } catch (_error) {
    }

    if (dns.size === 0) {
        const out = runCmd(['resolvectl', 'dns']);
        const matches = out.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || [];
        for (const ip of matches)
            dns.add(ip);
    }
    return dns.size > 0 ? Array.from(dns).join(', ') : 'Not found';
}

function parseConnections() {
    const out = runCmd(['ss', '-tunapH']);
    if (!out || out.startsWith('Error:'))
        return [];

    const conns = [];
    for (const line of out.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed)
            continue;

        const parts = trimmed.split(/\s+/);
        if (parts.length < 6)
            continue;

        const [netid, state, , , local, peer, ...rest] = parts;

        const procMatch = rest.join(' ').match(/users:\(\("([^"]+)"/);
        const procName = procMatch ? procMatch[1] : '';

        const splitAddr = s => {
            const i = s.lastIndexOf(':');
            return i < 0 ? [s, ''] : [s.substring(0, i), s.substring(i + 1)];
        };
        const [localAddr, localPort] = splitAddr(local);
        const [peerAddr, peerPort] = splitAddr(peer);

        conns.push({ netid, state, localAddr, localPort, peerAddr, peerPort, procName });
    }
    return conns;
}

function makeConnRow(conn) {
    const isUdp = conn.netid.startsWith('udp');

    let stateClass = 'other';
    let stateText = conn.state;
    let iconName = 'network-transmit-receive-symbolic';

    if (isUdp) {
        stateClass = 'udp';
        stateText = 'UDP';
        iconName = 'network-wireless-symbolic';
    } else if (conn.state === 'LISTEN') {
        stateClass = 'listen';
        stateText = 'LISTEN';
        iconName = 'network-server-symbolic';
    } else if (conn.state.startsWith('ESTAB')) {
        stateClass = 'estab';
        stateText = 'ESTAB';
        iconName = 'network-transmit-receive-symbolic';
    }

    const peerIsWildcard = conn.peerAddr === '0.0.0.0' || conn.peerAddr === '[::]' ||
        conn.peerAddr === '*' || conn.state === 'LISTEN';

    const subtitle = peerIsWildcard
        ? `Listening on ${conn.localAddr}:${conn.localPort}`
        : `${conn.localAddr}:${conn.localPort}  →  ${conn.peerAddr}:${conn.peerPort}`;

    const title = conn.procName || `${conn.netid.toUpperCase()} · port ${conn.localPort}`;

    const row = new Adw.ActionRow({ title, subtitle });
    row.add_prefix(Gtk.Image.new_from_icon_name(iconName));

    const badge = new Gtk.Label({ label: stateText, valign: Gtk.Align.CENTER });
    badge.add_css_class('netmon-pill');
    badge.add_css_class(`netmon-pill-${stateClass}`);
    row.add_suffix(badge);

    return row;
}

function makeInfoRow(title, iconName, initialValue) {
    const row = new Adw.ActionRow({ title });
    row.add_prefix(Gtk.Image.new_from_icon_name(iconName));

    const valueLabel = new Gtk.Label({
        label: initialValue,
        xalign: 1,
        valign: Gtk.Align.CENTER,
        selectable: true,
        ellipsize: 3,
    });
    valueLabel.add_css_class('netmon-mono');

    const copyBtn = new Gtk.Button({
        icon_name: 'edit-copy-symbolic',
        valign: Gtk.Align.CENTER,
        tooltip_text: 'Copy',
    });
    copyBtn.add_css_class('flat');
    copyBtn.sensitive = initialValue.length > 0;
    copyBtn.connect('clicked', () => {
        copyBtn.get_clipboard().set(valueLabel.get_text());
    });

    row.add_suffix(valueLabel);
    row.add_suffix(copyBtn);

    const setValue = text => {
        valueLabel.set_text(text);
        copyBtn.sensitive = text.length > 0;
    };

    return { row, setValue };
}

function fetchPublicIp(callback) {
    const urls = ['https://api.ipify.org', 'https://ifconfig.me/ip'];

    const tryNext = index => {
        if (index >= urls.length) {
            callback('Unavailable / No connection');
            return;
        }
        let proc;
        try {
            proc = Gio.Subprocess.new(
                ['curl', '-fsSL', '--max-time', '3', urls[index]],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
            );
        } catch (_error) {
            tryNext(index + 1);
            return;
        }
        proc.communicate_utf8_async(null, null, (p, res) => {
            try {
                const [, stdout] = p.communicate_utf8_finish(res);
                const ip = stdout ? stdout.trim() : '';
                if (p.get_successful() && ip)
                    callback(ip);
                else
                    tryNext(index + 1);
            } catch (_error) {
                tryNext(index + 1);
            }
        });
    };
    tryNext(0);
}

const app = new Adw.Application({ application_id: APP_ID });

app.connect('startup', () => {
    loadStylesheets();
});

app.connect('activate', () => {
    GLib.set_prgname('network-monitor');
    Gtk.Window.set_default_icon_name('utilities-system-monitor');

    const styleManager = Adw.StyleManager.get_default();
    styleManager.set_color_scheme(Adw.ColorScheme.DEFAULT);

    let win = app.active_window;
    if (win) {
        win.present();
        return;
    }

    win = new Adw.ApplicationWindow({
        application: app,
        title: 'Network Monitor - Sentinela',
        default_width: 820,
        default_height: 700,
    });

    const toolbarView = new Adw.ToolbarView();
    win.set_content(toolbarView);

    const headerBar = new Adw.HeaderBar();

    const refreshBtn = new Gtk.Button({
        icon_name: 'view-refresh-symbolic',
        tooltip_text: 'Refresh',
    });
    refreshBtn.add_css_class('flat');
    headerBar.pack_end(refreshBtn);
    toolbarView.add_top_bar(headerBar);

    const outerScroll = new Gtk.ScrolledWindow({ vexpand: true });
    const clamp = new Adw.Clamp({ maximum_size: 900, tightening_threshold: 700 });

    const mainBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 22,
        margin_top: 22,
        margin_bottom: 22,
        margin_start: 18,
        margin_end: 18,
    });
    clamp.set_child(mainBox);
    outerScroll.set_child(clamp);
    toolbarView.set_content(outerScroll);

    const infoGroup = new Adw.PreferencesGroup({
        title: 'Network Information',
        description: 'Addresses detected on this device',
    });
    mainBox.append(infoGroup);

    const pubIp = makeInfoRow('Public IP', 'network-wired-symbolic', 'Querying...');
    const localIp = makeInfoRow('Local IP', 'network-workgroup-symbolic', '');
    const dnsInfo = makeInfoRow('DNS', 'network-server-symbolic', '');

    infoGroup.add(pubIp.row);
    infoGroup.add(localIp.row);
    infoGroup.add(dnsInfo.row);

    const connGroup = new Adw.PreferencesGroup({
        title: 'Active Connections',
        description: 'TCP/UDP addresses in use on the system',
    });
    mainBox.append(connGroup);

    const connCountBadge = new Gtk.Label({ label: '0', valign: Gtk.Align.CENTER });
    connCountBadge.add_css_class('netmon-pill');
    connCountBadge.add_css_class('netmon-pill-other');
    connGroup.set_header_suffix(connCountBadge);

    const connRows = [];

    const refreshConnections = () => {
        while (connRows.length > 0)
            connGroup.remove(connRows.pop());

        const conns = parseConnections();

        if (conns.length === 0) {
            const emptyRow = new Adw.ActionRow({
                title: 'No active connections',
                subtitle: 'No permission to list processes, or system is idle',
            });
            emptyRow.add_prefix(Gtk.Image.new_from_icon_name('dialog-information-symbolic'));
            connGroup.add(emptyRow);
            connRows.push(emptyRow);
            connCountBadge.set_label('0');
            return;
        }

        conns.sort((a, b) => {
            const prio = s => (s === 'LISTEN' ? 0 : s.startsWith('ESTAB') ? 1 : 2);
            return prio(a.state) - prio(b.state);
        });

        for (const conn of conns) {
            const row = makeConnRow(conn);
            connGroup.add(row);
            connRows.push(row);
        }
        connCountBadge.set_label(String(conns.length));
    };

    const refreshAll = () => {
        pubIp.setValue('Querying...');
        localIp.setValue(getLocalIps());
        dnsInfo.setValue(getDns());
        refreshConnections();
        fetchPublicIp(ip => pubIp.setValue(ip));
    };

    refreshBtn.connect('clicked', refreshAll);
    refreshAll();

    win.present();
});

app.run([]);
