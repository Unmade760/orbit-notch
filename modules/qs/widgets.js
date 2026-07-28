import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Slider from 'resource:///org/gnome/shell/ui/slider.js';

/**
 * Shared QS primitives for the custom island Quick Settings.
 * Subpages use in-panel nav (see nav.js) — not Shell PopupMenu overlays.
 */

/** @param {St.Widget} actor @param {boolean} visible */
export function setVisible(actor, visible) {
    if (!actor)
        return;
    actor.visible = !!visible;
}

/**
 * Vertical section host with optional title.
 * @param {string} styleClass
 * @param {string} [title]
 * @returns {{ actor: St.BoxLayout, body: St.BoxLayout, setVisible: Function }}
 */
export function createSection(styleClass, title = '') {
    const actor = new St.BoxLayout({
        style_class: styleClass,
        vertical: true,
        x_expand: true,
        visible: true,
    });

    if (title) {
        actor.add_child(new St.Label({
            style_class: 'dynamic-bar-qs-section-title',
            text: title,
            x_expand: true,
        }));
    }

    const body = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-section-body',
        vertical: true,
        x_expand: true,
    });
    actor.add_child(body);

    return {
        actor,
        body,
        setVisible: (v) => setVisible(actor, v),
    };
}

/**
 * Icon button + slider (+ optional percent label).
 * @param {{
 *   iconName?: string,
 *   accessibleName?: string,
 *   onIconClicked?: Function,
 *   showPercent?: boolean,
 * }} [opts]
 * @returns {{
 *   actor: St.BoxLayout,
 *   iconBtn: St.Button,
 *   icon: St.Icon,
 *   slider: object,
 *   pct: St.Label|null,
 *   setIconName: Function,
 *   setPercentText: Function,
 *   setVisible: Function,
 * }}
 */
export function createSliderRow(opts = {}) {
    const {
        iconName = 'audio-volume-high-symbolic',
        accessibleName = 'Slider',
        onIconClicked = null,
        showPercent = true,
    } = opts;

    const actor = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-row',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });

    const iconBtn = new St.Button({
        style_class: 'dynamic-bar-qs-icon-btn',
        reactive: true,
        can_focus: true,
        track_hover: true,
        button_mask: St.ButtonMask.ONE,
    });
    const icon = new St.Icon({
        style_class: 'dynamic-bar-qs-icon',
        icon_name: iconName,
        icon_size: 18,
    });
    iconBtn.set_child(icon);
    actor.add_child(iconBtn);

    if (typeof onIconClicked === 'function') {
        iconBtn.connect('clicked', () => {
            onIconClicked();
            return Clutter.EVENT_STOP;
        });
    }

    const slider = new Slider.Slider(0);
    slider.add_style_class_name('dynamic-bar-qs-slider');
    slider.x_expand = true;
    slider.accessible_name = accessibleName;
    actor.add_child(slider);

    let pct = null;
    if (showPercent) {
        pct = new St.Label({
            style_class: 'dynamic-bar-qs-pct',
            text: '—',
            y_align: Clutter.ActorAlign.CENTER,
        });
        actor.add_child(pct);
    }

    return {
        actor,
        iconBtn,
        icon,
        slider,
        pct,
        setIconName: (name) => {
            if (icon && name)
                icon.icon_name = name;
        },
        setPercentText: (text) => {
            if (pct)
                pct.text = text;
        },
        setVisible: (v) => setVisible(actor, v),
    };
}

/**
 * Split pill: icon toggles state; label/chevron opens a subpage.
 * @param {{
 *   title: string,
 *   iconName?: string,
 *   subtitle?: string,
 *   onToggle?: Function,
 *   onOpen?: Function,
 * }} opts
 */
