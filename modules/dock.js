import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const ICON_SIZE = 24;
const PINNED_ICON_SIZE = 44; // preferred size — do not grow past this
const PINNED_ICON_MIN = 24;
const PINNED_BTN_PAD = 16; // horizontal padding on .dynamic-bar-pinned-icon (8+8)
const PINNED_GAP_MIN = 8;
const PINNED_SMART_LIMIT = 8;
/** Dead-time between workspace switches from scroll (touchpads spam SMOOTH events). */
const WS_SCROLL_DEAD_MS = 250;

/** Resolve pinned/favorite apps from org.gnome.shell favorite-apps. */
export function getPinnedApps() {
    const appSystem = Shell.AppSystem.get_default();
    const ids = global.settings.get_strv('favorite-apps');
    const apps = [];
    for (const id of ids) {
        const app = appSystem.lookup_app(id);
        if (app)
            apps.push(app);
    }
    return apps;
}

/** True when the app is running or has open windows. */
export function isAppRunning(app) {
    if (!app)
        return false;
    return app.state === Shell.AppState.RUNNING || app.get_n_windows() > 0;
}

/**
 * Favorites first, then running apps that are not favorites.
 * @param {Shell.AppSystem} [appSystem]
 * @param {ReturnType<typeof AppFavorites.getAppFavorites>} [favorites]
 */
export function getDockApps(appSystem = null, favorites = null) {
    const system = appSystem ?? Shell.AppSystem.get_default();
    const favs = favorites ?? AppFavorites.getAppFavorites();
    const apps = favs.getFavorites().slice();
    const seen = new Set(apps.map(a => a.get_id()));

    for (const app of system.get_running()) {
        const id = app.get_id();
        if (!seen.has(id)) {
            seen.add(id);
            apps.push(app);
        }
    }

    return apps;
}

/**
 * When the scrollbar is off, cap unlaunched favorites — never drop running apps.
 * If running alone exceeds the limit, show every running app.
 */
export function applyAppsSmartLimit(apps, limit = PINNED_SMART_LIMIT) {
    if (!apps || apps.length <= limit)
        return apps;

    const running = apps.filter(isAppRunning);
    const unlaunched = apps.filter(a => !isAppRunning(a));

    if (running.length >= limit)
        return running;

    const room = Math.max(0, limit - running.length);
    const keepIds = new Set([
        ...unlaunched.slice(0, room).map(a => a.get_id()),
        ...running.map(a => a.get_id()),
    ]);
    return apps.filter(a => keepIds.has(a.get_id()));
}

function _actorWidth(actor) {
    if (!actor)
        return 0;
    try {
        const box = actor.get_allocation_box();
        const w = box.x2 - box.x1;
        if (w > 1)
            return w;
    } catch (e) {}
    try {
        if (actor.width > 1)
            return actor.width;
    } catch (e) {}
    return 0;
}

/**
 * Prefer a fixed icon size; only shrink when the strip would overflow
 * even with minimum gaps. Never grow above PINNED_ICON_SIZE.
 */
export function computePinnedIconSize(count, availableWidth, _scrollEnabled) {
    if (count <= 0)
        return PINNED_ICON_SIZE;

    const width = Math.max(availableWidth || 0, 120);
    for (let size = PINNED_ICON_SIZE; size >= PINNED_ICON_MIN; size--) {
        const btn = size + PINNED_BTN_PAD;
        const need = count * btn + (count - 1) * PINNED_GAP_MIN;
        if (need <= width)
            return size;
    }
    return PINNED_ICON_MIN;
}

function _needsOverflow(count, iconSize, availableWidth) {
    if (count <= 1)
        return false;
    const btnW = iconSize + PINNED_BTN_PAD;
    return count * btnW + (count - 1) * PINNED_GAP_MIN > availableWidth + 0.5;
}

function _flexGap() {
    return new St.Widget({
        style_class: 'dynamic-bar-pinned-gap',
        x_expand: true,
        y_expand: false,
    });
}

function _contentKey(apps, size, span, focusApp) {
    const focusId = focusApp?.get_id?.() ?? '';
    const states = apps.map(a => {
        const id = a.get_id();
        const running = isAppRunning(a) ? '1' : '0';
        const active = id === focusId ? '1' : '0';
        return `${id}:${running}${active}`;
    }).join(',');
    return `${states}|${size}|${span}`;
}

