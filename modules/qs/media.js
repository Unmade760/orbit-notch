import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {DynamicBarMediaController} from '../../mediaController.js';
import {setVisible} from './widgets.js';

/**
 * Compact MPRIS strip for QS — reuses DynamicBarMediaController.
 *
 * @param {St.BoxLayout} parent section body
 * @returns {{ refresh: Function, destroy: Function, setSectionVisible: Function }}
 */
export function buildMediaStrip(parent) {
    const signals = [];
    const track = (obj, id) => {
        if (obj && id)
            signals.push({obj, id});
        return id;
    };
    const cleanups = [];
    /** @type {Function|null} */
    let setSectionVisible = null;
    let lastArtUrl = '';

    const root = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-media-strip',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    parent.add_child(root);

    const art = new St.Bin({
        style_class: 'dynamic-bar-qs-media-art',
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });
    root.add_child(art);

    const meta = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-media-meta',
        vertical: true,
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const title = new St.Label({
        style_class: 'dynamic-bar-qs-media-title',
        text: '',
        x_expand: true,
    });
    const artist = new St.Label({
        style_class: 'dynamic-bar-qs-media-artist',
        text: '',
        x_expand: true,
    });
    meta.add_child(title);
    meta.add_child(artist);
    root.add_child(meta);

    const controls = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-media-controls',
        y_align: Clutter.ActorAlign.CENTER,
    });
    root.add_child(controls);

    const makeCtrl = (iconName, accessibleName, onClicked) => {
        const btn = new St.Button({
            style_class: 'dynamic-bar-qs-media-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            button_mask: St.ButtonMask.ONE,
            accessible_name: accessibleName,
        });
        const icon = new St.Icon({
            style_class: 'dynamic-bar-qs-icon',
            icon_name: iconName,
            icon_size: 16,
        });
        btn.set_child(icon);
        btn.connect('clicked', () => {
            try {
                onClicked?.();
            } catch (e) {}
            return Clutter.EVENT_STOP;
        });
        controls.add_child(btn);
        return {btn, icon};
    };

    const prev = makeCtrl('media-skip-backward-symbolic', 'Previous', () => media?.previous());
    const play = makeCtrl('media-playback-start-symbolic', 'Play/Pause', () => media?.playPause());
    const next = makeCtrl('media-skip-forward-symbolic', 'Next', () => media?.next());

    // Optional multi-player cycle when more than one MPRIS client is active.
    const cycle = makeCtrl('media-playlist-consecutive-symbolic', 'Switch player', () => {
        if (!media)
            return;
        const players = media.getPlayers?.() || [];
        if (players.length < 2)
            return;
        const idx = Math.max(0, players.findIndex(p => p.isActive));
        const nextPlayer = players[(idx + 1) % players.length];
        media.selectPlayer?.(nextPlayer?.busName || null);
    });
    setVisible(cycle.btn, false);

    const setArt = (uri) => {
        if (!uri) {
            art.style = '';
            art.remove_style_class_name('has-art');
            return;
        }
        const safe = String(uri).replace(/"/g, '\\"');
        art.style = `background-image: url("${safe}");`;
        art.add_style_class_name('has-art');
    };

    /** @type {InstanceType<typeof DynamicBarMediaController>|null} */
    let media = null;

    const sync = () => {
        if (!media) {
            setSectionVisible?.(false);
            return;
        }
        const st = media.getState();
        const players = media.getPlayers?.() || [];
        const show = !!(st?.hasPlayer);
        setSectionVisible?.(show);
        setVisible(cycle.btn, players.length > 1);
        if (!show) {
            title.text = '';
            artist.text = '';
            setArt(null);
            lastArtUrl = '';
            play.icon.icon_name = 'media-playback-start-symbolic';
            return;
        }

        title.text = st.title || 'Unknown';
        artist.text = st.artist || '';
        play.icon.icon_name = st.status === 'Playing'
            ? 'media-playback-pause-symbolic'
            : 'media-playback-start-symbolic';
        setVisible(prev.btn, st.canGoPrev !== false);
        setVisible(next.btn, st.canGoNext !== false);

        if (st.artUrl && st.artUrl !== lastArtUrl) {
            lastArtUrl = st.artUrl;
            media.ensureArtwork(st.artUrl, metaInfo => {
                if (!metaInfo?.path || lastArtUrl !== st.artUrl)
                    return;
                setArt(`file://${metaInfo.path}`);
            });
        } else if (!st.artUrl) {
            lastArtUrl = '';
            setArt(null);
        }
    };

    try {
        media = new DynamicBarMediaController(null);
        media.start();
        track(media, media.connect('changed', () => sync()));
        sync();
    } catch (e) {
        media = null;
        setSectionVisible?.(false);
    }

    cleanups.push(() => {
        try {
            media?.stop?.();
        } catch (e) {}
        media = null;
    });

    return {
        setSectionVisible: (fn) => {
            setSectionVisible = typeof fn === 'function' ? fn : null;
        },
        refresh: () => sync(),
        destroy: () => {
            for (const {obj, id} of signals) {
                try {
                    obj.disconnect(id);
                } catch (e) {}
            }
            signals.length = 0;
            for (const fn of cleanups) {
                try {
                    fn();
                } catch (e) {}
            }
            cleanups.length = 0;
            setSectionVisible = null;
            lastArtUrl = '';
        },
    };
}
