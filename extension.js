import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import { Dock } from './modules/dock.js';
import { Notifications } from './modules/notifications.js';
import { TopbarItems } from './modules/topbarItems.js';

export default class DynamicBarExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._notifications = new Notifications(
            this._settings,
            () => this.openPreferences(),
        );
        // Main-bar strip: workspace pills + pinned/running apps (getActor()
        // mounts when the Dynamic Bar host lands). Island Apps tab still owns
        // its own AppSystem/WindowTracker listeners via buildPinnedAppsBody.
        this._dock = new Dock();
        this._topbarItems = new TopbarItems();
    }

    disable() {
        if (this._topbarItems) {
            this._topbarItems.destroy();
            this._topbarItems = null;
        }
        if (this._dock) {
            this._dock.destroy();
            this._dock = null;
        }
        if (this._notifications) {
            this._notifications.destroy();
            this._notifications = null;
        }
        this._settings = null;
    }
}