/**
 * Populate the icon strip.
 * Span mode: edge-to-edge space-between (flex gaps between icons).
 * Overflow: tight gaps, natural width for ScrollView.
 * Caller sets strip width to availableWidth when spanning.
 * @param {Shell.App|null} [focusApp] currently focused app (WindowTracker)
 */
export function populatePinnedCluster(strip, apps, onActivated, iconSize, span, focusApp = null) {
    strip.destroy_all_children();
    strip.x_expand = true;
    strip.set_width(-1);

    if (apps.length === 0) {
        strip.spacing = 0;
        strip.add_child(new St.Label({
            style_class: 'dynamic-bar-pinned-empty',
            text: 'No apps',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
        }));
        return;
    }

    const focusId = focusApp?.get_id?.() ?? null;
    const addBtn = (app) => {
        strip.add_child(createPinnedAppButton(app, onActivated, iconSize, {
            running: isAppRunning(app),
            active: focusId !== null && app.get_id() === focusId,
        }));
    };

    if (span) {
        strip.spacing = 0;
        if (apps.length === 1) {
            strip.add_child(_flexGap());
            addBtn(apps[0]);
            strip.add_child(_flexGap());
            return;
        }
        for (let i = 0; i < apps.length; i++) {
            if (i > 0)
                strip.add_child(_flexGap());
            addBtn(apps[i]);
        }
        return;
    }

    strip.spacing = PINNED_GAP_MIN;
    for (const app of apps)
        addBtn(app);
}

/** @deprecated use populatePinnedCluster */
export function populatePinnedStrip(strip, apps, onActivated, iconSize, span, focusApp = null) {
    populatePinnedCluster(strip, apps, onActivated, iconSize, span, focusApp);
}

/**
 * Clickable app button with St.Icon + running/active indicator dot.
 * @param {object} [flags]
 * @param {boolean} [flags.running]
 * @param {boolean} [flags.active]
 */
export function createPinnedAppButton(app, onActivated, iconSize = PINNED_ICON_SIZE, flags = {}) {
    const { running = false, active = false } = flags;
    const btn = new St.Button({
        style_class: 'dynamic-bar-pinned-icon',
        reactive: true,
        can_focus: true,
        track_hover: true,
        button_mask: St.ButtonMask.ONE,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
        x_expand: false,
        y_expand: false,
    });

    const wrap = new St.BoxLayout({
        style_class: 'dynamic-bar-pinned-icon-wrap',
        vertical: true,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });

    const gicon = app.app_info?.get_icon?.() ?? null;
    const icon = new St.Icon({
        style_class: 'dynamic-bar-pinned-icon-image',
        icon_size: iconSize,
        fallback_icon_name: 'application-x-executable',
        x_align: Clutter.ActorAlign.CENTER,
    });
    if (gicon)
        icon.set_gicon(gicon);
    wrap.add_child(icon);

    // Dedicated indicator (border-bottom was clipped by ScrollView / easy to miss).
    const dot = new St.Widget({
        style_class: 'dynamic-bar-pinned-running-dot',
        x_align: Clutter.ActorAlign.CENTER,
        visible: running || active,
    });
    wrap.add_child(dot);

    btn.set_child(wrap);
    btn._pinnedIcon = icon;
    btn._runningDot = dot;
    btn._appId = app.get_id();
    btn.tooltip_text = app.get_name();

    if (running)
        btn.add_style_class_name('running');
    if (active)
        btn.add_style_class_name('active');

    btn.connect('clicked', () => {
        app.activate();
        onActivated?.(app);
        return Clutter.EVENT_STOP;
    });

    return btn;
}

/**
 * Apps body for the expanded island (favorites + running).
 * Caller must parent `actor` onto the stage, then call `refresh()`.
 * Call `releaseLayout()` before collapsing the island so fixed-size icons
 * cannot pin the notch's minimum size open.
 * @param {Function} onActivated
 * @param {Gio.Settings} [settings] extension settings (pinned-apps-scrollbar)
 * @returns {{ actor: St.Widget, refresh: Function, releaseLayout: Function, destroy: Function }}
 */
