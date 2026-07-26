import Clutter from 'gi://Clutter';
import Gvc from 'gi://Gvc';
import NM from 'gi://NM';
import St from 'gi://St';
import UPowerGlib from 'gi://UPowerGlib';

import * as Slider from 'resource:///org/gnome/shell/ui/slider.js';

const VOLUME_ICONS = [
    'audio-volume-muted-symbolic',
    'audio-volume-low-symbolic',
    'audio-volume-medium-symbolic',
    'audio-volume-high-symbolic',
];

/**
 * Custom Quick Settings panel for the expanded Dynamic Bar.
 * Binds Volume (Gvc), Wi-Fi (NM), and Battery (UPower) — no panel reparenting.
 * @returns {{ actor: St.Widget, refresh: Function, destroy: Function }}
 */
export function buildQuickSettingsBody() {
    const actor = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-body',
        vertical: true,
        x_expand: true,
        y_expand: true,
        visible: false,
    });

    const head = new St.BoxLayout({ style_class: 'dynamic-bar-qs-head' });
    head.add_child(new St.Label({
        style_class: 'dynamic-bar-qs-title',
        text: 'Quick Settings',
        x_expand: true,
    }));
    actor.add_child(head);

    const panel = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-panel',
        vertical: true,
        x_expand: true,
        y_expand: true,
    });
    actor.add_child(panel);

    const signalIds = [];
    const track = (obj, id) => {
        if (obj && id)
            signalIds.push({ obj, id });
        return id;
    };

    // ── Volume (Gvc.MixerControl) ─────────────────────────────────────
    const volRow = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-row',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const volBtn = new St.Button({
        style_class: 'dynamic-bar-qs-icon-btn',
        reactive: true,
        can_focus: true,
        track_hover: true,
        button_mask: St.ButtonMask.ONE,
    });
    const volIcon = new St.Icon({
        style_class: 'dynamic-bar-qs-icon',
        icon_name: 'audio-volume-high-symbolic',
        icon_size: 18,
    });
    volBtn.set_child(volIcon);
    volRow.add_child(volBtn);

    const volSlider = new Slider.Slider(0);
    volSlider.add_style_class_name('dynamic-bar-qs-slider');
    volSlider.x_expand = true;
    volSlider.accessible_name = 'Volume';
    volRow.add_child(volSlider);

    const volPct = new St.Label({
        style_class: 'dynamic-bar-qs-pct',
        text: '—',
        y_align: Clutter.ActorAlign.CENTER,
    });
    volRow.add_child(volPct);
    panel.add_child(volRow);

    let mixer = null;
    let sink = null;
    let sinkVolumeId = 0;
    let sinkMutedId = 0;
    let syncingVolumeUi = false;

    const volumeNorm = () => {
        try {
            return mixer?.get_vol_max_norm?.() || 65536;
        } catch (e) {
            return 65536;
        }
    };

    const syncVolumeUi = () => {
        if (!sink) {
            volPct.text = '—';
            volIcon.icon_name = VOLUME_ICONS[0];
            return;
        }
        const muted = sink.is_muted;
        const max = volumeNorm();
        const frac = max > 0 ? Math.min(1, sink.volume / max) : 0;
        const pct = muted ? 0 : Math.round(frac * 100);
        syncingVolumeUi = true;
        try {
            volSlider.value = muted ? 0 : frac;
        } finally {
            syncingVolumeUi = false;
        }
        volPct.text = `${pct}%`;
        if (muted || pct === 0)
            volIcon.icon_name = VOLUME_ICONS[0];
        else if (pct < 34)
            volIcon.icon_name = VOLUME_ICONS[1];
        else if (pct < 67)
            volIcon.icon_name = VOLUME_ICONS[2];
        else
            volIcon.icon_name = VOLUME_ICONS[3];
    };

    const applyVolumeFromSlider = () => {
        if (!sink || syncingVolumeUi)
            return;
        const max = volumeNorm();
        const vol = Math.round(Math.max(0, Math.min(1, volSlider.value)) * max);
        if (sink.is_muted && vol > 0)
            sink.change_is_muted(false);
        sink.volume = vol;
        sink.push_volume();
        const pct = Math.round((vol / max) * 100);
        volPct.text = `${pct}%`;
        if (pct === 0)
            volIcon.icon_name = VOLUME_ICONS[0];
        else if (pct < 34)
            volIcon.icon_name = VOLUME_ICONS[1];
        else if (pct < 67)
            volIcon.icon_name = VOLUME_ICONS[2];
        else
            volIcon.icon_name = VOLUME_ICONS[3];
    };

    const bindSink = (next) => {
        if (sink && sinkVolumeId) {
            try { sink.disconnect(sinkVolumeId); } catch (e) {}
            sinkVolumeId = 0;
        }
        if (sink && sinkMutedId) {
            try { sink.disconnect(sinkMutedId); } catch (e) {}
            sinkMutedId = 0;
        }
        sink = next;
        if (!sink) {
            syncVolumeUi();
            return;
        }
        sinkVolumeId = sink.connect('notify::volume', () => syncVolumeUi());
        sinkMutedId = sink.connect('notify::is-muted', () => syncVolumeUi());
        syncVolumeUi();
    };

    const onMixerState = () => {
        if (!mixer)
            return;
        if (mixer.get_state() === Gvc.MixerControlState.READY)
            bindSink(mixer.get_default_sink());
        else
            bindSink(null);
    };

    try {
        mixer = new Gvc.MixerControl({ name: 'dynamic-bar-volume' });
        track(mixer, mixer.connect('state-changed', () => onMixerState()));
        track(mixer, mixer.connect('default-sink-changed', () => {
            if (mixer.get_state() === Gvc.MixerControlState.READY)
                bindSink(mixer.get_default_sink());
        }));
        mixer.open();
        onMixerState();
    } catch (e) {
        mixer = null;
        volPct.text = 'N/A';
    }

    volBtn.connect('clicked', () => {
        if (!sink)
            return Clutter.EVENT_STOP;
        sink.change_is_muted(!sink.is_muted);
        return Clutter.EVENT_STOP;
    });

    volSlider.connect('notify::value', () => applyVolumeFromSlider());

    // ── Wi-Fi (NM.Client) ─────────────────────────────────────────────
    const wifiRow = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-row',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const wifiBtn = new St.Button({
        style_class: 'dynamic-bar-qs-toggle',
        reactive: true,
        can_focus: true,
        track_hover: true,
        button_mask: St.ButtonMask.ONE,
        x_expand: true,
        x_align: Clutter.ActorAlign.FILL,
    });
    const wifiInner = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-toggle-inner',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const wifiIcon = new St.Icon({
        style_class: 'dynamic-bar-qs-icon',
        icon_name: 'network-wireless-symbolic',
        icon_size: 18,
    });
    const wifiLabel = new St.Label({
        style_class: 'dynamic-bar-qs-toggle-label',
        text: 'Wi-Fi',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const wifiState = new St.Label({
        style_class: 'dynamic-bar-qs-toggle-state',
        text: '—',
        y_align: Clutter.ActorAlign.CENTER,
    });
    wifiInner.add_child(wifiIcon);
    wifiInner.add_child(wifiLabel);
    wifiInner.add_child(wifiState);
    wifiBtn.set_child(wifiInner);
    wifiRow.add_child(wifiBtn);
    panel.add_child(wifiRow);

    let nmClient = null;

    const activeWifiSsid = () => {
        if (!nmClient)
            return null;
        try {
            const devices = nmClient.get_devices() || [];
            for (const d of devices) {
                if (d.get_device_type() !== NM.DeviceType.WIFI)
                    continue;
                const ac = d.get_active_access_point?.() ?? null;
                if (ac) {
                    const ssid = ac.get_ssid();
                    if (ssid)
                        return NM.utils_ssid_to_utf8(ssid.get_data());
                }
                const active = d.get_active_connection?.();
                if (active)
                    return active.get_id?.() || 'Connected';
            }
        } catch (e) {}
        return null;
    };

    const syncWifiUi = () => {
        if (!nmClient) {
            wifiState.text = 'N/A';
            wifiBtn.remove_style_class_name('active');
            wifiIcon.icon_name = 'network-wireless-disabled-symbolic';
            return;
        }
        const hw = nmClient.wireless_hardware_enabled;
        const on = hw && nmClient.wireless_enabled;
        if (!hw) {
            wifiState.text = 'Unavailable';
            wifiBtn.remove_style_class_name('active');
            wifiIcon.icon_name = 'network-wireless-disabled-symbolic';
            return;
        }
        if (!on) {
            wifiState.text = 'Off';
            wifiBtn.remove_style_class_name('active');
            wifiIcon.icon_name = 'network-wireless-disabled-symbolic';
            return;
        }
        const ssid = activeWifiSsid();
        wifiState.text = ssid || 'On';
        wifiBtn.add_style_class_name('active');
        wifiIcon.icon_name = ssid
            ? 'network-wireless-signal-excellent-symbolic'
            : 'network-wireless-symbolic';
    };

    try {
        nmClient = NM.Client.new(null);
        track(nmClient, nmClient.connect('notify::wireless-enabled', () => syncWifiUi()));
        track(nmClient, nmClient.connect('notify::wireless-hardware-enabled', () => syncWifiUi()));
        track(nmClient, nmClient.connect('device-added', () => syncWifiUi()));
        track(nmClient, nmClient.connect('device-removed', () => syncWifiUi()));
        track(nmClient, nmClient.connect('active-connection-added', () => syncWifiUi()));
        track(nmClient, nmClient.connect('active-connection-removed', () => syncWifiUi()));
        syncWifiUi();
    } catch (e) {
        nmClient = null;
        syncWifiUi();
    }

    wifiBtn.connect('clicked', () => {
        if (!nmClient || !nmClient.wireless_hardware_enabled)
            return Clutter.EVENT_STOP;
        try {
            nmClient.wireless_enabled = !nmClient.wireless_enabled;
        } catch (e) {}
        return Clutter.EVENT_STOP;
    });

    // ── Battery (UPowerGlib) ──────────────────────────────────────────
    const battRow = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-row dynamic-bar-qs-batt-row',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const battIcon = new St.Icon({
        style_class: 'dynamic-bar-qs-icon',
        icon_name: 'battery-missing-symbolic',
        icon_size: 18,
    });
    const battLabel = new St.Label({
        style_class: 'dynamic-bar-qs-toggle-label',
        text: 'Battery',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const battPct = new St.Label({
        style_class: 'dynamic-bar-qs-pct',
        text: '—',
        y_align: Clutter.ActorAlign.CENTER,
    });
    battRow.add_child(battIcon);
    battRow.add_child(battLabel);
    battRow.add_child(battPct);
    panel.add_child(battRow);

    let upower = null;
    let displayDevice = null;
    let deviceIds = [];

    const clearDeviceSignals = () => {
        for (const { obj, id } of deviceIds) {
            try { obj.disconnect(id); } catch (e) {}
        }
        deviceIds = [];
    };

    const syncBatteryUi = () => {
        const dev = displayDevice || (upower ? upower.get_display_device() : null);
        displayDevice = dev;
        if (!dev || !dev.is_present ||
            (dev.kind !== UPowerGlib.DeviceKind.BATTERY &&
             dev.kind !== UPowerGlib.DeviceKind.UPS)) {
            battPct.text = 'AC';
            battLabel.text = 'Power';
            battIcon.icon_name = 'ac-adapter-symbolic';
            return;
        }
        const pct = Math.round(dev.percentage);
        const charging = dev.state === UPowerGlib.DeviceState.CHARGING ||
            dev.state === UPowerGlib.DeviceState.PENDING_CHARGE;
        const full = dev.state === UPowerGlib.DeviceState.FULLY_CHARGED;
        battPct.text = `${pct}%`;
        battLabel.text = charging ? 'Charging' : full ? 'Full' : 'Battery';
        const bucket = Math.max(0, Math.min(100, Math.round(pct / 10) * 10));
        if (full)
            battIcon.icon_name = 'battery-full-charged-symbolic';
        else if (charging)
            battIcon.icon_name = `battery-level-${bucket}-charging-symbolic`;
        else
            battIcon.icon_name = `battery-level-${bucket}-symbolic`;
    };

    const bindDisplayDevice = () => {
        clearDeviceSignals();
        displayDevice = upower ? upower.get_display_device() : null;
        if (displayDevice) {
            for (const prop of ['percentage', 'state', 'icon-name', 'is-present', 'kind']) {
                deviceIds.push({
                    obj: displayDevice,
                    id: displayDevice.connect(`notify::${prop}`, () => syncBatteryUi()),
                });
            }
        }
        syncBatteryUi();
    };

    try {
        upower = UPowerGlib.Client.new_full(null);
        track(upower, upower.connect('notify::display-device', () => bindDisplayDevice()));
        bindDisplayDevice();
    } catch (e) {
        upower = null;
        syncBatteryUi();
    }

    const refresh = () => {
        syncVolumeUi();
        syncWifiUi();
        syncBatteryUi();
        try {
            panel.queue_relayout?.();
        } catch (e) {}
    };

    const destroy = () => {
        clearDeviceSignals();

        if (sink && sinkVolumeId) {
            try { sink.disconnect(sinkVolumeId); } catch (e) {}
            sinkVolumeId = 0;
        }
        if (sink && sinkMutedId) {
            try { sink.disconnect(sinkMutedId); } catch (e) {}
            sinkMutedId = 0;
        }
        sink = null;

        for (const { obj, id } of signalIds) {
            try { obj.disconnect(id); } catch (e) {}
        }
        signalIds.length = 0;

        if (mixer) {
            try { mixer.close(); } catch (e) {}
            try { mixer.run_dispose?.(); } catch (e) {}
            mixer = null;
        }

        nmClient = null;
        upower = null;
        displayDevice = null;
    };

    return { actor, refresh, destroy };
}