export function createPillToggle(opts) {
    const {
        title,
        iconName = 'emblem-system-symbolic',
        subtitle = '',
        onToggle = null,
        onOpen = null,
    } = opts;

    const actor = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-pill',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });

    const iconBtn = new St.Button({
        style_class: 'dynamic-bar-qs-pill-icon',
        reactive: true,
        can_focus: true,
        track_hover: true,
        button_mask: St.ButtonMask.ONE,
    });
    const icon = new St.Icon({
        style_class: 'dynamic-bar-qs-icon',
        icon_name: iconName,
        icon_size: 18,
    });
    iconBtn.set_child(icon);
    actor.add_child(iconBtn);

    const textBtn = new St.Button({
        style_class: 'dynamic-bar-qs-pill-text',
        reactive: true,
        can_focus: true,
        track_hover: true,
        button_mask: St.ButtonMask.ONE,
        x_expand: true,
        x_align: Clutter.ActorAlign.FILL,
    });
    const textInner = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-pill-text-inner',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const titleLabel = new St.Label({
        style_class: 'dynamic-bar-qs-toggle-label',
        text: title,
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const stateLabel = new St.Label({
        style_class: 'dynamic-bar-qs-toggle-state',
        text: subtitle,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const chevron = new St.Icon({
        style_class: 'dynamic-bar-qs-icon',
        icon_name: 'go-next-symbolic',
        icon_size: 14,
    });
    textInner.add_child(titleLabel);
    textInner.add_child(stateLabel);
    textInner.add_child(chevron);
    textBtn.set_child(textInner);
    actor.add_child(textBtn);

    if (typeof onToggle === 'function') {
        iconBtn.connect('clicked', () => {
            onToggle();
            return Clutter.EVENT_STOP;
        });
    }
    if (typeof onOpen === 'function') {
        textBtn.connect('clicked', () => {
            onOpen();
            return Clutter.EVENT_STOP;
        });
    }

    return {
        actor,
        iconBtn,
        icon,
        titleLabel,
        stateLabel,
        setActive: (active) => {
            if (active)
                actor.add_style_class_name('active');
            else
                actor.remove_style_class_name('active');
        },
        setSubtitle: (text) => {
            stateLabel.text = text || '';
        },
        setIconName: (name) => {
            if (name)
                icon.icon_name = name;
        },
        setVisible: (v) => setVisible(actor, v),
    };
}

/**
 * Single-click toggle (no split / no subpage).
 * @param {{
 *   title: string,
 *   iconName?: string,
 *   subtitle?: string,
 *   onClicked?: Function,
 *   variant?: 'row'|'tile',
 * }} opts
 * `tile` matches stock QS QuickToggle: icon above label, for 2-col grids.
 */
export function createSimpleToggle(opts) {
    const {
        title,
        iconName = 'emblem-system-symbolic',
        subtitle = '',
        onClicked = null,
        variant = 'row',
    } = opts;

    const isTile = variant === 'tile';
    const btn = new St.Button({
        style_class: isTile
            ? 'dynamic-bar-qs-toggle dynamic-bar-qs-toggle-tile'
            : 'dynamic-bar-qs-toggle',
        reactive: true,
        can_focus: true,
        track_hover: true,
        button_mask: St.ButtonMask.ONE,
        x_expand: true,
        x_align: Clutter.ActorAlign.FILL,
        visible: true,
    });
    const inner = new St.BoxLayout({
        style_class: isTile
            ? 'dynamic-bar-qs-toggle-inner dynamic-bar-qs-toggle-inner-tile'
            : 'dynamic-bar-qs-toggle-inner',
        vertical: isTile,
        x_expand: true,
        y_align: isTile ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER,
    });
    const icon = new St.Icon({
        style_class: 'dynamic-bar-qs-icon',
        icon_name: iconName,
        icon_size: isTile ? 20 : 18,
        x_align: isTile ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER,
    });
    const titleLabel = new St.Label({
        style_class: 'dynamic-bar-qs-toggle-label',
        text: title,
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const stateLabel = new St.Label({
        style_class: 'dynamic-bar-qs-toggle-state',
        text: subtitle,
        y_align: Clutter.ActorAlign.CENTER,
        visible: !isTile && !!subtitle,
    });
    inner.add_child(icon);
    if (isTile) {
        // Title under icon — stock QuickToggle layout.
        inner.add_child(titleLabel);
    } else {
        inner.add_child(titleLabel);
        inner.add_child(stateLabel);
    }
    btn.set_child(inner);

    if (typeof onClicked === 'function') {
        btn.connect('clicked', () => {
            onClicked();
            return Clutter.EVENT_STOP;
        });
    }

    return {
        actor: btn,
        icon,
        titleLabel,
        stateLabel,
        setActive: (active) => {
            if (active)
                btn.add_style_class_name('active');
            else
                btn.remove_style_class_name('active');
        },
        setSubtitle: (text) => {
            stateLabel.text = text || '';
            if (!isTile)
                stateLabel.visible = !!(text && text.length);
        },
        setIconName: (name) => {
            if (name)
                icon.icon_name = name;
        },
        setVisible: (v) => setVisible(btn, v),
    };
}