export function buildPinnedAppsBody(onActivated, settings = null) {
    const actor = new St.BoxLayout({
        style_class: 'dynamic-bar-pinned-body',
        vertical: true,
        x_expand: true,
        y_expand: true,
        visible: false,
    });

    const head = new St.BoxLayout({ style_class: 'dynamic-bar-pinned-head' });
    head.add_child(new St.Label({
        style_class: 'dynamic-bar-pinned-title',
        text: 'Apps',
        x_expand: true,
    }));
    const runningHint = new St.Label({
        style_class: 'dynamic-bar-pinned-hint',
        text: '',
    });
    head.add_child(runningHint);
    actor.add_child(head);

    // Stable tree: host → scroll → strip (BoxLayout / StScrollable).
    // Never put St.Bin in ScrollView — it is not StScrollable.
    // Span mode sets strip width to host width while visible; releaseLayout clears it.
    const host = new St.Bin({
        style_class: 'dynamic-bar-pinned-host',
        x_expand: true,
        y_expand: true,
    });

    const scroll = new St.ScrollView({
        style_class: 'dynamic-bar-pinned-scroll',
        x_expand: true,
        y_expand: true,
        overlay_scrollbars: true,
        hscrollbar_policy: St.PolicyType.NEVER,
        vscrollbar_policy: St.PolicyType.NEVER,
    });

    const strip = new St.BoxLayout({
        style_class: 'dynamic-bar-pinned-strip',
        vertical: false,
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });

    scroll.set_child(strip);
    host.set_child(scroll);
    actor.add_child(host);

    const appSystem = Shell.AppSystem.get_default();
    const favorites = AppFavorites.getAppFavorites();
    const windowTracker = Shell.WindowTracker.get_default();

    let settingId = 0;
    let allocId = 0;
    let visibleId = 0;
    let favChangedId = 0;
    let appStateId = 0;
    let installedId = 0;
    let focusAppId = 0;
    let idlePaintId = 0;
    let paintTries = 0;
    let appsCache = [];
    let painting = false;
    let lastContentKey = '';

    const scrollEnabled = () =>
        settings ? settings.get_boolean('pinned-apps-scrollbar') : false;

    const focusApp = () => windowTracker.focus_app;

    const availableWidth = () => {
        let w = _actorWidth(host);
        if (w < 2)
            w = _actorWidth(actor) - 28;
        if (w < 2)
            w = _actorWidth(scroll);
        if (w < 2) {
            // Open layer / notch often already has the open width while host is still 0
            let p = actor.get_parent();
            while (p && w < 2) {
                w = _actorWidth(p) - 28;
                p = p.get_parent();
            }
        }
        return w > 1 ? w : 0;
    };

    const applyScrollPolicy = (overflow) => {
        const on = scrollEnabled() && overflow;
        scroll.hscrollbar_policy = on
            ? St.PolicyType.AUTOMATIC
            : St.PolicyType.NEVER;
        if (on)
            scroll.add_style_class_name('has-scrollbar');
        else
            scroll.remove_style_class_name('has-scrollbar');
    };

    const clearIdlePaint = () => {
        if (idlePaintId) {
            GLib.Source.remove(idlePaintId);
            idlePaintId = 0;
        }
    };

    const countPinnedIcons = () => {
        let n = 0;
        for (const child of strip.get_children()) {
            if (child.has_style_class_name?.('dynamic-bar-pinned-icon'))
                n++;
        }
        return n;
    };

    // Retry until host/open-layer allocation exists (hide→show often has width 0
    // for several frames and may not re-emit notify::allocation).
    const schedulePaint = () => {
        if (idlePaintId)
            return;
        idlePaintId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 32, () => {
            idlePaintId = 0;
            if (!actor.visible)
                return GLib.SOURCE_REMOVE;
            paint();
            const need = appsCache.length > 0 && countPinnedIcons() === 0;
            const needWidth = appsCache.length > 0 && availableWidth() <= 0;
            if ((need || needWidth) && paintTries < 40) {
                paintTries++;
                schedulePaint();
            } else {
                paintTries = 0;
            }
            return GLib.SOURCE_REMOVE;
        });
    };

    const paint = () => {
        if (painting)
            return;
        if (!actor.get_stage() || !actor.visible)
            return;

        const measured = availableWidth();
        // Always build icons even before allocation — fallback width is for
        // sizing only; strip.set_width is applied once measured > 0.
        const width = measured > 0 ? measured : 600;

        painting = true;
        try {
            let apps = appsCache;
            const scrollingPref = scrollEnabled();
            // Never truncate running apps behind the favorites-only 8-cap.
            if (!scrollingPref)
                apps = applyAppsSmartLimit(apps, PINNED_SMART_LIMIT);

            const size = computePinnedIconSize(
                apps.length, width, scrollingPref);
            const overflow = scrollingPref && measured > 0 &&
                _needsOverflow(apps.length, size, measured);
            const span = apps.length > 0 && !overflow;
            const focused = focusApp();
            const contentKey = _contentKey(apps, size, span, focused);

            const icons = countPinnedIcons();
            const needsRebuild = contentKey !== lastContentKey ||
                (apps.length > 0 && icons === 0) ||
                (apps.length === 0 && strip.get_n_children() === 0);

            if (needsRebuild) {
                lastContentKey = contentKey;
                applyScrollPolicy(overflow);
                populatePinnedCluster(strip, apps, onActivated, size, span, focused);
            }

            if (span && measured > 0)
                strip.set_width(measured);
            else
                strip.set_width(-1);

            if (measured <= 0 && apps.length > 0)
                schedulePaint();
        } finally {
            painting = false;
        }
    };

    const refresh = () => {
        lastContentKey = '';
        paintTries = 0;
        appsCache = getDockApps(appSystem, favorites);
        const nRunning = appsCache.filter(isAppRunning).length;
        runningHint.text = nRunning > 0
            ? `${nRunning} running`
            : '';
        paint();
        schedulePaint();
    };

    /**
     * Unlock strip width before the island collapses.
     * Keep icon actors — destroying them caused empty reopen when paint
     * ran before allocation and never rebuilt.
     */
    const releaseLayout = () => {
        clearIdlePaint();
        paintTries = 0;
        lastContentKey = '';
        try {
            strip.set_width(-1);
        } catch (e) {}
    };

    allocId = host.connect('notify::allocation', () => paint());
    visibleId = actor.connect('notify::visible', () => {
        if (actor.visible)
            refresh();
        else
            clearIdlePaint();
    });

    favChangedId = favorites.connect('changed', () => refresh());
    appStateId = appSystem.connect('app-state-changed', () => refresh());
    installedId = appSystem.connect('installed-changed', () => {
        favorites.reload();
        refresh();
    });
    focusAppId = windowTracker.connect('notify::focus-app', () => {
        // Only need a rebuild when visible; refresh clears content key.
        if (actor.visible)
            refresh();
    });

    if (settings) {
        settingId = settings.connect('changed::pinned-apps-scrollbar', () => {
            refresh();
        });
    }

    // Do not refresh here — notch parents first, then calls refresh().

    const destroy = () => {
        clearIdlePaint();
        if (settingId && settings) {
            settings.disconnect(settingId);
            settingId = 0;
        }
        if (allocId) {
            host.disconnect(allocId);
            allocId = 0;
        }
        if (visibleId) {
            actor.disconnect(visibleId);
            visibleId = 0;
        }
        if (favChangedId) {
            favorites.disconnect(favChangedId);
            favChangedId = 0;
        }
        if (appStateId) {
            appSystem.disconnect(appStateId);
            appStateId = 0;
        }
        if (installedId) {
            appSystem.disconnect(installedId);
            installedId = 0;
        }
        if (focusAppId) {
            windowTracker.disconnect(focusAppId);
            focusAppId = 0;
        }
    };

    return { actor, refresh, releaseLayout, destroy };
}

