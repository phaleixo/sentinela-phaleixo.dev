import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import { Extension, gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { loadCustomZones, isValidZoneName } from './zonesUtils.js';

const MONITOR_APP_ID = 'dev.phaleixo.sentinela.netmon';
const MONITOR_OBJECT_PATH = '/dev/phaleixo/sentinela/netmon';

function createMenuItem(text, iconName, styleClass = '') {
    const item = new PopupMenu.PopupMenuItem(text);
    const icon = new St.Icon({
        icon_name: iconName,
        style_class: 'popup-menu-icon',
    });
    if (styleClass)
        icon.add_style_class_name(styleClass);
    item.insert_child_at_index(icon, 0);
    return item;
}

function createColorMenuItem(text, iconName, colorHex) {
    const item = new PopupMenu.PopupMenuItem(text);
    const icon = new St.Icon({
        icon_name: iconName,
        style_class: 'popup-menu-icon',
    });
    icon.style = `color: ${colorHex};`;
    item.insert_child_at_index(icon, 0);
    return item;
}

const FirewallIndicator = GObject.registerClass(
class FirewallIndicator extends PanelMenu.Button {
    constructor(extensionPath, uuid, settings) {
        super(0.0, _('Firewall Zone Switcher'));

        this._extensionPath = extensionPath;
        this._uuid = uuid;
        this._settings = settings;
        this._backend = 'none';
        this._zonesCache = {};

        this._dynamicItems = [];
        this._fileMonitor = null;
        this._fileMonitorSignalId = 0;
        this._reloadTimeout = 0;
        this._pollTimeout = 0;
        this._menuOpenId = 0;
        this._pollIntervalId = 0;

        this._icon = new St.Icon({
            icon_name: 'security-high-symbolic',
            style_class: 'system-status-icon fw-icon-unknown',
        });
        this.add_child(this._icon);

        this._statusItem = new PopupMenu.PopupMenuItem('Checking status...', { reactive: false });
        this.menu.addMenuItem(this._statusItem);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._safeItem = createMenuItem('Secure network (home)', 'security-high-symbolic', 'fw-icon-safe');
        this._safeItem.connect('activate', () => this._setSafeNetwork());
        this.menu.addMenuItem(this._safeItem);

        this._publicItem = createMenuItem('Public network', 'security-medium-symbolic', 'fw-icon-public');
        this._publicItem.connect('activate', () => this._setPublicNetwork());
        this.menu.addMenuItem(this._publicItem);

        this._disableItem = createMenuItem('Disable Firewall (Not recommended)', 'security-low-symbolic', 'fw-icon-off');
        this._disableItem.connect('activate', () => this._disableFirewall());
        this.menu.addMenuItem(this._disableItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._menuOpenId = this.menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._reloadCustomZones().then(() => {
                    if (this._icon)
                        this._updateState();
                });
        });

        this._setupFileMonitor();
        this._setupPollTimer();
        this._connectSettingsChanges();

        this._reloadCustomZones().then(() => {
            if (this._icon)
                this._updateState();
        });
    }

    _setupPollTimer() {
        const interval = this._settings.get_int('poll-interval');
        this._pollTimeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, interval, () => {
            this._updateState();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _connectSettingsChanges() {
        this._pollIntervalId = this._settings.connect('changed::poll-interval', () => {
            if (this._pollTimeout) {
                GLib.source_remove(this._pollTimeout);
                this._pollTimeout = 0;
            }
            this._setupPollTimer();
        });
    }

    _setupFileMonitor() {
        const configDir = GLib.build_filenamev([GLib.get_user_config_dir(), 'sentinela']);
        GLib.mkdir_with_parents(configDir, 0o755);

        try {
            const dir = Gio.File.new_for_path(configDir);
            this._fileMonitor = dir.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._fileMonitorSignalId = this._fileMonitor.connect('changed', () => {
                if (this._reloadTimeout) {
                    GLib.source_remove(this._reloadTimeout);
                    this._reloadTimeout = 0;
                }
                this._reloadTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
                    this._reloadTimeout = 0;
                    this._reloadCustomZones();
                    return GLib.SOURCE_REMOVE;
                });
            });
        } catch (error) {
            logError(error, 'Sentinela: failed to setup file monitor');
            this._fileMonitor = null;
            this._fileMonitorSignalId = 0;
        }
    }

    async _reloadCustomZones() {
        if (!this._dynamicItems)
            return;

        for (const item of this._dynamicItems)
            item.destroy();
        this._dynamicItems = [];

        this._zonesCache = await loadCustomZones();

        if (!this._dynamicItems)
            return;

        for (const name of Object.keys(this._zonesCache)) {
            if (!isValidZoneName(name))
                continue;

            const colorHex = this._zonesCache[name].color || '#9141ac';
            const item = createColorMenuItem(name, 'security-high-symbolic', colorHex);
            item.connect('activate', () => this._applyCustomZone(name));
            this.menu.addMenuItem(item);
            this._dynamicItems.push(item);
        }

        if (this._dynamicItems.length > 0) {
            const sep = new PopupMenu.PopupSeparatorMenuItem();
            this.menu.addMenuItem(sep);
            this._dynamicItems.push(sep);
        }

        const monitorItem = createMenuItem('Monitor network', 'network-workgroup-symbolic', 'fw-icon-monitor');
        monitorItem.connect('activate', () => this._openNetworkMonitor());
        this.menu.addMenuItem(monitorItem);
        this._dynamicItems.push(monitorItem);

        const settingsItem = createMenuItem('Settings', 'emblem-system-symbolic');
        settingsItem.connect('activate', () => Main.extensionManager.openExtensionPrefs(this._uuid, ''));
        this.menu.addMenuItem(settingsItem);
        this._dynamicItems.push(settingsItem);
    }

    _applyCustomZone(zoneName) {
        if (!isValidZoneName(zoneName))
            return;

        if (this._backend === 'firewalld')
            this._runCommand(['pkexec', 'firewall-cmd', `--set-default-zone=${zoneName}`], () => this._updateState());
        else if (this._backend === 'ufw')
            this._runCommand(['pkexec', 'ufw', 'allow', zoneName], () => this._updateState());
    }

    _openNetworkMonitor() {
        Gio.DBus.session.call(
            MONITOR_APP_ID,
            MONITOR_OBJECT_PATH,
            'org.freedesktop.Application',
            'Activate',
            new GLib.Variant('(a{sv})', [{}]),
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            null,
            (conn, res) => {
                try {
                    conn.call_finish(res);
                } catch (error) {
                    logError(error, 'Sentinela: failed to activate Network Monitor');
                }
            }
        );
    }

    _runCommand(argv, callback) {
        try {
            const proc = Gio.Subprocess.new(
                argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
            );
            proc.communicate_utf8_async(null, null, (p, res) => {
                try {
                    const [, stdout, stderr] = p.communicate_utf8_finish(res);
                    callback(p.get_successful(), (stdout || '').trim(), (stderr || '').trim());
                } catch (error) {
                    callback(false, '', error.message);
                }
            });
        } catch (error) {
            callback(false, '', error.message);
        }
    }

    _detectBackend(callback) {
        const preferred = this._settings.get_string('preferred-backend');
        if (preferred === 'firewalld' || preferred === 'ufw') {
            this._backend = preferred;
            callback(preferred);
            return;
        }

        if (GLib.find_program_in_path('firewall-cmd')) {
            this._backend = 'firewalld';
            callback('firewalld');
            return;
        }

        if (GLib.find_program_in_path('ufw')) {
            this._backend = 'ufw';
            callback('ufw');
            return;
        }

        this._backend = 'none';
        callback('none');
    }

    _updateState() {
        if (!this._statusItem || !this._settings)
            return;

        this._detectBackend(backend => {
            if (backend === 'none')
                this._setVisualState('unknown', 'Status: No firewall (firewalld/ufw) found');
            else if (backend === 'firewalld')
                this._updateFirewalldState();
            else
                this._updateUfwState();
        });
    }

    _updateFirewalldState() {
        this._runCommand(['systemctl', 'is-active', 'firewalld'], isActive => {
            if (!isActive) {
                this._setVisualState('off', 'Status: Firewall Disabled (firewalld)');
                return;
            }

            this._runCommand(['firewall-cmd', '--get-default-zone'], (ok, zone) => {
                if (!ok) {
                    this._setVisualState('unknown', 'Status: Error reading zone (firewalld)');
                    return;
                }
                if (!this._zonesCache)
                    return;

                const customColor = this._zonesCache[zone]?.color;
                if (customColor)
                    this._setVisualState('custom', `Status: Custom network (${zone}) [firewalld]`, customColor);
                else if (zone === 'home' || zone === 'trusted' || zone === 'work')
                    this._setVisualState('safe', `Status: Secure network (${zone}) [firewalld]`);
                else
                    this._setVisualState('public', `Status: Public network (${zone}) [firewalld]`);
            });
        });
    }

    _updateUfwState() {
        this._runCommand(['ufw', 'status', 'verbose'], (ok, output) => {
            if (!ok) {
                this._runCommand(['ufw', 'status'], (okBasic, basicOut) => {
                    if (!okBasic || basicOut.includes('inactive'))
                        this._setVisualState('off', 'Status: Firewall Disabled (ufw)');
                    else
                        this._setVisualState('public', 'Status: Active (ufw)');
                });
                return;
            }

            if (/Status:\s*inactive/i.test(output)) {
                this._setVisualState('off', 'Status: Firewall Disabled (ufw)');
                return;
            }

            if (/Default:.*(allow|limit)\s*\(incoming\)/i.test(output))
                this._setVisualState('safe', 'Status: Secure network [ufw]');
            else
                this._setVisualState('public', 'Status: Public network [ufw]');
        });
    }

    _setVisualState(state, statusText, colorHex = null) {
        if (!this._icon || !this._statusItem)
            return;

        this._icon.remove_style_class_name('fw-icon-safe');
        this._icon.remove_style_class_name('fw-icon-public');
        this._icon.remove_style_class_name('fw-icon-off');
        this._icon.remove_style_class_name('fw-icon-unknown');
        this._icon.style = '';

        if (state === 'custom' && colorHex) {
            this._icon.icon_name = 'security-high-symbolic';
            this._icon.style = `color: ${colorHex};`;
        } else if (state === 'safe') {
            this._icon.icon_name = 'security-high-symbolic';
            this._icon.add_style_class_name('fw-icon-safe');
        } else if (state === 'public') {
            this._icon.icon_name = 'security-medium-symbolic';
            this._icon.add_style_class_name('fw-icon-public');
        } else if (state === 'off') {
            this._icon.icon_name = 'security-low-symbolic';
            this._icon.add_style_class_name('fw-icon-off');
        } else {
            this._icon.icon_name = 'security-low-symbolic';
            this._icon.add_style_class_name('fw-icon-unknown');
        }

        this._statusItem.label.text = statusText;
    }

    _setSafeNetwork() {
        if (this._backend === 'firewalld')
            this._runCommand(['pkexec', 'sh', '-c', 'systemctl start firewalld && firewall-cmd --set-default-zone=home'], () => this._updateState());
        else if (this._backend === 'ufw')
            this._runCommand(['pkexec', 'sh', '-c', 'ufw default limit incoming && ufw default allow outgoing && ufw --force enable'], () => this._updateState());
    }

    _setPublicNetwork() {
        if (this._backend === 'firewalld')
            this._runCommand(['pkexec', 'sh', '-c', 'systemctl start firewalld && firewall-cmd --set-default-zone=public'], () => this._updateState());
        else if (this._backend === 'ufw')
            this._runCommand(['pkexec', 'sh', '-c', 'ufw default deny incoming && ufw default allow outgoing && ufw --force enable'], () => this._updateState());
    }

    _disableFirewall() {
        if (this._backend === 'firewalld')
            this._runCommand(['pkexec', 'systemctl', 'stop', 'firewalld'], () => this._updateState());
        else if (this._backend === 'ufw')
            this._runCommand(['pkexec', 'ufw', 'disable'], () => this._updateState());
    }

    destroy() {
        if (this._pollTimeout) {
            GLib.source_remove(this._pollTimeout);
            this._pollTimeout = 0;
        }
        if (this._reloadTimeout) {
            GLib.source_remove(this._reloadTimeout);
            this._reloadTimeout = 0;
        }

        if (this._settings && this._pollIntervalId) {
            this._settings.disconnect(this._pollIntervalId);
            this._pollIntervalId = 0;
        }
        if (this._menuOpenId) {
            this.menu.disconnect(this._menuOpenId);
            this._menuOpenId = 0;
        }
        if (this._fileMonitor) {
            if (this._fileMonitorSignalId) {
                this._fileMonitor.disconnect(this._fileMonitorSignalId);
                this._fileMonitorSignalId = 0;
            }
            this._fileMonitor.cancel();
            this._fileMonitor = null;
        }

        this._statusItem = null;
        this._icon = null;
        this._dynamicItems = null;
        this._zonesCache = null;
        this._settings = null;

        super.destroy();
    }
});

