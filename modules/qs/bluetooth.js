import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {createPillToggle, setVisible} from './widgets.js';

let GnomeBluetooth = null;
try {
    GnomeBluetooth = (await import('gi://GnomeBluetooth')).default;
} catch (e) {
    GnomeBluetooth = null;
}

/**
 * Phase 5 — Bluetooth PillToggle + paired-device subpage.
 * Hidden when GnomeBluetooth or an adapter is absent.
 *
 * @param {{
 *   nav: object,
 *   signals: { track: Function },
 *   onVisibilityChanged?: Function,
 * }} opts
 * @returns {{
 *   actor: St.Widget,
 *   refresh: Function,
 *   destroy: Function,
 *   onPageHidden: Function,
 * }|null}
 */
export function buildBluetoothControl(opts) {
    if (!GnomeBluetooth) {
        return null;
    }

    const {nav, signals, onVisibilityChanged = null} = opts;
    const cleanups = [];
    /** @type {import('gi://GnomeBluetooth').default.Client|null} */
    let client = null;
    let deviceStore = null;
    let btPage = null;
    let btList = null;
    /** @type {Map<object, number[]>} */
    const deviceSignalIds = new Map();

    const notifyVis = () => {
        try {
            onVisibilityChanged?.();
        } catch (e) {}
    };

    const bt = createPillToggle({
        title: 'Bluetooth',
        iconName: 'bluetooth-active-symbolic',
        subtitle: '—',
        onToggle: () => {
            if (!client)
                return;
            try {
                const powered = !!client.default_adapter_powered;
                client.default_adapter_powered = !powered;
            } catch (e) {}
        },
        onOpen: () => {
            if (!nav || !btPage)
                return;
            rebuildBtSubpage();
            nav.showPage('bluetooth');
        },
    });
    bt.actor.add_style_class_name('dynamic-bar-qs-grid-tile');
    setVisible(bt.actor, false);

    const adapterPresent = () => {
        if (!client)
            return false;
        try {
            const n = client.num_adapters ?? 0;
            if (n > 0)
                return true;
            const state = client.default_adapter_state;
            return state !== GnomeBluetooth.AdapterState.ABSENT;
        } catch (e) {
            return false;
        }
    };

    const clearDeviceSignals = () => {
        for (const [dev, ids] of deviceSignalIds) {
            for (const id of ids) {
                try {
                    dev.disconnect(id);
                } catch (e) {}
            }
        }
        deviceSignalIds.clear();
    };

    const watchDevice = device => {
        if (!device || deviceSignalIds.has(device))
            return;
        const ids = [];
        for (const prop of [
            'notify::connected',
            'notify::paired',
            'notify::alias',
            'notify::name',
            'notify::battery-percentage',
            'notify::icon',
        ]) {
            try {
                ids.push(device.connect(prop, () => {
                    syncBluetooth();
                    if (nav?.current === 'bluetooth')
                        rebuildBtSubpage();
                }));
            } catch (e) {}
        }
        deviceSignalIds.set(device, ids);
    };

    const listDevices = () => {
        const out = [];
        if (!deviceStore)
            return out;
        try {
            const n = deviceStore.get_n_items();
            for (let i = 0; i < n; i++) {
                const device = deviceStore.get_item(i);
                if (!device)
                    continue;
                watchDevice(device);
                const paired = !!device.paired;
                const connected = !!device.connected;
                const trusted = !!device.trusted;
                // Prefer paired/connected; still show trusted connectable devices.
                if (!(paired || connected || trusted))
                    continue;
                out.push(device);
            }
        } catch (e) {}
        // Connected first, then alias.
        out.sort((a, b) => {
            const ac = a.connected ? 0 : 1;
            const bc = b.connected ? 0 : 1;
            if (ac !== bc)
                return ac - bc;
            const an = (a.alias || a.name || '').toLowerCase();
            const bn = (b.alias || b.name || '').toLowerCase();
            return an.localeCompare(bn);
        });
        return out;
    };

    const batteryText = device => {
        try {
            const pct = device.battery_percentage;
            if (typeof pct === 'number' && pct > 0 && pct <= 100)
                return `${Math.round(pct)}%`;
        } catch (e) {}
        return null;
    };

    const deviceLabel = device =>
        device.alias || device.name || device.address || 'Device';

    const toggleDevice = device => {
        if (!client || !device)
            return;
        let path = null;
        try {
            path = device.get_object_path?.() ?? device.proxy?.get_object_path?.() ?? null;
        } catch (e) {}
        if (!path)
            return;
        const connect = !device.connected;
        try {
            client.connect_service(path, connect, null, (_c, res) => {
                try {
                    client.connect_service_finish(res);
                } catch (e) {}
                // Stay on subpage so user can manage multiple devices;
                // only pop when connecting succeeds and we prefer stock-like close:
                nav?.showRoot?.();
                syncBluetooth();
            });
        } catch (e) {}
    };

    const rebuildBtSubpage = () => {
        if (!btList)
            return;
        btList.destroy_all_children();

        if (!adapterPresent()) {
            btList.add_child(new St.Label({
                style_class: 'dynamic-bar-qs-empty',
                text: 'No Bluetooth adapter',
                x_expand: true,
            }));
            return;
        }
        if (!client?.default_adapter_powered) {
            btList.add_child(new St.Label({
                style_class: 'dynamic-bar-qs-empty',
                text: 'Bluetooth is off',
                x_expand: true,
            }));
            return;
        }

        const devices = listDevices();
        if (!devices.length) {
            btList.add_child(new St.Label({
                style_class: 'dynamic-bar-qs-empty',
                text: 'No paired devices',
                x_expand: true,
            }));
            return;
        }

        for (const device of devices) {
            const row = new St.Button({
                style_class: 'dynamic-bar-qs-profile-row dynamic-bar-qs-bt-row',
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
                icon_name: device.icon || 'bluetooth-active-symbolic',
                icon_size: 18,
            }));
            const textCol = new St.BoxLayout({
                vertical: true,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            textCol.add_child(new St.Label({
                style_class: 'dynamic-bar-qs-toggle-label',
                text: deviceLabel(device),
                x_expand: true,
            }));
            const batt = batteryText(device);
            let status = device.connected ? 'Connected' : 'Disconnected';
            if (batt)
                status = `${status} · ${batt}`;
            textCol.add_child(new St.Label({
                style_class: 'dynamic-bar-qs-toggle-state',
                text: status,
                x_expand: true,
            }));
            inner.add_child(textCol);
            if (device.connected) {
                row.add_style_class_name('active');
                inner.add_child(new St.Icon({
                    style_class: 'dynamic-bar-qs-icon',
                    icon_name: 'object-select-symbolic',
                    icon_size: 14,
                }));
            }
            row.set_child(inner);
            row.connect('clicked', () => {
                toggleDevice(device);
                return Clutter.EVENT_STOP;
            });
            btList.add_child(row);
        }
    };

    const syncBluetooth = () => {
        const show = adapterPresent();
        setVisible(bt.actor, show);
        if (!show) {
            notifyVis();
            return;
        }
        const powered = !!client.default_adapter_powered;
        bt.setActive(powered);
        if (!powered) {
            bt.setSubtitle('Off');
            bt.setIconName('bluetooth-disabled-symbolic');
            notifyVis();
            return;
        }
        const connected = listDevices().filter(d => d.connected);
        if (connected.length === 1)
            bt.setSubtitle(deviceLabel(connected[0]));
        else if (connected.length > 1)
            bt.setSubtitle(`${connected.length} connected`);
        else
            bt.setSubtitle('On');
        bt.setIconName('bluetooth-active-symbolic');
        notifyVis();
        if (nav?.current === 'bluetooth')
            rebuildBtSubpage();
    };

    if (nav) {
        btPage = nav.createSubpage('Bluetooth', () => nav.showRoot());
        btList = new St.BoxLayout({
            style_class: 'dynamic-bar-qs-profile-list dynamic-bar-qs-bt-list',
            vertical: true,
            x_expand: true,
        });
        btPage.body.add_child(btList);
        nav.registerPage('bluetooth', btPage.actor);
    }

    try {
        client = new GnomeBluetooth.Client();
        deviceStore = client.get_devices();
        signals.track(client, client.connect('notify::default-adapter-powered', () => syncBluetooth()));
        signals.track(client, client.connect('notify::default-adapter-state', () => syncBluetooth()));
        signals.track(client, client.connect('notify::default-adapter', () => syncBluetooth()));
        signals.track(client, client.connect('notify::num-adapters', () => syncBluetooth()));
        if (deviceStore) {
            signals.track(deviceStore, deviceStore.connect('items-changed', () => {
                clearDeviceSignals();
                syncBluetooth();
            }));
        }
        // Defer first sync — adapter enumeration can be async.
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            syncBluetooth();
            return GLib.SOURCE_REMOVE;
        });
        syncBluetooth();
    } catch (e) {
        client = null;
        deviceStore = null;
        setVisible(bt.actor, false);
        notifyVis();
    }

    cleanups.push(() => {
        clearDeviceSignals();
        client = null;
        deviceStore = null;
        btPage = null;
        btList = null;
    });

    return {
        actor: bt.actor,
        refresh: syncBluetooth,
        onPageHidden: () => {},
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