/** Handles favorite apps, running window states, and workspace pills (main-bar strip). */
export class Dock {
    constructor() {
        this._box = new St.BoxLayout({
            style_class: 'dynamic-bar-dock',
            reactive: true,
            track_hover: true,
            x_expand: false,
            y_align: Clutter.ActorAlign.CENTER,
        });

        // Outer capsule (hover bg + hit target). Inner strip holds the dots.
        this._workspacesShell = new St.Bin({
            style_class: 'dynamic-bar-workspaces',
            reactive: true,
            track_hover: true,
            x_expand: false,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._workspacesBox = new St.BoxLayout({
            style_class: 'dynamic-bar-workspaces-inner',
            reactive: true,
            track_hover: true,
            x_expand: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._workspacesShell.set_child(this._workspacesBox);
        // Notch holds the shell actor; expose orientation helper on it.
        this._workspacesShell.setWorkspacesVertical =
            vertical => this.setWorkspacesVertical(vertical);
        this._appsBox = new St.BoxLayout({
            style_class: 'dynamic-bar-dock-apps',
            reactive: true,
            track_hover: true,
            x_expand: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._box.add_child(this._appsBox);

        // Scroll must be handled on shell, inner strip, and each dot — Clutter
        // delivers scroll-event to the actor under the pointer (often a pill),
        // so a shell-only handler feels intermittent.
        //
        // Do NOT call Main.wm.handleWorkspaceScroll alone: it ignores SMOOTH
        // scroll (what modern mice/touchpads emit) and returns PROPAGATE.
        this._wsScrollDeadId = 0;
        this._onWorkspaceScroll = (_actor, event) => this._handleWorkspaceScroll(event);
        // Expose for notch hosts / bar fallback when pick misses the capsule.
        this._workspacesShell._dynamicBarOnScroll = this._onWorkspaceScroll;
        this._scrollId = this._workspacesShell.connect(
            'scroll-event', this._onWorkspaceScroll);
        this._scrollBoxId = this._workspacesBox.connect(
            'scroll-event', this._onWorkspaceScroll);

        const syncHover = () => this._syncWorkspacesShellHover();
        this._workspacesShell.connect('enter-event', () => {
            syncHover();
            return Clutter.EVENT_PROPAGATE;
        });
        this._workspacesShell.connect('leave-event', (_a, event) => {
            const related = event.get_related?.() ?? null;
            if (related && this._workspacesShell.contains(related)) {
                syncHover();
                return Clutter.EVENT_PROPAGATE;
            }
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                syncHover();
                return GLib.SOURCE_REMOVE;
            });
            return Clutter.EVENT_PROPAGATE;
        });
        this._workspacesShell.connect('motion-event', () => {
            syncHover();
            return Clutter.EVENT_PROPAGATE;
        });

        this._workspaceManager = global.workspace_manager;
        this._nWorkspacesId = this._workspaceManager.connect(
            'notify::n-workspaces', () => this._redisplayWorkspaces());
        this._workspaceSwitchedId = this._workspaceManager.connect_after(
            'workspace-switched', () => this._updateActiveWorkspace());
        this._activeWorkspaceId = this._workspaceManager.connect(
            'active-workspace-changed', () => this._updateActiveWorkspace());

        this._appSystem = Shell.AppSystem.get_default();
        this._favorites = AppFavorites.getAppFavorites();

        this._favChangedId = this._favorites.connect('changed',
            () => this._redisplayApps());
        this._appStateId = this._appSystem.connect('app-state-changed',
            () => this._redisplayApps());
        this._installedId = this._appSystem.connect('installed-changed', () => {
            this._favorites.reload();
            this._redisplayApps();
        });

        this._redisplayWorkspaces();
        this._redisplayApps();
    }

    /** Injectible container for the main bar (apps strip). */
    getActor() {
        return this._box;
    }

    /** Workspace capsule — notch mounts this into the closed pill / open header. */
    getWorkspacesActor() {
        return this._workspacesShell;
    }

    /**
     * Stack workspace dots vertically for left/right vertical morph idle.
     * @param {boolean} vertical
     */
    setWorkspacesVertical(vertical) {
        if (!this._workspacesBox)
            return;
        this._workspacesBox.vertical = !!vertical;
        if (this._workspacesShell) {
            if (vertical)
                this._workspacesShell.add_style_class_name('vertical');
            else
                this._workspacesShell.remove_style_class_name('vertical');
        }
    }

    /** CSS :hover on the Bin misses when the pointer is on a child dot. */
    _syncWorkspacesShellHover() {
        const shell = this._workspacesShell;
        if (!shell)
            return;
        let over = false;
        if (shell.mapped) {
            try {
                const [x, y] = global.get_pointer();
                const [ax, ay] = shell.get_transformed_position();
                const [aw, ah] = shell.get_transformed_size();
                over = x >= ax && x <= ax + aw && y >= ay && y <= ay + ah;
            } catch (e) {
                over = !!shell.hover;
            }
        }
        if (over)
            shell.add_style_class_name('hovered');
        else
            shell.remove_style_class_name('hovered');
    }

    /**
     * Switch workspace from a scroll event, including SMOOTH deltas.
     * Mirrors Shell's discrete mapping + dash-to-dock's smooth handling.
     * @param {Clutter.Event} event
     * @returns {boolean}
     */
    _handleWorkspaceScroll(event) {
        if (Main.overview?.visible)
            return Clutter.EVENT_PROPAGATE;

        if (this._wsScrollDeadId)
            return Clutter.EVENT_STOP;

        if (event.type() !== Clutter.EventType.SCROLL)
            return Clutter.EVENT_PROPAGATE;

        const workspaceManager = global.workspace_manager;
        if (!workspaceManager)
            return Clutter.EVENT_PROPAGATE;

        const vertical = workspaceManager.layout_rows === -1;
        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        const activeWs = workspaceManager.get_active_workspace();
        const direction = event.get_scroll_direction();

        let motion = null;

        if (direction === Clutter.ScrollDirection.SMOOTH) {
            let dx = 0;
            let dy = 0;
            try {
                [dx, dy] = event.get_scroll_delta();
            } catch (e) {
                return Clutter.EVENT_PROPAGATE;
            }
            try {
                if (event.get_scroll_flags?.() & Clutter.ScrollFlags.INVERTED) {
                    dx *= -1;
                    dy *= -1;
                }
            } catch (e) {}

            // End-of-gesture / tiny noise — don't switch, don't eat the event.
            if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5)
                return Clutter.EVENT_PROPAGATE;

            if (Math.abs(dy) >= Math.abs(dx)) {
                if (dy < 0) {
                    motion = vertical
                        ? Meta.MotionDirection.UP
                        : (rtl ? Meta.MotionDirection.RIGHT : Meta.MotionDirection.LEFT);
                } else {
                    motion = vertical
                        ? Meta.MotionDirection.DOWN
                        : (rtl ? Meta.MotionDirection.LEFT : Meta.MotionDirection.RIGHT);
                }
            } else if (dx < 0) {
                motion = Meta.MotionDirection.LEFT;
            } else {
                motion = Meta.MotionDirection.RIGHT;
            }
        } else {
            switch (direction) {
            case Clutter.ScrollDirection.UP:
                motion = vertical
                    ? Meta.MotionDirection.UP
                    : (rtl ? Meta.MotionDirection.RIGHT : Meta.MotionDirection.LEFT);
                break;
            case Clutter.ScrollDirection.DOWN:
                motion = vertical
                    ? Meta.MotionDirection.DOWN
                    : (rtl ? Meta.MotionDirection.LEFT : Meta.MotionDirection.RIGHT);
                break;
            case Clutter.ScrollDirection.LEFT:
                motion = Meta.MotionDirection.LEFT;
                break;
            case Clutter.ScrollDirection.RIGHT:
                motion = Meta.MotionDirection.RIGHT;
                break;
            default:
                return Clutter.EVENT_PROPAGATE;
            }
        }

        if (motion == null)
            return Clutter.EVENT_PROPAGATE;

        const ws = activeWs.get_neighbor(motion);
        if (ws && ws !== activeWs)
            Main.wm.actionMoveWorkspace(ws);

        this._wsScrollDeadId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, WS_SCROLL_DEAD_MS, () => {
            this._wsScrollDeadId = 0;
            return GLib.SOURCE_REMOVE;
        });
        return Clutter.EVENT_STOP;
    }

    /** @deprecated use _redisplayApps — kept for any external callers */
    _redisplay() {
        this._redisplayApps();
    }

    _redisplayApps() {
        if (!this._appsBox)
            return;

        this._appsBox.destroy_all_children();

        for (const app of getDockApps(this._appSystem, this._favorites))
            this._appsBox.add_child(this._createIcon(app));
    }

    _redisplayWorkspaces() {
        if (!this._workspacesBox || !this._workspaceManager)
            return;

        this._workspacesBox.destroy_all_children();

        const n = this._workspaceManager.get_n_workspaces();
        for (let i = 0; i < n; i++)
            this._workspacesBox.add_child(this._createWorkspaceDot(i));

        this._updateActiveWorkspace();
    }

    _updateActiveWorkspace() {
        if (!this._workspacesBox || !this._workspaceManager)
            return;

        const active = this._workspaceManager.get_active_workspace_index();
        for (const child of this._workspacesBox.get_children()) {
            if (child._workspaceIndex === active)
                child.add_style_class_name('active');
            else
                child.remove_style_class_name('active');
        }
    }

    _createWorkspaceDot(index) {
        const btn = new St.Button({
            style_class: 'dynamic-bar-workspace-dot',
            reactive: true,
            can_focus: true,
            track_hover: true,
            button_mask: St.ButtonMask.ONE,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        btn._workspaceIndex = index;
        btn.tooltip_text = Meta.prefs_get_workspace_name(index);

        btn.connect('clicked', () => {
            const ws = this._workspaceManager?.get_workspace_by_index(index);
            if (ws)
                ws.activate(global.get_current_time());
            return Clutter.EVENT_STOP;
        });

        btn.connect('scroll-event', this._onWorkspaceScroll);

        // Keep capsule hover bg in sync while the pointer is on a dot.
        btn.connect('enter-event', () => {
            this._workspacesShell?.add_style_class_name('hovered');
            return Clutter.EVENT_PROPAGATE;
        });
        btn.connect('leave-event', () => {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._syncWorkspacesShellHover();
                return GLib.SOURCE_REMOVE;
            });
            return Clutter.EVENT_PROPAGATE;
        });
        btn.connect('motion-event', () => {
            this._workspacesShell?.add_style_class_name('hovered');
            return Clutter.EVENT_PROPAGATE;
        });

        return btn;
    }

    _createIcon(app) {
        const btn = new St.Button({
            style_class: 'dynamic-bar-dock-icon',
            reactive: true,
            can_focus: true,
            track_hover: true,
            button_mask: St.ButtonMask.ONE,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const icon = app.create_icon_texture(ICON_SIZE);
        btn.set_child(icon);

        if (isAppRunning(app))
            btn.add_style_class_name('running');

        btn.connect('clicked', () => {
            app.activate();
            return Clutter.EVENT_STOP;
        });

        btn.tooltip_text = app.get_name();
        return btn;
    }

    destroy() {
        if (this._nWorkspacesId && this._workspaceManager) {
            this._workspaceManager.disconnect(this._nWorkspacesId);
            this._nWorkspacesId = 0;
        }
        if (this._workspaceSwitchedId && this._workspaceManager) {
            this._workspaceManager.disconnect(this._workspaceSwitchedId);
            this._workspaceSwitchedId = 0;
        }
        if (this._activeWorkspaceId && this._workspaceManager) {
            this._workspaceManager.disconnect(this._activeWorkspaceId);
            this._activeWorkspaceId = 0;
        }
        if (this._scrollId && this._workspacesShell) {
            this._workspacesShell.disconnect(this._scrollId);
            this._scrollId = 0;
        }
        if (this._scrollBoxId && this._workspacesBox) {
            this._workspacesBox.disconnect(this._scrollBoxId);
            this._scrollBoxId = 0;
        }
        this._onWorkspaceScroll = null;
        if (this._workspacesShell)
            delete this._workspacesShell._dynamicBarOnScroll;
        if (this._wsScrollDeadId) {
            GLib.Source.remove(this._wsScrollDeadId);
            this._wsScrollDeadId = 0;
        }

        if (this._favChangedId) {
            this._favorites.disconnect(this._favChangedId);
            this._favChangedId = 0;
        }
        if (this._appStateId) {
            this._appSystem.disconnect(this._appStateId);
            this._appStateId = 0;
        }
        if (this._installedId) {
            this._appSystem.disconnect(this._installedId);
            this._installedId = 0;
        }

        if (this._workspacesShell) {
            const parent = this._workspacesShell.get_parent();
            if (parent)
                parent.remove_child(this._workspacesShell);
            this._workspacesShell.destroy();
            this._workspacesShell = null;
            this._workspacesBox = null;
        } else if (this._workspacesBox) {
            const parent = this._workspacesBox.get_parent();
            if (parent)
                parent.remove_child(this._workspacesBox);
            this._workspacesBox.destroy();
            this._workspacesBox = null;
        }
        this._appsBox = null;

        if (this._box) {
            this._box.destroy();
            this._box = null;
        }

        this._workspaceManager = null;
        this._favorites = null;
        this._appSystem = null;
    }
}
