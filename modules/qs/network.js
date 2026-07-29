import NM from 'gi://NM';

import {createSimpleToggle, setVisible} from './widgets.js';

/** Device states that mean the link is active / connecting (not idle-disconnected). */
const BUSY_STATES = new Set([
    NM.DeviceState.ACTIVATED,
    NM.DeviceState.PREPARE,
    NM.DeviceState.CONFIG,
    NM.DeviceState.IP_CONFIG,
    NM.DeviceState.IP_CHECK,
    NM.DeviceState.SECONDARIES,
    NM.DeviceState.NEED_AUTH,
    NM.DeviceState.DEACTIVATING,
    NM.DeviceState.FAILED,
]);

function isVpnConnection(conn) {
    if (!conn)
        return false;
    try {
        const type = conn.get_connection_type?.();
        if (type === 'vpn' || type === 'wireguard')
            return true;
    } catch (e) {}
    try {
        if (conn.get_setting_vpn?.())
            return true;
    } catch (e) {}
    try {
        if (conn.get_setting_by_name?.(NM.SETTING_WIREGUARD_SETTING_NAME))
            return true;
    } catch (e) {}
    try {
        if (conn.get_setting_by_name?.('vpn'))
            return true;
    } catch (e) {}
    return false;
}

function isBusyDevice(device) {
    try {
        return BUSY_STATES.has(device.get_state());
    } catch (e) {
        return false;
    }
}

/**
 * Phase 6 — Ethernet / VPN / WWAN contextual SimpleToggles.
 * Visible only while NM reports an active/connecting session; hidden when idle.
 *
 * @param {{
 *   signals: { track: Function },
 *   onVisibilityChanged?: Function,
 * }} opts
 * @returns {{
 *   actors: St.Widget[],
 *   refresh: Function,
 *   destroy: Function,
 * }}
 */
