import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

import {buildBluetoothControl} from './bluetooth.js';
import {buildContextualNetwork} from './network.js';
import {createPillToggle, createSimpleToggle, setVisible} from './widgets.js';
import {buildWifiControl} from './wifi.js';

const RFKILL_IFACE = `
<node>
  <interface name="org.gnome.SettingsDaemon.Rfkill">
    <property name="AirplaneMode" type="b" access="readwrite"/>
    <property name="HardwareAirplaneMode" type="b" access="read"/>
    <property name="HasAirplaneMode" type="b" access="read"/>
    <property name="ShouldShowAirplaneMode" type="b" access="read"/>
  </interface>
</node>`;

const POWER_PROFILES_IFACE = `
<node>
  <interface name="org.freedesktop.UPower.PowerProfiles">
    <property name="ActiveProfile" type="s" access="readwrite"/>
    <property name="Profiles" type="aa{sv}" access="read"/>
  </interface>
</node>`;

const RfkillProxy = Gio.DBusProxy.makeProxyWrapper(RFKILL_IFACE);
const PowerProfilesProxy = Gio.DBusProxy.makeProxyWrapper(POWER_PROFILES_IFACE);

const PROFILE_META = {
    'performance': {
        name: 'Performance',
        iconName: 'power-profile-performance-symbolic',
    },
    'balanced': {
        name: 'Balanced',
        iconName: 'power-profile-balanced-symbolic',
    },
    'power-saver': {
        name: 'Power Saver',
        iconName: 'power-profile-power-saver-symbolic',
    },
};

const PROFILE_CYCLE = ['performance', 'balanced', 'power-saver'];

function createSignalBag() {
    const ids = [];
    return {
        track(obj, id) {
            if (obj && id)
                ids.push({obj, id});
            return id;
        },
        disconnectAll() {
            for (const {obj, id} of ids) {
                try {
                    obj.disconnect(id);
                } catch (e) {}
            }
            ids.length = 0;
        },
    };
}

/**
 * 2-column grid using BoxLayout rows (avoids Clutter.GridLayout attach quirks).
 * Reflows when tiles show/hide. Does not destroy tile actors.
 * @param {St.Widget[]} tiles
 * @returns {{ actor: St.Widget, reflow: Function }}
 */
function createTwoColumnGrid(tiles) {
    const host = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-grid',
        vertical: true,
        x_expand: true,
    });

    const reflow = () => {
        // Unparent tiles first so row destroy doesn't destroy them.
        for (const child of tiles) {
            if (!child)
                continue;
            const parent = child.get_parent();
            if (parent)
                parent.remove_child(child);
        }
        host.destroy_all_children();

        const visible = tiles.filter(child => child && child.visible);
        for (let i = 0; i < visible.length; i += 2) {
            const row = new St.BoxLayout({
                style_class: 'dynamic-bar-qs-grid-row',
                x_expand: true,
            });
            const left = visible[i];
            const right = visible[i + 1] || null;
            left.x_expand = true;
            row.add_child(left);
            if (right) {
                right.x_expand = true;
                row.add_child(right);
            } else {
                // Keep single tile at half width.
                row.add_child(new St.Widget({
                    style_class: 'dynamic-bar-qs-grid-spacer',
                    x_expand: true,
                }));
            }
            host.add_child(row);
        }
    };

    reflow();
    return {actor: host, reflow};
}

/**
 * Phase 2 simple toggles + Phase 3 power profiles.
 * @param {St.BoxLayout} parent section body
 * @param {ReturnType<import('./nav.js').createQsNav>} nav
 * @returns {{ refresh: Function, destroy: Function }}
 */
