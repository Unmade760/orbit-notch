import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';

const CACHE_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'dynamic-bar', 'clipboard']);
const HISTORY_FILE = GLib.build_filenamev([CACHE_DIR, 'history.json']);
const MAX_ITEMS = 30;
const SNIPPET_LEN = 120;

const TEXT_MIMES = [
    'text/plain;charset=utf-8',
    'text/plain',
    'UTF8_STRING',
    'STRING',
];

/**
 * Persistent clipboard history: watches Meta.Selection, stores up to 30
 * text / URI / image clips under ~/.cache/dynamic-bar/clipboard/.
 */
export const DynamicBarClipboard = GObject.registerClass({
    Signals: { 'changed': {} },
}, class DynamicBarClipboard extends GObject.Object {
    _init() {
        super._init();
        this._items = [];
        this._seq = 0;
        this._stopped = true;
        this._selectionId = 0;
        this._selection = null;
        this._restoring = false;
        this._restoreIdleId = 0;
        this._captureGen = 0;
        this._debounceId = 0;
    }

    start() {
        this._stopped = false;
        GLib.mkdir_with_parents(CACHE_DIR, 0o755);
        this._load();
        this._connectSelection();
    }

    stop() {
        this._stopped = true;
        this._captureGen++;
        this._restoring = false;
        if (this._debounceId) {
            GLib.Source.remove(this._debounceId);
            this._debounceId = 0;
        }
        if (this._restoreIdleId) {
            GLib.Source.remove(this._restoreIdleId);
            this._restoreIdleId = 0;
        }
        this._disconnectSelection();
    }

    items() {
        return this._items;
    }

    count() {
        return this._items.length;
    }

    _connectSelection() {
        this._disconnectSelection();
        try {
            this._selection = global.display.get_selection();
        } catch (e) {
            this._selection = null;
            return;
        }
        if (!this._selection)
            return;
        this._selectionId = this._selection.connect('owner-changed',
            (_sel, type, _owner) => {
                if (this._stopped)
                    return;
                // Mutter enum is SELECTION_CLIPBOARD (not CLIPBOARD).
                if (type !== Meta.SelectionType.SELECTION_CLIPBOARD)
                    return;
                if (this._restoring)
                    return;
                this._scheduleCapture();
            });
    }

    _disconnectSelection() {
        if (this._selectionId && this._selection) {
            try {
                this._selection.disconnect(this._selectionId);
            } catch (e) {}
        }
        this._selectionId = 0;
        this._selection = null;
    }

    /**
     * Debounce reads so the new clipboard owner has time to advertise
     * mimetypes (immediate get_mimetypes often returns []).
     */
    _scheduleCapture() {
        if (this._debounceId) {
            GLib.Source.remove(this._debounceId);
            this._debounceId = 0;
        }
        this._debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
            this._debounceId = 0;
            if (!this._stopped)
                this._onOwnerChanged();
            return GLib.SOURCE_REMOVE;
        });
    }

    _load() {
        Gio.File.new_for_path(HISTORY_FILE).load_contents_async(null, (file, res) => {
            if (this._stopped)
                return;
            let raw;
            try {
                [, raw] = file.load_contents_finish(res);
            } catch (e) {
                return;
            }
            let arr;
            try {
                arr = JSON.parse(new TextDecoder().decode(raw));
            } catch (e) {
                return;
            }
            if (!Array.isArray(arr))
                return;

            const loaded = [];
            for (const e of arr) {
                const item = this._normalizeLoaded(e);
                if (item)
                    loaded.push(item);
            }
            this._items = loaded.slice(0, MAX_ITEMS);
            if (this._items.length)
                this.emit('changed');
        });
    }

    _normalizeLoaded(e) {
        if (!e || !e.type)
            return null;
        const type = e.type;
        const timestamp = Number(e.timestamp) || 0;
        const id = e.id || `c${this._seq++}`;
        if (typeof e.id === 'string' && e.id.startsWith('c')) {
            const n = parseInt(e.id.slice(1), 10);
            if (!Number.isNaN(n) && n >= this._seq)
                this._seq = n + 1;
        }

        if (type === 'text' && typeof e.text === 'string' && e.text.length) {
            return {
                id,
                type: 'text',
                timestamp,
                text: e.text,
                snippet: e.snippet || this._snippet(e.text),
            };
        }
        if (type === 'uri' && Array.isArray(e.uris) && e.uris.length) {
            return {
                id,
                type: 'uri',
                timestamp,
                uris: e.uris.filter(u => typeof u === 'string' && u.length),
                snippet: e.snippet || this._uriLabel(e.uris),
            };
        }
        if (type === 'image' && typeof e.imagePath === 'string') {
            if (!GLib.file_test(e.imagePath, GLib.FileTest.EXISTS))
                return null;
            return {
                id,
                type: 'image',
                timestamp,
                imagePath: e.imagePath,
                snippet: e.snippet || GLib.path_get_basename(e.imagePath),
            };
        }
        return null;
    }

    _save() {
        const arr = this._items.map(i => {
            const out = {
                id: i.id,
                type: i.type,
                timestamp: i.timestamp,
                snippet: i.snippet,
            };
            if (i.type === 'text')
                out.text = i.text;
            else if (i.type === 'uri')
                out.uris = i.uris;
            else if (i.type === 'image')
                out.imagePath = i.imagePath;
            return out;
        });
        const bytes = new GLib.Bytes(new TextEncoder().encode(JSON.stringify(arr)));
        Gio.File.new_for_path(HISTORY_FILE).replace_contents_bytes_async(
            bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null,
            (file, res) => {
                try {
                    file.replace_contents_finish(res);
                } catch (e) {}
            });
    }

    _snippet(text) {
        const oneLine = String(text).replace(/\s+/g, ' ').trim();
        if (oneLine.length <= SNIPPET_LEN)
            return oneLine;
        return `${oneLine.slice(0, SNIPPET_LEN - 1)}…`;
    }

    _uriLabel(uris) {
        const first = uris[0] || '';
        let name = first;
        try {
            if (first.startsWith('file://'))
                name = GLib.path_get_basename(GLib.filename_from_uri(first)[0]);
            else
                name = GLib.uri_unescape_string(first, null) || first;
        } catch (e) {}
        if (uris.length > 1)
            return `${name} (+${uris.length - 1})`;
        return name;
    }

    _onOwnerChanged() {
        const clip = St.Clipboard.get_default();
        let mimes = [];
        try {
            mimes = clip.get_mimetypes(St.ClipboardType.CLIPBOARD) || [];
        } catch (e) {
            return;
        }
        // GJS may hand back a GList-like; normalize for .includes.
        mimes = Array.from(mimes);
        if (!mimes.length)
            return;

        const gen = ++this._captureGen;
        const has = mime => mimes.includes(mime);

        if (has('image/png')) {
            clip.get_content(St.ClipboardType.CLIPBOARD, 'image/png', (_c, bytes) => {
                if (this._stopped || gen !== this._captureGen)
                    return;
                const data = bytes?.get_data?.();
                if (!data || !data.length)
                    return;
                this._addImageBytes(bytes);
            });
            return;
        }

        if (has('text/uri-list')) {
            clip.get_content(St.ClipboardType.CLIPBOARD, 'text/uri-list', (_c, bytes) => {
                if (this._stopped || gen !== this._captureGen)
                    return;
                const data = bytes?.get_data?.();
                if (!data || !data.length)
                    return;
                const uris = this._parseUriList(new TextDecoder().decode(data));
                if (uris.length)
                    this._addUriItem(uris);
            });
            return;
        }

        const textMime = TEXT_MIMES.find(m => has(m));
        if (textMime) {
            clip.get_content(St.ClipboardType.CLIPBOARD, textMime, (_c, bytes) => {
                if (this._stopped || gen !== this._captureGen)
                    return;
                const data = bytes?.get_data?.();
                if (!data || !data.length)
                    return;
                // Some X11/XWayland sources append a trailing NUL.
                let text = new TextDecoder().decode(data);
                if (text.endsWith('\0'))
                    text = text.slice(0, -1);
                if (text.length)
                    this._addTextItem(text);
            });
            return;
        }

        // St.Clipboard text helper as last resort (UTF-8 only).
        if (mimes.some(m => m.startsWith('text/'))) {
            clip.get_text(St.ClipboardType.CLIPBOARD, (_c, text) => {
                if (this._stopped || gen !== this._captureGen)
                    return;
                if (text && text.length)
                    this._addTextItem(text);
            });
        }
    }

    _parseUriList(raw) {
        const out = [];
        for (const line of String(raw).split(/\r?\n/)) {
            const t = line.trim();
            if (!t || t.startsWith('#'))
                continue;
            out.push(t);
        }
        return out;
    }

    _sameAsNewest(item) {
        const top = this._items[0];
        if (!top || top.type !== item.type)
            return false;
        if (item.type === 'text')
            return top.text === item.text;
        if (item.type === 'uri')
            return JSON.stringify(top.uris) === JSON.stringify(item.uris);
        if (item.type === 'image')
            return top.imagePath === item.imagePath;
        return false;
    }

    _pushItem(item) {
        if (this._stopped)
            return;
        if (this._sameAsNewest(item))
            return;
        this._items.unshift(item);
        this._trimToMax();
        this._save();
        this.emit('changed');
    }

    _trimToMax() {
        while (this._items.length > MAX_ITEMS) {
            const dropped = this._items.pop();
            if (dropped?.type === 'image' && dropped.imagePath)
                this._deleteFile(dropped.imagePath);
        }
    }

    _deleteFile(path) {
        try {
            Gio.File.new_for_path(path).delete(null);
        } catch (e) {}
    }

    _addTextItem(text) {
        const item = {
            id: `c${this._seq++}`,
            type: 'text',
            timestamp: GLib.get_real_time(),
            text,
            snippet: this._snippet(text),
        };
        this._pushItem(item);
    }

    _addUriItem(uris) {
        const item = {
            id: `c${this._seq++}`,
            type: 'uri',
            timestamp: GLib.get_real_time(),
            uris: uris.slice(),
            snippet: this._uriLabel(uris),
        };
        this._pushItem(item);
    }

    _addImageBytes(bytes) {
        const stamp = GLib.DateTime.new_now_local().format('%Y%m%d-%H%M%S');
        const name = `clip_${stamp}_${this._seq}.png`;
        const path = GLib.build_filenamev([CACHE_DIR, name]);
        const gen = this._captureGen;
        Gio.File.new_for_path(path).replace_contents_bytes_async(
            bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null,
            (file, res) => {
                try {
                    file.replace_contents_finish(res);
                } catch (e) {
                    return;
                }
                if (this._stopped || gen !== this._captureGen) {
                    this._deleteFile(path);
                    return;
                }
                this._pushItem({
                    id: `c${this._seq++}`,
                    type: 'image',
                    timestamp: GLib.get_real_time(),
                    imagePath: path,
                    snippet: name,
                });
            });
    }

    /**
     * Write a history item back to the system clipboard.
     * @param {object} item
     * @returns {boolean} whether a write was attempted
     */
    restore(item) {
        if (!item || this._stopped)
            return false;

        // Stay in restoring mode longer than the capture debounce so our own
        // set_* does not get re-ingested as a new history entry.
        this._restoring = true;
        if (this._restoreIdleId) {
            GLib.Source.remove(this._restoreIdleId);
            this._restoreIdleId = 0;
        }
        this._restoreIdleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => {
            this._restoreIdleId = 0;
            this._restoring = false;
            return GLib.SOURCE_REMOVE;
        });

        const clip = St.Clipboard.get_default();
        try {
            if (item.type === 'text') {
                const text = item.text || '';
                // Match clipboard-history extensions: write CLIPBOARD + PRIMARY.
                clip.set_text(St.ClipboardType.CLIPBOARD, text);
                clip.set_text(St.ClipboardType.PRIMARY, text);
                return true;
            }
            if (item.type === 'uri') {
                const uris = item.uris || [];
                const payload = `${uris.join('\r\n')}\r\n`;
                // Single set_content — each call replaces the selection owner.
                clip.set_content(St.ClipboardType.CLIPBOARD, 'text/uri-list',
                    new GLib.Bytes(new TextEncoder().encode(payload)));
                return true;
            }
            if (item.type === 'image' && item.imagePath) {
                const [, data] = GLib.file_get_contents(item.imagePath);
                clip.set_content(St.ClipboardType.CLIPBOARD, 'image/png',
                    new GLib.Bytes(data));
                return true;
            }
        } catch (e) {
            console.error(`dynamic-bar clipboard restore failed: ${e}`);
            this._restoring = false;
            if (this._restoreIdleId) {
                GLib.Source.remove(this._restoreIdleId);
                this._restoreIdleId = 0;
            }
            return false;
        }
        return false;
    }

    clear() {
        for (const it of this._items) {
            if (it.type === 'image' && it.imagePath)
                this._deleteFile(it.imagePath);
        }
        this._items = [];
        this._save();
        this.emit('changed');
    }
});

