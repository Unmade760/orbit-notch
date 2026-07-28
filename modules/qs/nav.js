import Clutter from 'gi://Clutter';
import St from 'gi://St';

/**
 * In-panel stack navigation for QS (root ↔ named subpages).
 * Does not use Shell PopupMenu overlays.
 *
 * Convention: choosing an option on a subpage should call `showRoot()`
 * so the subpage closes immediately (same as stock QS menus).
 *
 * @returns {{
 *   actor: St.Widget,
 *   rootHost: St.Widget,
 *   showRoot: Function,
 *   showPage: Function,
 *   registerPage: Function,
 *   destroy: Function,
 * }}
 */
export function createQsNav() {
    const actor = new St.Widget({
        style_class: 'dynamic-bar-qs-nav',
        layout_manager: new Clutter.BinLayout(),
        x_expand: true,
        y_expand: true,
    });

    const rootHost = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-nav-root',
        vertical: true,
        x_expand: true,
        y_expand: true,
        visible: true,
    });
    actor.add_child(rootHost);

    /** @type {Map<string, St.Widget>} */
    const pages = new Map();
    /** @type {Map<string, Function>} */
    const leaveHandlers = new Map();
    let current = 'root';

    const _leaveCurrent = () => {
        if (current === 'root')
            return;
        const handler = leaveHandlers.get(current);
        if (typeof handler === 'function') {
            try {
                handler();
            } catch (e) {}
        }
    };

    const showRoot = () => {
        _leaveCurrent();
        for (const [id, page] of pages) {
            page.visible = false;
            void id;
        }
        rootHost.visible = true;
        current = 'root';
    };

    /**
     * @param {string} id
     * @param {St.Widget} pageActor full page (usually includes back header)
     * @param {Function} [onLeave] called when navigating away from this page
     */
    const registerPage = (id, pageActor, onLeave = null) => {
        if (!id || !pageActor)
            return;
        if (pages.has(id)) {
            const old = pages.get(id);
            if (old?.get_parent() === actor)
                actor.remove_child(old);
        }
        pageActor.visible = false;
        pages.set(id, pageActor);
        if (typeof onLeave === 'function')
            leaveHandlers.set(id, onLeave);
        else
            leaveHandlers.delete(id);
        actor.add_child(pageActor);
    };

    /** @param {string} id */
    const showPage = (id) => {
        const page = pages.get(id);
        if (!page)
            return;
        if (current !== id)
            _leaveCurrent();
        rootHost.visible = false;
        for (const [pid, p] of pages)
            p.visible = pid === id;
        current = id;
    };

    /**
     * Build a standard subpage chrome with back button.
     * @param {string} title
     * @param {Function} [onBack]
     * @returns {{ actor: St.BoxLayout, body: St.BoxLayout }}
     */
    const createSubpage = (title, onBack = null) => {
        const page = new St.BoxLayout({
            style_class: 'dynamic-bar-qs-subpage',
            vertical: true,
            x_expand: true,
            y_expand: true,
        });

        const head = new St.BoxLayout({
            style_class: 'dynamic-bar-qs-subpage-head',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const back = new St.Button({
            style_class: 'dynamic-bar-qs-icon-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            button_mask: St.ButtonMask.ONE,
        });
        back.set_child(new St.Icon({
            style_class: 'dynamic-bar-qs-icon',
            icon_name: 'go-previous-symbolic',
            icon_size: 16,
        }));
        back.connect('clicked', () => {
            if (typeof onBack === 'function')
                onBack();
            else
                showRoot();
            return Clutter.EVENT_STOP;
        });
        head.add_child(back);
        head.add_child(new St.Label({
            style_class: 'dynamic-bar-qs-title',
            text: title || '',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        page.add_child(head);

        const body = new St.BoxLayout({
            style_class: 'dynamic-bar-qs-subpage-body',
            vertical: true,
            x_expand: true,
            y_expand: true,
        });
        page.add_child(body);

        return { actor: page, body };
    };

    const destroy = () => {
        pages.clear();
        leaveHandlers.clear();
        current = 'root';
    };

    return {
        actor,
        rootHost,
        showRoot,
        showPage,
        registerPage,
        createSubpage,
        get current() {
            return current;
        },
        destroy,
    };
}
