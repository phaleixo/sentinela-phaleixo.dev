import GLib from 'gi://GLib';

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

export function loadCustomZones() {
    GLib.mkdir_with_parents(getConfigDirPath(), 0o755);

    try {
        const [, bytes] = GLib.file_get_contents(getConfigFilePath());
        const data = JSON.parse(new TextDecoder('utf-8').decode(bytes));
        return data && typeof data === 'object' ? data : {};
    } catch (error) {
        logError(error, 'Sentinela: failed to read zones.json');
        return {};
    }
}

export function saveCustomZone(zoneName, colorHex, services) {
    if (!isValidZoneName(zoneName))
        return false;

    const zones = loadCustomZones();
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

export function deleteCustomZone(zoneName) {
    if (!isValidZoneName(zoneName))
        return;

    const zones = loadCustomZones();
    if (!(zoneName in zones))
        return;

    delete zones[zoneName];

    try {
        GLib.file_set_contents(getConfigFilePath(), JSON.stringify(zones, null, 2));
    } catch (error) {
        logError(error, 'Sentinela: failed to delete zone');
    }
}
