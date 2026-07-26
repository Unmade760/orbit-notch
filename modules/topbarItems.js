import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const TRAY_ID_PREFIX = 'appindicator-';

/**
 * Reparents the clock (future main bar) and AppIndicator/KSNI/legacy tray
 * icons from the GNOME panel into injectable hosts.
 *
 * Tray icons are created by AppIndicator Support (or any extension that
 * registers statusArea ids as `appindicator-*`). This module only reparents;
 * it does not implement a D-Bus StatusNotifier watcher.
 *
 * destroy() must run before the notch is torn down so stolen containers are
 * restored to the panel before their temporary host is destroyed.
 */
export class TopbarItems {
    constructor() {
        this._box = new St.BoxLayout({
            style_class: 'dynamic-bar-topbar-items',
            reactive: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._trayBox = new St.BoxLayout({
            style_class: 'dynamic-bar-tray',
            reactive: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._stolen = [];
        this._stolenTray = [];
        this._stolenTrayContainers = new Set();
        this._boxIds = [];
        this._idleSweepId = 0;

        const area = Main.panel.statusArea;
        this._steal(area?.dateMenu);

        this._sweepTrayIcons();
        this._watchPanelBoxes();
    }

    /** Injectible container for the main bar (clock). */
    getActor() {
        return this._box;
    }

    /** Injectible tray strip for the expanded notch header. */
    getTrayActor() {
        return this._trayBox;
    }

    _isTrayId(id) {
        return typeof id === 'string' && id.startsWith(TRAY_ID_PREFIX);
    }

    _steal(indicator) {
        const container = indicator?.container;
        if (!container)
            return;

        const parent = container.get_parent();
        if (!parent)
            return;

        const index = parent.get_children().indexOf(container);
        parent.remove_child(container);
        this._box.add_child(container);
        this._stolen.push({ container, parent, index });
    }

    _stealTray(indicator) {
        const container = indicator?.container;
        if (!container || !this._trayBox)
            return;
        if (this._stolenTrayContainers.has(container))
            return;
        if (container.get_parent() === this._trayBox)
            return;

        const parent = container.get_parent();
        if (!parent)
            return;

        const index = parent.get_children().indexOf(container);
        parent.remove_child(container);
        this._trayBox.add_child(container);
        this._stolenTray.push({ container, parent, index });
        this._stolenTrayContainers.add(container);
    }

    _sweepTrayIcons() {
        const area = Main.panel.statusArea;
        if (!area)
            return;

        for (const [id, indicator] of Object.entries(area)) {
            if (this._isTrayId(id))
                this._stealTray(indicator);
        }
    }

    _indicatorForContainer(actor) {
        const area = Main.panel.statusArea;
        if (!area || !actor)
            return null;

        for (const [id, indicator] of Object.entries(area)) {
            if (indicator?.container === actor)
                return { id, indicator };
        }
        return null;
    }

    _onPanelActorAdded(_box, child) {
        // statusArea is updated after the container is parented — defer one idle.
        this._scheduleTraySweep(child);
    }

    _scheduleTraySweep(child = null) {
        if (this._idleSweepId)
            return;

        this._idleSweepId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idleSweepId = 0;
            if (child) {
                const match = this._indicatorForContainer(child);
                if (match && this._isTrayId(match.id))
                    this._stealTray(match.indicator);
            }
            this._sweepTrayIcons();
            return GLib.SOURCE_REMOVE;
        });
    }

    _watchPanelBoxes() {
        const boxes = [
            Main.panel._leftBox,
            Main.panel._centerBox,
            Main.panel._rightBox,
        ];

        for (const box of boxes) {
            if (!box)
                continue;
            const id = box.connect('actor-added', (b, child) =>
                this._onPanelActorAdded(b, child));
            this._boxIds.push({ box, id });
        }
    }

    _restoreStolen(list, host) {
        for (let i = list.length - 1; i >= 0; i--) {
            const { container, parent, index } = list[i];
            if (!container || !parent)
                continue;

            try {
                if (container.get_parent() === host)
                    host.remove_child(container);

                if (container.get_parent() === parent)
                    continue;

                const at = Math.min(Math.max(index, 0), parent.get_n_children());
                parent.insert_child_at_index(container, at);
            } catch (e) {
                // Panel or container may already be gone during shell teardown.
            }
        }
    }

    destroy() {
        if (this._idleSweepId) {
            GLib.Source.remove(this._idleSweepId);
            this._idleSweepId = 0;
        }

        for (const { box, id } of this._boxIds) {
            try {
                box.disconnect(id);
            } catch (e) {}
        }
        this._boxIds = [];

        // Restore tray first (must run before notch destroys the header host).
        this._restoreStolen(this._stolenTray, this._trayBox);
        this._stolenTray = [];
        this._stolenTrayContainers.clear();

        this._restoreStolen(this._stolen, this._box);
        this._stolen = [];

        if (this._trayBox) {
            this._trayBox.destroy();
            this._trayBox = null;
        }
        if (this._box) {
            this._box.destroy();
            this._box = null;
        }
    }
}
