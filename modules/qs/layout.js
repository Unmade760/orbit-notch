import St from 'gi://St';

import {createQsNav} from './nav.js';
import {createSection} from './widgets.js';
import {buildSlidersSection} from './sliders.js';

/**
 * Scrollable QS column in GNOME order:
 * privacy → sliders → pill grid → background apps → media → system footer.
 *
 * Phase 0/1: only sliders are populated; other sections are empty hosts.
 *
 * @returns {{ actor: St.Widget, refresh: Function, destroy: Function }}
 */
export function buildQsLayout() {
    const nav = createQsNav();

    const scroll = new St.ScrollView({
        style_class: 'dynamic-bar-qs-scroll',
        x_expand: true,
        y_expand: true,
        overlay_scrollbars: true,
        hscrollbar_policy: St.PolicyType.NEVER,
        vscrollbar_policy: St.PolicyType.AUTOMATIC,
    });

    const column = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-column',
        vertical: true,
        x_expand: true,
    });
    scroll.set_child(column);
    nav.rootHost.add_child(scroll);

    const head = new St.BoxLayout({style_class: 'dynamic-bar-qs-head'});
    head.add_child(new St.Label({
        style_class: 'dynamic-bar-qs-title',
        text: 'Quick Settings',
        x_expand: true,
    }));
    column.add_child(head);

    // Section hosts (GNOME order). Later phases fill these in.
    const privacy = createSection('dynamic-bar-qs-section dynamic-bar-qs-privacy');
    privacy.setVisible(false);
    column.add_child(privacy.actor);

    const slidersSection = createSection('dynamic-bar-qs-section dynamic-bar-qs-sliders');
    column.add_child(slidersSection.actor);
    const sliders = buildSlidersSection(slidersSection.body);

    const pills = createSection('dynamic-bar-qs-section dynamic-bar-qs-pills');
    // Empty until Phase 2+; keep host for layout stability.
    pills.setVisible(false);
    column.add_child(pills.actor);

    const bgApps = createSection('dynamic-bar-qs-section dynamic-bar-qs-bg-apps');
    bgApps.setVisible(false);
    column.add_child(bgApps.actor);

    const media = createSection('dynamic-bar-qs-section dynamic-bar-qs-media');
    media.setVisible(false);
    column.add_child(media.actor);

    const system = createSection('dynamic-bar-qs-section dynamic-bar-qs-system');
    system.setVisible(false);
    column.add_child(system.actor);

    const refresh = () => {
        sliders.refresh?.();
        try {
            column.queue_relayout?.();
        } catch (e) {}
    };

    const destroy = () => {
        sliders.destroy?.();
        nav.destroy?.();
    };

    return {
        actor: nav.actor,
        nav,
        sections: {privacy, sliders: slidersSection, pills, bgApps, media, system},
        refresh,
        destroy,
    };
}
