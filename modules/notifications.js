import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { DynamicBarMediaController } from '../mediaController.js';
import { DynamicBarNotch } from '../notch.js';
import { SharedVisualizerEngine } from '../visualizer.js';

/** Retains the original island's media/notification features. */
export class Notifications {
    constructor(settings, openPreferences, trayActor = null, workspacesActor = null) {
        this._settings = settings;

        this._media = new DynamicBarMediaController(this._settings);
        this._media.start();

        this._notch = new DynamicBarNotch(
            this._settings, this._media, openPreferences, trayActor, workspacesActor);
        Main.layoutManager.addTopChrome(this._notch, {
            trackFullscreen: true,
            affectsStruts: false,
        });

        this._applyBannerBlock();
        this._notifToggleId = this._settings.connect('changed::enable-notifications',
            () => this._applyBannerBlock());

        this._place();
        this._monitorsId = Main.layoutManager.connect('monitors-changed', () => this._place());
        this._panelAllocId = Main.panel.connect('notify::height', () => this._place());
    }

    _applyBannerBlock() {
        if (!Main.messageTray)
            return;
        const block = this._settings.get_boolean('enable-notifications');
        Main.messageTray.bannerBlocked = block;
        // bannerBlocked is bypassed for critical/feedback notifications, whose
        // banners then slide in from the screen edge next to the notch — hide
        // the tray's banner surface entirely while dynamic-bar handles peeks
        Main.messageTray.visible = !block;
    }

    _place() {
        if (!this._notch)
            return;
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        this._notch.setMonitor(monitor);
        const panelH = Main.panel.height || Main.layoutManager.panelBox.height;
        if (panelH > 0)
            this._notch.setPanelHeight(panelH);
    }

    /** Forward tray/clock popup hold so the island does not collapse. */
    setMenuHold(open) {
        this._notch?.setMenuHold?.(open);
    }

    /**
     * Release tray / workspaces actors owned by TopbarItems / Dock before
     * those modules destroy them. Must run before TopbarItems.destroy().
     */
    releaseSharedActors() {
        this._notch?.releaseSharedActors?.();
    }

    destroy() {
        if (this._monitorsId) {
            Main.layoutManager.disconnect(this._monitorsId);
            this._monitorsId = 0;
        }
        if (this._panelAllocId) {
            Main.panel.disconnect(this._panelAllocId);
            this._panelAllocId = 0;
        }
        if (this._notifToggleId) {
            this._settings.disconnect(this._notifToggleId);
            this._notifToggleId = 0;
        }

        if (Main.messageTray) {
            Main.messageTray.bannerBlocked = false;
            Main.messageTray.visible = true;
        }
        if (this._notch) {
            // Belt-and-suspenders if releaseSharedActors() was not called first.
            this._notch.releaseSharedActors?.();
            Main.layoutManager.removeChrome(this._notch);
            this._notch.destroy();
            this._notch = null;
        }
        if (this._media) {
            this._media.stop();
            this._media = null;
        }
        SharedVisualizerEngine.destroy();
        this._settings = null;
    }
}
