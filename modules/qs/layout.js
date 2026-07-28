import St from 'gi://St';

import {buildBackgroundAppsSection} from './backgroundApps.js';
import {createQsNav} from './nav.js';
import {buildMediaStrip} from './media.js';
import {buildPrivacySection} from './privacy.js';
import {buildSystemFooter} from './system.js';
import {createSection} from './widgets.js';
import {buildSlidersSection} from './sliders.js';
import {buildTogglesSection} from './toggles.js';

/**
 * Scrollable QS column in GNOME order:
 * privacy → sliders → pill grid → background apps → media → system footer.
 *
 * Phases 0–10: full custom QS feature set (see modules/qs/).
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

    // Privacy indicators sit at the top; hidden when all services idle.
    const privacy = createSection('dynamic-bar-qs-section dynamic-bar-qs-privacy');
    privacy.setVisible(false);
    column.add_child(privacy.actor);
    const privacyCtl = buildPrivacySection(privacy.body);
    privacyCtl.setSectionVisible(visible => privacy.setVisible(visible));

    const slidersSection = createSection('dynamic-bar-qs-section dynamic-bar-qs-sliders');
    column.add_child(slidersSection.actor);
    const sliders = buildSlidersSection(slidersSection.body);

    const pills = createSection('dynamic-bar-qs-section dynamic-bar-qs-pills');
    column.add_child(pills.actor);
    const toggles = buildTogglesSection(pills.body, nav);

    const bgApps = createSection('dynamic-bar-qs-section dynamic-bar-qs-bg-apps');
    bgApps.setVisible(false);
    column.add_child(bgApps.actor);
    const bgCtl = buildBackgroundAppsSection(bgApps.body);
    bgCtl.setSectionVisible(visible => bgApps.setVisible(visible));

    const media = createSection('dynamic-bar-qs-section dynamic-bar-qs-media');
    media.setVisible(false);
    column.add_child(media.actor);
    const mediaCtl = buildMediaStrip(media.body);
    mediaCtl.setSectionVisible(visible => media.setVisible(visible));

    const system = createSection('dynamic-bar-qs-section dynamic-bar-qs-system');
    column.add_child(system.actor);
    const systemCtl = buildSystemFooter(system.body, nav);

    const refresh = () => {
        privacyCtl.refresh?.();
        sliders.refresh?.();
        toggles.refresh?.();
        bgCtl.refresh?.();
        mediaCtl.refresh?.();
        systemCtl.refresh?.();
        try {
            column.queue_relayout?.();
        } catch (e) {}
    };

    const destroy = () => {
        // Tear down leaf controllers first so D-Bus/GObject signals detach
        // before nav/section actors go away.
        mediaCtl.destroy?.();
        bgCtl.destroy?.();
        systemCtl.destroy?.();
        privacyCtl.destroy?.();
        toggles.destroy?.();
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
