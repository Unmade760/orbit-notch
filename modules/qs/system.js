import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import UPowerGlib from 'gi://UPowerGlib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

import {setVisible} from './widgets.js';

/**
 * Format UPower seconds into a short remaining/until-full string.
 * @param {number} seconds
 * @returns {string|null}
 */
function formatPowerTime(seconds) {
    if (!seconds || seconds <= 0 || !Number.isFinite(seconds))
        return null;
    if (seconds > 60 * 60 * 48)
        return null;
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (h > 0)
        return `${h}h ${m}m`;
    if (m > 0)
        return `${m} min`;
    return '<1 min';
}

function batteryIconName(dev) {
    const pct = Math.round(dev.percentage ?? 0);
    const state = dev.state;
    const charging = state === UPowerGlib.DeviceState.CHARGING ||
        state === UPowerGlib.DeviceState.PENDING_CHARGE;
    const full = state === UPowerGlib.DeviceState.FULLY_CHARGED;
    if (full || (charging && pct >= 99))
        return 'battery-full-charged-symbolic';
    if (charging)
        return 'battery-full-charging-symbolic';
    const level = Math.max(0, Math.min(100, Math.round(pct / 10) * 10));
    return `battery-level-${level}-symbolic`;
}

/**
 * @param {{ iconName: string, accessibleName: string, onClicked: Function }} opts
 */
function createFooterButton(opts) {
    const {iconName, accessibleName, onClicked} = opts;
    const btn = new St.Button({
        style_class: 'dynamic-bar-qs-footer-btn',
        reactive: true,
        can_focus: true,
        track_hover: true,
        button_mask: St.ButtonMask.ONE,
        accessible_name: accessibleName,
    });
    btn.set_child(new St.Icon({
        style_class: 'dynamic-bar-qs-icon',
        icon_name: iconName,
        icon_size: 18,
    }));
    btn.connect('clicked', () => {
        try {
            onClicked?.();
        } catch (e) {}
        return Clutter.EVENT_STOP;
    });
    return btn;
}

/**
 * @param {{ title: string, iconName: string, onClicked: Function }} opts
 */
function createPowerRow(opts) {
    const {title, iconName, onClicked} = opts;
    const row = new St.Button({
        style_class: 'dynamic-bar-qs-profile-row dynamic-bar-qs-power-row',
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
        icon_name: iconName,
        icon_size: 18,
    }));
    inner.add_child(new St.Label({
        style_class: 'dynamic-bar-qs-toggle-label',
        text: title,
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    }));
    row.set_child(inner);
    row.connect('clicked', () => {
        try {
            onClicked?.();
        } catch (e) {}
        return Clutter.EVENT_STOP;
    });
    return row;
}

/**
 * Phase 7 — system footer: battery, screenshot/settings/lock, power subpage.
 * Power actions use Shell SystemActions (SessionManager / login1 under the hood).
 *
 * @param {St.BoxLayout} parent section body
 * @param {ReturnType<import('./nav.js').createQsNav>} nav
 * @returns {{ refresh: Function, destroy: Function }}
 */
