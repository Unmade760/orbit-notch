import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gvc from 'gi://Gvc';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {createSliderRow} from './widgets.js';

const VOLUME_ICONS = [
    'audio-volume-muted-symbolic',
    'audio-volume-low-symbolic',
    'audio-volume-medium-symbolic',
    'audio-volume-high-symbolic',
];

const MIC_ICONS = [
    'microphone-sensitivity-muted-symbolic',
    'microphone-sensitivity-low-symbolic',
    'microphone-sensitivity-medium-symbolic',
    'microphone-sensitivity-high-symbolic',
];

const KBD_BRIGHTNESS_IFACE = `
<node>
  <interface name="org.gnome.SettingsDaemon.Power.Keyboard">
    <property name="Brightness" type="i" access="readwrite"/>
    <property name="Steps" type="i" access="read"/>
  </interface>
</node>`;

const KbdBrightnessProxy = Gio.DBusProxy.makeProxyWrapper(KBD_BRIGHTNESS_IFACE);

/**
 * Track GObject signal ids for teardown.
 * @returns {{ track: Function, disconnectAll: Function }}
 */
function createSignalBag() {
    const ids = [];
    return {
        track(obj, id) {
            if (obj && id)
                ids.push({obj, id});
            return id;
        },
        disconnectAll() {
            for (const {obj, id} of ids) {
                try {
                    obj.disconnect(id);
                } catch (e) {}
            }
            ids.length = 0;
        },
    };
}

function volumeIconForPct(pct, muted, icons) {
    if (muted || pct === 0)
        return icons[0];
    if (pct < 34)
        return icons[1];
    if (pct < 67)
        return icons[2];
    return icons[3];
}

/**
 * Build output / input / brightness / keyboard-backlight sliders into `parent`.
 * @param {import('gi://St').BoxLayout} parent
 * @returns {{ refresh: Function, destroy: Function }}
 */
