import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {setVisible} from './widgets.js';

const DBUS_NAME = 'org.freedesktop.background.Monitor';
const DBUS_PATH = '/org/freedesktop/background/monitor';

const BACKGROUND_MONITOR_IFACE = `
<node>
  <interface name="org.freedesktop.background.Monitor">
    <property name="BackgroundApps" type="aa{sv}" access="read"/>
    <property name="version" type="u" access="read"/>
  </interface>
</node>`;

const BackgroundMonitorProxy = Gio.DBusProxy.makeProxyWrapper(BACKGROUND_MONITOR_IFACE);

function unpackVariant(v) {
    if (v instanceof GLib.Variant)
        return v.deepUnpack();
    return v;
}

function unpackAppEntry(entry) {
    if (!entry || typeof entry !== 'object')
        return null;
    let appId = null;
    let message = null;
    try {
        if (entry.app_id !== undefined)
            appId = unpackVariant(entry.app_id);
        else if (typeof entry.lookup_value === 'function')
            appId = entry.lookup_value('app_id', null)?.deepUnpack?.() ?? null;
    } catch (e) {}
    try {
        if (entry.message !== undefined)
            message = unpackVariant(entry.message);
        else if (typeof entry.lookup_value === 'function')
            message = entry.lookup_value('message', null)?.deepUnpack?.() ?? null;
    } catch (e) {}
    if (typeof appId !== 'string' || !appId)
        return null;
    return {appId, message: typeof message === 'string' ? message : null};
}

function tryFlatpakKill(app) {
    try {
        const appId = (app.get_id() || '').replace(/\.desktop$/, '');
        if (!appId)
            return;
        Gio.Subprocess.new(['flatpak', 'kill', appId], Gio.SubprocessFlags.NONE);
    } catch (e) {}
}

/**
 * Force-quit a background Shell.App (portal quit action, then flatpak kill).
 * @param {Shell.App} app
 */
function forceQuitApp(app) {
    if (!app)
        return;
    try {
        const result = app.activate_action('quit', null, 0, -1, null);
        if (result && typeof result.then === 'function') {
            result.catch(() => tryFlatpakKill(app));
            return;
        }
    } catch (e) {
        tryFlatpakKill(app);
    }
}

/**
 * @param {{ app: Shell.App, message: string|null, onQuit: Function }} opts
 */
function createBgAppRow(opts) {
    const {app, message, onQuit} = opts;
    const row = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-bg-row',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });

    const icon = new St.Icon({
        style_class: 'dynamic-bar-qs-bg-icon',
        icon_size: 22,
        gicon: app.get_icon(),
    });
    row.add_child(icon);

    const text = new St.BoxLayout({
        vertical: true,
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    text.add_child(new St.Label({
        style_class: 'dynamic-bar-qs-bg-title',
        text: app.get_name() || 'App',
        x_expand: true,
    }));
    if (message) {
        text.add_child(new St.Label({
            style_class: 'dynamic-bar-qs-bg-message',
            text: message,
            x_expand: true,
        }));
    }
    row.add_child(text);

    const quitBtn = new St.Button({
        style_class: 'dynamic-bar-qs-bg-quit',
        reactive: true,
        can_focus: true,
        track_hover: true,
        button_mask: St.ButtonMask.ONE,
        accessible_name: 'Force Quit',
    });
    quitBtn.set_child(new St.Icon({
        style_class: 'dynamic-bar-qs-icon',
        icon_name: 'window-close-symbolic',
        icon_size: 14,
    }));
    quitBtn.connect('clicked', () => {
        try {
            onQuit?.(app);
        } catch (e) {}
        return Clutter.EVENT_STOP;
    });
    row.add_child(quitBtn);

    return row;
}

/**
 * Phase 9 — background apps list (org.freedesktop.background.Monitor).
 *
 * @param {St.BoxLayout} parent section body
 * @returns {{ refresh: Function, destroy: Function, setSectionVisible: Function }}
 */
export function buildBackgroundAppsSection(parent) {
    const signals = [];
    const track = (obj, id) => {
        if (obj && id)
            signals.push({obj, id});
        return id;
    };
    const cleanups = [];
    /** @type {Function|null} */
    let setSectionVisible = null;

    const head = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-bg-head',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const headIcon = new St.Icon({
        style_class: 'dynamic-bar-qs-icon',
        icon_name: 'background-app-ghost-symbolic',
        icon_size: 16,
    });
    const headTitle = new St.Label({
        style_class: 'dynamic-bar-qs-section-title',
        text: 'Background Apps',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    head.add_child(headIcon);
    head.add_child(headTitle);
    parent.add_child(head);

    const hint = new St.Label({
        style_class: 'dynamic-bar-qs-bg-hint',
        text: 'Apps running without a window',
        x_expand: true,
        visible: false,
    });
    parent.add_child(hint);

    const list = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-bg-list',
        vertical: true,
        x_expand: true,
    });
    parent.add_child(list);

    const appSystem = Shell.AppSystem.get_default();
    let proxy = null;

    const sync = () => {
        list.destroy_all_children();

        const raw = proxy?.BackgroundApps ?? [];
        /** @type {Map<string, {app: Shell.App, message: string|null}>} */
        const items = new Map();

        for (const entry of raw) {
            const unpacked = unpackAppEntry(entry);
            if (!unpacked)
                continue;
            const app = appSystem.lookup_app(`${unpacked.appId}.desktop`);
            if (!app)
                continue;
            const existing = items.get(app.get_id());
            if (!existing) {
                items.set(app.get_id(), {app, message: unpacked.message});
            } else if (unpacked.message) {
                existing.message = unpacked.message;
            }
        }

        const sorted = [...items.values()].sort((a, b) =>
            (a.app.get_name() || '').localeCompare(b.app.get_name() || ''));

        for (const {app, message} of sorted) {
            list.add_child(createBgAppRow({
                app,
                message,
                onQuit: forceQuitApp,
            }));
        }

        const n = sorted.length;
        headTitle.text = n === 0
            ? 'No Background Apps'
            : `${n} Background App${n === 1 ? '' : 's'}`;
        setVisible(hint, n > 0);

        const show = n > 0;
        setSectionVisible?.(show);
    };

    try {
        proxy = new BackgroundMonitorProxy(
            Gio.DBus.session,
            DBUS_NAME,
            DBUS_PATH,
            (p, error) => {
                if (error) {
                    proxy = null;
                    setSectionVisible?.(false);
                    return;
                }
                track(p, p.connect('g-properties-changed', () => sync()));
                sync();
            },
            null,
            Gio.DBusProxyFlags.DO_NOT_AUTO_START);
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (proxy)
                sync();
            return GLib.SOURCE_REMOVE;
        });
    } catch (e) {
        proxy = null;
        setSectionVisible?.(false);
    }

    cleanups.push(() => {
        proxy = null;
    });

    return {
        setSectionVisible: (fn) => {
            setSectionVisible = typeof fn === 'function' ? fn : null;
        },
        refresh: () => sync(),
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
            setSectionVisible = null;
            try {
                list.destroy_all_children();
            } catch (e) {}
        },
    };
}