export function buildContextualNetwork(opts) {
    const {signals, onVisibilityChanged = null} = opts;
    const cleanups = [];
    let nmClient = null;

    const notifyVis = () => {
        try {
            onVisibilityChanged?.();
        } catch (e) {}
    };

    const ethernet = createSimpleToggle({
        title: 'Ethernet',
        iconName: 'network-wired-symbolic',
        variant: 'tile',
        onClicked: () => toggleEthernet(),
    });
    ethernet.actor.add_style_class_name('dynamic-bar-qs-grid-tile');
    setVisible(ethernet.actor, false);

    const vpn = createSimpleToggle({
        title: 'VPN',
        iconName: 'network-vpn-symbolic',
        variant: 'tile',
        onClicked: () => toggleVpn(),
    });
    vpn.actor.add_style_class_name('dynamic-bar-qs-grid-tile');
    setVisible(vpn.actor, false);

    const wwan = createSimpleToggle({
        title: 'Mobile',
        iconName: 'network-cellular-symbolic',
        variant: 'tile',
        onClicked: () => toggleWwan(),
    });
    wwan.actor.add_style_class_name('dynamic-bar-qs-grid-tile');
    setVisible(wwan.actor, false);

    const ethernetDevices = () => {
        if (!nmClient)
            return [];
        try {
            return (nmClient.get_devices() || []).filter(d =>
                d.get_device_type() === NM.DeviceType.ETHERNET);
        } catch (e) {
            return [];
        }
    };

    const modemDevices = () => {
        if (!nmClient)
            return [];
        try {
            return (nmClient.get_devices() || []).filter(d =>
                d.get_device_type() === NM.DeviceType.MODEM);
        } catch (e) {
            return [];
        }
    };

    const activeVpnConnections = () => {
        if (!nmClient)
            return [];
        const out = [];
        try {
            for (const ac of nmClient.get_active_connections() || []) {
                const conn = ac.get_connection?.() ?? null;
                if (isVpnConnection(conn) || ac.get_vpn?.())
                    out.push(ac);
            }
        } catch (e) {}
        return out;
    };

    const savedVpnConnections = () => {
        if (!nmClient)
            return [];
        try {
            return (nmClient.get_connections() || []).filter(isVpnConnection);
        } catch (e) {
            return [];
        }
    };

    const toggleEthernet = () => {
        const devices = ethernetDevices().filter(isBusyDevice);
        const primary = devices[0] || ethernetDevices()[0];
        if (!primary || !nmClient)
            return;
        try {
            if (primary.get_state() === NM.DeviceState.ACTIVATED) {
                primary.disconnect(null);
                return;
            }
            const available = primary.get_available_connections?.() || [];
            const conn = available[0] || null;
            if (conn) {
                nmClient.activate_connection_async(conn, primary, null, null, null);
            }
        } catch (e) {}
    };

    const toggleVpn = () => {
        if (!nmClient)
            return;
        const active = activeVpnConnections();
        if (active.length) {
            for (const ac of active) {
                try {
                    nmClient.deactivate_connection_async(ac, null, null);
                } catch (e) {}
            }
            return;
        }
        // No active VPN — try activating the first saved profile (best-effort).
        const saved = savedVpnConnections()[0];
        if (!saved)
            return;
        try {
            nmClient.activate_connection_async(saved, null, null, null, null);
        } catch (e) {}
    };

    const toggleWwan = () => {
        const devices = modemDevices().filter(isBusyDevice);
        const primary = devices[0] || modemDevices()[0];
        if (!primary || !nmClient)
            return;
        try {
            if (primary.get_state() === NM.DeviceState.ACTIVATED) {
                primary.disconnect(null);
                return;
            }
            const available = primary.get_available_connections?.() || [];
            const conn = available[0] || null;
            if (conn)
                nmClient.activate_connection_async(conn, primary, null, null, null);
        } catch (e) {}
    };

    const syncEthernet = () => {
        const busy = ethernetDevices().filter(isBusyDevice);
        const show = busy.length > 0;
        setVisible(ethernet.actor, show);
        if (!show)
            return;
        const activated = busy.some(d => d.get_state() === NM.DeviceState.ACTIVATED);
        ethernet.setActive(activated);
        try {
            const names = NM.Device.disambiguate_names(busy);
            ethernet.titleLabel.text = names?.[0] || 'Ethernet';
        } catch (e) {
            ethernet.titleLabel.text = 'Ethernet';
        }
    };

    const syncVpn = () => {
        const active = activeVpnConnections();
        // Hide when disconnected — only show while a VPN session is up/connecting.
        const show = active.length > 0;
        setVisible(vpn.actor, show);
        if (!show)
            return;
        vpn.setActive(true);
        try {
            const id = active[0].get_id?.() || active[0].get_connection?.()?.get_id?.();
            vpn.titleLabel.text = id || 'VPN';
        } catch (e) {
            vpn.titleLabel.text = 'VPN';
        }
    };

    const syncWwan = () => {
        const busy = modemDevices().filter(isBusyDevice);
        const show = busy.length > 0;
        setVisible(wwan.actor, show);
        if (!show)
            return;
        const activated = busy.some(d => d.get_state() === NM.DeviceState.ACTIVATED);
        wwan.setActive(activated);
        try {
            const names = NM.Device.disambiguate_names(busy);
            wwan.titleLabel.text = names?.[0] || 'Mobile';
        } catch (e) {
            wwan.titleLabel.text = 'Mobile';
        }
    };

    const syncAll = () => {
        syncEthernet();
        syncVpn();
        syncWwan();
        notifyVis();
    };

    const bindDevice = device => {
        if (!device)
            return;
        try {
            signals.track(device, device.connect('state-changed', () => syncAll()));
        } catch (e) {}
    };

    try {
        nmClient = NM.Client.new(null);
        signals.track(nmClient, nmClient.connect('device-added', (_c, d) => {
            bindDevice(d);
            syncAll();
        }));
        signals.track(nmClient, nmClient.connect('device-removed', () => syncAll()));
        signals.track(nmClient, nmClient.connect('connection-added', () => syncAll()));
        signals.track(nmClient, nmClient.connect('connection-removed', () => syncAll()));
        signals.track(nmClient, nmClient.connect('active-connection-added', () => syncAll()));
        signals.track(nmClient, nmClient.connect('active-connection-removed', () => syncAll()));
        signals.track(nmClient, nmClient.connect('notify::active-connections', () => syncAll()));
        for (const d of nmClient.get_devices() || [])
            bindDevice(d);
        syncAll();
    } catch (e) {
        nmClient = null;
        setVisible(ethernet.actor, false);
        setVisible(vpn.actor, false);
        setVisible(wwan.actor, false);
        notifyVis();
    }

    cleanups.push(() => {
        nmClient = null;
    });

    return {
        actors: [ethernet.actor, vpn.actor, wwan.actor],
        refresh: syncAll,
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
