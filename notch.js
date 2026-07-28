import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import UPowerGlib from 'gi://UPowerGlib';
import Shell from 'gi://Shell';
import cairo from 'gi://cairo';

// mutter 48+ ships a blur library whose background mode can round its own
// corners; older shells fall back to the square Shell.BlurEffect
let Blur = null;
try {
    Blur = (await import('gi://Blur')).default;
} catch (e) {}

import { DynamicBarSpringAnimator, SPRINGS } from './spring.js';
import { getTheme, getBlurParams } from './themes.js';
import { DynamicBarCalendar } from './calendar.js';
import { DynamicBarVisualizer } from './visualizer.js';
import { DynamicBarNotifications } from './notifications.js';
import { DynamicBarShelf } from './shelf.js';
import { buildPinnedAppsBody } from './modules/dock.js';
import { buildQuickSettingsBody } from './modules/quickSettings.js';
import { DynamicBarClipboard, buildClipboardBody } from './modules/clipboard.js';
import {
    normalizeSnapEdge,
    positionForSize,
    resolveDragRelease,
    autohideTranslation,
    settleTransform,
    clampToMonitor,
    useVerticalSideLayout,
    nearestEdge,
    collapsedCornerRadii,
} from './modules/geometry.js';
import { LyricsClient } from './lyricsClient.js';
import { DynamicBarLyricsWidget } from './lyricsWidget.js';

const NOTIF_H = 76;
const LYR_H = 40;
const ART_CLOSED = 20;
const ART_OPEN = 90;

const RADIUS = { closed: { top: 0, bottom: 12 }, open: { top: 19, bottom: 24 } };

const HINT_GROW_W = 16;
const HINT_GROW_H = 4;

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = t => Math.max(0, Math.min(1, t));

