import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');

export const ZONE_NAME_RE = /^[a-z0-9_-]{1,32}$/;

export function isValidZoneName(name) {
    return typeof name === 'string' && ZONE_NAME_RE.test(name);
}

function getConfigDirPath() {
    return GLib.build_filenamev([GLib.get_user_config_dir(), 'sentinela']);
}

function getConfigFilePath() {
    return GLib.build_filenamev([getConfigDirPath(), 'zones.json']);
}

export async function loadCustomZones() {
    GLib.mkdir_with_parents(getConfigDirPath(), 0o755);

    const file = Gio.File.new_for_path(getConfigFilePath());

    try {
        const [bytes] = await file.load_contents_async(null);
        const data = JSON.parse(new TextDecoder('utf-8').decode(bytes));
        return data && typeof data === 'object' ? data : {};
    } catch (error) {
        const notFound = error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) ?? false;
        if (!notFound)
            logError(error, 'Sentinela: failed to read zones.json');
        return {};
    }
}

export async function saveCustomZone(zoneName, colorHex, services) {
    if (!isValidZoneName(zoneName))
        return false;

    const zones = await loadCustomZones();
    zones[zoneName] = {
        color: colorHex,
        services,
        created_at: new Date().toISOString(),
    };

    try {
        GLib.file_set_contents(getConfigFilePath(), JSON.stringify(zones, null, 2));
        return true;
    } catch (error) {
        logError(error, 'Sentinela: failed to save zones.json');
        return false;
    }
}

export async function deleteCustomZone(zoneName) {
    if (!isValidZoneName(zoneName))
        return;

    const zones = await loadCustomZones();
    if (!(zoneName in zones))
        return;

    delete zones[zoneName];

    try {
        GLib.file_set_contents(getConfigFilePath(), JSON.stringify(zones, null, 2));
    } catch (error) {
        logError(error, 'Sentinela: failed to delete zone');
    }
}