export function buildSlidersSection(parent) {
    const signals = createSignalBag();
    const cleanups = [];

    let mixer = null;
    let sink = null;
    let source = null;
    let sinkVolumeId = 0;
    let sinkMutedId = 0;
    let sourceVolumeId = 0;
    let sourceMutedId = 0;
    let syncingOutput = false;
    let syncingInput = false;
    let soundSettings = null;

    const allowAbove100 = () => {
        try {
            return !!soundSettings?.get_boolean('allow-volume-above-100-percent');
        } catch (e) {
            return false;
        }
    };

    const outputMax = () => {
        try {
            if (allowAbove100() && mixer?.get_vol_max_amplified)
                return mixer.get_vol_max_amplified() || mixer.get_vol_max_norm?.() || 65536;
            return mixer?.get_vol_max_norm?.() || 65536;
        } catch (e) {
            return 65536;
        }
    };

    const inputMax = () => {
        try {
            return mixer?.get_vol_max_norm?.() || 65536;
        } catch (e) {
            return 65536;
        }
    };

    // ── Output volume ────────────────────────────────────────────────
    const output = createSliderRow({
        iconName: VOLUME_ICONS[3],
        accessibleName: 'Volume',
        onIconClicked: () => {
            if (!sink)
                return;
            sink.change_is_muted(!sink.is_muted);
        },
    });
    parent.add_child(output.actor);

    const syncOutputUi = () => {
        if (!sink) {
            output.setPercentText('—');
            output.setIconName(VOLUME_ICONS[0]);
            return;
        }
        const muted = sink.is_muted;
        const max = outputMax();
        const frac = max > 0 ? Math.min(1, sink.volume / max) : 0;
        // Percent relative to normal max so >100% can show when over-amp is on.
        let norm = 65536;
        try {
            norm = mixer?.get_vol_max_norm?.() || 65536;
        } catch (e) {}
        const pct = muted ? 0 : Math.round((sink.volume / Math.max(1, norm)) * 100);
        syncingOutput = true;
        try {
            output.slider.value = muted ? 0 : frac;
        } finally {
            syncingOutput = false;
        }
        output.setPercentText(`${pct}%`);
        output.setIconName(volumeIconForPct(Math.min(100, pct), muted, VOLUME_ICONS));
    };

    const applyOutputFromSlider = () => {
        if (!sink || syncingOutput)
            return;
        const max = outputMax();
        const vol = Math.round(Math.max(0, Math.min(1, output.slider.value)) * max);
        if (sink.is_muted && vol > 0)
            sink.change_is_muted(false);
        sink.volume = vol;
        sink.push_volume();
        syncOutputUi();
    };

    const unbindStream = (stream, volId, mutedId) => {
        if (stream && volId) {
            try {
                stream.disconnect(volId);
            } catch (e) {}
        }
        if (stream && mutedId) {
            try {
                stream.disconnect(mutedId);
            } catch (e) {}
        }
        return [0, 0];
    };

    const bindSink = (next) => {
        [sinkVolumeId, sinkMutedId] = unbindStream(sink, sinkVolumeId, sinkMutedId);
        sink = next;
        if (!sink) {
            syncOutputUi();
            return;
        }
        sinkVolumeId = sink.connect('notify::volume', () => syncOutputUi());
        sinkMutedId = sink.connect('notify::is-muted', () => syncOutputUi());
        syncOutputUi();
    };

    // ── Input (mic) volume ───────────────────────────────────────────
    const input = createSliderRow({
        iconName: MIC_ICONS[3],
        accessibleName: 'Microphone',
        onIconClicked: () => {
            if (!source)
                return;
            source.change_is_muted(!source.is_muted);
        },
    });
    input.setVisible(false);
    parent.add_child(input.actor);

    const syncInputUi = () => {
        if (!source) {
            input.setVisible(false);
            input.setPercentText('—');
            input.setIconName(MIC_ICONS[0]);
            return;
        }
        input.setVisible(true);
        const muted = source.is_muted;
        const max = inputMax();
        const frac = max > 0 ? Math.min(1, source.volume / max) : 0;
        const pct = muted ? 0 : Math.round(frac * 100);
        syncingInput = true;
        try {
            input.slider.value = muted ? 0 : frac;
        } finally {
            syncingInput = false;
        }
        input.setPercentText(`${pct}%`);
        input.setIconName(volumeIconForPct(pct, muted, MIC_ICONS));
    };

    const applyInputFromSlider = () => {
        if (!source || syncingInput)
            return;
        const max = inputMax();
        const vol = Math.round(Math.max(0, Math.min(1, input.slider.value)) * max);
        if (source.is_muted && vol > 0)
            source.change_is_muted(false);
        source.volume = vol;
        source.push_volume();
        syncInputUi();
    };

    const bindSource = (next) => {
        [sourceVolumeId, sourceMutedId] = unbindStream(source, sourceVolumeId, sourceMutedId);
        source = next;
        if (!source) {
            syncInputUi();
            return;
        }
        sourceVolumeId = source.connect('notify::volume', () => syncInputUi());
        sourceMutedId = source.connect('notify::is-muted', () => syncInputUi());
        syncInputUi();
    };

    const onMixerReady = () => {
        if (!mixer || mixer.get_state() !== Gvc.MixerControlState.READY) {
            bindSink(null);
            bindSource(null);
            return;
        }
        bindSink(mixer.get_default_sink());
        bindSource(mixer.get_default_source());
    };

    try {
        soundSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
        signals.track(soundSettings, soundSettings.connect(
            'changed::allow-volume-above-100-percent', () => syncOutputUi()));
    } catch (e) {
        soundSettings = null;
    }

    try {
        mixer = new Gvc.MixerControl({name: 'dynamic-bar-qs'});
        signals.track(mixer, mixer.connect('state-changed', () => onMixerReady()));
        signals.track(mixer, mixer.connect('default-sink-changed', () => {
            if (mixer.get_state() === Gvc.MixerControlState.READY)
                bindSink(mixer.get_default_sink());
        }));
        signals.track(mixer, mixer.connect('default-source-changed', () => {
            if (mixer.get_state() === Gvc.MixerControlState.READY)
                bindSource(mixer.get_default_source());
        }));
        mixer.open();
        onMixerReady();
    } catch (e) {
        mixer = null;
        output.setPercentText('N/A');
        input.setVisible(false);
    }

    signals.track(output.slider, output.slider.connect('notify::value', () => applyOutputFromSlider()));
    signals.track(input.slider, input.slider.connect('notify::value', () => applyInputFromSlider()));

    // ── Screen brightness (Main.brightnessManager + Meta fallback) ───
    const brightness = createSliderRow({
        iconName: 'display-brightness-symbolic',
        accessibleName: 'Brightness',
        showPercent: true,
        onIconClicked: null,
    });
    brightness.setVisible(false);
    parent.add_child(brightness.actor);

    let syncingBrightness = false;
    let brightnessScale = null;
    let brightnessScaleId = 0;
    /** @type {'manager'|'meta'|null} */
    let brightnessMode = null;
    let metaBacklight = null;
    let metaBacklightId = 0;
    let metaMonitorManager = null;
    let metaMonitorsChangedId = 0;

    const unbindBrightnessScale = () => {
        if (brightnessScale && brightnessScaleId) {
            try {
                brightnessScale.disconnect(brightnessScaleId);
            } catch (e) {}
        }
        brightnessScale = null;
        brightnessScaleId = 0;
    };

    const unbindMetaBacklight = () => {
        if (metaBacklight && metaBacklightId) {
            try {
                metaBacklight.disconnect(metaBacklightId);
            } catch (e) {}
        }
        metaBacklight = null;
        metaBacklightId = 0;
    };

    const resolveManagerScale = () => {
        const manager = Main.brightnessManager;
        if (!manager)
            return null;
        let scale = null;
        try {
            // Prefer public getter; also try private field (same JS object as Shell).
            scale = manager.globalScale || manager._globalScale || null;
        } catch (e) {
            try {
                scale = manager._globalScale || null;
            } catch (e2) {
                scale = null;
            }
        }
        if (scale)
            return scale;
        try {
            let scales = manager.scales;
            if (!scales || !scales.length) {
                const map = manager._monitorScales;
                if (map?.values)
                    scales = [...map.values()];
            }
            if (scales && scales.length > 0) {
                let best = scales[0];
                let bestVal = -1;
                for (const s of scales) {
                    const v = s?.value ?? 0;
                    if (v > bestVal) {
                        bestVal = v;
                        best = s;
                    }
                }
                return best || null;
            }
        } catch (e) {}
        return null;
    };

    /** First Mutter backlight on a logical monitor (Shell-style filter). */
    const resolveMetaBacklight = () => {
        try {
            const mm = global.backend?.get_monitor_manager?.();
            if (!mm)
                return null;
            const logical = mm.get_logical_monitors?.() || [];
            let fallback = null;
            for (const lm of logical) {
                const monitors = lm.get_monitors?.() || [];
                for (const m of monitors) {
                    const bl = m.get_backlight?.();
                    if (!bl)
                        continue;
                    // Prefer active monitors; keep any backlight as fallback.
                    if (m.is_active?.())
                        return bl;
                    if (!fallback)
                        fallback = bl;
                }
            }
            return fallback;
        } catch (e) {
            console.error(`dynamic-bar QS: meta backlight resolve failed: ${e}`);
        }
        return null;
    };

    const relativeFromBacklight = (bl) => {
        try {
            const min = bl.brightnessMin ?? bl.brightness_min ?? 0;
            const max = bl.brightnessMax ?? bl.brightness_max ?? 0;
            const cur = bl.brightness ?? 0;
            if (!(max > min))
                return 0;
            return Math.max(0, Math.min(1, (cur - min) / (max - min)));
        } catch (e) {
            return 0;
        }
    };

    const applyRelativeToBacklight = (bl, frac) => {
        try {
            const min = bl.brightnessMin ?? bl.brightness_min ?? 0;
            const max = bl.brightnessMax ?? bl.brightness_max ?? 0;
            if (!(max > min))
                return;
            bl.brightness = min + ((max - min) * Math.max(0, Math.min(1, frac)));
        } catch (e) {
            console.error(`dynamic-bar QS: set backlight failed: ${e}`);
        }
    };

    const setBrightnessSliderValue = (value) => {
        const v = Math.max(0, Math.min(1, value ?? 0));
        syncingBrightness = true;
        try {
            brightness.slider.value = v;
        } finally {
            syncingBrightness = false;
        }
        brightness.setPercentText(`${Math.round(v * 100)}%`);
    };

    const syncBrightnessUi = () => {
        const scale = resolveManagerScale();
        if (scale) {
            unbindMetaBacklight();
            brightnessMode = 'manager';
            brightness.actor.visible = true;
            try {
                brightness.actor.queue_relayout?.();
            } catch (e) {}
            if (brightnessScale !== scale) {
                unbindBrightnessScale();
                brightnessScale = scale;
                try {
                    brightnessScaleId = scale.connect('notify::value', () => syncBrightnessUi());
                } catch (e) {
                    console.error(`dynamic-bar QS: scale notify failed: ${e}`);
                    brightnessScaleId = 0;
                }
            }
            setBrightnessSliderValue(scale.value ?? 0);
            return;
        }

        unbindBrightnessScale();
        const bl = resolveMetaBacklight();
        if (bl) {
            brightnessMode = 'meta';
            brightness.actor.visible = true;
            try {
                brightness.actor.queue_relayout?.();
            } catch (e) {}
            if (metaBacklight !== bl) {
                unbindMetaBacklight();
                metaBacklight = bl;
                try {
                    metaBacklightId = bl.connect('notify::brightness', () => syncBrightnessUi());
                } catch (e) {
                    console.error(`dynamic-bar QS: backlight notify failed: ${e}`);
                    metaBacklightId = 0;
                }
            }
            setBrightnessSliderValue(relativeFromBacklight(bl));
            return;
        }

        unbindMetaBacklight();
        brightnessMode = null;
        brightness.actor.visible = false;
        console.debug('dynamic-bar QS: brightness hidden (no manager scale / meta backlight)');
    };

    const applyBrightnessFromSlider = () => {
        if (syncingBrightness)
            return;
        const frac = Math.max(0, Math.min(1, brightness.slider.value));
        if (brightnessMode === 'manager' && brightnessScale) {
            try {
                brightnessScale.value = frac;
            } catch (e) {
                console.error(`dynamic-bar QS: set scale failed: ${e}`);
            }
            syncBrightnessUi();
            return;
        }
        if (brightnessMode === 'meta' && metaBacklight) {
            applyRelativeToBacklight(metaBacklight, frac);
            syncBrightnessUi();
        }
    };

    // Bind manager signals without a catch-all that permanently hides the row.
    const manager = Main.brightnessManager;
    if (manager) {
        try {
            signals.track(manager, manager.connect('changed', () => syncBrightnessUi()));
        } catch (e) {
            console.error(`dynamic-bar QS: brightness changed bind failed: ${e}`);
        }
        try {
            signals.track(manager, manager.connect('user-update', () => syncBrightnessUi()));
        } catch (e) {
            console.error(`dynamic-bar QS: brightness user-update bind failed: ${e}`);
        }
    }

    try {
        metaMonitorManager = global.backend?.get_monitor_manager?.() ?? null;
        if (metaMonitorManager) {
            metaMonitorsChangedId = metaMonitorManager.connect(
                'monitors-changed', () => syncBrightnessUi());
        }
    } catch (e) {
        console.error(`dynamic-bar QS: monitors-changed bind failed: ${e}`);
        metaMonitorManager = null;
        metaMonitorsChangedId = 0;
    }

    signals.track(brightness.slider, brightness.slider.connect(
        'notify::value', () => applyBrightnessFromSlider()));
    syncBrightnessUi();
    // Retry shortly after construct — manager/monitors can settle after enable.
    let brightnessRetry = 0;
    let brightnessRetryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
        syncBrightnessUi();
        brightnessRetry += 1;
        if (brightness.actor.visible || brightnessRetry >= 8) {
            brightnessRetryId = 0;
            return GLib.SOURCE_REMOVE;
        }
        return GLib.SOURCE_CONTINUE;
    });
    cleanups.push(() => {
        if (brightnessRetryId) {
            GLib.Source.remove(brightnessRetryId);
            brightnessRetryId = 0;
        }
    });

    // ── Keyboard backlight (gsd-power Keyboard) ──────────────────────
    const kbd = createSliderRow({
        iconName: 'keyboard-brightness-high-symbolic',
        accessibleName: 'Keyboard Brightness',
        showPercent: true,
        onIconClicked: () => {
            if (!kbdProxy)
                return;
            try {
                const cur = kbdProxy.Brightness;
                if (!Number.isInteger(cur) || cur < 0)
                    return;
                kbdProxy.Brightness = cur > 0 ? 0 : 100;
            } catch (e) {}
        },
    });
    kbd.setVisible(false);
    parent.add_child(kbd.actor);

    let kbdProxy = null;
    let syncingKbd = false;

    const syncKbdUi = () => {
        if (!kbdProxy) {
            kbd.setVisible(false);
            return;
        }
        let brightnessVal;
        try {
            brightnessVal = kbdProxy.Brightness;
        } catch (e) {
            kbd.setVisible(false);
            return;
        }
        const visible = Number.isInteger(brightnessVal) && brightnessVal >= 0;
        kbd.setVisible(visible);
        if (!visible)
            return;
        const frac = Math.max(0, Math.min(1, brightnessVal / 100));
        syncingKbd = true;
        try {
            kbd.slider.value = frac;
        } finally {
            syncingKbd = false;
        }
        kbd.setPercentText(`${Math.round(brightnessVal)}%`);
        if (brightnessVal <= 0)
            kbd.setIconName('keyboard-brightness-off-symbolic');
        else if (brightnessVal < 50)
            kbd.setIconName('keyboard-brightness-medium-symbolic');
        else
            kbd.setIconName('keyboard-brightness-high-symbolic');
    };

    const applyKbdFromSlider = () => {
        if (!kbdProxy || syncingKbd)
            return;
        try {
            kbdProxy.Brightness = Math.round(Math.max(0, Math.min(1, kbd.slider.value)) * 100);
        } catch (e) {}
        syncKbdUi();
    };

    try {
        kbdProxy = new KbdBrightnessProxy(
            Gio.DBus.session,
            'org.gnome.SettingsDaemon.Power',
            '/org/gnome/SettingsDaemon/Power',
            (proxy, error) => {
                if (error) {
                    kbdProxy = null;
                    kbd.setVisible(false);
                    return;
                }
                signals.track(proxy, proxy.connect('g-properties-changed', () => syncKbdUi()));
                syncKbdUi();
            });
        signals.track(kbd.slider, kbd.slider.connect('notify::value', () => applyKbdFromSlider()));
    } catch (e) {
        kbdProxy = null;
        kbd.setVisible(false);
    }

    cleanups.push(() => {
        unbindBrightnessScale();
        unbindMetaBacklight();
        if (metaMonitorManager && metaMonitorsChangedId) {
            try {
                metaMonitorManager.disconnect(metaMonitorsChangedId);
            } catch (e) {}
        }
        metaMonitorManager = null;
        metaMonitorsChangedId = 0;
        brightnessMode = null;
        [sinkVolumeId, sinkMutedId] = unbindStream(sink, sinkVolumeId, sinkMutedId);
        [sourceVolumeId, sourceMutedId] = unbindStream(source, sourceVolumeId, sourceMutedId);
        sink = null;
        source = null;
        signals.disconnectAll();
        if (mixer) {
            try {
                mixer.close();
            } catch (e) {}
            try {
                mixer.run_dispose?.();
            } catch (e) {}
            mixer = null;
        }
        if (soundSettings) {
            try {
                soundSettings.run_dispose?.();
            } catch (e) {}
            soundSettings = null;
        }
        kbdProxy = null;
    });

    return {
        refresh: () => {
            syncOutputUi();
            syncInputUi();
            syncBrightnessUi();
            syncKbdUi();
        },
        destroy: () => {
            for (const fn of cleanups) {
                try {
                    fn();
                } catch (e) {}
            }
            cleanups.length = 0;
        },
    };
}
