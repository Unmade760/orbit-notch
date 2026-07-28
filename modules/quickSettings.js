import St from 'gi://St';

import {buildQsLayout} from './qs/layout.js';

/**
 * Custom Quick Settings panel for the expanded Dynamic Bar.
 *
 * Thin facade over `modules/qs/*`. Targets full GNOME QS parity over time
 * without reparenting `Main.panel.statusArea.quickSettings`.
 *
 * Phases 0–10: full custom QS (sliders, toggles, network, privacy, bg apps,
 * media strip, system footer, auto-rotate) — see `modules/qs/`.
 *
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

    const layout = buildQsLayout();
    actor.add_child(layout.actor);

    return {
        actor,
        refresh: () => layout.refresh(),
        destroy: () => layout.destroy(),
    };
}