/**
 * Clipboard history panel for the expanded notch.
 *
 * @param {DynamicBarClipboard} clipboard
 * @returns {{ actor: St.Widget, refresh: Function, destroy: Function }}
 */
export function buildClipboardBody(clipboard) {
    const actor = new St.BoxLayout({
        style_class: 'dynamic-bar-clipboard-body',
        vertical: true,
        x_expand: true,
        y_expand: true,
        visible: false,
    });

    const head = new St.BoxLayout({ style_class: 'dynamic-bar-clipboard-head' });
    head.add_child(new St.Label({
        style_class: 'dynamic-bar-clipboard-title',
        text: 'Clipboard',
        x_expand: true,
    }));
    const clearBtn = new St.Button({
        style_class: 'dynamic-bar-notif-clear dynamic-bar-clipboard-clear',
        label: 'Clear History',
        can_focus: true,
    });
    clearBtn.connect('clicked', () => clipboard.clear());
    head.add_child(clearBtn);
    actor.add_child(head);

    const scroll = new St.ScrollView({
        style_class: 'dynamic-bar-clipboard-scroll',
        x_expand: true,
        y_expand: true,
        hscrollbar_policy: St.PolicyType.NEVER,
        vscrollbar_policy: St.PolicyType.AUTOMATIC,
    });
    const list = new St.BoxLayout({
        style_class: 'dynamic-bar-clipboard-list',
        vertical: true,
        x_expand: true,
    });
    scroll.set_child(list);
    actor.add_child(scroll);

    const buildRow = item => {
        const row = new St.Button({
            style_class: 'dynamic-bar-clipboard-row',
            x_expand: true,
            can_focus: true,
            reactive: true,
            track_hover: true,
        });
        const inner = new St.BoxLayout({
            style_class: 'dynamic-bar-clipboard-row-inner',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: false,
        });

        if (item.type === 'image' && item.imagePath) {
            let uri = '';
            try {
                uri = GLib.filename_to_uri(item.imagePath, null);
            } catch (e) {}
            const thumb = new St.Bin({
                style_class: 'dynamic-bar-clipboard-thumb',
                width: 40,
                height: 40,
                y_align: Clutter.ActorAlign.CENTER,
                reactive: false,
            });
            if (uri)
                thumb.set_style(`background-image: url("${uri}"); background-size: cover;`);
            inner.add_child(thumb);
        } else if (item.type === 'uri') {
            const icon = new St.Icon({
                style_class: 'dynamic-bar-clipboard-icon',
                icon_name: 'text-x-generic-symbolic',
                icon_size: 18,
                y_align: Clutter.ActorAlign.CENTER,
                reactive: false,
            });
            try {
                const first = item.uris?.[0] || '';
                if (first.startsWith('file://')) {
                    const path = GLib.filename_from_uri(first)[0];
                    const [ctype] = Gio.content_type_guess(path, null);
                    if (ctype)
                        icon.set_gicon(Gio.content_type_get_icon(ctype));
                }
            } catch (e) {}
            inner.add_child(icon);
        } else {
            inner.add_child(new St.Icon({
                style_class: 'dynamic-bar-clipboard-icon',
                icon_name: 'edit-copy-symbolic',
                icon_size: 16,
                y_align: Clutter.ActorAlign.CENTER,
                reactive: false,
            }));
        }

        const label = new St.Label({
            style_class: 'dynamic-bar-clipboard-label',
            text: item.snippet || '',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: false,
        });
        label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        label.clutter_text.set_line_wrap(false);
        try {
            label.clutter_text.reactive = false;
        } catch (e) {}
        inner.add_child(label);

        row.set_child(inner);

        const activate = () => {
            const ok = clipboard.restore(item);
            if (!ok || !label.get_stage())
                return;
            const orig = label.text;
            label.text = 'Copied';
            label.add_style_class_name('dynamic-bar-clipboard-copied');
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 900, () => {
                try {
                    if (label.get_stage()) {
                        label.text = orig;
                        label.remove_style_class_name('dynamic-bar-clipboard-copied');
                    }
                } catch (e) {}
                return GLib.SOURCE_REMOVE;
            });
        };

        // button-press is more reliable than clicked when nested labels/icons
        // are present; keep clicked as a fallback for keyboard activation.
        row.connect('button-press-event', (_a, event) => {
            if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                return Clutter.EVENT_PROPAGATE;
            activate();
            return Clutter.EVENT_STOP;
        });
        row.connect('clicked', () => activate());
        return row;
    };

    const refresh = () => {
        list.destroy_all_children();
        const items = clipboard.items();
        if (!items.length) {
            list.add_child(new St.Label({
                style_class: 'dynamic-bar-clipboard-empty',
                text: 'No clipboard history yet',
            }));
            return;
        }
        for (const it of items)
            list.add_child(buildRow(it));
    };

    let changedId = clipboard.connect('changed', () => refresh());
    refresh();

    return {
        actor,
        refresh,
        destroy: () => {
            if (changedId) {
                try {
                    clipboard.disconnect(changedId);
                } catch (e) {}
                changedId = 0;
            }
            actor.destroy();
        },
    };
}