export default class SentinelaExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._installDbusService();
        this._indicator = new FirewallIndicator(this.path, this.uuid, this._settings);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        this._indicator.destroy();
        this._indicator = null;
        this._settings = null;
        this._removeDbusService();
    }

    _installDbusService() {
        const servicesDir = GLib.build_filenamev([
            GLib.get_user_data_dir(), 'dbus-1', 'services',
        ]);
        GLib.mkdir_with_parents(servicesDir, 0o755);

        const serviceFile = GLib.build_filenamev([
            servicesDir, `${MONITOR_APP_ID}.service`,
        ]);
        const scriptPath = GLib.build_filenamev([this.path, 'network-monitor.mjs']);
        const gjsBin = GLib.find_program_in_path('gjs') || '/usr/bin/gjs';

        const content =
            `[D-BUS Service]\n` +
            `Name=${MONITOR_APP_ID}\n` +
            `Exec=${gjsBin} -m ${GLib.shell_quote(scriptPath)}\n`;

        try {
            GLib.file_set_contents(serviceFile, content);
        } catch (error) {
            logError(error, 'Sentinela: failed to install D-Bus service file');
        }
    }

    _removeDbusService() {
        const serviceFile = GLib.build_filenamev([
            GLib.get_user_data_dir(), 'dbus-1', 'services', `${MONITOR_APP_ID}.service`,
        ]);
        try {
            const file = Gio.File.new_for_path(serviceFile);
            if (file.query_exists(null))
                file.delete(null);
        } catch (_error) {

        }
    }
}