export function buildSystemFooter(parent, nav) {
    const signals = [];
    const track = (obj, id) => {
        if (obj && id)
            signals.push({obj, id});
        return id;
    };
    const cleanups = [];

    const root = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-system-footer',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    parent.add_child(root);

    // ── Battery ──────────────────────────────────────────────────────
    const battRow = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-batt-row',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
        visible: false,
    });
    const battIcon = new St.Icon({
        style_class: 'dynamic-bar-qs-icon',
        icon_name: 'battery-level-100-symbolic',
        icon_size: 18,
    });
    const battText = new St.BoxLayout({
        vertical: true,
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const battPct = new St.Label({
        style_class: 'dynamic-bar-qs-batt-pct',
        text: '—',
    });
    const battTime = new St.Label({
        style_class: 'dynamic-bar-qs-batt-time',
        text: '',
    });
    battText.add_child(battPct);
    battText.add_child(battTime);
    battRow.add_child(battIcon);
    battRow.add_child(battText);
    root.add_child(battRow);

    let upower = null;
    let displayDevice = null;

    const syncBattery = () => {
        try {
            if (!displayDevice && upower)
                displayDevice = upower.get_display_device?.() ?? null;
            const dev = displayDevice;
            const present = !!(dev && dev.is_present &&
                dev.kind === UPowerGlib.DeviceKind.BATTERY);
            if (!present) {
                setVisible(battRow, false);
                return;
            }
            const pct = Math.round(dev.percentage ?? 0);
            battPct.text = `${pct}%`;
            battIcon.icon_name = batteryIconName(dev);

            let timeText = '';
            const state = dev.state;
            if (state === UPowerGlib.DeviceState.CHARGING ||
                state === UPowerGlib.DeviceState.PENDING_CHARGE) {
                const untilFull = formatPowerTime(dev.time_to_full);
                timeText = untilFull ? `${untilFull} until full` : 'Charging';
            } else if (state === UPowerGlib.DeviceState.FULLY_CHARGED) {
                timeText = 'Full';
            } else {
                const remaining = formatPowerTime(dev.time_to_empty);
                timeText = remaining ? `${remaining} left` : '';
            }
            battTime.text = timeText;
            setVisible(battRow, true);
        } catch (e) {
            setVisible(battRow, false);
        }
    };

    try {
        upower = UPowerGlib.Client.new_full(null);
        displayDevice = upower.get_display_device();
        track(upower, upower.connect('notify::display-device', () => {
            displayDevice = upower.get_display_device();
            if (displayDevice) {
                try {
                    track(displayDevice, displayDevice.connect('notify', () => syncBattery()));
                } catch (e) {}
            }
            syncBattery();
        }));
        if (displayDevice)
            track(displayDevice, displayDevice.connect('notify', () => syncBattery()));
        syncBattery();
    } catch (e) {
        upower = null;
        displayDevice = null;
        setVisible(battRow, false);
    }
    cleanups.push(() => {
        upower = null;
        displayDevice = null;
    });

    // ── Action launchers ─────────────────────────────────────────────
    const actions = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-footer-actions',
        y_align: Clutter.ActorAlign.CENTER,
    });
    root.add_child(actions);

    const openScreenshot = () => {
        try {
            const p = Main.screenshotUI?.open?.();
            if (p?.catch)
                p.catch(() => {});
            else if (!p)
                SystemActions.getDefault().activateScreenshotUI?.();
        } catch (e) {
            try {
                SystemActions.getDefault().activateScreenshotUI?.();
            } catch (e2) {}
        }
    };

    const openSettings = () => {
        try {
            const app = Gio.AppInfo.create_from_commandline(
                'gnome-control-center',
                'Settings',
                Gio.AppInfoCreateFlags.NONE);
            app.launch([], null);
            return;
        } catch (e) {}
        try {
            Gio.Subprocess.new(
                ['gnome-control-center'],
                Gio.SubprocessFlags.NONE);
        } catch (e) {}
    };

    const lockScreen = () => {
        try {
            if (Main.screenShield?.lock) {
                Main.screenShield.lock(true);
                return;
            }
        } catch (e) {}
        try {
            SystemActions.getDefault().activateLockScreen?.();
        } catch (e) {}
    };

    let powerPage = null;
    const openPowerMenu = () => {
        if (!nav || !powerPage)
            return;
        nav.showPage('power-menu');
    };

    actions.add_child(createFooterButton({
        iconName: 'camera-photo-symbolic',
        accessibleName: 'Screenshot',
        onClicked: openScreenshot,
    }));
    actions.add_child(createFooterButton({
        iconName: 'preferences-system-symbolic',
        accessibleName: 'Settings',
        onClicked: openSettings,
    }));
    actions.add_child(createFooterButton({
        iconName: 'system-lock-screen-symbolic',
        accessibleName: 'Lock',
        onClicked: lockScreen,
    }));
    actions.add_child(createFooterButton({
        iconName: 'system-shutdown-symbolic',
        accessibleName: 'Power',
        onClicked: openPowerMenu,
    }));

    // ── Power menu subpage ───────────────────────────────────────────
    const runPowerAction = (fn) => {
        nav?.showRoot?.();
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            try {
                fn?.();
            } catch (e) {}
            return GLib.SOURCE_REMOVE;
        });
    };

    if (nav) {
        powerPage = nav.createSubpage('Power', () => nav.showRoot());
        const list = new St.BoxLayout({
            style_class: 'dynamic-bar-qs-profile-list dynamic-bar-qs-power-list',
            vertical: true,
            x_expand: true,
        });
        powerPage.body.add_child(list);

        const sys = SystemActions.getDefault();
        const suspendRow = createPowerRow({
            title: 'Suspend',
            iconName: 'media-playback-pause-symbolic',
            onClicked: () => runPowerAction(() => sys.activateSuspend()),
        });
        const restartRow = createPowerRow({
            title: 'Restart',
            iconName: 'system-reboot-symbolic',
            onClicked: () => runPowerAction(() => sys.activateRestart()),
        });
        const powerOffRow = createPowerRow({
            title: 'Power Off',
            iconName: 'system-shutdown-symbolic',
            onClicked: () => runPowerAction(() => sys.activatePowerOff()),
        });
        const logoutRow = createPowerRow({
            title: 'Log Out',
            iconName: 'system-log-out-symbolic',
            onClicked: () => runPowerAction(() => sys.activateLogout()),
        });
        list.add_child(suspendRow);
        list.add_child(restartRow);
        list.add_child(powerOffRow);
        list.add_child(logoutRow);

        const syncPowerAvailability = () => {
            setVisible(suspendRow, !!sys.canSuspend);
            setVisible(restartRow, !!sys.canRestart);
            setVisible(powerOffRow, !!sys.canPowerOff);
            setVisible(logoutRow, !!sys.canLogout);
        };
        try {
            sys.forceUpdate?.();
        } catch (e) {}
        syncPowerAvailability();
        for (const prop of ['can-suspend', 'can-restart', 'can-power-off', 'can-logout'])
            track(sys, sys.connect(`notify::${prop}`, syncPowerAvailability));

        nav.registerPage('power-menu', powerPage.actor);
    }

    cleanups.push(() => {
        powerPage = null;
    });

    return {
        refresh: () => syncBattery(),
        destroy: () => {
            for (const {obj, id} of signals) {
                try {
                    obj.disconnect(id);
                } catch (e) {}
            }
            signals.length = 0;
            for (const fn of cleanups) {
                try {
                    fn();
                } catch (e) {}
            }
            cleanups.length = 0;
        },
    };
}
