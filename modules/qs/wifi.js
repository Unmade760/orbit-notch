import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import NM from 'gi://NM';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {createPillToggle, setVisible} from './widgets.js';

const WIFI_SCAN_MS = 12000;
const WIFI_REFRESH_MS = 3000;
const MAX_NETWORKS = 12;

function signalIcon(strength) {
    if (strength < 20)
        return 'network-wireless-signal-none-symbolic';
    if (strength < 40)
        return 'network-wireless-signal-weak-symbolic';
    if (strength < 55)
        return 'network-wireless-signal-ok-symbolic';
    if (strength < 80)
        return 'network-wireless-signal-good-symbolic';
    return 'network-wireless-signal-excellent-symbolic';
}

function ssidFromBytes(ssid) {
    if (!ssid)
        return null;
    try {
        return NM.utils_ssid_to_utf8(ssid.get_data()) || null;
    } catch (e) {
        return null;
    }
}

function apIsSecure(ap) {
    try {
        const flags = ap.get_flags?.() ?? 0;
        const wpa = ap.get_wpa_flags?.() ?? 0;
        const rsn = ap.get_rsn_flags?.() ?? 0;
        const privacy = NM['80211ApFlags']?.PRIVACY ?? 1;
        return !!(wpa || rsn || (flags & privacy));
    } catch (e) {
        return false;
    }
}

function openWifiSettings() {
    try {
        const app = Shell.AppSystem.get_default()
            .lookup_app('org.gnome.Settings.desktop');
        if (app) {
            const param = new GLib.Variant('av', [
                new GLib.Variant('(sav)', ['wifi', []]),
            ]);
            app.activate_action('launch-panel', param, 0, -1, null);
            return;
        }
    } catch (e) {}
    try {
        Gio.Subprocess.new(
            ['gnome-control-center', 'wifi'],
            Gio.SubprocessFlags.NONE);
    } catch (e) {}
}

function openCaptivePortal(nmClient) {
    // Prefer Shell portal helper when available; else open connectivity URI.
    const tryUri = uri => {
        if (!uri)
            return false;
        try {
            Gio.AppInfo.launch_default_for_uri(uri, null);
            return true;
        } catch (e) {
            return false;
        }
    };

    try {
        Gio.DBus.session.call(
            'org.gnome.Shell.PortalHelper',
            '/org/gnome/Shell/PortalHelper',
            'org.gnome.Shell.PortalHelper',
            'OpenPortal',
            null,
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            null,
            (_conn, res) => {
                try {
                    Gio.DBus.session.call_finish(res);
                } catch (e) {
                    tryUri('http://nmcheck.gnome.org/');
                }
            });
        return;
    } catch (e) {}

    let uri = 'http://nmcheck.gnome.org/';
    try {
        // Connectivity check URI when NM exposes it via settings / state.
        void nmClient;
    } catch (e) {}
    tryUri(uri);
}

/**
 * Phase 4 — Wi-Fi PillToggle + SSID subpage.
 * @param {{
 *   nav: object,
 *   signals: { track: Function, disconnectAll: Function },
 *   onVisibilityChanged?: Function,
 * }} opts
 * @returns {{
 *   actor: St.Widget,
 *   refresh: Function,
 *   destroy: Function,
 *   onPageHidden: Function,
 * }}
 */
