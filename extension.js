import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import { Dock } from './modules/dock.js';
import { Notifications } from './modules/notifications.js';
import { TopbarItems } from './modules/topbarItems.js';

export default class DynamicBarExtension extends Extension {
    enable() {
        this._settings = this.getSettings();

        // Dock before Notifications so workspace pills can mount into the notch.
        this._dock = new Dock();

        // TopbarItems before Notifications so the tray host exists for the notch
        // header. disable() restores tray before notch teardown (same order).
        this._topbarItems = new TopbarItems();

        this._notifications = new Notifications(
            this._settings,
            () => this.openPreferences(),
            typeof this._topbarItems.getTrayActor === 'function'
                ? this._topbarItems.getTrayActor()
                : null,
            this._dock.getWorkspacesActor(),
        );

        // Tray / clock PopupMenus open outside the island — pin it open.
        if (typeof this._topbarItems.setMenuHoldCallback === 'function') {
            this._topbarItems.setMenuHoldCallback(open => {
                this._notifications?.setMenuHold?.(open);
            });
        }
    }

    disable() {
        // Unparent shared tray / workspaces from the notch BEFORE their owners
        // destroy them — otherwise notch teardown touches disposed St actors.
        this._notifications?.releaseSharedActors?.();

        // Restore hijacked tray/clock containers before destroying the notch.
        if (this._topbarItems) {
            this._topbarItems.destroy();
            this._topbarItems = null;
        }
        // Notch already released the workspaces actor; then Dock destroys it.
        if (this._notifications) {
            this._notifications.destroy();
            this._notifications = null;
        }
        if (this._dock) {
            this._dock.destroy();
            this._dock = null;
        }
        this._settings = null;
    }
}
