import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import { ExtensionPreferences, gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { loadCustomZones, saveCustomZone, deleteCustomZone, isValidZoneName } from './zonesUtils.js';

const ZONE_SERVICES = [
    { id: 'web', name: 'Web Server', description: 'HTTP and HTTPS traffic', ports: '80/tcp,443/tcp' },
    { id: 'remote', name: 'Remote Access', description: 'SSH for secure shell access', ports: '22/tcp' },
    { id: 'database', name: 'Database', description: 'MySQL and PostgreSQL', ports: '3306/tcp,5432/tcp' },
    { id: 'sharing', name: 'File Sharing', description: 'Samba and NetBIOS', ports: '137/udp,138/udp,139/tcp,445/tcp' },
    { id: 'media', name: 'Media Server', description: 'Plex and Jellyfin', ports: '8096/tcp,32400/tcp' },
    { id: 'gaming', name: 'Gaming', description: 'Source engine game servers', ports: '27015/tcp,27016/tcp,27017/tcp' },
    { id: 'sunshine', name: 'Sunshine (Moonlight host)', description: 'Game streaming server for Moonlight clients', ports: '47984/tcp,47989/tcp,47990/tcp,48010/tcp,47998/udp,47999/udp,48000/udp,48002/udp' },
    { id: 'minecraft', name: 'Minecraft Server', description: 'Default Java Edition server port', ports: '25565/tcp' },
    { id: 'wireguard', name: 'WireGuard VPN', description: 'WireGuard VPN server', ports: '51820/udp' },
    { id: 'homeassistant', name: 'Home Assistant', description: 'Smart home automation server', ports: '8123/tcp' },
    { id: 'vnc', name: 'VNC Remote Desktop', description: 'Virtual Network Computing', ports: '5900/tcp' },
    { id: 'dev', name: 'Development', description: 'Common dev server ports', ports: '3000/tcp,5000/tcp,8080/tcp' },
];

const CUSTOM_COLORS = [
    { name: 'Purple', hex: '#9141ac' },
    { name: 'Blue', hex: '#3584e4' },
    { name: 'Orange', hex: '#e66100' },
    { name: 'Pink', hex: '#c061cb' },
    { name: 'Teal', hex: '#00a3b3' },
];

function detectBackend(settings) {
    const preferred = settings.get_string('preferred-backend');
    if (preferred === 'firewalld' || preferred === 'ufw')
        return preferred;
    if (GLib.find_program_in_path('firewall-cmd'))
        return 'firewalld';
    if (GLib.find_program_in_path('ufw'))
        return 'ufw';
    return 'none';
}

function runPkexec(argv, callback) {
    try {
        const proc = Gio.Subprocess.new(
            ['pkexec', ...argv],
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

function prettyPkexecError(msg) {
    if (!msg)
        return 'Canceled or authentication failed.';
    return (msg.split('\n').filter(line => line.trim()).pop() || msg).trim();
}

function createFirewalldZone(zoneName, ports, onDone, onError) {
    const portList = ports.split(',').map(p => p.trim()).filter(p => p.length > 0);
    let cmd = `firewall-cmd --permanent --new-zone=${zoneName}`;
    for (const p of portList)
        cmd += ` && firewall-cmd --permanent --zone=${zoneName} --add-port=${p}`;
    cmd += ' && firewall-cmd --reload';

    runPkexec(['sh', '-c', cmd], (ok, out, err) => {
        if (!ok)
            onError(prettyPkexecError(err || out || 'Failed to create zone.'));
        else
            onDone();
    });
}

function createUfwProfile(profileName, ports, onDone, onError) {
    const ufwPorts = ports.replace(/(\d+)-(\d+)\//g, '$1:$2/');
    const cmd = `printf '%s\\n' "[${profileName}]" "title=${profileName}" ` +
                `"description=Created by Sentinela" "ports=${ufwPorts}" ` +
                `> /etc/ufw/applications.d/${profileName}`;
    runPkexec(['sh', '-c', cmd], (ok, _out, err) => {
        if (!ok)
            onError(prettyPkexecError(err || 'Failed to write profile file.'));
        else
            onDone();
    });
}

async function deleteZone(zoneName, backend, callback) {
    if (!isValidZoneName(zoneName)) {
        callback();
        return;
    }

    await deleteCustomZone(zoneName);

    let cmd = '';
    if (backend === 'firewalld')
        cmd = `firewall-cmd --permanent --delete-zone=${zoneName} && firewall-cmd --reload`;
    else if (backend === 'ufw')
        cmd = `rm -f /etc/ufw/applications.d/${zoneName}`;

    if (!cmd) {
        callback();
        return;
    }

    runPkexec(['sh', '-c', cmd], (ok, _out, err) => {
        if (!ok)
            log(`Sentinela: failed to delete zone from firewall: ${err}`);
        callback();
    });
}

function openCreateZoneDialog(parentWindow, settings, onCreated) {
    const backend = detectBackend(settings);
    const isFirewalld = backend === 'firewalld';
    const isUfw = backend === 'ufw';

    const dialog = new Adw.Window({
        transient_for: parentWindow,
        modal: true,
        title: isFirewalld ? 'Create Zone' : isUfw ? 'Create Profile' : 'Create',
        default_width: 620,
        default_height: 780,
    });

    const toolbar = new Adw.ToolbarView();
    dialog.set_content(toolbar);

    const header = new Adw.HeaderBar();
    toolbar.add_top_bar(header);

    const cancelBtn = new Gtk.Button({ label: 'Cancel' });
    header.pack_start(cancelBtn);
    cancelBtn.connect('clicked', () => dialog.close());

    const createBtn = new Gtk.Button({ label: 'Create' });
    createBtn.add_css_class('suggested-action');
    header.pack_end(createBtn);

    const page = new Adw.PreferencesPage();
    toolbar.set_content(page);

    if (backend === 'none') {
        const warnGroup = new Adw.PreferencesGroup();
        const warnRow = new Adw.ActionRow({
            title: 'No supported firewall detected',
            subtitle: 'Install firewalld or ufw to use this feature.',
        });
        warnRow.add_prefix(Gtk.Image.new_from_icon_name('dialog-warning-symbolic'));
        warnGroup.add(warnRow);
        page.add(warnGroup);
        dialog.present();
        return;
    }

    const errorGroup = new Adw.PreferencesGroup({ visible: false });
    const errorRow = new Adw.ActionRow({ title: '' });
    errorRow.add_prefix(Gtk.Image.new_from_icon_name('dialog-error-symbolic'));
    errorGroup.add(errorRow);
    page.add(errorGroup);

    const detailsGroup = new Adw.PreferencesGroup({ title: 'Zone Details' });
    const nameRow = new Adw.EntryRow({ title: 'Zone name' });
    detailsGroup.add(nameRow);

    const colorModel = new Gtk.StringList();
    for (const c of CUSTOM_COLORS)
        colorModel.append(c.name);

    const colorRow = new Adw.ComboRow({
        title: 'Icon Color',
        subtitle: 'Select a color for this custom profile',
        model: colorModel,
        selected: 0,
    });
    detailsGroup.add(colorRow);
    page.add(detailsGroup);

    const servicesGroup = new Adw.PreferencesGroup({
        title: 'Services',
        description: 'Select which services and ports to allow in this zone.',
    });
    page.add(servicesGroup);

    const switches = {};
    for (const svc of ZONE_SERVICES) {
        const switchRow = new Adw.SwitchRow({
            title: svc.name,
            subtitle: `${svc.description} · ${svc.ports}`,
        });
        servicesGroup.add(switchRow);
        switches[svc.id] = switchRow;
    }

    const customPortsGroup = new Adw.PreferencesGroup({
        title: 'Custom Ports',
        description: 'Add specific ports not covered by the services above.',
    });
    page.add(customPortsGroup);

    const customPorts = [];
    const portRows = [];

    const addPortRow = new Adw.ActionRow({ title: 'Add a port' });
    const portEntry = new Gtk.Entry({ placeholder_text: '8080', width_chars: 12, valign: Gtk.Align.CENTER });

    const protoModel = new Gtk.StringList();
    protoModel.append('TCP');
    protoModel.append('UDP');
    protoModel.append('Both');
    const protoDrop = new Gtk.DropDown({ model: protoModel, selected: 0, valign: Gtk.Align.CENTER });

    const addPortBtn = new Gtk.Button({
        icon_name: 'list-add-symbolic',
        valign: Gtk.Align.CENTER,
        tooltip_text: 'Add port',
    });
    addPortBtn.add_css_class('flat');
    addPortBtn.sensitive = false;

    const addPortBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 6,
        valign: Gtk.Align.CENTER,
    });
    addPortBox.append(portEntry);
    addPortBox.append(protoDrop);
    addPortBox.append(addPortBtn);

    addPortRow.add_suffix(addPortBox);
    customPortsGroup.add(addPortRow);

    portEntry.connect('changed', () => {
        addPortBtn.sensitive = portEntry.get_text().trim().length > 0;
        portEntry.remove_css_class('error');
    });

    const rebuildPortRows = () => {
        for (const r of portRows)
            customPortsGroup.remove(r);
        portRows.length = 0;

        for (let i = 0; i < customPorts.length; i++) {
            const item = customPorts[i];
            const row = new Adw.ActionRow({ title: `${item.port}/${item.proto}` });
            const rowIcon = Gtk.Image.new_from_icon_name('network-transmit-receive-symbolic');
            rowIcon.add_css_class('dim-label');
            row.add_prefix(rowIcon);

            const delBtn = new Gtk.Button({
                icon_name: 'user-trash-symbolic',
                valign: Gtk.Align.CENTER,
                tooltip_text: 'Remove this port',
            });
            delBtn.add_css_class('flat');
            delBtn.connect('clicked', () => {
                customPorts.splice(i, 1);
                rebuildPortRows();
            });
            row.add_suffix(delBtn);
            customPortsGroup.add(row);
            portRows.push(row);
        }
    };

    const addCustomPort = () => {
        const text = portEntry.get_text().trim();
        if (!text)
            return false;

        const m = text.match(/^(\d+(?:-\d+)?)(?:\/(tcp|udp))?$/i);
        if (!m) {
            portEntry.add_css_class('error');
            errorRow.title = 'Invalid port. Try 8080, 9090/udp, or 8000-8100.';
            errorGroup.visible = true;
            return false;
        }

        const portRange = m[1];
        const explicitProto = m[2] ? m[2].toLowerCase() : null;

        if (portRange.includes('-')) {
            const [s, e] = portRange.split('-').map(Number);
            if (s < 1 || e > 65535 || s >= e) {
                portEntry.add_css_class('error');
                errorRow.title = 'Invalid range. Use 1-65535 with start < end.';
                errorGroup.visible = true;
                return false;
            }
        } else {
            const p = parseInt(portRange, 10);
            if (p < 1 || p > 65535) {
                portEntry.add_css_class('error');
                errorRow.title = 'Invalid port number. Must be between 1 and 65535.';
                errorGroup.visible = true;
                return false;
            }
        }

        portEntry.remove_css_class('error');

        const protos = explicitProto
            ? [explicitProto]
            : (protoDrop.selected === 0 ? ['tcp'] : protoDrop.selected === 1 ? ['udp'] : ['tcp', 'udp']);

        let added = false;
        for (const proto of protos) {
            if (!customPorts.some(p => p.port === portRange && p.proto === proto)) {
                customPorts.push({ port: portRange, proto });
                added = true;
            }
        }

        if (!added) {
            errorRow.title = 'That port is already in the list.';
            errorGroup.visible = true;
            return false;
        }

        portEntry.set_text('');
        rebuildPortRows();
        portEntry.grab_focus();
        return true;
    };

    addPortBtn.connect('clicked', () => {
        errorGroup.visible = false;
        addCustomPort();
    });
    portEntry.connect('activate', () => {
        errorGroup.visible = false;
        addCustomPort();
    });

    createBtn.connect('clicked', () => {
        errorGroup.visible = false;
        nameRow.remove_css_class('error');
        portEntry.remove_css_class('error');

        if (portEntry.get_text().trim() && !addCustomPort())
            return;

        const name = nameRow.text.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
        if (!isValidZoneName(name)) {
            nameRow.add_css_class('error');
            errorRow.title = 'Zone name is required. Use 1-32 chars: letters, numbers, - or _.';
            errorGroup.visible = true;
            return;
        }
        nameRow.remove_css_class('error');

        const ports = [];
        const summary = [];

        for (const svc of ZONE_SERVICES) {
            if (switches[svc.id].active) {
                for (const p of svc.ports.split(',').map(p => p.trim()))
                    ports.push(p);
                summary.push(svc.name);
            }
        }

        for (const cp of customPorts) {
            ports.push(`${cp.port}/${cp.proto}`);
            summary.push(`${cp.port}/${cp.proto}`);
        }

        if (ports.length === 0) {
            errorRow.title = 'Select at least one service or add a custom port.';
            errorGroup.visible = true;
            return;
        }

        const portString = ports.join(',');
        const selectedColor = CUSTOM_COLORS[colorRow.selected];

        createBtn.sensitive = false;
        createBtn.label = 'Creating...';

        const onDone = async () => {
            await saveCustomZone(name, selectedColor.hex, summary);
            dialog.close();
            if (onCreated)
                onCreated(name);

            const successDialog = new Adw.MessageDialog({
                transient_for: parentWindow,
                heading: `"${name}" created`,
                body: `Zone "${name}" was created successfully.`,
            });
            successDialog.add_response('close', 'Close');
            successDialog.set_close_response('close');
            successDialog.present();
        };

        const onError = msg => {
            createBtn.sensitive = true;
            createBtn.label = 'Create';
            errorRow.title = msg;
            errorGroup.visible = true;
        };

        if (isFirewalld)
            createFirewalldZone(name, portString, onDone, onError);
        else
            createUfwProfile(name, portString, onDone, onError);
    });

    nameRow.grab_focus();
    dialog.present();
}

export default class SentinelaPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const backend = detectBackend(settings);

        const page = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'preferences-system-symbolic',
        });
        window.add(page);

        const monitorGroup = new Adw.PreferencesGroup({
            title: 'Monitoring & Backend',
            description: 'Adjust the refresh interval and the firewall service.',
        });
        page.add(monitorGroup);

        const intervalRow = new Adw.SpinRow({
            title: 'Check interval (seconds)',
            subtitle: 'How often to poll the firewall state (5 to 300s)',
            adjustment: new Gtk.Adjustment({
                lower: 5,
                upper: 300,
                step_increment: 5,
                page_increment: 15,
                value: settings.get_int('poll-interval'),
            }),
        });
        settings.bind('poll-interval', intervalRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        monitorGroup.add(intervalRow);

        const backendModel = new Gtk.StringList();
        const backendValues = ['auto', 'firewalld', 'ufw'];
        backendModel.append('Automatic (auto)');
        backendModel.append('firewalld');
        backendModel.append('ufw');

        const backendRow = new Adw.ComboRow({
            title: 'Firewall backend',
            subtitle: 'Pick automatically or force a specific manager',
            model: backendModel,
        });

        const currentBackend = settings.get_string('preferred-backend');
        backendRow.selected = Math.max(0, backendValues.indexOf(currentBackend));

        backendRow.connect('notify::selected', () => {
            const chosen = backendValues[backendRow.selected] ?? 'auto';
            if (settings.get_string('preferred-backend') !== chosen)
                settings.set_string('preferred-backend', chosen);
        });
        settings.connect('changed::preferred-backend', () => {
            const updated = settings.get_string('preferred-backend');
            const idx = backendValues.indexOf(updated);
            if (idx >= 0 && backendRow.selected !== idx)
                backendRow.selected = idx;
        });
        monitorGroup.add(backendRow);

        const zonesListGroup = new Adw.PreferencesGroup({
            title: 'Available Zones',
            description: 'Standard zones are built-in and protected.',
        });
        page.add(zonesListGroup);

        let zoneRows = [];

        const refreshZonesList = async () => {
            for (const row of zoneRows)
                zonesListGroup.remove(row);
            zoneRows = [];

            const addStaticRow = (title, subtitle, iconName, color) => {
                const row = new Adw.ActionRow({ title, subtitle });
                const icon = Gtk.Image.new_from_icon_name(iconName);
                if (color)
                    icon.style = `color: ${color};`;
                row.add_prefix(icon);
                zonesListGroup.add(row);
                zoneRows.push(row);
            };

            addStaticRow('Secure Network (home)', 'Allows trusted local traffic (SSH, mDNS)',
                'security-high-symbolic', '#2ec27e');
            addStaticRow('Public Network (public)', 'Blocks incoming connections, allows web (HTTP/HTTPS)',
                'security-medium-symbolic', '#f5c211');
            addStaticRow('Firewall Disabled', 'Firewall is off. No traffic is restricted.',
                'security-low-symbolic', '#e01b24');

            const customZones = await loadCustomZones();
            for (const [name, data] of Object.entries(customZones)) {
                if (!isValidZoneName(name))
                    continue;

                const subtitle = data.services && data.services.length > 0
                    ? data.services.join(' • ')
                    : 'Services not recorded (older version)';

                const customRow = new Adw.ActionRow({ title: name, subtitle });

                const customIcon = Gtk.Image.new_from_icon_name('security-high-symbolic');
                customIcon.style = `color: ${data.color || '#9141ac'};`;
                customRow.add_prefix(customIcon);

                const delBtn = new Gtk.Button({
                    icon_name: 'user-trash-symbolic',
                    valign: Gtk.Align.CENTER,
                    tooltip_text: 'Delete custom zone',
                });
                delBtn.add_css_class('flat');
                delBtn.add_css_class('destructive-action');
                delBtn.connect('clicked', () => {
                    delBtn.sensitive = false;
                    deleteZone(name, backend, refreshZonesList);
                });

                customRow.add_suffix(delBtn);
                zonesListGroup.add(customRow);
                zoneRows.push(customRow);
            }
        };

        refreshZonesList();

        const createGroup = new Adw.PreferencesGroup({
            title: 'Create Custom Zone',
            description: backend === 'none'
                ? 'Install firewalld or ufw to enable this feature.'
                : 'Build a custom zone with exactly the services and color you want.',
        });
        page.add(createGroup);

        const addRow = new Adw.ActionRow({
            title: backend === 'firewalld'
                ? 'New firewalld zone'
                : backend === 'ufw'
                    ? 'New ufw application profile'
                    : 'No firewall available',
            subtitle: backend !== 'none' ? 'Choose name, services, and color' : '',
        });
        addRow.add_prefix(Gtk.Image.new_from_icon_name(
            backend === 'firewalld' ? 'security-high-symbolic' :
            backend === 'ufw' ? 'security-medium-symbolic' : 'dialog-warning-symbolic'
        ));

        const addBtn = new Gtk.Button({
            icon_name: 'list-add-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Create custom zone',
        });
        addBtn.add_css_class('flat');
        addBtn.sensitive = backend !== 'none';

        addBtn.connect('clicked', () => {
            openCreateZoneDialog(window, settings, refreshZonesList);
        });

        addRow.add_suffix(addBtn);
        addRow.activatable_widget = addBtn;
        createGroup.add(addRow);
    }
}