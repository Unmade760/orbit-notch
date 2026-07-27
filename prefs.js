import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { loadThemes } from './themes.js';

export default class DynamicBarPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(600, 580);

        window.add(this._pageGeneral(settings, window));
        window.add(this._pageAppearance(settings));
        window.add(this._pageLayout(settings));
        window.add(this._pageFeatures(settings));
    }

    _pageGeneral(settings, window) {
        const page = new Adw.PreferencesPage({
            title: 'General', icon_name: 'preferences-system-symbolic' });

        const behavior = new Adw.PreferencesGroup({ title: 'Behaviour' });
        behavior.add(this._switch(settings, 'open-on-hover', 'Expand on hover',
            'Open the notch automatically when the pointer is over it.'));
        behavior.add(this._switch(settings, 'autohide', 'Autohide',
            'Slide the notch off-screen while idle, leaving a thin sliver at the top edge. Hover the sliver or receive a notification to reveal it.'));
        behavior.add(this._switch(settings, 'show-visualizer', 'Closed-state activity',
            'Show album art and an equaliser hint on the pill while playing.'));
        behavior.add(this._switch(settings, 'accent-from-art', 'Tint from album art',
            'Derive an accent colour from the current art and tint the scrubber.'));
        behavior.add(this._switch(settings, 'enable-gradient', 'Animated album-art gradient',
            'Fill the open popup with a slowly-moving gradient from the album art.'));
        page.add(behavior);

        const hover = new Adw.PreferencesGroup({
            title: 'Hover activation',
            description: 'Dock-style pressure sensitivity: require a deliberate dwell before expanding, so passing the cursor over the notch never triggers it. Clicking always opens instantly.',
        });
        hover.add(this._spin(settings, 'hover-open-delay-ms', 'Open delay (ms)', 0, 2000, 25,
            'How long the pointer must rest on the notch before it expands. 0 expands immediately.'));
        hover.add(this._spin(settings, 'hover-close-delay-ms', 'Close delay (ms)', 0, 5000, 50,
            'Grace period after the pointer leaves before the notch collapses. Also paces autohide.'));
        hover.add(this._switch(settings, 'hover-hint', 'Pressure hint',
            'Subtly swell the pill while the open delay counts down, so the notch acknowledges the hover.'));
        page.add(hover);

        const reset = new Adw.PreferencesGroup();
        const resetRow = new Adw.ActionRow({
            title: 'Reset all settings',
            subtitle: 'Restore every dynamic-bar option to its default value.',
        });
        const resetBtn = new Gtk.Button({
            label: 'Reset', valign: Gtk.Align.CENTER, css_classes: ['destructive-action'],
        });
        resetBtn.connect('clicked', () => {
            const dlg = new Adw.AlertDialog({
                heading: 'Reset all settings?',
                body: 'Every dynamic-bar option returns to its default. This cannot be undone.',
            });
            dlg.add_response('cancel', 'Cancel');
            dlg.add_response('reset', 'Reset');
            dlg.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            dlg.connect('response', (_d, resp) => {
                if (resp !== 'reset') return;
                for (const key of settings.settings_schema.list_keys())
                    settings.reset(key);
                if (this._ignoreRow)
                    this._ignoreRow.text = settings.get_strv('notif-ignore-apps').join(', ');
            });
            dlg.present(window);
        });
        resetRow.add_suffix(resetBtn);
        resetRow.set_activatable_widget(resetBtn);
        reset.add(resetRow);
        page.add(reset);

        return page;
    }

    _pageAppearance(settings) {
        const page = new Adw.PreferencesPage({
            title: 'Appearance', icon_name: 'applications-graphics-symbolic' });

        const themesGroup = new Adw.PreferencesGroup({
            title: 'Theme',
            description: 'Collapsed and expanded state can use different themes. Add your own: drop a small JSON file into ~/.config/dynamic-bar/themes/ (format documented in themes.js) and reopen this window.',
        });
        const themes = loadThemes();
        const addThemeCombo = (title, key, sameOption) => {
            const ids = sameOption ? ['same', ...themes.map(t => t.id)] : themes.map(t => t.id);
            const names = sameOption
                ? ['Same as collapsed', ...themes.map(t => t.name || t.id)]
                : themes.map(t => t.name || t.id);
            const row = new Adw.ComboRow({ title, model: Gtk.StringList.new(names) });
            const sync = () => {
                row.selected = Math.max(0, ids.indexOf(settings.get_string(key)));
            };
            sync();
            row.connect('notify::selected', () => {
                const id = ids[row.selected];
                if (id && settings.get_string(key) !== id) settings.set_string(key, id);
            });
            settings.connect(`changed::${key}`, sync);
            themesGroup.add(row);
        };
        addThemeCombo('Collapsed theme', 'theme', false);
        addThemeCombo('Expanded theme', 'theme-open', true);
        page.add(themesGroup);

        const blur = new Adw.PreferencesGroup({
            title: 'Blur',
            description: 'Applies to themes with a blurred background (e.g. "Blur (Blur my Shell)"). Automatic mode follows the theme JSON or the Blur my Shell panel pipeline.',
        });
        blur.add(this._switch(settings, 'blur-auto', 'Automatic blur parameters',
            'Take blur radius and tint opacity from the theme or Blur my Shell. Turn off to set them manually below.'));
        const radiusRow = this._spin(settings, 'blur-radius', 'Blur radius (px)', 0, 100, 2,
            'How strongly the background is blurred.');
        const opacityRow = this._spin(settings, 'blur-opacity', 'Tint opacity (%)', 0, 100, 5,
            'Opacity of the dark tint over the blur. Lower values show more of the blur.');
        const invert = Gio.SettingsBindFlags.DEFAULT | Gio.SettingsBindFlags.INVERT_BOOLEAN;
        settings.bind('blur-auto', radiusRow, 'sensitive', invert);
        settings.bind('blur-auto', opacityRow, 'sensitive', invert);
        blur.add(radiusRow);
        blur.add(opacityRow);
        page.add(blur);

        const vis = new Adw.PreferencesGroup({
            title: 'Visualizer',
            description: 'Real-time equaliser via Cava (requires the cava package).',
        });
        vis.add(this._spin(settings, 'visualizer-bars', 'Bar count', 1, 32));
        vis.add(this._spin(settings, 'visualizer-bar-width', 'Bar width (px)', 1, 8));
        page.add(vis);

        return page;
    }

    _pageLayout(settings) {
        const page = new Adw.PreferencesPage({
            title: 'Layout', icon_name: 'video-display-symbolic' });

        const position = new Adw.PreferencesGroup({
            title: 'Position',
            description: 'Free-floating pill placement. Edge distance is the gap from the snapped monitor edge (0 = flush).',
        });
        position.add(this._spin(settings, 'edge-distance', 'Edge distance (px)', 0, 128, 1,
            'Gap between the monitor edge and the pill. Applies immediately.'));
        position.add(this._switch(settings, 'snap-to-edges', 'Snap to edges',
            'On release, magnetically snap flush when near an edge. Turn off to leave the pill free-floating.'));
        position.add(this._spin(settings, 'snap-radius', 'Snap radius (px)', 0, 400, 10,
            'How close the pill must be to an edge before it snaps. Outside this distance it stays where dropped.'));
        position.add(this._sideOrientationRow(settings));
        position.add(this._cornerStyleRow(settings));
        page.add(position);

        const corners = new Adw.PreferencesGroup({
            title: 'Corners',
            description: 'Corner rounding of the notch shape. Use Edge corner style above for attached vs pill.',
        });
        corners.add(this._spin(settings, 'radius-closed', 'Attached inward radius (px)', 0, 24, 1,
            'Rounded corners on the inward side when Edge corner style is Attached.'));
        corners.add(this._spin(settings, 'radius-pill', 'Pill radius (px)', 4, 200, 2,
            'Corners when Edge corner style is Pill. Values at or above half the pill height give a full capsule.'));
        corners.add(this._spin(settings, 'radius-open', 'Expanded radius (px)', 8, 48, 1,
            'Corners of the expanded notch.'));
        page.add(corners);

        const size = new Adw.PreferencesGroup({
            title: 'Sizes',
            description: 'Changes apply immediately, no reload needed.',
        });
        size.add(this._spin(settings, 'closed-width', 'Collapsed width (px)', 120, 500, 5));
        size.add(this._spin(settings, 'closed-height', 'Collapsed height (px)', 20, 48, 1,
            'Normally follows the top bar height automatically.'));
        size.add(this._spin(settings, 'open-width', 'Expanded width (px)', 500, 1200, 10));
        size.add(this._spin(settings, 'open-height', 'Expanded height (px)', 160, 400, 4));
        size.add(this._spin(settings, 'lyrics-width', 'Lyrics pill width (px)', 300, 700, 10));
        page.add(size);

        return page;
    }

    _pageFeatures(settings) {
        const page = new Adw.PreferencesPage({
            title: 'Features', icon_name: 'preferences-system-notifications-symbolic' });

        const notif = new Adw.PreferencesGroup({ title: 'Notifications' });
        notif.add(this._switch(settings, 'enable-notifications', 'Notification peeks',
            'Briefly expand the notch when a notification arrives. Replaces the system banners.'));
        notif.add(this._spin(settings, 'notif-peek-seconds', 'Peek duration (s)', 1, 15, 1,
            'The banner stays as long as the pointer is over it.'));
        notif.add(this._spin(settings, 'notif-width', 'Banner width (px)', 300, 700, 10));
        this._ignoreRow = new Adw.EntryRow({ title: 'Ignore apps (comma-separated names)' });
        this._ignoreRow.text = settings.get_strv('notif-ignore-apps').join(', ');
        this._ignoreRow.connect('changed', () => {
            settings.set_strv('notif-ignore-apps',
                this._ignoreRow.text.split(',').map(s => s.trim()).filter(Boolean));
        });
        notif.add(this._ignoreRow);
        page.add(notif);

        const shelf = new Adw.PreferencesGroup({
            title: 'Files shelf',
            description: 'A temporary tray for files. Paste (Ctrl+V) files onto the notch; click a card to paste it back out.',
        });
        shelf.add(this._switch(settings, 'enable-shelf', 'Enable files shelf',
            'Show the shelf tab and let files be pasted into it.'));
        page.add(shelf);

        const clipboard = new Adw.PreferencesGroup({
            title: 'Clipboard history',
            description: 'Automatically capture copied text, files, and screenshots. Click an item to put it back on the clipboard.',
        });
        clipboard.add(this._switch(settings, 'enable-clipboard', 'Enable clipboard history',
            'Show the clipboard history tab in the expanded island.'));
        page.add(clipboard);

        const qs = new Adw.PreferencesGroup({
            title: 'Quick Settings',
            description: 'Native GNOME Quick Settings embedded in the expanded island.',
        });
        qs.add(this._switch(settings, 'enable-quick-settings', 'Enable Quick Settings tab',
            'Show volume, brightness, Wi-Fi, Bluetooth, and power toggles inside the bar.'));
        page.add(qs);

        const pinned = new Adw.PreferencesGroup({
            title: 'Apps',
            description: 'Favorites and running apps in the expanded Dynamic Bar app-grid tab.',
        });
        pinned.add(this._switch(settings, 'pinned-apps-scrollbar', 'Enable scrollbar',
            'Show every favorite and running app with a minimal horizontal scrollbar. When off, at most 8 icons are shown (running apps are always kept) and icons scale to fit the strip.'));
        page.add(pinned);

        const lyrics = new Adw.PreferencesGroup({
            title: 'Lyrics',
            description: 'Synced lyrics via lrclib.net. The lyrics button (left of the transport controls) toggles a wide lyrics pill.',
        });
        lyrics.add(this._switch(settings, 'enable-lyrics', 'Enable synced lyrics',
            'Fetch lyrics for the playing song and show the lyrics button.'));
        page.add(lyrics);

        return page;
    }

    _switch(settings, key, title, subtitle) {
        const row = new Adw.SwitchRow({ title, subtitle });
        settings.bind(key, row, 'active', 0);
        return row;
    }

    _sideOrientationRow(settings) {
        const names = ['Flat (horizontal)', 'Vertical (morph from edge)'];
        const values = ['flat', 'vertical'];
        const row = new Adw.ComboRow({
            title: 'Left / right edge style',
            subtitle: 'Flat keeps a horizontal pill on side edges (recommended). Vertical uses a tall capsule that morphs open from the edge.',
            model: Gtk.StringList.new(names),
        });
        const cur = settings.get_string('side-edge-orientation');
        row.selected = Math.max(0, values.indexOf(cur));
        row.connect('notify::selected', () => {
            const v = values[row.selected] || 'flat';
            if (settings.get_string('side-edge-orientation') !== v)
                settings.set_string('side-edge-orientation', v);
        });
        settings.connect('changed::side-edge-orientation', () => {
            const v = settings.get_string('side-edge-orientation');
            const idx = Math.max(0, values.indexOf(v));
            if (row.selected !== idx)
                row.selected = idx;
        });
        return row;
    }

    _cornerStyleRow(settings) {
        const names = ['Rounded pill', 'Attached (connected corners)'];
        const values = ['pill', 'attached'];
        const row = new Adw.ComboRow({
            title: 'Edge corner style',
            subtitle: 'Pill uses capsule corners. Attached squares the side against the screen edge.',
            model: Gtk.StringList.new(names),
        });
        const cur = settings.get_string('edge-corner-style');
        row.selected = Math.max(0, values.indexOf(cur));
        row.connect('notify::selected', () => {
            const v = values[row.selected] || 'pill';
            if (settings.get_string('edge-corner-style') !== v)
                settings.set_string('edge-corner-style', v);
        });
        settings.connect('changed::edge-corner-style', () => {
            const v = settings.get_string('edge-corner-style');
            const idx = Math.max(0, values.indexOf(v));
            if (row.selected !== idx)
                row.selected = idx;
        });
        return row;
    }

    _spin(settings, key, title, min, max, step = 1, subtitle = null) {
        const row = new Adw.SpinRow({
            title,
            adjustment: new Gtk.Adjustment({ lower: min, upper: max, step_increment: step }),
        });
        if (subtitle) row.subtitle = subtitle;
        settings.bind(key, row, 'value', 0);
        return row;
    }
}
