import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/**
 * Steal a Clutter actor from its parent into `host`, remembering how to restore it.
 * @param {Clutter.Actor} actor
 * @param {Clutter.Actor} host
 * @param {Array} stolen
 */
function _stealInto(actor, host, stolen) {
    if (!actor)
        return;
    const parent = actor.get_parent();
    if (!parent)
        return;
    const index = parent.get_children().indexOf(actor);
    parent.remove_child(actor);
    host.add_child(actor);
    stolen.push({ actor, parent, index });
}

/**
 * Island section embedding GNOME's native Quick Settings menu content.
 * @returns {{ actor: St.Widget, refresh: Function, destroy: Function }}
 */
export function buildQuickSettingsBody() {
    const actor = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-body',
        vertical: true,
        x_expand: true,
        y_expand: true,
        visible: false,
    });

    const head = new St.BoxLayout({ style_class: 'dynamic-bar-qs-head' });
    head.add_child(new St.Label({
        style_class: 'dynamic-bar-qs-title',
        text: 'Quick Settings',
        x_expand: true,
    }));
    actor.add_child(head);

    const scroll = new St.ScrollView({
        style_class: 'dynamic-bar-qs-scroll',
        x_expand: true,
        y_expand: true,
        overlay_scrollbars: true,
        hscrollbar_policy: St.PolicyType.NEVER,
        vscrollbar_policy: St.PolicyType.AUTOMATIC,
    });

    // BoxLayout is StScrollable; holds stolen QS box + overlay
    const host = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-host',
        vertical: true,
        x_expand: true,
        y_expand: true,
    });

    scroll.set_child(host);
    actor.add_child(scroll);

    const stolen = [];
    let qsIndicator = null;
    let indicatorWasVisible = true;
    let emptyLabel = null;

    const qs = Main.panel.statusArea?.quickSettings ?? null;
    if (!qs?.menu) {
        emptyLabel = new St.Label({
            style_class: 'dynamic-bar-qs-empty',
            text: 'Quick Settings unavailable',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
        });
        host.add_child(emptyLabel);
    } else {
        qsIndicator = qs;
        try {
            if (qs.container) {
                indicatorWasVisible = qs.container.visible;
                qs.container.visible = false;
            }
        } catch (e) {}

        // Live system toggles/sliders — keep them in sync by reparenting, not cloning
        try {
            if (qs.menu.box)
                _stealInto(qs.menu.box, host, stolen);
        } catch (e) {}

        // Wi-Fi / BT detail sheets live on the menu overlay
        try {
            if (qs.menu._overlay)
                _stealInto(qs.menu._overlay, host, stolen);
        } catch (e) {}

        if (stolen.length === 0) {
            emptyLabel = new St.Label({
                style_class: 'dynamic-bar-qs-empty',
                text: 'Could not embed Quick Settings',
                x_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
            });
            host.add_child(emptyLabel);
        }
    }

    const refresh = () => {
        try {
            host.queue_relayout?.();
            for (const { actor: child } of stolen)
                child.queue_relayout?.();
        } catch (e) {}
    };

    const destroy = () => {
        // Restore stolen actors before tearing down the host
        for (let i = stolen.length - 1; i >= 0; i--) {
            const { actor: child, parent, index } = stolen[i];
            if (!child || !parent)
                continue;
            try {
                const cur = child.get_parent();
                if (cur)
                    cur.remove_child(child);
                const at = Math.min(index, parent.get_n_children());
                parent.insert_child_at_index(child, at);
            } catch (e) {}
        }
        stolen.length = 0;

        if (qsIndicator?.container) {
            try {
                qsIndicator.container.visible = indicatorWasVisible;
            } catch (e) {}
        }
        qsIndicator = null;

        if (emptyLabel) {
            try {
                emptyLabel.destroy();
            } catch (e) {}
            emptyLabel = null;
        }
    };

    return { actor, refresh, destroy };
}