export function buildWifiControl(opts) {
    const {nav, signals, onVisibilityChanged = null} = opts;
    const cleanups = [];
    let nmClient = null;
    let scanTimer = 0;
    let refreshTimer = 0;
    let wifiPage = null;
    let wifiList = null;
    let portalRow = null;
    let scanning = false;

    const wifi = createPillToggle({
        title: 'Wi-Fi',
        iconName: 'network-wireless-symbolic',
        subtitle: '—',
        onToggle: () => {
            if (!nmClient || !nmClient.wireless_hardware_enabled)
                return;
            try {
                nmClient.wireless_enabled = !nmClient.wireless_enabled;
            } catch (e) {}
        },
        onOpen: () => {
            if (!nav || !wifiPage)
                return;
            rebuildWifiSubpage();
            startScanning();
            nav.showPage('wifi');
        },
    });
    wifi.actor.add_style_class_name('dynamic-bar-qs-grid-tile');

    const notifyVis = () => {
        try {
            onVisibilityChanged?.();
        } catch (e) {}
    };

    const getWifiDevice = () => {
        if (!nmClient)
            return null;
        try {
            for (const d of nmClient.get_devices() || []) {
                if (d.get_device_type() === NM.DeviceType.WIFI)
                    return d;
            }
        } catch (e) {}
        return null;
    };

    const activeSsid = () => {
        const device = getWifiDevice();
        if (!device)
            return null;
        try {
            const ap = device.get_active_access_point?.() ?? null;
            if (ap)
                return ssidFromBytes(ap.get_ssid());
            const ac = device.get_active_connection?.();
            if (ac)
                return ac.get_id?.() || 'Connected';
        } catch (e) {}
        return null;
    };

    const findSavedConnection = ssidLabel => {
        if (!nmClient || !ssidLabel)
            return null;
        try {
            for (const conn of nmClient.get_connections() || []) {
                const wireless = conn.get_setting_wireless?.();
                if (!wireless)
                    continue;
                const label = ssidFromBytes(wireless.get_ssid());
                if (label === ssidLabel)
                    return conn;
            }
        } catch (e) {}
        return null;
    };

    const syncWifi = () => {
        if (!nmClient) {
            setVisible(wifi.actor, false);
            notifyVis();
            return;
        }
        const hw = !!nmClient.wireless_hardware_enabled;
        setVisible(wifi.actor, hw);
        if (!hw) {
            wifi.setActive(false);
            wifi.setSubtitle('Unavailable');
            wifi.setIconName('network-wireless-disabled-symbolic');
            notifyVis();
            return;
        }
        const on = !!nmClient.wireless_enabled;
        wifi.setActive(on);
        if (!on) {
            wifi.setSubtitle('Off');
            wifi.setIconName('network-wireless-disabled-symbolic');
            notifyVis();
            return;
        }
        const ssid = activeSsid();
        wifi.setSubtitle(ssid || 'On');
        wifi.setIconName(ssid
            ? 'network-wireless-signal-excellent-symbolic'
            : 'network-wireless-symbolic');
        notifyVis();
        if (nav?.current === 'wifi')
            rebuildWifiSubpage();
    };

    const collectNetworks = () => {
        const device = getWifiDevice();
        if (!device)
            return [];
        /** @type {Map<string, {ssid: string, strength: number, secure: boolean, ap: object, saved: boolean}>} */
        const bySsid = new Map();
        try {
            for (const ap of device.get_access_points() || []) {
                const ssid = ssidFromBytes(ap.get_ssid());
                if (!ssid)
                    continue;
                const strength = ap.get_strength?.() ?? 0;
                const prev = bySsid.get(ssid);
                if (prev && prev.strength >= strength)
                    continue;
                bySsid.set(ssid, {
                    ssid,
                    strength,
                    secure: apIsSecure(ap),
                    ap,
                    saved: !!findSavedConnection(ssid),
                });
            }
        } catch (e) {}
        return [...bySsid.values()]
            .sort((a, b) => b.strength - a.strength)
            .slice(0, MAX_NETWORKS);
    };

    const connectToNetwork = (network) => {
        const device = getWifiDevice();
        if (!device || !nmClient)
            return;
        const saved = findSavedConnection(network.ssid);
        if (!saved) {
            openWifiSettings();
            nav?.showRoot?.();
            stopScanning();
            return;
        }
        try {
            const apPath = network.ap?.get_path?.() ?? null;
            nmClient.activate_connection_async(
                saved,
                device,
                apPath,
                null,
                (_c, res) => {
                    try {
                        nmClient.activate_connection_finish(res);
                    } catch (e) {}
                    nav?.showRoot?.();
                    stopScanning();
                    syncWifi();
                });
        } catch (e) {
            openWifiSettings();
            nav?.showRoot?.();
            stopScanning();
        }
    };

    const rebuildWifiSubpage = () => {
        if (!wifiList)
            return;
        wifiList.destroy_all_children();
        portalRow = null;

        if (!nmClient?.wireless_enabled) {
            wifiList.add_child(new St.Label({
                style_class: 'dynamic-bar-qs-empty',
                text: 'Wi-Fi is off',
                x_expand: true,
            }));
            return;
        }

        let connectivity = NM.ConnectivityState.UNKNOWN;
        try {
            connectivity = nmClient.connectivity;
        } catch (e) {}
        if (connectivity === NM.ConnectivityState.PORTAL) {
            portalRow = new St.Button({
                style_class: 'dynamic-bar-qs-profile-row dynamic-bar-qs-portal-row',
                reactive: true,
                can_focus: true,
                track_hover: true,
                button_mask: St.ButtonMask.ONE,
                x_expand: true,
            });
            const inner = new St.BoxLayout({
                style_class: 'dynamic-bar-qs-profile-row-inner',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            inner.add_child(new St.Icon({
                style_class: 'dynamic-bar-qs-icon',
                icon_name: 'dialog-password-symbolic',
                icon_size: 18,
            }));
            inner.add_child(new St.Label({
                style_class: 'dynamic-bar-qs-toggle-label',
                text: 'Open login page',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            portalRow.set_child(inner);
            portalRow.connect('clicked', () => {
                openCaptivePortal(nmClient);
                return Clutter.EVENT_STOP;
            });
            wifiList.add_child(portalRow);
        }

        const active = activeSsid();
        const networks = collectNetworks();
        if (!networks.length) {
            wifiList.add_child(new St.Label({
                style_class: 'dynamic-bar-qs-empty',
                text: scanning ? 'Scanning…' : 'No networks found',
                x_expand: true,
            }));
            return;
        }

        for (const net of networks) {
            const row = new St.Button({
                style_class: 'dynamic-bar-qs-profile-row dynamic-bar-qs-wifi-row',
                reactive: true,
                can_focus: true,
                track_hover: true,
                button_mask: St.ButtonMask.ONE,
                x_expand: true,
            });
            const inner = new St.BoxLayout({
                style_class: 'dynamic-bar-qs-profile-row-inner',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            inner.add_child(new St.Icon({
                style_class: 'dynamic-bar-qs-icon',
                icon_name: signalIcon(net.strength),
                icon_size: 18,
            }));
            const textCol = new St.BoxLayout({
                vertical: true,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            textCol.add_child(new St.Label({
                style_class: 'dynamic-bar-qs-toggle-label',
                text: net.ssid,
                x_expand: true,
            }));
            let detail = net.saved ? 'Saved' : 'Open Settings to join';
            if (net.ssid === active)
                detail = 'Connected';
            textCol.add_child(new St.Label({
                style_class: 'dynamic-bar-qs-toggle-state',
                text: detail,
                x_expand: true,
            }));
            inner.add_child(textCol);
            if (net.secure) {
                inner.add_child(new St.Icon({
                    style_class: 'dynamic-bar-qs-icon',
                    icon_name: 'network-wireless-encrypted-symbolic',
                    icon_size: 14,
                }));
            }
            if (net.ssid === active) {
                row.add_style_class_name('active');
                inner.add_child(new St.Icon({
                    style_class: 'dynamic-bar-qs-icon',
                    icon_name: 'object-select-symbolic',
                    icon_size: 14,
                }));
            }
            row.set_child(inner);
            row.connect('clicked', () => {
                if (net.ssid === active) {
                    nav?.showRoot?.();
                    stopScanning();
                    return Clutter.EVENT_STOP;
                }
                connectToNetwork(net);
                return Clutter.EVENT_STOP;
            });
            wifiList.add_child(row);
        }
    };

    const requestScan = () => {
        const device = getWifiDevice();
        if (!device || !nmClient?.wireless_enabled)
            return;
        scanning = true;
        try {
            device.request_scan_async(null, (_d, res) => {
                try {
                    device.request_scan_finish(res);
                } catch (e) {}
                scanning = false;
                if (nav?.current === 'wifi')
                    rebuildWifiSubpage();
            });
        } catch (e) {
            scanning = false;
        }
    };

    const startScanning = () => {
        stopScanning();
        requestScan();
        scanTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, WIFI_SCAN_MS, () => {
            if (nav?.current !== 'wifi') {
                scanTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            requestScan();
            return GLib.SOURCE_CONTINUE;
        });
        refreshTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, WIFI_REFRESH_MS, () => {
            if (nav?.current !== 'wifi') {
                refreshTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            rebuildWifiSubpage();
            return GLib.SOURCE_CONTINUE;
        });
    };

    const stopScanning = () => {
        scanning = false;
        if (scanTimer) {
            GLib.Source.remove(scanTimer);
            scanTimer = 0;
        }
        if (refreshTimer) {
            GLib.Source.remove(refreshTimer);
            refreshTimer = 0;
        }
    };

    if (nav) {
        wifiPage = nav.createSubpage('Wi-Fi', () => {
            stopScanning();
            nav.showRoot();
        });
        wifiList = new St.BoxLayout({
            style_class: 'dynamic-bar-qs-profile-list dynamic-bar-qs-wifi-list',
            vertical: true,
            x_expand: true,
        });
        wifiPage.body.add_child(wifiList);
        nav.registerPage('wifi', wifiPage.actor, () => stopScanning());
    }

    try {
        nmClient = NM.Client.new(null);
        signals.track(nmClient, nmClient.connect('notify::wireless-enabled', () => syncWifi()));
        signals.track(nmClient, nmClient.connect('notify::wireless-hardware-enabled', () => syncWifi()));
        signals.track(nmClient, nmClient.connect('notify::connectivity', () => {
            if (nav?.current === 'wifi')
                rebuildWifiSubpage();
        }));
        signals.track(nmClient, nmClient.connect('device-added', () => syncWifi()));
        signals.track(nmClient, nmClient.connect('device-removed', () => syncWifi()));
        signals.track(nmClient, nmClient.connect('active-connection-added', () => syncWifi()));
        signals.track(nmClient, nmClient.connect('active-connection-removed', () => syncWifi()));
        // Access-point churn on wifi devices
        const bindDevice = device => {
            if (!device || device.get_device_type() !== NM.DeviceType.WIFI)
                return;
            try {
                signals.track(device, device.connect('access-point-added', () => {
                    if (nav?.current === 'wifi')
                        rebuildWifiSubpage();
                }));
                signals.track(device, device.connect('access-point-removed', () => {
                    if (nav?.current === 'wifi')
                        rebuildWifiSubpage();
                }));
                signals.track(device, device.connect('notify::active-access-point', () => syncWifi()));
            } catch (e) {}
        };
        for (const d of nmClient.get_devices() || [])
            bindDevice(d);
        signals.track(nmClient, nmClient.connect('device-added', (_c, device) => bindDevice(device)));
        syncWifi();
    } catch (e) {
        nmClient = null;
        setVisible(wifi.actor, false);
        notifyVis();
    }

    cleanups.push(() => {
        stopScanning();
        nmClient = null;
        wifiPage = null;
        wifiList = null;
        portalRow = null;
    });

    return {
        actor: wifi.actor,
        refresh: syncWifi,
        onPageHidden: stopScanning,
        destroy: () => {
            for (const fn of cleanups) {
                try {
                    fn();
                } catch (e) {}
            }
            cleanups.length = 0;
        },
    };
}