export function buildTogglesSection(parent, nav) {
    const signals = createSignalBag();
    const cleanups = [];
    /** @type {St.Widget[]} */
    const tiles = [];
    /** @type {{ actor: St.Widget, reflow: Function }|null} */
    let grid = null;
    const reflowGrid = () => grid?.reflow?.();

    // ── Dark Style ───────────────────────────────────────────────────
    const dark = createSimpleToggle({
        title: 'Dark Style',
        iconName: 'dark-mode-symbolic',
        variant: 'tile',
        onClicked: () => {
            if (!ifaceSettings)
                return;
            const next = ifaceSettings.get_string('color-scheme') === 'prefer-dark'
                ? 'default'
                : 'prefer-dark';
            try {
                Main.layoutManager?.screenTransition?.run?.();
            } catch (e) {}
            ifaceSettings.set_string('color-scheme', next);
        },
    });
    dark.actor.add_style_class_name('dynamic-bar-qs-grid-tile');
    dark.actor.visible = true;
    tiles.push(dark.actor);

    let ifaceSettings = null;
    const syncDark = () => {
        dark.actor.visible = true;
        if (!ifaceSettings) {
            dark.setActive(false);
            return;
        }
        const on = ifaceSettings.get_string('color-scheme') === 'prefer-dark';
        dark.setActive(on);
    };
    try {
        ifaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        signals.track(ifaceSettings, ifaceSettings.connect(
            'changed::color-scheme', () => syncDark()));
        syncDark();
    } catch (e) {
        ifaceSettings = null;
        syncDark();
    }
    cleanups.push(() => {
        try {
            ifaceSettings?.run_dispose?.();
        } catch (e) {}
        ifaceSettings = null;
    });

    // ── Night Light ──────────────────────────────────────────────────
    const night = createSimpleToggle({
        title: 'Night Light',
        iconName: 'night-light-symbolic',
        variant: 'tile',
        onClicked: () => {
            if (!colorSettings)
                return;
            const on = colorSettings.get_boolean('night-light-enabled');
            colorSettings.set_boolean('night-light-enabled', !on);
        },
    });
    night.actor.add_style_class_name('dynamic-bar-qs-grid-tile');
    night.actor.visible = true;
    tiles.push(night.actor);

    let colorSettings = null;
    const syncNight = () => {
        night.actor.visible = true;
        if (!colorSettings) {
            night.setActive(false);
            return;
        }
        const on = colorSettings.get_boolean('night-light-enabled');
        night.setActive(on);
    };
    try {
        colorSettings = new Gio.Settings({
            schema_id: 'org.gnome.settings-daemon.plugins.color',
        });
        signals.track(colorSettings, colorSettings.connect(
            'changed::night-light-enabled', () => syncNight()));
        syncNight();
    } catch (e) {
        colorSettings = null;
        syncNight();
    }
    cleanups.push(() => {
        try {
            colorSettings?.run_dispose?.();
        } catch (e) {}
        colorSettings = null;
    });

    // ── Airplane Mode (gsd Rfkill) ────────────────────────────────────
    const airplane = createSimpleToggle({
        title: 'Airplane Mode',
        iconName: 'airplane-mode-symbolic',
        variant: 'tile',
        onClicked: () => {
            if (!rfkillProxy)
                return;
            try {
                rfkillProxy.AirplaneMode = !rfkillProxy.AirplaneMode;
            } catch (e) {}
        },
    });
    airplane.actor.add_style_class_name('dynamic-bar-qs-grid-tile');
    tiles.push(airplane.actor);

    let rfkillProxy = null;
    const syncAirplane = () => {
        if (!rfkillProxy) {
            setVisible(airplane.actor, false);
            reflowGrid();
            return;
        }
        let show = false;
        let on = false;
        try {
            show = !!(rfkillProxy.HasAirplaneMode && rfkillProxy.ShouldShowAirplaneMode);
            on = !!rfkillProxy.AirplaneMode;
        } catch (e) {
            show = false;
        }
        setVisible(airplane.actor, show);
        airplane.setActive(on);
        reflowGrid();
    };
    try {
        rfkillProxy = new RfkillProxy(
            Gio.DBus.session,
            'org.gnome.SettingsDaemon.Rfkill',
            '/org/gnome/SettingsDaemon/Rfkill',
            (proxy, error) => {
                if (error) {
                    rfkillProxy = null;
                    setVisible(airplane.actor, false);
                    return;
                }
                signals.track(proxy, proxy.connect(
                    'g-properties-changed', () => syncAirplane()));
                syncAirplane();
            });
    } catch (e) {
        rfkillProxy = null;
        setVisible(airplane.actor, false);
    }
    cleanups.push(() => {
        rfkillProxy = null;
    });

    // ── Auto Rotate (SystemActions / accelerometer) ───────────────────
    const rotate = createSimpleToggle({
        title: 'Auto Rotate',
        iconName: 'rotation-allowed-symbolic',
        variant: 'tile',
        onClicked: () => {
            try {
                sysActions?.activateLockOrientation?.();
            } catch (e) {}
        },
    });
    rotate.actor.add_style_class_name('dynamic-bar-qs-grid-tile');
    setVisible(rotate.actor, false);
    tiles.push(rotate.actor);

    /** @type {ReturnType<typeof SystemActions.getDefault>|null} */
    let sysActions = null;
    const syncRotate = () => {
        if (!sysActions) {
            setVisible(rotate.actor, false);
            reflowGrid();
            return;
        }
        const show = !!sysActions.canLockOrientation;
        setVisible(rotate.actor, show);
        if (!show) {
            reflowGrid();
            return;
        }
        const icon = sysActions.orientationLockIcon || 'rotation-allowed-symbolic';
        rotate.setIconName(icon);
        // Checked = auto-rotate enabled (orientation NOT locked).
        const autoOn = icon.includes('allowed');
        rotate.setActive(autoOn);
        reflowGrid();
    };
    try {
        sysActions = SystemActions.getDefault();
        signals.track(sysActions, sysActions.connect(
            'notify::can-lock-orientation', () => syncRotate()));
        signals.track(sysActions, sysActions.connect(
            'notify::orientation-lock-icon', () => syncRotate()));
        syncRotate();
    } catch (e) {
        sysActions = null;
        setVisible(rotate.actor, false);
    }
    cleanups.push(() => {
        sysActions = null;
    });

    // ── Wi-Fi (PillToggle + SSID subpage) ─────────────────────────────
    const wifiControl = buildWifiControl({
        nav,
        signals,
        onVisibilityChanged: () => reflowGrid(),
    });
    tiles.push(wifiControl.actor);
    cleanups.push(() => wifiControl.destroy());

    // ── Bluetooth (PillToggle + devices subpage) ──────────────────────
    const btControl = buildBluetoothControl({
        nav,
        signals,
        onVisibilityChanged: () => reflowGrid(),
    });
    if (btControl) {
        tiles.push(btControl.actor);
        cleanups.push(() => btControl.destroy());
    }

    // ── Contextual network (Ethernet / VPN / WWAN) ────────────────────
    const netControl = buildContextualNetwork({
        signals,
        onVisibilityChanged: () => reflowGrid(),
    });
    for (const actor of netControl.actors)
        tiles.push(actor);
    cleanups.push(() => netControl.destroy());

    // ── Power Profiles (PillToggle + subpage) ─────────────────────────
    let powerProxy = null;
    let profileIds = [];
    let powerPage = null;
    let powerList = null;

    const unpackProfiles = () => {
        const ids = [];
        try {
            for (const p of powerProxy?.Profiles || []) {
                let id = null;
                try {
                    id = p.Profile?.unpack?.() ?? null;
                } catch (e) {
                    try {
                        id = p.lookup_value?.('Profile', null)?.unpack?.() ?? null;
                    } catch (e2) {}
                }
                if (typeof id === 'string' && PROFILE_META[id])
                    ids.push(id);
            }
        } catch (e) {}
        return PROFILE_CYCLE.filter(id => ids.includes(id));
    };

    const power = createPillToggle({
        title: 'Power Mode',
        iconName: 'power-profile-balanced-symbolic',
        subtitle: '—',
        onToggle: () => {
            if (!powerProxy || !profileIds.length)
                return;
            const cur = powerProxy.ActiveProfile;
            const idx = Math.max(0, profileIds.indexOf(cur));
            const next = profileIds[(idx + 1) % profileIds.length];
            try {
                powerProxy.ActiveProfile = next;
            } catch (e) {}
        },
        onOpen: () => {
            if (!nav || !powerPage)
                return;
            rebuildPowerSubpage();
            nav.showPage('power-profiles');
        },
    });
    power.actor.add_style_class_name('dynamic-bar-qs-grid-tile');
    setVisible(power.actor, false);
    tiles.push(power.actor);

    const rebuildPowerSubpage = () => {
        if (!powerList)
            return;
        powerList.destroy_all_children();
        for (const id of profileIds) {
            const meta = PROFILE_META[id];
            const row = new St.Button({
                style_class: 'dynamic-bar-qs-profile-row',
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
                icon_name: meta.iconName,
                icon_size: 18,
            }));
            inner.add_child(new St.Label({
                style_class: 'dynamic-bar-qs-toggle-label',
                text: meta.name,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const check = new St.Icon({
                style_class: 'dynamic-bar-qs-icon',
                icon_name: 'object-select-symbolic',
                icon_size: 14,
                visible: powerProxy?.ActiveProfile === id,
            });
            inner.add_child(check);
            row.set_child(inner);
            if (powerProxy?.ActiveProfile === id)
                row.add_style_class_name('active');
            row.connect('clicked', () => {
                try {
                    powerProxy.ActiveProfile = id;
                } catch (e) {}
                nav?.showRoot?.();
                return Clutter.EVENT_STOP;
            });
            powerList.add_child(row);
        }
    };

    const syncPower = () => {
        const owner = powerProxy?.g_name_owner ?? null;
        profileIds = owner ? unpackProfiles() : [];
        const show = !!(owner && profileIds.length);
        setVisible(power.actor, show);
        reflowGrid();
        if (!show)
            return;
        const active = powerProxy.ActiveProfile;
        const meta = PROFILE_META[active] || {
            name: active || 'Custom',
            iconName: 'gnome-power-manager-symbolic',
        };
        power.setSubtitle(meta.name);
        power.setIconName(meta.iconName);
        // Active ornament: treat non-balanced as "engaged" like stock checked state.
        power.setActive(active === 'performance' || active === 'power-saver');
        if (nav?.current === 'power-profiles')
            rebuildPowerSubpage();
    };

    if (nav) {
        powerPage = nav.createSubpage('Power Mode', () => nav.showRoot());
        powerList = new St.BoxLayout({
            style_class: 'dynamic-bar-qs-profile-list',
            vertical: true,
            x_expand: true,
        });
        powerPage.body.add_child(powerList);
        nav.registerPage('power-profiles', powerPage.actor);
    }

    try {
        powerProxy = new PowerProfilesProxy(
            Gio.DBus.system,
            'org.freedesktop.UPower.PowerProfiles',
            '/org/freedesktop/UPower/PowerProfiles',
            (proxy, error) => {
                if (error) {
                    powerProxy = null;
                    setVisible(power.actor, false);
                    return;
                }
                signals.track(proxy, proxy.connect('g-properties-changed', () => syncPower()));
                signals.track(proxy, proxy.connect('notify::g-name-owner', () => syncPower()));
                syncPower();
            });
        // Name owner may already be available synchronously.
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            syncPower();
            return GLib.SOURCE_REMOVE;
        });
    } catch (e) {
        powerProxy = null;
        setVisible(power.actor, false);
    }
    cleanups.push(() => {
        powerProxy = null;
        profileIds = [];
        powerPage = null;
        powerList = null;
    });

    grid = createTwoColumnGrid(tiles);
    parent.add_child(grid.actor);

    // Stop Wi-Fi scanning whenever we leave the wifi subpage.
    if (nav) {
        const origShowRoot = nav.showRoot.bind(nav);
        const origShowPage = nav.showPage.bind(nav);
        nav.showRoot = () => {
            wifiControl.onPageHidden?.();
            origShowRoot();
        };
        nav.showPage = id => {
            if (nav.current === 'wifi' && id !== 'wifi')
                wifiControl.onPageHidden?.();
            origShowPage(id);
        };
    }

    return {
        refresh: () => {
            syncDark();
            syncNight();
            syncAirplane();
            syncRotate();
            wifiControl.refresh?.();
            btControl?.refresh?.();
            netControl.refresh?.();
            syncPower();
            reflowGrid();
        },
        destroy: () => {
            wifiControl.onPageHidden?.();
            btControl?.onPageHidden?.();
            signals.disconnectAll();
            for (const fn of cleanups) {
                try {
                    fn();
                } catch (e) {}
            }
            cleanups.length = 0;
            grid = null;
        },
    };
}
