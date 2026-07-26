import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/** Reparents the clock into the dynamic bar (Quick Settings owned by modules/quickSettings.js). */
export class TopbarItems {
    constructor() {
        this._box = new St.BoxLayout({
            style_class: 'dynamic-bar-topbar-items',
            reactive: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._stolen = [];

        const area = Main.panel.statusArea;
        this._steal(area?.dateMenu);
    }

    /** Injectible container for the main bar. */
    getActor() {
        return this._box;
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

    destroy() {
        for (let i = this._stolen.length - 1; i >= 0; i--) {
            const { container, parent, index } = this._stolen[i];
            if (!container || !parent)
                continue;

            if (container.get_parent() === this._box)
                this._box.remove_child(container);

            const at = Math.min(index, parent.get_n_children());
            parent.insert_child_at_index(container, at);
        }
        this._stolen = [];

        if (this._box) {
            this._box.destroy();
            this._box = null;
        }
    }
}