export const DynamicBarNotch = GObject.registerClass(
class DynamicBarNotch extends St.Widget {
    _init(settings, media, openPrefs, trayActor = null, workspacesActor = null) {
        super._init({
            style_class: 'dynamic-bar',
            reactive: true,
            track_hover: true,
            clip_to_allocation: true,
            layout_manager: new Clutter.BinLayout(),
        });

        this._settings = settings;
        this._media = media;
        this._openPrefsCb = openPrefs || null;
        this._trayActor = trayActor || null;
        this._workspacesActor = workspacesActor || null;
        this._transientTimeouts = new Set();
        this._destroyed = false;
        this._monitor = null;
        this._open = false;
        this._hidden = false;
        this._hideTimer = 0;
        this._openFrac = 0;
        this._rTop = RADIUS.closed.top;
        this._rBottom = RADIUS.closed.bottom;
        this._accent = null;

        // Free-floating geometry (Phase 1)
        this._snapEdge = normalizeSnapEdge(settings.get_string('snap-edge'));
        this._anchorCenterX = 0;
        this._anchorCenterY = 0;
        this._anchorsReady = false;
        this._dragging = false;
        this._didDrag = false;
        this._dragAction = null;
        this._dragIds = [];
        this._posAnim = null;
        this._snapSaveId = 0;
        this._suppressSettingsReload = false;
        this._orientationSettled = true;
        this._grabSafetyId = 0;

        this._expMode = 'home';
        this._openTimer = 0;
        this._hinting = false;
        this._view = 'media';
        this._peeking = false;
        this._unread = false;
        this._expandedGroups = new Set();
        this._expandedItems = new Set();

        this._baseCw = settings.get_int('closed-width');
        this._baseCh = settings.get_int('closed-height');
        this._cw = this._baseCw;
        this._ch = this._baseCh;

        this._openW = settings.get_int('open-width');
        this._openH = settings.get_int('open-height');
        this._notifW = settings.get_int('notif-width');
        this._lyrW = settings.get_int('lyrics-width');
        this._edgeDist = settings.get_int('edge-distance');
        this._radClosed = settings.get_int('radius-closed');
        this._radPill = settings.get_int('radius-pill');
        this._radOpen = settings.get_int('radius-open');
        this._sizeIds = ['closed-width', 'closed-height', 'open-width',
            'open-height', 'notif-width', 'lyrics-width', 'edge-distance',
            'radius-closed', 'radius-pill', 'radius-open']
            .map(k => settings.connect(`changed::${k}`, () => this._onSizesChanged()));
        this._posSettingIds = ['pill-x', 'pill-y', 'snap-edge', 'snap-to-edges',
            'side-edge-orientation', 'snap-radius', 'edge-corner-style']
            .map(k => settings.connect(`changed::${k}`, () => {
                if (this._dragging || this._suppressSettingsReload)
                    return;
                this._loadPositionFromSettings();
                this._syncVerticalMorphSize();
                this._updateSideOrientation(true);
                this._shape?.queue_repaint?.();
            }));

        this._lyricsClient = new LyricsClient();
        this._lyrics = null;
        this._lyricsMode = false;
        this._lyricsToken = 0;
        this._lyricsTimer = 0;
        this._trackKey = null;

        this._anim = new DynamicBarSpringAnimator(this);
        this._posAnim = new DynamicBarSpringAnimator(this);

        this._setupDrag();

        this._calendar = new DynamicBarCalendar();
        this._calendar.start();
        this._calId = this._calendar.connect('updated', () => {
            if (this._openLayer.opacity > 0) this._renderCalendar();
        });

        this._dndSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.notifications' });

        this._notifications = new DynamicBarNotifications(settings);
        this._notifications.start();
        this._notifArrivedId = this._notifications.connect('arrived', (_n, item) => {

            if (this._dndSettings.get_boolean('show-banners')) {
                this._unread = true;
                this._updateClosedDot();
            }
            this._showPeek(item);
        });
        this._notifChangedId = this._notifications.connect('changed', () => {
            if (this._view === 'notifs' && this._openLayer.opacity > 0) this._renderNotifList();
        });

        this._shelf = new DynamicBarShelf();
        this._shelf.start();
        this._pasteTarget = null;
        this._shelfChangedId = this._shelf.connect('changed', () => {
            this._updateShelfBadge();
            if (this._view === 'shelf' && this._openLayer.opacity > 0) this._renderShelf();
        });

        this._clipboard = new DynamicBarClipboard();
        this._clipboard.start();
        this._clipboardChangedId = this._clipboard.connect('changed', () => {
            this._updateClipboardBadge();
            if (this._view === 'clipboard' && this._openLayer.opacity > 0)
                this._refreshClipboard?.();
        });

        try {
            this._upower = UPowerGlib.Client.new_full(null);
            this._battId = this._upower.connect('notify::display-device', () => this._updateBattery());
        } catch (e) { this._upower = null; }

        this._buildShape();
        this._buildGradient();
        this._buildClosedLayer();
        this._buildOpenLayer();
        this._buildNotifLayer();
        this._applyTheme();
        this._themeIds = ['theme', 'theme-open', 'blur-auto', 'blur-radius', 'blur-opacity']
            .map(k => settings.connect(`changed::${k}`, () => this._applyTheme()));
        this._updateBattery();
        this._renderCalendar();

        this._loadPositionFromSettings();
        this._syncVerticalMorphSize(true);
        this._updateSideOrientation(true);

        this._autohideId = settings.connect('changed::autohide', () => this._syncAutohide());

        this._menuHold = false;
        this._hoverId = this.connect('notify::hover', () => this._onHover());
        this.connect('motion-event', () => {
            this._syncWorkspacesHoverStyle();
            // Never expand while a drag is pending or in progress.
            if (this._dragging || this._dragPending || this._didDrag)
                return Clutter.EVENT_PROPAGATE;
            // Hover stays true when moving workspace capsule → rest of bar, so
            // notify::hover never re-fires. Drive open/suppress from motion.
            if (this.hover && !this._open && this._settings.get_boolean('open-on-hover')) {
                if (this._hoveringWorkspacesCollapsed()) {
                    this._clearOpenTimer();
                    this._retractHint();
                } else {
                    this._clearCloseTimer();
                    this._scheduleOpen();
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this.connect('button-press-event', (_a, event) => {
            this._didDrag = false;
            if (event.get_button() === Clutter.BUTTON_PRIMARY) {
                // Cancel any pending hover-open before we know if this is a drag.
                this._clearOpenTimer();
                this._retractHint();
                this._beginDragTracking(event);
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this.connect('button-release-event', (_a, event) => {
            if (this._dragging || this._didDrag)
                return Clutter.EVENT_PROPAGATE;
            if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                return Clutter.EVENT_PROPAGATE;
            return this._onClick();
        });
        this._mediaId = this._media.connect('changed', () => this._onMediaChanged());
        this._watchWorkspacesHover();

        this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            if (this._destroyed) {
                this._tickId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });

        this.connect('destroy', () => this._onDestroy());
        this._onMediaChanged();
    }

    setMonitor(monitor) {
        this._monitor = monitor;
        this._loadPositionFromSettings();
        this._syncVerticalMorphSize(true);
        this._updateSideOrientation(true);
        this._syncAutohide();
    }

    /**
     * Pin the island open while an external popup (tray / clock menu) is up.
     * Right-clicking AppIndicator icons moves the pointer onto the menu, which
     * would otherwise clear hover and collapse the bar.
     * @param {boolean} open
     */
    setMenuHold(open) {
        const next = !!open;
        if (next === this._menuHold)
            return;
        this._menuHold = next;
        if (next) {
            this._clearCloseTimer();
            this._clearHideTimer();
            this._clearOpenTimer();
            this._retractHint();
            return;
        }
        if (!this.hover) {
            this._scheduleClose();
            this._scheduleHide();
        }
    }

    /** @returns {boolean} */
    _interactionPinned() {
        return !!(this._menuHold || this._playerPickerOpen || this._dragging);
    }

    /**
     * Panel-height coupling is disabled for the free-floating pill — collapsed
     * height comes from the closed-height setting.
     * @param {number} _h
     */
    setPanelHeight(_h) {
        // no-op (Phase 1 free-float)
    }

    _lyricsActive() {
        return this._lyricsMode && this._lyrics && this._lyrics.length > 0;
    }

    _onSizesChanged() {
        this._baseCw = this._settings.get_int('closed-width');
        this._baseCh = this._settings.get_int('closed-height');
        this._openW = this._settings.get_int('open-width');
        this._openH = this._settings.get_int('open-height');
        this._notifW = this._settings.get_int('notif-width');
        this._lyrW = this._settings.get_int('lyrics-width');
        this._edgeDist = this._settings.get_int('edge-distance');
        this._radClosed = this._settings.get_int('radius-closed');
        this._radPill = this._settings.get_int('radius-pill');
        this._radOpen = this._settings.get_int('radius-open');
        const active = this._lyricsActive();
        this._cw = active ? this._lyrW : this._baseCw;
        this._ch = active ? LYR_H : this._baseCh;
        if (this._open) this._animateGeom(this._openW, this._openH, SPRINGS.open);
        else if (this._peeking) {
            const c = this._collapsedAlloc();
            this._animateGeom(this._notifW, Math.max(c.h, NOTIF_H), SPRINGS.peek);
        } else {
            const c = this._collapsedAlloc();
            this._animateGeom(c.w, c.h, SPRINGS.close);
        }
    }

    _refreshClosedSize() {
        const active = this._lyricsActive();
        const w = active ? this._lyrW : this._baseCw;
        const h = active ? LYR_H : this._baseCh;
        if (w === this._cw && h === this._ch) return;
        this._cw = w;
        this._ch = h;
        if (!this._open && !this._peeking)
            this._syncVerticalMorphSize(true);
    }

    _applyTheme() {
        const closed = getTheme(this._settings.get_string('theme'));
        const openId = this._settings.get_string('theme-open');
        const open = openId === 'same' ? closed : getTheme(openId);
        const blurAuto = this._settings.get_boolean('blur-auto');
        if (!blurAuto) {
            // manual blur tint opacity: override the alpha of blur themes' fill
            const a = this._settings.get_int('blur-opacity') / 100;
            for (const t of [closed, open]) {
                if (t.blur)
                    t.fillRgba = [t.fillRgba[0], t.fillRgba[1], t.fillRgba[2], a];
            }
        }
        this._themeClosed = closed;
        this._themeOpen = open;

        const styleFor = t => t.text ? `color: ${t.text};` : null;
        this._closedLayer.set_style(styleFor(closed));
        if (this._lyricsLayer) this._lyricsLayer.set_style(styleFor(closed));
        this._openLayer.set_style(styleFor(open));
        if (this._notifLayer) this._notifLayer.set_style(styleFor(open));

        this.remove_effect_by_name('dynamic-bar-blur');
        this._blurFx = null;
        const blurTheme = closed.blur ? closed : (open.blur ? open : null);
        if (blurTheme) {
            const p = getBlurParams(blurTheme);
            if (!blurAuto)
                p.radius = this._settings.get_int('blur-radius');
            const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            if (Blur) {
                this._blurFx = new Blur.BlurEffect({
                    mode: Blur.BlurMode.BACKGROUND,
                    radius: p.radius * sf,
                    brightness: p.brightness,
                    corner_radius: this._rBottom * sf,
                });
            } else {
                this._blurFx = new Shell.BlurEffect({
                    mode: Shell.BlurMode.BACKGROUND,
                    radius: p.radius * sf,
                    brightness: p.brightness,
                });
            }
            this.add_effect_with_name('dynamic-bar-blur', this._blurFx);
        }

        this._shape.queue_repaint();
        if (this._gradient) this._gradient.queue_repaint();
    }

    _fillNow() {
        const a = this._themeClosed?.fillRgba ?? [0, 0, 0, 1];
        const b = this._themeOpen?.fillRgba ?? a;
        const f = clamp01(this._expFrac ?? 0);
        return [lerp(a[0], b[0], f), lerp(a[1], b[1], f),
                lerp(a[2], b[2], f), lerp(a[3], b[3], f)];
    }

    _buildShape() {
        this._shape = new St.DrawingArea({ x_expand: true, y_expand: true });
        this._shape.connect('repaint', area => this._drawShape(area));
        this.add_child(this._shape);
    }

    _drawShape(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        if (w <= 0 || h <= 0) {
            cr.$dispose();
            return;
        }
        const rt = Math.min(this._rTop, w / 2, h / 2);
        const rb = Math.min(this._rBottom, w / 2, h / 2);

        cr.newSubPath();
        cr.arc(rt, rt, rt, Math.PI, 1.5 * Math.PI);
        cr.arc(w - rt, rt, rt, 1.5 * Math.PI, 2 * Math.PI);
        cr.arc(w - rb, h - rb, rb, 0, 0.5 * Math.PI);
        cr.arc(rb, h - rb, rb, 0.5 * Math.PI, Math.PI);
        cr.closePath();

        const [fr, fg, fb, fa] = this._fillNow();
        cr.setSourceRGBA(fr, fg, fb, fa);
        cr.fill();
        cr.$dispose();
    }

    _buildGradient() {
        this._gradient = new St.DrawingArea({ x_expand: true, y_expand: true, opacity: 0 });
        this._gradPalette = null;
        this._gradPhase = 0;
        this._gradTimer = 0;
        this._gradient.connect('repaint', area => this._drawGradient(area));
        this.add_child(this._gradient);
    }

    _setPalette(palette) {

        const lift = c => ({
            r: Math.min(255, c.r + 30), g: Math.min(255, c.g + 30), b: Math.min(255, c.b + 30),
        });
        this._gradPalette = {
            base: palette.base,
            colors: palette.colors.map(lift),
        };
        this._gradient.queue_repaint();
    }

    _drawGradient(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const pal = this._gradPalette;
        if (!pal || !this._settings.get_boolean('enable-gradient') || w <= 0 || h <= 0) {
            cr.$dispose();
            return;
        }

        const rt = Math.min(this._rTop, w / 2, h / 2);
        const rb = Math.min(this._rBottom, w / 2, h / 2);
        cr.newSubPath();
        cr.arc(rt, rt, rt, Math.PI, 1.5 * Math.PI);
        cr.arc(w - rt, rt, rt, 1.5 * Math.PI, 2 * Math.PI);
        cr.arc(w - rb, h - rb, rb, 0, 0.5 * Math.PI);
        cr.arc(rb, h - rb, rb, 0.5 * Math.PI, Math.PI);
        cr.closePath();
        cr.clip();

        const [br, bg, bb, ba] = this._fillNow();
        cr.setSourceRGBA(br, bg, bb, ba);
        cr.paint();

        const t = this._gradPhase;
        const cols = pal.colors;
        for (let i = 0; i < cols.length; i++) {
            const c = cols[i];
            const cx = w * (0.5
                + 0.30 * Math.sin(t * 0.50 + i * 1.7)
                + 0.12 * Math.sin(t * 0.23 + i * 3.1));
            const cy = h * (0.14
                + 0.10 * Math.cos(t * 0.41 + i * 2.2)
                + 0.05 * Math.sin(t * 0.29 + i * 1.3));
            const rad = Math.max(w, h) * (0.30 + 0.07 * Math.sin(t * 0.37 + i));
            const g = new cairo.RadialGradient(cx, cy, 0, cx, cy, rad);
            g.addColorStopRGBA(0, c.r / 255, c.g / 255, c.b / 255, 0.6);
            g.addColorStopRGBA(1, c.r / 255, c.g / 255, c.b / 255, 0);
            cr.setSource(g);
            cr.paint();
        }

        const fade = new cairo.LinearGradient(0, 0, 0, h);
        fade.addColorStopRGBA(0.00, br, bg, bb, 0);
        fade.addColorStopRGBA(0.40, br, bg, bb, 0.45 * ba);
        fade.addColorStopRGBA(0.62, br, bg, bb, ba);
        fade.addColorStopRGBA(1.00, br, bg, bb, ba);
        cr.setSource(fade);
        cr.paint();
        cr.$dispose();
    }

    _startGradient() {
        if (this._gradTimer || !this._settings.get_boolean('enable-gradient')) return;
        this._gradTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 33, () => {
            if (this._destroyed) {
                this._gradTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._gradPhase += 0.010;
            this._gradient.queue_repaint();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopGradient() {
        if (this._gradTimer) {
            GLib.Source.remove(this._gradTimer);
            this._gradTimer = 0;
        }
    }

    _buildClosedLayer() {
        // Unclipped host: BinLayout would clamp a cw×ch strip inside the
        // thickness×length capsule and slice the sideways idle chrome.
        this._closedHost = new St.Widget({
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
            clip_to_allocation: false,
            layout_manager: new Clutter.FixedLayout(),
        });
        this._closedLayer = new St.BoxLayout({
            style_class: 'dynamic-bar-closed',
            x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._closedDot = new St.Widget({
            style_class: 'dynamic-bar-closed-dot',
            width: 10, height: 10, visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._closedDot.translation_y = -2;
        this._closedLayer.add_child(this._closedDot);

        // Host for Dock workspace pills (visible on the collapsed pill).
        // Reactive so capsule padding still receives scroll when not over a dot.
        this._closedWsHost = new St.Bin({
            style_class: 'dynamic-bar-ws-host',
            reactive: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: false,
        });
        this._closedLayer.add_child(this._closedWsHost);

        this._closedSpacer1 = new St.Widget({ x_expand: true, y_expand: false });
        this._closedLayer.add_child(this._closedSpacer1);
        this._closedTime = new St.Label({
            style_class: 'dynamic-bar-closed-time', y_align: Clutter.ActorAlign.CENTER });
        this._closedLayer.add_child(this._closedTime);
        this._closedSpacer2 = new St.Widget({ x_expand: true, y_expand: false });
        this._closedLayer.add_child(this._closedSpacer2);
        this._updateDateTime();

        this._vis = new DynamicBarVisualizer(this._settings);
        this._closedLayer.add_child(this._vis);
        this._closedHost.add_child(this._closedLayer);
        this.add_child(this._closedHost);

        this._buildLyricsLayer();
        this._mountWorkspaces(false);
        this._syncClosedVerticalLayout();
    }

    _buildLyricsLayer() {
        this._lyricsHost = new St.Widget({
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
            clip_to_allocation: false,
            reactive: false,
            layout_manager: new Clutter.FixedLayout(),
        });
        this._lyricsLayer = new St.BoxLayout({
            style_class: 'dynamic-bar-lyr', opacity: 0, reactive: false,
            x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.CENTER,
        });

        this._lyricsArt = new St.Bin({
            style_class: 'dynamic-bar-lyr-art', width: 28, height: 28, visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._lyricsLayer.add_child(this._lyricsArt);

        this._lyricsWidget = new DynamicBarLyricsWidget(timeMs => this._media.seekAbsolute(timeMs * 1000));
        this._lyricsWidget.setFontSize(11);
        this._lyricsWidget.setHorizontal(true);
        this._lyricsWidget.setTextColor(255, 255, 255);
        this._lyricsLayer.add_child(this._lyricsWidget);

        this._lyricsVis = new DynamicBarVisualizer(this._settings);
        this._lyricsVis.y_expand = false;
        this._lyricsVis.y_align = Clutter.ActorAlign.CENTER;
        this._lyricsVis.set_height(20);
        this._lyricsLayer.add_child(this._lyricsVis);

        this._lyricsHost.add_child(this._lyricsLayer);
        this.add_child(this._lyricsHost);
    }

    _buildOpenLayer() {

        this._openLayer = new St.BoxLayout({
            style_class: 'dynamic-bar-open',
            vertical: true,
            reactive: false,
            opacity: 0,
            x_expand: true, y_expand: true,
        });
        this._openLayer.add_child(this._buildHeader());

        const body = new St.BoxLayout({
            style_class: 'dynamic-bar-body', vertical: false,
            x_expand: true, y_expand: true,
        });
        this._bodyMedia = body;

        this._openArt = new St.Bin({
            style_class: 'dynamic-bar-art-open',
            width: ART_OPEN, height: ART_OPEN,
            y_align: Clutter.ActorAlign.CENTER,
        });
        body.add_child(this._openArt);

        const right = new St.BoxLayout({
            vertical: true, x_expand: true,
            style_class: 'dynamic-bar-meta',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._title = new St.Label({ style_class: 'dynamic-bar-title', text: '' });
        this._artist = new St.Label({ style_class: 'dynamic-bar-artist', text: '' });
        this._title.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        this._artist.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        right.add_child(this._title);
        right.add_child(this._artist);

        this._scrubber = new St.BoxLayout({
            style_class: 'dynamic-bar-scrub', x_expand: true, reactive: true,
        });
        this._scrubFill = new St.Widget({ style_class: 'dynamic-bar-scrub-fill', y_expand: true });
        this._scrubber.add_child(this._scrubFill);
        this._scrubber.add_child(new St.Widget({ x_expand: true }));
        this._scrubber.connect('button-press-event', (a, ev) => this._onScrub(a, ev));
        right.add_child(this._scrubber);

        const times = new St.BoxLayout({ style_class: 'dynamic-bar-times' });
        this._posLabel = new St.Label({ style_class: 'dynamic-bar-time', text: '0:00' });
        this._lenLabel = new St.Label({ style_class: 'dynamic-bar-time', text: '0:00' });
        times.add_child(this._posLabel);
        times.add_child(new St.Widget({ x_expand: true }));
        times.add_child(this._lenLabel);
        right.add_child(times);

        const controls = new St.BoxLayout({
            style_class: 'dynamic-bar-controls', x_align: Clutter.ActorAlign.CENTER,
        });

        this._lyricsBtn = this._iconButton('media-view-subtitles-symbolic',
            () => this._toggleLyricsMode());
        this._lyricsBtn.add_style_class_name('dynamic-bar-lyr-btn');
        this._lyricsBtn.visible = this._settings.get_boolean('enable-lyrics');
        this._prevBtn = this._iconButton('media-skip-backward-symbolic',
            () => { this._slideIcon(this._prevBtn, -1); this._media.previous(); });
        this._playBtn = this._iconButton('media-playback-start-symbolic', () => this._media.playPause());
        this._nextBtn = this._iconButton('media-skip-forward-symbolic',
            () => { this._slideIcon(this._nextBtn, 1); this._media.next(); });
        this._playersBtn = this._iconButton('multimedia-player-symbolic',
            () => this._togglePlayerPicker());
        this._playersBtn.add_style_class_name('dynamic-bar-players-btn');
        this._playersBtn.visible = false;
        controls.add_child(this._lyricsBtn);
        controls.add_child(this._prevBtn);
        controls.add_child(this._playBtn);
        controls.add_child(this._nextBtn);
        controls.add_child(this._playersBtn);
        this._controls = controls;

        this._playerRow = new St.BoxLayout({
            style_class: 'dynamic-bar-players',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            opacity: 0, visible: false,
        });
        this._playerPickerOpen = false;
        this._playerSig = '';

        const controlsStack = new St.Widget({
            layout_manager: new Clutter.BinLayout(), x_expand: true,
        });
        controlsStack.add_child(controls);
        controlsStack.add_child(this._playerRow);
        right.add_child(controlsStack);
        body.add_child(right);

        this._lyricsSettingId = this._settings.connect('changed::enable-lyrics', () => {
            const on = this._settings.get_boolean('enable-lyrics');
            this._lyricsBtn.visible = on;
            if (!on) { this._lyricsMode = false; this._refreshClosedSize(); this._refreshLyricsTimer(); }
            this._updateLyricsBtn();
        });
        this._updateLyricsBtn();

        this._calBox = new St.Bin({
            style_class: 'dynamic-bar-cal-wrap',
            y_align: Clutter.ActorAlign.FILL,
        });
        body.add_child(this._calBox);
        this._openLayer.add_child(body);

        this._bodyNotif = new St.BoxLayout({
            style_class: 'dynamic-bar-notif-body', vertical: true,
            x_expand: true, y_expand: true, visible: false,
        });
        const nHead = new St.BoxLayout({ style_class: 'dynamic-bar-notif-head' });
        nHead.add_child(new St.Label({ style_class: 'dynamic-bar-notif-title', text: 'Notifications', x_expand: true }));
        const clearBtn = new St.Button({ style_class: 'dynamic-bar-notif-clear', label: 'Clear' });
        this._addPress(clearBtn);
        clearBtn.connect('clicked', () => this._notifications.clear());
        nHead.add_child(clearBtn);
        this._bodyNotif.add_child(nHead);

        this._notifScroll = new St.ScrollView({
            style_class: 'dynamic-bar-notif-scroll', x_expand: true, y_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        this._notifList = new St.BoxLayout({ style_class: 'dynamic-bar-notif-list', vertical: true, x_expand: true });
        this._notifScroll.set_child(this._notifList);
        this._bodyNotif.add_child(this._notifScroll);
        this._openLayer.add_child(this._bodyNotif);

        this._buildShelfBody();
        this._buildClipboardBody();
        this._buildPinnedBody();
        this._buildQsBody();

        this.add_child(this._openLayer);
    }

    _buildClipboardBody() {
        const { actor, refresh, destroy } = buildClipboardBody(
            this._clipboard, () => this.close());
        this._bodyClipboard = actor;
        this._refreshClipboard = refresh;
        this._destroyClipboard = destroy;
        this._openLayer.add_child(this._bodyClipboard);
    }

    _buildQsBody() {
        const { actor, refresh, destroy } = buildQuickSettingsBody();
        this._bodyQs = actor;
        this._refreshQs = refresh;
        this._destroyQs = destroy;
        this._openLayer.add_child(this._bodyQs);
    }

    _buildPinnedBody() {
        const { actor, refresh, releaseLayout, destroy } = buildPinnedAppsBody(
            () => this.close(), this._settings);
        this._bodyPinned = actor;
        this._refreshPinned = refresh;
        this._releasePinned = releaseLayout;
        this._destroyPinned = destroy;
        this._openLayer.add_child(this._bodyPinned);
        // Paint only after parented onto the open layer / stage.
        // AppSystem / AppFavorites / WindowTracker live inside buildPinnedAppsBody.
        this._refreshPinned();
    }

    _buildShelfBody() {

        this._bodyShelf = new St.BoxLayout({
            style_class: 'dynamic-bar-shelf-body', vertical: true,
            x_expand: true, y_expand: true, visible: false,
            reactive: true, can_focus: true,
        });

        const head = new St.BoxLayout({ style_class: 'dynamic-bar-shelf-head' });
        head.add_child(new St.Label({ style_class: 'dynamic-bar-shelf-title', text: 'Shelf', x_expand: true }));
        this._shelfHint = new St.Label({ style_class: 'dynamic-bar-shelf-hint', text: 'paste with Ctrl+V' });
        head.add_child(this._shelfHint);
        const clear = new St.Button({ style_class: 'dynamic-bar-notif-clear', label: 'Clear' });
        this._addPress(clear);
        clear.connect('clicked', () => this._shelf.clear());
        head.add_child(clear);
        this._bodyShelf.add_child(head);

        this._shelfScroll = new St.ScrollView({
            style_class: 'dynamic-bar-shelf-scroll', x_expand: true, y_expand: true,
            hscrollbar_policy: St.PolicyType.AUTOMATIC,
            vscrollbar_policy: St.PolicyType.NEVER,
        });
        this._shelfStrip = new St.BoxLayout({
            style_class: 'dynamic-bar-shelf-strip', vertical: false, y_align: Clutter.ActorAlign.CENTER });
        this._shelfScroll.set_child(this._shelfStrip);
        this._bodyShelf.add_child(this._shelfScroll);

        this._bodyShelf.connect('key-press-event', (_a, ev) => this._onShelfKey(ev));
        this._openLayer.add_child(this._bodyShelf);
    }

    _renderShelf() {
        if (!this._shelfStrip) return;
        this._shelfStrip.destroy_all_children();
        const items = this._shelf.items();
        if (items.length === 0) {
            this._shelfStrip.add_child(new St.Label({
                style_class: 'dynamic-bar-shelf-empty',
                text: 'Paste files here with Ctrl+V',
                y_align: Clutter.ActorAlign.CENTER,
            }));
            return;
        }
        for (const it of items) this._shelfStrip.add_child(this._shelfCard(it));
    }

    _shelfCard(it) {
        const card = new St.BoxLayout({ style_class: 'dynamic-bar-shelf-card', vertical: true });

        const thumb = new St.Bin({
            style_class: 'dynamic-bar-shelf-thumb', reactive: true, track_hover: true, can_focus: true,
            width: 72, height: 72, x_align: Clutter.ActorAlign.CENTER });
        if (it.isImage) {
            thumb.set_style(`background-image: url("${it.uri}"); background-size: cover;`);
        } else {
            const icon = new St.Icon({ icon_size: 44 });
            try { icon.set_gicon(Gio.content_type_get_icon(it.contentType)); }
            catch (e) { icon.icon_name = 'text-x-generic-symbolic'; }
            thumb.set_child(icon);
        }
        this._addPress(thumb);
        const name = new St.Label({ style_class: 'dynamic-bar-shelf-name', text: it.name });
        name.clutter_text.set_ellipsize(Pango.EllipsizeMode.MIDDLE);

        thumb.connect('button-press-event', () => { this._pasteCard(it, name); return Clutter.EVENT_STOP; });
        card.add_child(thumb);
        card.add_child(name);

        const actions = new St.BoxLayout({ style_class: 'dynamic-bar-shelf-actions', x_align: Clutter.ActorAlign.CENTER });
        const copy = this._cardAct('edit-copy-symbolic', () => this._copyCard(it, name));
        const reveal = this._cardAct('folder-open-symbolic', () => this._revealCard(it));
        const del = this._cardAct('window-close-symbolic', () => this._shelf.remove(it.id));
        actions.add_child(copy);
        actions.add_child(reveal);
        actions.add_child(del);
        card.add_child(actions);
        return card;
    }

    _cardAct(iconName, onClick) {
        const btn = new St.Button({ style_class: 'dynamic-bar-shelf-act' });
        btn.set_child(new St.Icon({ icon_name: iconName, icon_size: 13 }));
        this._addPress(btn);
        btn.connect('clicked', onClick);
        return btn;
    }

    _onShelfKey(ev) {
        const sym = ev.get_key_symbol();
        const ctrl = (ev.get_state() & Clutter.ModifierType.CONTROL_MASK) !== 0;
        if (ctrl && (sym === Clutter.KEY_v || sym === Clutter.KEY_V)) {
            this._pasteClipboard();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _putOnClipboard(it) {
        const clip = St.Clipboard.get_default();
        if (it.isImage) {
            try {
                const [, data] = GLib.file_get_contents(it.path);
                clip.set_content(St.ClipboardType.CLIPBOARD, it.contentType, new GLib.Bytes(data));
                return;
            } catch (e) {}
        }
        clip.set_content(St.ClipboardType.CLIPBOARD, 'text/uri-list',
            new GLib.Bytes(new TextEncoder().encode(`${it.uri}\r\n`)));
    }

    _copyCard(it, label) {
        this._putOnClipboard(it);
        this._flashLabel(label, 'Copied ✓');
    }

    _pasteCard(it, label) {
        this._putOnClipboard(it);
        const target = this._pasteTarget;
        try { global.stage.set_key_focus(null); } catch (e) {}
        if (target) { try { target.activate(global.get_current_time()); } catch (e) {} }

        this._addTimeout(130, () => this._sendPaste());
        this._flashLabel(label, 'Pasted ✓');
    }

    _sendPaste() {
        try {
            if (!this._vkbd) {
                const seat = Clutter.get_default_backend().get_default_seat();
                this._vkbd = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
            }
            const t = global.get_current_time();
            const K = Clutter.KeyState;
            this._vkbd.notify_keyval(t, Clutter.KEY_Control_L, K.PRESSED);
            this._vkbd.notify_keyval(t, Clutter.KEY_v, K.PRESSED);
            this._vkbd.notify_keyval(t, Clutter.KEY_v, K.RELEASED);
            this._vkbd.notify_keyval(t, Clutter.KEY_Control_L, K.RELEASED);
        } catch (e) {}
    }

    _flashLabel(label, msg) {
        if (!label) return;
        const orig = label.text;
        label.text = msg;
        label.add_style_class_name('dynamic-bar-shelf-copied');
        this._addTimeout(1100, () => {
            try {
                if (label.get_stage()) {
                    label.text = orig;
                    label.remove_style_class_name('dynamic-bar-shelf-copied');
                }
            } catch (e) {}
        });
    }

    _revealCard(it) {
        try {
            Gio.DBus.session.call(
                'org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
                'org.freedesktop.FileManager1', 'ShowItems',
                new GLib.Variant('(ass)', [[it.uri], '']),
                null, Gio.DBusCallFlags.NONE, -1, null,
                (src, res) => {
                    try { src.call_finish(res); }
                    catch (e) { this._xdgOpen(GLib.path_get_dirname(it.path)); }
                });
        } catch (e) { this._xdgOpen(GLib.path_get_dirname(it.path)); }
    }

    _xdgOpen(target) {
        try { Gio.Subprocess.new(['xdg-open', target], Gio.SubprocessFlags.NONE); } catch (e) {}
    }

    _pasteClipboard() {
        const clip = St.Clipboard.get_default();
        const mimes = clip.get_mimetypes(St.ClipboardType.CLIPBOARD) || [];
        if (mimes.includes('text/uri-list')) {
            clip.get_content(St.ClipboardType.CLIPBOARD, 'text/uri-list', (_c, bytes) => {
                const data = bytes && bytes.get_data();
                if (!data || !data.length) return;
                this._shelf.addUris(this._parseUriList(new TextDecoder().decode(data)));
            });
            return;
        }
        const img = mimes.find(m => m.startsWith('image/'));
        if (img) {
            clip.get_content(St.ClipboardType.CLIPBOARD, img, (_c, bytes) => {
                const data = bytes && bytes.get_data();
                if (!data || !data.length) return;
                this._shelf.addImageBytes(bytes, img.split('/')[1] || 'png');
            });
        }
    }

    _parseUriList(text) {
        return text.split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
    }

    _updateShelfBadge() {
        if (!this._shelfTab) return;
        if (this._shelf.count() > 0) this._shelfTab.add_style_class_name('has-items');
        else this._shelfTab.remove_style_class_name('has-items');
    }

    _updateClipboardBadge() {
        if (!this._clipboardTab) return;
        if (this._clipboard.count() > 0)
            this._clipboardTab.add_style_class_name('has-items');
        else
            this._clipboardTab.remove_style_class_name('has-items');
    }

    showView(view) {
        this._view = view;
        this._bodyMedia.visible = view === 'media';
        this._bodyNotif.visible = view === 'notifs';
        this._bodyShelf.visible = view === 'shelf';
        if (this._bodyClipboard)
            this._bodyClipboard.visible = view === 'clipboard';
        if (this._bodyPinned)
            this._bodyPinned.visible = view === 'pinned';
        if (this._bodyQs)
            this._bodyQs.visible = view === 'qs';
        for (const t of [
            this._homeTab, this._shelfTab, this._clipboardTab,
            this._pinnedTab, this._qsTab, this._bellTab,
        ]) {
            if (t)
                t.remove_style_class_name('active');
        }
        const tab = view === 'media' ? this._homeTab
            : view === 'shelf' ? this._shelfTab
            : view === 'clipboard' ? this._clipboardTab
            : view === 'pinned' ? this._pinnedTab
            : view === 'qs' ? this._qsTab
            : this._bellTab;
        tab?.add_style_class_name('active');
        if (view === 'notifs') { this._unread = false; this._updateClosedDot(); this._renderNotifList(); }
        if (view === 'shelf') {
            this._renderShelf();

            try { this._pasteTarget = global.display.focus_window; } catch (e) { this._pasteTarget = null; }

            this._addTimeout(0, () => {
                if (this._bodyShelf && this._bodyShelf.visible) this._bodyShelf.grab_key_focus();
            });
        }
        if (view === 'clipboard')
            this._refreshClipboard?.();
        if (view === 'pinned') {
            this._refreshPinned?.();
            // Allocation after hide→show is often delayed; refresh a few times.
            for (const ms of [0, 50, 120]) {
                this._addTimeout(ms, () => {
                    if (this._view === 'pinned' && this._bodyPinned?.visible)
                        this._refreshPinned?.();
                });
            }
        }
        if (view === 'qs')
            this._refreshQs?.();
        if (!this._open) this.open();
    }

    _renderNotifList() {
        if (!this._notifList) return;
        this._notifList.destroy_all_children();
        const groups = this._notifications.getGroups();
        if (groups.length === 0) {
            this._notifList.add_child(new St.Label({
                style_class: 'dynamic-bar-notif-empty', text: 'No notifications' }));
            return;
        }
        for (const g of groups) this._notifList.add_child(this._notifGroup(g));
    }

    _notifGroup(g) {
        const expanded = this._expandedGroups.has(g.key) || g.items.length === 1;

        const wrap = new St.BoxLayout({ style_class: 'dynamic-bar-ng', vertical: true, x_expand: true });

        const head = new St.BoxLayout({ style_class: 'dynamic-bar-ng-head', x_expand: true });
        const icon = new St.Icon({ style_class: 'dynamic-bar-ng-icon', icon_size: 16, y_align: Clutter.ActorAlign.CENTER });
        if (g.gicon) icon.set_gicon(g.gicon); else icon.icon_name = 'dialog-information-symbolic';
        head.add_child(icon);
        head.add_child(new St.Label({
            style_class: 'dynamic-bar-ng-name', text: g.appName, x_expand: true,
            y_align: Clutter.ActorAlign.CENTER }));

        if (g.items.length > 1) {
            head.add_child(new St.Label({
                style_class: 'dynamic-bar-ng-count', text: `${g.items.length}`,
                y_align: Clutter.ActorAlign.CENTER }));
            const chev = new St.Button({ style_class: 'dynamic-bar-ng-btn' });
            chev.set_child(new St.Icon({
                icon_name: expanded ? 'pan-up-symbolic' : 'pan-down-symbolic', icon_size: 14 }));
            this._addPress(chev);
            chev.connect('clicked', () => {
                if (this._expandedGroups.has(g.key)) this._expandedGroups.delete(g.key);
                else this._expandedGroups.add(g.key);
                this._renderNotifList();
            });
            head.add_child(chev);
        }

        const close = new St.Button({ style_class: 'dynamic-bar-ng-btn' });
        close.set_child(new St.Icon({ icon_name: 'window-close-symbolic', icon_size: 14 }));
        this._addPress(close);
        close.connect('clicked', () => this._notifications.clearGroup(g.key));
        head.add_child(close);
        wrap.add_child(head);

        const shown = expanded ? g.items : [g.items[0]];
        for (const item of shown) wrap.add_child(this._notifItemRow(item));
        return wrap;
    }

    _notifItemRow(item) {
        const full = this._expandedItems.has(item.id);
        const row = new St.Button({ style_class: 'dynamic-bar-notif-row', x_expand: true, can_focus: true });
        const box = new St.BoxLayout({ x_expand: true });

        const icon = new St.Icon({ style_class: 'dynamic-bar-notif-icon', icon_size: 24, y_align: Clutter.ActorAlign.START });
        if (item.gicon) icon.set_gicon(item.gicon); else icon.icon_name = 'dialog-information-symbolic';
        box.add_child(icon);

        const txt = new St.BoxLayout({ vertical: true, x_expand: true, style_class: 'dynamic-bar-notif-txt' });
        const t = new St.Label({ style_class: 'dynamic-bar-notif-row-title', text: item.title || '' });
        if (full) t.clutter_text.set_line_wrap(true);
        else t.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        txt.add_child(t);
        if (item.body) {
            const b = new St.Label({ style_class: 'dynamic-bar-notif-row-body', text: item.body });
            if (full) b.clutter_text.set_line_wrap(true);
            else b.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
            txt.add_child(b);
        }
        box.add_child(txt);

        const time = new St.Label({
            style_class: 'dynamic-bar-notif-time',
            text: item.time.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
            y_align: Clutter.ActorAlign.START,
        });
        box.add_child(time);

        row.set_child(box);
        row.connect('clicked', () => {
            if (this._expandedItems.has(item.id)) this._expandedItems.delete(item.id);
            else this._expandedItems.add(item.id);
            this._renderNotifList();
        });
        return row;
    }

    _buildHeader() {
        const header = new St.BoxLayout({ style_class: 'dynamic-bar-header' });

        // Host for workspace pills while the island is expanded (closed layer fades out).
        this._headerWsHost = new St.Bin({
            style_class: 'dynamic-bar-ws-host',
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: false,
        });
        header.add_child(this._headerWsHost);

        const tabs = new St.BoxLayout({ style_class: 'dynamic-bar-tabs' });
        this._homeTab = this._tabButton('go-home-symbolic');
        this._homeTab.add_style_class_name('active');
        this._homeTab.connect('clicked', () => this.showView('media'));
        this._shelfTab = this._tabButton('folder-symbolic');
        this._shelfTab.connect('clicked', () => this.showView('shelf'));
        this._shelfTab.visible = this._settings.get_boolean('enable-shelf');
        this._clipboardTab = this._tabButton('edit-copy-symbolic');
        this._clipboardTab.connect('clicked', () => this.showView('clipboard'));
        this._clipboardTab.visible = this._settings.get_boolean('enable-clipboard');
        this._pinnedTab = this._tabButton('view-app-grid-symbolic');
        this._pinnedTab.connect('clicked', () => this.showView('pinned'));
        this._qsTab = this._tabButton('preferences-system-symbolic');
        this._qsTab.connect('clicked', () => this.showView('qs'));
        this._qsTab.visible = this._settings.get_boolean('enable-quick-settings');
        this._bellTab = this._tabButton('preferences-system-notifications-symbolic');
        this._bellTab.connect('clicked', () => this.showView('notifs'));
        tabs.add_child(this._homeTab);
        tabs.add_child(this._shelfTab);
        tabs.add_child(this._clipboardTab);
        tabs.add_child(this._pinnedTab);
        tabs.add_child(this._qsTab);
        tabs.add_child(this._bellTab);
        header.add_child(tabs);

        this._shelfSettingId = this._settings.connect('changed::enable-shelf', () => {
            this._shelfTab.visible = this._settings.get_boolean('enable-shelf');
        });
        this._clipboardSettingId = this._settings.connect('changed::enable-clipboard', () => {
            this._clipboardTab.visible = this._settings.get_boolean('enable-clipboard');
            if (!this._clipboardTab.visible && this._view === 'clipboard')
                this._resetToHomeView();
        });
        this._qsSettingId = this._settings.connect('changed::enable-quick-settings', () => {
            this._qsTab.visible = this._settings.get_boolean('enable-quick-settings');
            if (!this._qsTab.visible && this._view === 'qs')
                this._resetToHomeView();
        });
        this._updateShelfBadge();
        this._updateClipboardBadge();

        header.add_child(new St.Widget({ x_expand: true }));
        this._headerDate = new St.Label({
            style_class: 'dynamic-bar-header-date', y_align: Clutter.ActorAlign.CENTER });
        header.add_child(this._headerDate);
        header.add_child(new St.Widget({ x_expand: true }));

        // Tray strip owned by TopbarItems — do not destroy in notch teardown.
        if (this._trayActor) {
            const trayParent = this._trayActor.get_parent();
            if (trayParent)
                trayParent.remove_child(this._trayActor);
            header.add_child(this._trayActor);
        }

        const sys = new St.BoxLayout({ style_class: 'dynamic-bar-sys' });
        const gear = this._tabButton('emblem-system-symbolic');
        gear.connect('clicked', () => this._openPrefs());
        sys.add_child(gear);
        this._battLabel = new St.Label({ style_class: 'dynamic-bar-batt-pct', text: '' });
        this._battIcon = new St.Icon({ style_class: 'dynamic-bar-batt-icon', icon_size: 16 });
        sys.add_child(this._battLabel);
        sys.add_child(this._battIcon);
        header.add_child(sys);

        return header;
    }

    _tabButton(iconName) {
        const btn = new St.Button({ style_class: 'dynamic-bar-tab', can_focus: true });
        btn.set_child(new St.Icon({ icon_name: iconName, icon_size: 16 }));
        this._addPress(btn);
        return btn;
    }

    /**
     * Reparent Dock workspace pills between the collapsed pill and open header.
     * Dock owns the actor lifecycle — only move it, never destroy it here.
     * @param {boolean} toHeader
     */
    _mountWorkspaces(toHeader) {
        const actor = this._workspacesActor;
        if (!actor)
            return;

        const host = toHeader ? this._headerWsHost : this._closedWsHost;
        if (!host)
            return;

        const parent = actor.get_parent();
        if (parent === host)
            return;
        if (parent)
            parent.remove_child(actor);
        host.set_child(actor);
        this._ensureWorkspaceScrollRelay();
    }

    /**
     * Relay scroll from closed host + island when the pointer is over the
     * workspace capsule (covers pick misses / parent chrome).
     */
    _ensureWorkspaceScrollRelay() {
        const actor = this._workspacesActor;
        const onScroll = actor?._dynamicBarOnScroll;
        if (!onScroll)
            return;

        if (this._closedWsHost && !this._closedWsScrollId) {
            this._closedWsScrollId = this._closedWsHost.connect(
                'scroll-event', onScroll);
        }
        if (!this._barWsScrollId) {
            this._barWsScrollId = this.connect('scroll-event', (_a, event) => {
                if (this._open)
                    return Clutter.EVENT_PROPAGATE;
                if (!this._isPointerOverWorkspaces())
                    return Clutter.EVENT_PROPAGATE;
                return onScroll(_a, event);
            });
        }
    }

    /** Collapsed-state hover over workspace capsule must not expand the island. */
    _hoveringWorkspacesCollapsed() {
        if (this._open)
            return false;
        return this._isPointerOverWorkspaces();
    }

    _isPointerOverWorkspaces() {
        const actor = this._workspacesActor;
        if (!actor?.mapped)
            return false;
        try {
            const [x, y] = global.get_pointer();
            const [ax, ay] = actor.get_transformed_position();
            const [aw, ah] = actor.get_transformed_size();
            return x >= ax && x <= ax + aw && y >= ay && y <= ay + ah;
        } catch (e) {
            return !!actor.hover;
        }
    }

    /**
     * Drive capsule hover bg via a class — CSS :hover on the Bin is unreliable
     * when the pointer is over a child workspace dot.
     */
    _syncWorkspacesHoverStyle() {
        const actor = this._workspacesActor;
        if (!actor)
            return;
        if (this._isPointerOverWorkspaces())
            actor.add_style_class_name('hovered');
        else
            actor.remove_style_class_name('hovered');
    }

    _watchWorkspacesHover() {
        const actor = this._workspacesActor;
        if (!actor || this._wsEnterId)
            return;

        this._wsEnterId = actor.connect('enter-event', () => {
            this._syncWorkspacesHoverStyle();
            this._onWorkspacesHover();
            return Clutter.EVENT_PROPAGATE;
        });
        this._wsLeaveId = actor.connect('leave-event', (_a, event) => {
            // Ignore leave when the pointer moves into a child (a workspace dot).
            const related = event.get_related?.() ?? null;
            if (related && actor.contains(related)) {
                this._syncWorkspacesHoverStyle();
                return Clutter.EVENT_PROPAGATE;
            }
            // Leaving the capsule onto the rest of the bar: schedule open
            // immediately (hover is already true, so notify::hover won't fire).
            this._syncWorkspacesHoverStyle();
            this._onWorkspacesHover();
            // Also defer once so hit-tests settle if leave fires at the edge.
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (this._destroyed)
                    return GLib.SOURCE_REMOVE;
                this._syncWorkspacesHoverStyle();
                this._onWorkspacesHover();
                return GLib.SOURCE_REMOVE;
            });
            return Clutter.EVENT_PROPAGATE;
        });
        this._wsHoverId = actor.connect('notify::hover', () => {
            this._syncWorkspacesHoverStyle();
            this._onWorkspacesHover();
        });
    }

    _onWorkspacesHover() {
        this._syncWorkspacesHoverStyle();
        if (this._open || !this._settings.get_boolean('open-on-hover'))
            return;
        if (this._hoveringWorkspacesCollapsed()) {
            this._clearOpenTimer();
            this._retractHint();
        } else if (this.hover) {
            this._clearCloseTimer();
            this._scheduleOpen();
        }
    }

    _iconButton(iconName, onClick) {
        const btn = new St.Button({ style_class: 'dynamic-bar-ctrl', can_focus: true });
        btn.set_child(new St.Icon({ icon_name: iconName, icon_size: 20 }));
        btn.connect('clicked', onClick);
        this._addPress(btn);
        return btn;
    }

    _addPress(btn) {
        btn.set_pivot_point(0.5, 0.5);
        btn.connect('button-press-event', () => {
            btn.remove_all_transitions();
            btn.ease({ scale_x: 0.80, scale_y: 0.80, duration: 90,
                       mode: Clutter.AnimationMode.EASE_OUT_QUAD });
            return Clutter.EVENT_PROPAGATE;
        });
        const back = () => {
            btn.remove_all_transitions();
            btn.ease({ scale_x: 1, scale_y: 1, duration: 380,
                       mode: Clutter.AnimationMode.EASE_OUT_BACK });
        };
        btn.connect('button-release-event', () => { back(); return Clutter.EVENT_PROPAGATE; });
        btn.connect('leave-event', () => { back(); return Clutter.EVENT_PROPAGATE; });
    }

    _swapIcon(iconActor, name) {
        if (!iconActor || iconActor.icon_name === name) return;
        iconActor.remove_all_transitions();
        iconActor.set_pivot_point(0.5, 0.5);
        iconActor.opacity = 255;
        iconActor.ease({
            scale_x: 0.80, scale_y: 0.80, duration: 100,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                iconActor.icon_name = name;
                iconActor.ease({ scale_x: 1, scale_y: 1, duration: 300,
                                 mode: Clutter.AnimationMode.EASE_OUT_BACK });
            },
        });
    }

    _slideIcon(btn, dir) {
        const ic = btn.child;
        if (!ic) return;
        ic.remove_all_transitions();
        ic.set_pivot_point(0.5, 0.5);
        ic.opacity = 255;
        ic.ease({
            translation_x: dir * 9, duration: 110,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                ic.ease({ translation_x: 0, duration: 340,
                          mode: Clutter.AnimationMode.EASE_OUT_BACK });
            },
        });
    }

    _togglePlayerPicker() {
        if (this._playerPickerOpen) this._closePlayerPicker();
        else this._openPlayerPicker();
    }

    _openPlayerPicker() {
        if (this._playerPickerOpen) return;
        this._playerPickerOpen = true;
        this._playerSig = '';
        this._renderPlayerRow();
        this._crossfade(this._controls, this._playerRow);
    }

    _closePlayerPicker(instant = false) {
        if (!this._playerPickerOpen) return;
        this._playerPickerOpen = false;
        if (instant) {
            this._playerRow.remove_all_transitions();
            this._controls.remove_all_transitions();
            this._playerRow.opacity = 0;
            this._playerRow.visible = false;
            this._controls.opacity = 255;
            this._controls.visible = true;
            this._controls.set_scale(1, 1);
        } else {
            this._crossfade(this._playerRow, this._controls);
        }
    }

    _crossfade(out, into) {
        out.remove_all_transitions();
        into.remove_all_transitions();
        into.visible = true;
        into.set_pivot_point(0.5, 0.5);
        into.set_scale(0.88, 0.88);
        into.ease({
            opacity: 255, scale_x: 1, scale_y: 1, duration: 220,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        out.set_pivot_point(0.5, 0.5);
        out.ease({
            opacity: 0, scale_x: 0.88, scale_y: 0.88, duration: 150,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => { out.visible = false; out.set_scale(1, 1); },
        });
    }

    _updatePlayerSwitcher() {
        if (!this._playersBtn) return;
        const players = this._media.getPlayers();
        this._playersBtn.visible = players.length >= 2;
        if (this._playerPickerOpen) {
            if (players.length === 0) {
                this._closePlayerPicker(true);
                return;
            }
            const sig = players.map(p =>
                `${p.busName}:${p.isActive}:${p.status}`).join('|') +
                `#${this._media.pinnedPlayer || ''}`;
            if (sig !== this._playerSig) {
                this._playerSig = sig;
                this._renderPlayerRow();
            }
        }
    }

    _renderPlayerRow() {
        if (!this._playerRow) return;
        this._playerRow.destroy_all_children();

        const auto = new St.Button({ style_class: 'dynamic-bar-player-chip', can_focus: true });
        auto.set_child(new St.Label({
            style_class: 'dynamic-bar-player-chip-label', text: 'Auto',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        if (!this._media.pinnedPlayer) auto.add_style_class_name('active');
        this._addPress(auto);
        auto.connect('clicked', () => {
            this._media.selectPlayer(null);
            this._closePlayerPicker();
        });
        this._playerRow.add_child(auto);

        for (const info of this._media.getPlayers())
            this._playerRow.add_child(this._playerChip(info));
    }

    _playerChip(info) {
        const chip = new St.Button({ style_class: 'dynamic-bar-player-chip', can_focus: true });
        const box = new St.BoxLayout({ style_class: 'dynamic-bar-player-chip-box' });

        const icon = new St.Icon({ icon_size: 16, y_align: Clutter.ActorAlign.CENTER });
        let gicon = null;
        if (info.desktopEntry) {
            try {
                const app = Gio.DesktopAppInfo.new(`${info.desktopEntry}.desktop`);
                if (app) gicon = app.get_icon();
            } catch (e) {}
        }
        if (gicon) icon.set_gicon(gicon);
        else icon.icon_name = 'audio-x-generic-symbolic';
        box.add_child(icon);

        const label = new St.Label({
            style_class: 'dynamic-bar-player-chip-label', text: info.identity,
            y_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        box.add_child(label);

        if (info.status === 'Playing') {
            box.add_child(new St.Widget({
                style_class: 'dynamic-bar-player-dot', width: 5, height: 5,
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }

        chip.set_child(box);
        if (info.isActive) chip.add_style_class_name('active');
        this._addPress(chip);
        chip.connect('clicked', () => {
            this._media.selectPlayer(info.busName);
            this._closePlayerPicker();
        });
        return chip;
    }

    _renderCalendar() {
        if (!this._calBox) return;
        this._calBox.set_child(this._calendar.render());
    }

    _updateBattery() {
        if (!this._battLabel || !this._battIcon) return;
        const dev = this._upower ? this._upower.get_display_device() : null;
        const present = dev && dev.is_present &&
            dev.kind === UPowerGlib.DeviceKind.BATTERY;
        if (!present) {
            this._battLabel.text = '';
            this._battIcon.visible = false;
            return;
        }
        const pct = Math.round(dev.percentage);
        const charging = dev.state === UPowerGlib.DeviceState.CHARGING ||
                         dev.state === UPowerGlib.DeviceState.FULLY_CHARGED;
        this._battLabel.text = `${pct}%`;
        this._battIcon.icon_name = charging
            ? 'battery-full-charging-symbolic'
            : `battery-level-${Math.max(0, Math.min(100, Math.round(pct / 10) * 10))}-symbolic`;
        this._battIcon.visible = true;
    }

    _buildNotifLayer() {
        this._notifLayer = new St.BoxLayout({
            style_class: 'dynamic-bar-peek', reactive: false, opacity: 0,
            x_expand: true, y_expand: true,
        });
        this._peekIcon = new St.Icon({
            style_class: 'dynamic-bar-peek-icon', icon_size: 36, y_align: Clutter.ActorAlign.CENTER });
        this._notifLayer.add_child(this._peekIcon);

        const col = new St.BoxLayout({
            vertical: true, x_expand: true, style_class: 'dynamic-bar-peek-txt',
            y_align: Clutter.ActorAlign.CENTER });
        this._peekTitle = new St.Label({ style_class: 'dynamic-bar-peek-title' });
        this._peekBody = new St.Label({ style_class: 'dynamic-bar-peek-body' });
        this._peekTitle.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        this._peekBody.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        col.add_child(this._peekTitle);
        col.add_child(this._peekBody);
        this._notifLayer.add_child(col);

        this._peekTime = new St.Label({ style_class: 'dynamic-bar-peek-app', y_align: Clutter.ActorAlign.CENTER });
        this._notifLayer.add_child(this._peekTime);
        this.add_child(this._notifLayer);
    }

    _renderPeek(item) {
        if (item.gicon) this._peekIcon.set_gicon(item.gicon);
        else this._peekIcon.icon_name = 'dialog-information-symbolic';
        this._peekTitle.text = item.title || item.appName || '';
        this._peekBody.text = item.body || '';
        this._peekBody.visible = !!item.body;
        this._peekTime.text = item.appName || '';
    }

    _showPeek(item) {
        if (!this._settings.get_boolean('enable-notifications')) return;
        if (!this._dndSettings.get_boolean('show-banners')) return;
        if (this._open || this._dragging) return;
        this._renderPeek(item);
        this._peekItem = item;
        this._expMode = 'notif';
        this._peeking = true;
        this._orientationSettled = false;
        this._updateSideOrientation(false);
        this._setDragEnabled(false);
        this._hinting = false;
        this._clearHideTimer();
        this._syncAutohide();
        this._clearPeekTimer();
        const c = this._collapsedAlloc();
        this._animateGeom(this._notifW, Math.max(c.h, NOTIF_H), SPRINGS.peek);
        const secs = Math.max(1, this._settings.get_int('notif-peek-seconds'));
        this._peekTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, secs, () => {
            if (this._destroyed) {
                this._peekTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            if (this.hover) return GLib.SOURCE_CONTINUE;
            this._peekTimer = 0;
            this._collapsePeek();
            return GLib.SOURCE_REMOVE;
        });
    }

    _collapsePeek() {
        if (!this._peeking) return;
        this._peeking = false;
        this._orientationSettled = false;
        this._updateSideOrientation(false);
        const c = this._collapsedAlloc();
        this._animateGeom(c.w, c.h, SPRINGS.close, () => {
            this._expMode = 'home';
            this._setDragEnabled(true);
            this._orientationSettled = true;
            this._applyGeom(c.w, c.h);
            this._updateSideOrientation(true);
            this._mountWorkspaces(false);
            this._syncAutohide();
        });
    }

    _clearPeekTimer() {
        if (this._peekTimer) {
            GLib.Source.remove(this._peekTimer);
            this._peekTimer = 0;
        }
    }

    _removeSource(id) {
        if (id)
            GLib.Source.remove(id);
        return 0;
    }

    _openPrefs() {
        if (this._openPrefsCb) this._openPrefsCb();
    }

    _addTimeout(ms, fn) {
        let id = 0;
        id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._transientTimeouts.delete(id);
            id = 0;
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._transientTimeouts.add(id);
    }

    _applyGeom(w, h) {
        if (w <= 0 || h <= 0)
            return;

        this.set_size(Math.round(w), Math.round(h));
        this._reposition();

        const closed = this._collapsedAlloc();
        const span = Math.max(1, this._openW - closed.w);
        const openFrac = clamp01((w - closed.w) / span);
        this._openFrac = openFrac;

        // Corner radii from edge-corner-style (attached vs pill).
        const halfH = Math.min(closed.w, closed.h) / 2;
        const style = this._settings.get_string('edge-corner-style');
        const radii = collapsedCornerRadii(
            this._snapEdge, style, this._radClosed, this._radPill, halfH);
        // When edge-distance is 0 and style is attached, force square on the
        // snapped side for top/bottom (shape has only top/bottom radii).
        let cTop = radii.top;
        let cBottom = radii.bottom;
        if (style === 'attached' && this._edgeDist <= 0) {
            if (this._snapEdge === 'top') {
                cTop = 0;
                cBottom = Math.min(this._radClosed, halfH);
            } else if (this._snapEdge === 'bottom') {
                cTop = Math.min(this._radClosed, halfH);
                cBottom = 0;
            }
        }
        const oTop = (style === 'attached' && this._snapEdge === 'top' && this._edgeDist <= 0)
            ? Math.max(0, this._radOpen - 5)
            : this._radOpen;
        const oBottom = (style === 'attached' && this._snapEdge === 'bottom' && this._edgeDist <= 0)
            ? Math.max(0, this._radOpen - 5)
            : this._radOpen;
        this._rTop = lerp(cTop, oTop, openFrac);
        this._rBottom = lerp(cBottom, oBottom, openFrac);
        this._shape.queue_repaint();

        const home = this._expMode === 'home';
        const fadeIn = clamp01((openFrac - 0.4) / 0.6);

        const peekSpan = Math.max(1, this._notifW - closed.w);
        const peekFrac = clamp01((w - closed.w) / peekSpan);
        // Class/layout only — never rotate; morph uses real allocation.
        this._updateSideOrientation(!this._open && !this._peeking);
        const notifFade = clamp01((peekFrac - 0.25) / 0.75);

        const expFrac = home ? openFrac : peekFrac;
        this._expFrac = expFrac;
        if (this._blurFx && Blur) {
            const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            this._blurFx.corner_radius = this._rBottom * sf;
        }
        const closedOpacity = clamp01(1 - expFrac * 2.2);
        const lyr = this._lyricsActive();
        this._closedLayer.opacity = Math.round((lyr ? 0 : closedOpacity) * 255);
        if (this._lyricsLayer) {
            this._lyricsLayer.opacity = Math.round((lyr ? closedOpacity : 0) * 255);
            this._lyricsLayer.reactive = lyr && home && openFrac < 0.1;
        }
        this._settleLayer(this._openLayer, home ? fadeIn : 0);
        this._openLayer.reactive = home && openFrac > 0.9;
        if (this._notifLayer) this._settleLayer(this._notifLayer, home ? 0 : notifFade);
        if (this._gradient) this._gradient.opacity = Math.round((home ? fadeIn : 0) * 255);
        if (this._hidden) {
            const t = this._autohideTarget();
            this.translation_x = t.translation_x;
            this.translation_y = t.translation_y;
        }
        // Re-center sideways strip after every size change (hint/close/open).
        this._syncClosedVerticalLayout();
    }

    _settleLayer(layer, f) {
        layer.opacity = Math.round(f * 255);
        const t = settleTransform(this._snapEdge, f);
        layer.set_pivot_point(t.pivot_x, t.pivot_y);
        layer.set_scale(t.scale, t.scale);
        layer.translation_x = t.translation_x;
        layer.translation_y = t.translation_y;
    }

    /**
     * Place the actor for the current size so expansion grows inward from
     * the snapped edge (top→down, bottom→up, left→right, right→left).
     */
    _reposition() {
        if (!this._monitor || this._dragging)
            return;
        if (!this._anchorsReady)
            this._loadPositionFromSettings();
        if (!this._anchorsReady)
            return;

        const w = this.width;
        const h = this.height;
        const snapToEdges = this._settings.get_boolean('snap-to-edges');

        if (!snapToEdges) {
            const x = Math.round(this._anchorCenterX - w / 2);
            const y = Math.round(this._anchorCenterY - h / 2);
            const clamped = clampToMonitor(
                this._monitor, x, y, w, h, this._edgeDist);
            this.set_position(clamped.x, clamped.y);
            return;
        }

        const pos = positionForSize(
            this._monitor,
            this._snapEdge,
            w,
            h,
            this._anchorCenterX,
            this._anchorCenterY,
            this._edgeDist,
        );
        this.set_position(pos.x, pos.y);
    }

    /**
     * Collapsed allocation: vertical morph uses thickness×length (ch×cw);
     * flat / top / bottom keep logical cw×ch.
     * @returns {{w: number, h: number}}
     */
    _collapsedAlloc() {
        const w = Math.max(1, this._cw || this._baseCw || 1);
        const h = Math.max(1, this._ch || this._baseCh || 1);
        if (this._verticalOrientationEnabled())
            return { w: h, h: w };
        return { w, h };
    }

    /** Apply collapsed allocation (+ optional immediate geom). */
    _syncVerticalMorphSize(applyNow = false) {
        if (this._open || this._peeking || this._dragging)
            return;
        const c = this._collapsedAlloc();
        if (applyNow)
            this._applyGeom(c.w, c.h);
        else
            this._animateGeom(c.w, c.h, SPRINGS.close);
    }

    /** @returns {boolean} Setting + left/right edge want vertical morph. */
    _verticalOrientationEnabled() {
        return useVerticalSideLayout(
            this._settings.get_string('side-edge-orientation'),
            this._snapEdge,
            true);
    }

    /** @returns {boolean} Collapsed (or hinting) vertical morph layout. */
    _isVerticalSide() {
        return this._verticalOrientationEnabled() && !this._open && !this._peeking;
    }

    /**
     * Toggle vertical-side class + closed content layout. Never rotates —
     * vertical mode is a real thickness×length allocation that morphs open.
     * @param {boolean} allowSettle when true, may enable vertical class at rest.
     */
    _updateSideOrientation(allowSettle = false) {
        if (this._destroyed)
            return;
        this.rotation_angle_z = 0;
        this.set_pivot_point(0.5, 0.5);

        const wantVertical = this._verticalOrientationEnabled() &&
            !this._open && !this._peeking;

        if (wantVertical)
            this.add_style_class_name('vertical-side');
        else
            this.remove_style_class_name('vertical-side');

        this._syncClosedVerticalLayout();

        if (allowSettle && wantVertical && this._orientationSettled)
            this._reposition();
    }

    /** Orient closed chrome for vertical idle by rotating the horizontal strip. */
    _syncClosedVerticalLayout() {
        const vertical = this._isVerticalSide();
        // Parent clip would slice the pre-rotation cw×ch allocation; disable
        // only while showing the sideways idle strip (shape still paints inside).
        this.clip_to_allocation = !vertical;

        this._orientClosedStrip(this._closedLayer, this._closedHost, vertical);
        this._orientClosedStrip(this._lyricsLayer, this._lyricsHost, vertical);

        if (this._workspacesActor?.setWorkspacesVertical)
            this._workspacesActor.setWorkspacesVertical(false);
        else if (this._workspacesActor?._workspacesBox)
            this._workspacesActor._workspacesBox.vertical = false;

        if (this._closedSpacer1) {
            this._closedSpacer1.x_expand = true;
            this._closedSpacer1.y_expand = false;
        }
        if (this._closedSpacer2) {
            this._closedSpacer2.x_expand = true;
            this._closedSpacer2.y_expand = false;
        }
    }

    /**
     * Keep strip layout horizontal; when vertical, size to cw×ch and rotate ±90°
     * centered in an unclipped FixedLayout host so the full sideways chrome shows.
     */
    _orientClosedStrip(layer, host, vertical) {
        if (!layer)
            return;
        layer.vertical = false;
        const hostW = Math.max(1, this.width || host?.width || 1);
        const hostH = Math.max(1, this.height || host?.height || 1);

        if (vertical) {
            const stripW = Math.max(1, this._cw);
            const stripH = Math.max(1, this._ch);
            layer.x_expand = false;
            layer.y_expand = false;
            layer.set_size(stripW, stripH);
            layer.set_position(
                Math.round((hostW - stripW) / 2),
                Math.round((hostH - stripH) / 2));
            layer.set_pivot_point(0.5, 0.5);
            layer.rotation_angle_z = this._snapEdge === 'right' ? -90 : 90;
        } else {
            layer.rotation_angle_z = 0;
            layer.set_pivot_point(0.5, 0.5);
            layer.x_expand = true;
            layer.y_expand = true;
            layer.set_position(0, 0);
            layer.set_size(hostW, hostH);
        }
    }

    _loadPositionFromSettings() {
        if (!this._monitor)
            return;
        this._snapEdge = normalizeSnapEdge(this._settings.get_string('snap-edge'));
        const savedX = this._settings.get_int('pill-x');
        const savedY = this._settings.get_int('pill-y');
        const { w, h } = this._collapsedAlloc();
        const snapToEdges = this._settings.get_boolean('snap-to-edges');

        if (savedX < 0 || savedY < 0) {
            // Default: centered on the top edge (legacy behavior).
            this._snapEdge = 'top';
            this._anchorCenterX = this._monitor.x + this._monitor.width / 2;
            this._anchorCenterY = this._monitor.y + this._edgeDist + h / 2;
        } else if (!snapToEdges) {
            const clamped = clampToMonitor(
                this._monitor, savedX, savedY, w, h, this._edgeDist);
            this._anchorCenterX = clamped.x + w / 2;
            this._anchorCenterY = clamped.y + h / 2;
            this._snapEdge = nearestEdge(
                this._monitor, clamped.x, clamped.y, w, h, this._edgeDist);
            this.set_position(clamped.x, clamped.y);
        } else {
            this._anchorCenterX = savedX + w / 2;
            this._anchorCenterY = savedY + h / 2;
            const pos = positionForSize(
                this._monitor,
                this._snapEdge,
                w,
                h,
                this._anchorCenterX,
                this._anchorCenterY,
                this._edgeDist,
            );
            this._anchorCenterX = pos.x + w / 2;
            this._anchorCenterY = pos.y + h / 2;
        }
        this._anchorsReady = true;
    }

    _savePositionToSettings() {
        if (!this._monitor || this._destroyed)
            return;
        if (this._snapSaveId) {
            GLib.Source.remove(this._snapSaveId);
            this._snapSaveId = 0;
        }
        // Coalesce rapid writes; ignore self-triggered changed:: handlers.
        this._snapSaveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
            this._snapSaveId = 0;
            this._commitPositionToSettings();
            return GLib.SOURCE_REMOVE;
        });
    }

    _commitPositionToSettings() {
        if (!this._monitor || this._destroyed)
            return;
        const { w, h } = this._collapsedAlloc();
        const snapToEdges = this._settings.get_boolean('snap-to-edges');
        let x;
        let y;
        if (!snapToEdges) {
            const clamped = clampToMonitor(
                this._monitor, this.x, this.y, w, h, this._edgeDist);
            x = clamped.x;
            y = clamped.y;
        } else {
            const pos = positionForSize(
                this._monitor,
                this._snapEdge,
                w,
                h,
                this._anchorCenterX,
                this._anchorCenterY,
                this._edgeDist,
            );
            x = pos.x;
            y = pos.y;
        }
        this._suppressSettingsReload = true;
        try {
            this._settings.set_string('snap-edge', this._snapEdge);
            this._settings.set_int('pill-x', Math.round(x));
            this._settings.set_int('pill-y', Math.round(y));
        } finally {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._suppressSettingsReload = false;
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _autohideTarget() {
        return autohideTranslation(
            this._snapEdge, this.width, this.height, this._edgeDist, 3);
    }

    _syncAutohide() {
        const want = this._settings.get_boolean('autohide') &&
            !this._open && !this._peeking && !this.hover && !this._interactionPinned();
        const target = this._autohideTarget();
        if (want === this._hidden) {
            if (want) {
                this.translation_x = target.translation_x;
                this.translation_y = target.translation_y;
            }
            return;
        }
        this._hidden = want;
        this.remove_all_transitions();
        this.ease({
            translation_x: want ? target.translation_x : 0,
            translation_y: want ? target.translation_y : 0,
            duration: want ? 300 : 180,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _scheduleHide() {
        this._clearHideTimer();
        if (this._interactionPinned())
            return;
        if (!this._settings.get_boolean('autohide')) return;
        const delay = Math.max(250, this._settings.get_int('hover-close-delay-ms'));
        this._hideTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._hideTimer = 0;
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            if (!this._interactionPinned())
                this._syncAutohide();
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearHideTimer() {
        if (this._hideTimer) {
            GLib.Source.remove(this._hideTimer);
            this._hideTimer = 0;
        }
    }

    _animateGeom(toW, toH, spring, onDone) {
        const fromW = this.width, fromH = this.height;
        if (Math.abs(toW - fromW) < 1 && Math.abs(toH - fromH) < 1) {
            this._applyGeom(toW, toH);
            if (onDone) onDone();
            return;
        }
        this._anim.run(spring,
            s => this._applyGeom(lerp(fromW, toW, s), lerp(fromH, toH, s)),
            () => { this._applyGeom(toW, toH); if (onDone) onDone(); });
    }

    _setupDrag() {
        // Clutter.DragAction was removed in modern Mutter/Clutter (GNOME 48+).
        // Drive dragging with a stage captured-event grab after a small threshold.
        this._dragEnabled = true;
        this._dragPending = false;
        // Movement beyond this cancels click/hover expansion (spec: > 5px).
        this._dragThreshold = 5;
        this._dragStartPointerX = 0;
        this._dragStartPointerY = 0;
        this._dragOrigX = 0;
        this._dragOrigY = 0;
        this._stageDragId = 0;
        this._grabSafetyId = 0;
    }

    _beginDragTracking(event) {
        if (this._destroyed || !this._dragEnabled || this._open || this._peeking || this._dragging)
            return;
        const [px, py] = event.get_coords();
        this._dragPending = true;
        this._didDrag = false;
        this._dragStartPointerX = px;
        this._dragStartPointerY = py;
        this._dragOrigX = this.x;
        this._dragOrigY = this.y;
        this._suppressSettingsReload = true;
        this._ensureStageDragHandler();
        this._armGrabSafety();
    }

    _armGrabSafety() {
        if (this._grabSafetyId) {
            GLib.Source.remove(this._grabSafetyId);
            this._grabSafetyId = 0;
        }
        // If BUTTON_RELEASE is lost, clear a stuck stage grab after 4s.
        this._grabSafetyId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 4000, () => {
            this._grabSafetyId = 0;
            if (this._dragging || this._dragPending) {
                this._dragging = false;
                this._dragPending = false;
                this._endStageDragHandler();
                this._suppressSettingsReload = false;
                this._setDragEnabled(!this._open && !this._peeking);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearGrabSafety() {
        if (this._grabSafetyId) {
            GLib.Source.remove(this._grabSafetyId);
            this._grabSafetyId = 0;
        }
    }

    _ensureStageDragHandler() {
        if (this._stageDragId)
            return;
        this._stageDragId = global.stage.connect('captured-event', (_stage, event) => {
            return this._onStageDragEvent(event);
        });
    }

    _onStageDragEvent(event) {
        if (this._destroyed) {
            this._endStageDragHandler();
            return Clutter.EVENT_PROPAGATE;
        }
        const type = event.type();
        if (type === Clutter.EventType.MOTION || type === Clutter.EventType.TOUCH_UPDATE) {
            if (!this._dragPending && !this._dragging)
                return Clutter.EVENT_PROPAGATE;
            const [px, py] = event.get_coords();
            const dx = px - this._dragStartPointerX;
            const dy = py - this._dragStartPointerY;
            if (!this._dragging) {
                if (Math.hypot(dx, dy) <= this._dragThreshold)
                    return Clutter.EVENT_PROPAGATE;
                this._startDragMove();
            }
            // Follow pointer only — never geom/settings/springs on the motion path.
            this.set_position(
                Math.round(this._dragOrigX + dx),
                Math.round(this._dragOrigY + dy));
            return Clutter.EVENT_STOP;
        }
        if (type === Clutter.EventType.BUTTON_RELEASE ||
            type === Clutter.EventType.TOUCH_END ||
            type === Clutter.EventType.TOUCH_CANCEL) {
            if (this._dragging) {
                this._finishDragMove();
                return Clutter.EVENT_STOP;
            }
            this._dragPending = false;
            this._endStageDragHandler();
            this._clearGrabSafety();
            this._suppressSettingsReload = false;
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _startDragMove() {
        this._dragging = true;
        this._didDrag = true;
        this._dragPending = false;
        this._orientationSettled = false;
        this._clearOpenTimer();
        this._clearCloseTimer();
        this._retractHint();
        this._anim.stop();
        this._posAnim?.stop();
        this.remove_all_transitions();
        this.rotation_angle_z = 0;
        const c = this._collapsedAlloc();
        if (this._open || this._peeking ||
            this.width > c.w + 1 || this.height > c.h + 1) {
            this._open = false;
            this._peeking = false;
            this._expMode = 'home';
            this._releasePinned?.();
            this._resetToHomeView();
            this._mountWorkspaces(false);
            this._stopGradient();
            this._applyGeom(c.w, c.h);
            this._dragOrigX = this.x;
            this._dragOrigY = this.y;
        }
        this._updateSideOrientation(true);
        this._hidden = false;
        this.translation_x = 0;
        this.translation_y = 0;
    }

    _finishDragMove() {
        this._dragging = false;
        this._dragPending = false;
        this._endStageDragHandler();
        this._clearGrabSafety();
        this._snapAfterDrag();
        this._setDragEnabled(!this._open && !this._peeking);
        // Keep _didDrag true briefly so hover-open cannot fire on the release.
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 280, () => {
            this._didDrag = false;
            return GLib.SOURCE_REMOVE;
        });
    }

    _endStageDragHandler() {
        if (this._stageDragId) {
            try { global.stage.disconnect(this._stageDragId); } catch (e) {}
            this._stageDragId = 0;
        }
    }

    _setDragEnabled(enabled) {
        this._dragEnabled = !!enabled;
        if (!enabled) {
            this._dragPending = false;
            if (!this._dragging)
                this._endStageDragHandler();
        }
    }

    _snapAfterDrag() {
        if (!this._monitor || this._destroyed)
            return;

        const w = this.width;
        const h = this.height;
        const pointerDx = (this.x - this._dragOrigX);
        const pointerDy = (this.y - this._dragOrigY);
        const snapToEdges = this._settings.get_boolean('snap-to-edges');
        const radius = this._settings.get_int('snap-radius');
        const orientation = this._settings.get_string('side-edge-orientation');

        let result;
        if (!snapToEdges || radius <= 0) {
            const clamped = clampToMonitor(
                this._monitor, this.x, this.y, w, h, this._edgeDist);
            const edge = nearestEdge(
                this._monitor, clamped.x, clamped.y, w, h, this._edgeDist, {
                    dx: pointerDx,
                    dy: pointerDy,
                });
            result = {
                snapped: false,
                edge,
                x: clamped.x,
                y: clamped.y,
                anchorCenterX: clamped.x + w / 2,
                anchorCenterY: clamped.y + h / 2,
                verticalSide: false,
            };
        } else {
            result = resolveDragRelease(
                this._monitor, this.x, this.y, w, h, this._edgeDist, radius, {
                    dx: pointerDx,
                    dy: pointerDy,
                    orientation,
                    collapsed: true,
                });
        }

        this._snapEdge = result.edge;
        this._anchorCenterX = result.anchorCenterX;
        this._anchorCenterY = result.anchorCenterY;
        this._anchorsReady = true;
        this._orientationSettled = false;
        this._updateSideOrientation(false);

        this._animatePosition(result.x, result.y, SPRINGS.snap, () => {
            this._orientationSettled = true;
            // Morph to vertical idle size if needed, then flush to edge.
            const c = this._collapsedAlloc();
            this._applyGeom(c.w, c.h);
            this._updateSideOrientation(true);
            if (!this._open)
                this._mountWorkspaces(false);
            this._savePositionToSettings();
            this._suppressSettingsReload = false;
            this._syncAutohide();
        });
    }

    _animatePosition(toX, toY, spring, onDone) {
        const fromX = this.x;
        const fromY = this.y;
        if (Math.abs(toX - fromX) < 1 && Math.abs(toY - fromY) < 1) {
            this.set_position(toX, toY);
            if (onDone) onDone();
            return;
        }
        this._posAnim.run(spring,
            s => {
                this.set_position(
                    Math.round(lerp(fromX, toX, s)),
                    Math.round(lerp(fromY, toY, s)));
            },
            () => {
                this.set_position(toX, toY);
                if (onDone) onDone();
            });
    }

    /** Disconnect drag handlers before unparenting from uiGroup. */
    teardownFloating() {
        this._posAnim?.stop();
        this._clearGrabSafety();
        this._endStageDragHandler();
        this._dragging = false;
        this._dragPending = false;
        this._suppressSettingsReload = false;
        if (this._snapSaveId) {
            GLib.Source.remove(this._snapSaveId);
            this._snapSaveId = 0;
        }
        this._dragAction = null;
        this._dragIds = [];
    }

    open() {
        if (this._dragging || this._dragPending || this._didDrag)
            return;

        this._clearPeekTimer();
        this._peeking = false;
        this._expMode = 'home';
        this._clearOpenTimer();
        this._hinting = false;
        if (this._open && this.width >= this._openW - 1) return;
        this._open = true;
        this._orientationSettled = false;
        this._setDragEnabled(false);
        // Morph thickness×length → openW×openH; no rotation.
        this._updateSideOrientation(false);
        this._mountWorkspaces(true);
        this._syncAutohide();
        this._clearCloseTimer();
        this._calendar.resetSelected();
        this._renderCalendar();
        this._updateBattery();
        this._startGradient();
        this._animateGeom(this._openW, this._openH, SPRINGS.open);
        this._refreshLyricsTimer();
    }

    _resetToHomeView() {
        this._view = 'media';
        if (this._bodyMedia)
            this._bodyMedia.visible = true;
        if (this._bodyNotif)
            this._bodyNotif.visible = false;
        if (this._bodyShelf)
            this._bodyShelf.visible = false;
        if (this._bodyClipboard)
            this._bodyClipboard.visible = false;
        if (this._bodyPinned)
            this._bodyPinned.visible = false;
        if (this._bodyQs)
            this._bodyQs.visible = false;
        this._homeTab?.add_style_class_name('active');
        this._shelfTab?.remove_style_class_name('active');
        this._clipboardTab?.remove_style_class_name('active');
        this._pinnedTab?.remove_style_class_name('active');
        this._qsTab?.remove_style_class_name('active');
        this._bellTab?.remove_style_class_name('active');
    }

    close() {
        // Recover if we already flipped _open but geometry stayed expanded
        // (pinned icons' natural min-width used to fight the close animation).
        if (!this._open) {
            if (this.width > this._collapsedAlloc().w + 1 ||
                this.height > this._collapsedAlloc().h + 1) {
                this._releasePinned?.();
                const c = this._collapsedAlloc();
                this._animateGeom(c.w, c.h, SPRINGS.close);
            }
            return;
        }
        this._open = false;
        this._orientationSettled = false;
        this._updateSideOrientation(false);
        this._stopGradient();
        this._refreshLyricsTimer();

        // Always snap back to Home immediately — not in onDone. Re-open can
        // cancel the close spring (no onDone), which used to leave Pinned
        // selected with an empty strip after launching an app.
        this._releasePinned?.();
        this._resetToHomeView();
        this._mountWorkspaces(false);

        const c = this._collapsedAlloc();
        this._animateGeom(c.w, c.h, SPRINGS.close, () => {
            this._closePlayerPicker(true);
            this._expandedItems.clear();
            this._expandedGroups.clear();
            this._setDragEnabled(true);
            this._orientationSettled = true;
            this._applyGeom(c.w, c.h);
            this._updateSideOrientation(true);
            this._mountWorkspaces(false);
            this._syncAutohide();
        });
    }

    _onHover() {
        this._syncWorkspacesHoverStyle();
        if (this._dragging || this._dragPending || this._didDrag)
            return;
        if (this.hover) { this._clearHideTimer(); this._syncAutohide(); }
        else if (!this._interactionPinned()) this._scheduleHide();
        if (!this._settings.get_boolean('open-on-hover')) return;
        if (this.hover) {
            this._clearCloseTimer();
            if (this._hoveringWorkspacesCollapsed()) {
                this._clearOpenTimer();
                this._retractHint();
                return;
            }
            this._scheduleOpen();
        } else {
            this._clearOpenTimer();
            this._retractHint();
            if (!this._interactionPinned())
                this._scheduleClose();
        }
    }

    _scheduleOpen() {
        if (this._dragging || this._dragPending || this._didDrag)
            return;
        if (this._openTimer) return;
        if (this._hoveringWorkspacesCollapsed()) return;
        const delay = this._settings.get_int('hover-open-delay-ms');
        const midClose = !this._peeking && this._openFrac > 0.1;
        if (delay <= 0 || this._open || midClose) {
            this._openNow();
            return;
        }
        this._showHint();
        this._openTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._openTimer = 0;
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            if (this._dragging || this._dragPending || this._didDrag)
                return GLib.SOURCE_REMOVE;
            if (this.hover && !this._hoveringWorkspacesCollapsed())
                this._openNow();
            return GLib.SOURCE_REMOVE;
        });
    }

    _openNow() {
        if (this._dragging || this._dragPending || this._didDrag)
            return;
        if (this._hoveringWorkspacesCollapsed())
            return;
        if (this._peeking) this._openToPeek();
        else this.open();
    }

    _clearOpenTimer() {
        if (this._openTimer) {
            GLib.Source.remove(this._openTimer);
            this._openTimer = 0;
        }
    }

    _showHint() {
        if (this._dragging || this._dragPending || this._didDrag) return;
        if (!this._settings.get_boolean('hover-hint')) return;
        if (this._open || this._peeking) return;
        if (this._hoveringWorkspacesCollapsed()) return;
        this._hinting = true;
        const c = this._collapsedAlloc();
        if (this._verticalOrientationEnabled()) {
            // Grow thickness + length slightly while staying vertical.
            this._animateGeom(c.w + HINT_GROW_H, c.h + HINT_GROW_W, SPRINGS.hint);
        } else {
            this._animateGeom(c.w + HINT_GROW_W, c.h + HINT_GROW_H, SPRINGS.hint);
        }
    }

    _retractHint() {
        if (!this._hinting) return;
        this._hinting = false;
        if (this._open || this._peeking) return;
        const c = this._collapsedAlloc();
        this._animateGeom(c.w, c.h, SPRINGS.hint);
    }

    _onClick() {
        if (this._dragging || this._didDrag || this._dragPending)
            return Clutter.EVENT_PROPAGATE;
        if (this._open) return Clutter.EVENT_PROPAGATE;
        // Let workspace pills handle click / scroll without opening the island.
        if (this._hoveringWorkspacesCollapsed())
            return Clutter.EVENT_PROPAGATE;
        this._clearOpenTimer();
        this._openNow();
        return Clutter.EVENT_STOP;
    }

    _openToPeek() {
        const item = this._peekItem;
        this._clearPeekTimer();
        this._peeking = false;
        if (item) {
            this._expandedGroups.add(item.appName || 'Notifications');
            this._expandedItems.add(item.id);
        }
        this.showView('notifs');
    }

    _scheduleClose() {
        this._clearCloseTimer();
        if (this._interactionPinned())
            return;
        const delay = Math.max(0, this._settings.get_int('hover-close-delay-ms'));
        this._closeTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._closeTimer = 0;
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            if (!this.hover && !this._interactionPinned())
                this.close();
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearCloseTimer() {
        if (this._closeTimer) {
            GLib.Source.remove(this._closeTimer);
            this._closeTimer = 0;
        }
    }

    _onScrub(actor, event) {
        const st = this._media.getState();
        if (!st.hasPlayer || st.lengthUs <= 0) return Clutter.EVENT_PROPAGATE;
        const [ex] = event.get_coords();
        const [ax] = actor.get_transformed_position();
        const frac = clamp01((ex - ax) / Math.max(1, actor.width));
        this._media.seekAbsolute(frac * st.lengthUs);

        this._scrubFill.set_width(Math.round((actor.width) * frac));
        return Clutter.EVENT_STOP;
    }

    _onMediaChanged() {
        const st = this._media.getState();
        const playing = st.hasPlayer && st.status === 'Playing';

        if (!st.hasPlayer) {
            this._title.text = '';
            this._artist.text = '';
            this._setArt(this._openArt, null);
            this._setArt(this._lyricsArt, null);
            this._gradPalette = null;
            this._vis.visible = false;
            this._vis.setPlaying(false);
            this._lyricsVis.setPlaying(false);
            this._swapIcon(this._playBtn.child, 'media-playback-start-symbolic');
            this._updateClosedDot();
            this._updatePlayerSwitcher();
            this._clearLyrics();
            return;
        }

        this._title.text = st.title || 'Unknown';
        this._artist.text = st.artist || '';
        this._swapIcon(this._playBtn.child,
            playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic');
        this._lenLabel.text = this._fmt(st.lengthUs);
        this._updateScrubber(st);

        this._vis.visible = this._settings.get_boolean('show-visualizer');
        this._vis.setPlaying(playing);
        this._lyricsVis.setPlaying(playing);
        this._updateClosedDot();
        this._updatePlayerSwitcher();

        const key = `${st.title} ${st.artist} ${st.lengthUs}`;
        if (key !== this._trackKey) {
            this._trackKey = key;
            this._fetchLyrics(st);
        }
        this._refreshLyricsTimer();

        if (st.artUrl) {
            this._media.ensureArtwork(st.artUrl, meta => {
                const uri = `file://${meta.path}`;
                this._setArt(this._openArt, uri);
                this._setArt(this._lyricsArt, uri);
                this._accent = meta.palette.base;
                this._vis.setColor(this._accent);
                this._lyricsVis.setColor(this._accent);
                this._updateClosedDot();
                this._shape.queue_repaint();
                if (this._settings.get_boolean('enable-gradient')) this._setPalette(meta.palette);
            });
        } else {
            this._setArt(this._openArt, null);
            this._setArt(this._lyricsArt, null);
            this._gradPalette = null;
        }
    }

    _toggleLyricsMode() {
        this._lyricsMode = !this._lyricsMode;
        this._settings.set_boolean('lyrics-mode', this._lyricsMode);
        this._updateLyricsBtn();
        this._refreshClosedSize();
        this._refreshLyricsTimer();
    }

    _updateLyricsBtn() {
        if (!this._lyricsBtn) return;
        const avail = !!(this._lyrics && this._lyrics.length > 0);
        this._lyricsBtn.child.opacity = avail ? 255 : 90;
        if (this._lyricsMode) this._lyricsBtn.add_style_class_name('active');
        else this._lyricsBtn.remove_style_class_name('active');
    }

    _clearLyrics() {
        this._lyricsToken++;
        this._lyrics = null;
        this._trackKey = null;
        if (this._lyricsWidget) this._lyricsWidget.showEmpty();
        this._updateLyricsBtn();
        this._refreshClosedSize();
        this._refreshLyricsTimer();
    }

    _fetchLyrics(st) {
        if (!this._settings.get_boolean('enable-lyrics')) { this._clearLyrics(); return; }
        const token = ++this._lyricsToken;
        this._lyrics = null;
        this._updateLyricsBtn();
        this._refreshClosedSize();
        if (this._lyricsWidget) this._lyricsWidget.showLoading();

        const durSec = Math.round((st.lengthUs || 0) / 1e6);
        this._lyricsClient.getLyrics(st.title, st.artist, '', durSec, null)
            .then(lines => {
                if (token !== this._lyricsToken) return;
                if (lines && lines.length > 0) {
                    this._lyrics = lines;
                    if (this._lyricsWidget) this._lyricsWidget.setLyrics(lines);
                } else {
                    this._lyrics = null;
                    if (this._lyricsWidget) this._lyricsWidget.showEmpty();
                }
                this._afterLyrics();
            })
            .catch(() => {
                if (token !== this._lyricsToken) return;
                this._lyrics = null;
                if (this._lyricsWidget) this._lyricsWidget.showError();
                this._afterLyrics();
            });
    }

    _afterLyrics() {
        this._updateLyricsBtn();
        this._refreshClosedSize();
        this._refreshLyricsTimer();
    }

    _refreshLyricsTimer() {
        const st = this._media.getState();
        const playing = st.hasPlayer && st.status === 'Playing';
        const lyricsOn = this._lyricsActive();
        const want = lyricsOn && playing && !this._open;
        if (want && !this._lyricsTimer) {
            if (this._lyricsWidget) this._lyricsWidget.setPaused(false);
            this._lyricsTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
                if (this._destroyed) {
                    this._lyricsTimer = 0;
                    return GLib.SOURCE_REMOVE;
                }
                const s = this._media.getState();
                if (this._lyricsWidget && s.hasPlayer)
                    this._lyricsWidget.updatePosition(Math.round(s.positionUs / 1000));
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!want && this._lyricsTimer) {
            GLib.Source.remove(this._lyricsTimer);
            this._lyricsTimer = 0;
        }

        if (lyricsOn && !playing && this._lyricsWidget) {
            this._lyricsWidget.setPaused(true, st.title || '');
        }
    }

    _updateClosedDot() {
        if (!this._closedDot) return;
        // Idle-state notification + media dots disabled for now.
        this._stopDotPulse();
        this._closedDot.visible = false;
    }

    _startDotPulse() {
        if (this._dotPulsing || !this._closedDot) return;
        this._dotPulsing = true;
        const breathe = (to, next) => {
            if (!this._dotPulsing || !this._closedDot) return;
            this._closedDot.ease({ opacity: to, duration: 950,
                mode: Clutter.AnimationMode.EASE_IN_OUT_SINE, onComplete: next });
        };
        const loop = () => breathe(110, () => breathe(255, loop));
        loop();
    }

    _stopDotPulse() {
        this._dotPulsing = false;
        if (this._closedDot) {
            this._closedDot.remove_all_transitions();
            this._closedDot.opacity = 255;
        }
    }

    _setArt(bin, artUrl) {
        if (artUrl && artUrl.length) {
            bin.set_style(`background-image: url("${artUrl}"); background-size: cover;`);
            bin.visible = true;
        } else {
            bin.set_style('');
            bin.visible = false;
        }
    }

    _updateScrubber(st) {
        const frac = st.lengthUs > 0 ? clamp01(st.positionUs / st.lengthUs) : 0;
        const trackW = this._scrubber.width || (this._openW - ART_OPEN - 60);
        this._scrubFill.set_width(Math.round(trackW * frac));
        this._posLabel.text = this._fmt(st.positionUs);
    }

    _updateDateTime() {
        const now = new Date();
        if (this._closedTime)
            this._closedTime.text = now.toLocaleTimeString([],
                { hour: 'numeric', minute: '2-digit' });
        if (this._headerDate)
            this._headerDate.text = now.toLocaleTimeString([],
                { hour: 'numeric', minute: '2-digit' });
    }

    _tick() {
        this._updateDateTime();
        const st = this._media.getState();
        if (st.hasPlayer && st.status === 'Playing' && this._openLayer.opacity > 0)
            this._updateScrubber(st);
    }

    _fmt(us) {
        if (!us || us < 0) us = 0;
        const s = Math.floor(us / 1e6);
        const m = Math.floor(s / 60);
        const sec = s % 60;
        return `${m}:${sec < 10 ? '0' : ''}${sec}`;
    }

    /**
     * Unparent tray / workspaces actors owned by TopbarItems / Dock.
     * Call before those modules destroy their actors so disable() never
     * touches an already-disposed St.BoxLayout.
     */
    releaseSharedActors() {
        this._releaseWorkspacesActor();
        this._releaseTrayActor();
    }

    _releaseTrayActor() {
        const actor = this._trayActor;
        this._trayActor = null;
        if (!actor)
            return;
        try {
            const parent = actor.get_parent();
            if (parent)
                parent.remove_child(actor);
        } catch (e) {
            // Actor may already have been destroyed by its owner.
        }
    }

    _releaseWorkspacesActor() {
        const actor = this._workspacesActor;
        if (actor) {
            for (const key of ['_wsHoverId', '_wsEnterId', '_wsLeaveId']) {
                const id = this[key];
                if (id) {
                    try { actor.disconnect(id); } catch (e) {}
                    this[key] = 0;
                }
            }
        }
        this._workspacesActor = null;
        if (!actor)
            return;
        try {
            const parent = actor.get_parent();
            if (parent)
                parent.remove_child(actor);
        } catch (e) {
            // Actor may already have been destroyed by Dock.
        }
    }

    _onDestroy() {
        this._destroyed = true;
        this.teardownFloating();
        this._anim.stop();
        this._clearCloseTimer();
        this._clearOpenTimer();
        this._clearPeekTimer();
        this._clearHideTimer();
        if (this._autohideId) { this._settings.disconnect(this._autohideId); this._autohideId = 0; }
        if (this._closedWsScrollId && this._closedWsHost) {
            try { this._closedWsHost.disconnect(this._closedWsScrollId); } catch (e) {}
            this._closedWsScrollId = 0;
        }
        if (this._barWsScrollId) {
            try { this.disconnect(this._barWsScrollId); } catch (e) {}
            this._barWsScrollId = 0;
        }
        for (const id of this._transientTimeouts) {
            if (id)
                GLib.Source.remove(id);
        }
        this._transientTimeouts.clear();
        this._stopDotPulse();
        this._stopGradient();
        if (this._notifArrivedId) { this._notifications.disconnect(this._notifArrivedId); this._notifArrivedId = 0; }
        if (this._notifChangedId) { this._notifications.disconnect(this._notifChangedId); this._notifChangedId = 0; }
        if (this._notifications) { this._notifications.stop(); this._notifications = null; }
        if (this._shelfChangedId) { this._shelf.disconnect(this._shelfChangedId); this._shelfChangedId = 0; }
        if (this._shelf) { this._shelf.stop(); this._shelf = null; }
        if (this._shelfSettingId) { this._settings.disconnect(this._shelfSettingId); this._shelfSettingId = 0; }
        if (this._clipboardChangedId) {
            this._clipboard.disconnect(this._clipboardChangedId);
            this._clipboardChangedId = 0;
        }
        if (this._destroyClipboard) {
            this._destroyClipboard();
            this._destroyClipboard = null;
        }
        this._refreshClipboard = null;
        this._bodyClipboard = null;
        if (this._clipboard) {
            this._clipboard.stop();
            this._clipboard = null;
        }
        if (this._clipboardSettingId) {
            this._settings.disconnect(this._clipboardSettingId);
            this._clipboardSettingId = 0;
        }
        if (this._qsSettingId) { this._settings.disconnect(this._qsSettingId); this._qsSettingId = 0; }
        // Restore native QS before open-layer teardown
        if (this._destroyQs) { this._destroyQs(); this._destroyQs = null; }
        this._refreshQs = null;
        this._bodyQs = null;
        if (this._destroyPinned) { this._destroyPinned(); this._destroyPinned = null; }
        this._refreshPinned = null;
        this._releasePinned = null;
        this._bodyPinned = null;
        if (this._sizeIds) { for (const id of this._sizeIds) this._settings.disconnect(id); this._sizeIds = null; }
        if (this._posSettingIds) {
            for (const id of this._posSettingIds)
                this._settings.disconnect(id);
            this._posSettingIds = null;
        }
        if (this._lyricsSettingId) { this._settings.disconnect(this._lyricsSettingId); this._lyricsSettingId = 0; }
        if (this._themeIds) { for (const id of this._themeIds) this._settings.disconnect(id); this._themeIds = null; }
        this._lyricsToken++;
        if (this._lyricsTimer) {
            GLib.Source.remove(this._lyricsTimer);
            this._lyricsTimer = 0;
        }
        if (this._lyricsClient) { this._lyricsClient.destroy(); this._lyricsClient = null; }
        this._vkbd = null;
        if (this._tickId) {
            GLib.Source.remove(this._tickId);
            this._tickId = 0;
        }
        if (this._mediaId) { this._media.disconnect(this._mediaId); this._mediaId = 0; }
        if (this._calId) { this._calendar.disconnect(this._calId); this._calId = 0; }
        if (this._calendar) { this._calendar.stop(); this._calendar = null; }
        if (this._upower && this._battId) { this._upower.disconnect(this._battId); this._battId = 0; }
        this._upower = null;

        // Shared actors may already have been released in disable(); no-op then.
        this.releaseSharedActors();
        this._closedWsHost = null;
        this._headerWsHost = null;
    }
});
