import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gvc from 'gi://Gvc';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {setVisible} from './widgets.js';

const LOCATION_SCHEMA = 'org.gnome.system.location';
const LOCATION_ENABLED = 'enabled';

const GEOCLUE_MANAGER_IFACE = `
<node>
  <interface name="org.freedesktop.GeoClue2.Manager">
    <property name="InUse" type="b" access="read"/>
  </interface>
</node>`;

const GeoclueManagerProxy = Gio.DBusProxy.makeProxyWrapper(GEOCLUE_MANAGER_IFACE);

/**
 * @param {{
 *   title: string,
 *   iconName: string,
 *   subtitle?: string,
 *   showStop?: boolean,
 *   onStop?: Function,
 * }} opts
 */
function createPrivacyRow(opts) {
    const {
        title,
        iconName,
        subtitle = 'In use',
        showStop = false,
        onStop = null,
    } = opts;

    const actor = new St.BoxLayout({
        style_class: 'dynamic-bar-qs-privacy-row',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
        visible: false,
    });

    actor.add_child(new St.Icon({
        style_class: 'dynamic-bar-qs-icon dynamic-bar-qs-privacy-icon',
        icon_name: iconName,
        icon_size: 16,
    }));

    const textCol = new St.BoxLayout({
        vertical: true,
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    textCol.add_child(new St.Label({
        style_class: 'dynamic-bar-qs-privacy-title',
        text: title,
        x_expand: true,
    }));
    const stateLabel = new St.Label({
        style_class: 'dynamic-bar-qs-privacy-state',
        text: subtitle,
        x_expand: true,
    });
    textCol.add_child(stateLabel);
    actor.add_child(textCol);

    let stopBtn = null;
    if (showStop) {
        stopBtn = new St.Button({
            style_class: 'dynamic-bar-qs-privacy-stop',
            label: 'Stop',
            reactive: true,
            can_focus: true,
            track_hover: true,
            button_mask: St.ButtonMask.ONE,
            visible: false,
        });
        stopBtn.connect('clicked', () => {
            try {
                onStop?.();
            } catch (e) {}
            return Clutter.EVENT_STOP;
        });
        actor.add_child(stopBtn);
    }

    return {
        actor,
        setVisible: (v) => setVisible(actor, v),
        setSubtitle: (text) => {
            stateLabel.text = text || '';
        },
        setStopVisible: (v) => {
            if (stopBtn)
                stopBtn.visible = !!v;
        },
    };
}

/**
 * Phase 8 — privacy indicators (camera / mic / screen share / location).
 * Entire section hidden when all services are idle.
 *
 * @param {St.BoxLayout} parent section body
 * @returns {{ refresh: Function, destroy: Function, setSectionVisible: Function }}
 */
export function buildPrivacySection(parent) {
    const signals = [];
    const track = (obj, id) => {
        if (obj && id)
            signals.push({obj, id});
        return id;
    };
    const disconnectAll = () => {
        for (const {obj, id} of signals) {
            try {
                obj.disconnect(id);
            } catch (e) {}
        }
        signals.length = 0;
    };

    const cleanups = [];
    let sectionVisibleCb = null;
    let cameraMonitor = null;
    let mixer = null;
    let remoteController = null;
    let locationSettings = null;
    let geoclueProxy = null;
    /** @type {Set<object>} */
    const shareHandles = new Set();

    const stopScreenShare = () => {
        for (const handle of [...shareHandles]) {
            try {
                handle.stop?.();
            } catch (e) {}
        }
    };

    const camera = createPrivacyRow({
        title: 'Camera',
        iconName: 'camera-web-symbolic',
        subtitle: 'In use',
    });
    const mic = createPrivacyRow({
        title: 'Microphone',
        iconName: 'audio-input-microphone-symbolic',
        subtitle: 'In use',
    });
    const share = createPrivacyRow({
        title: 'Screen Share',
        iconName: 'screen-shared-symbolic',
        subtitle: 'Sharing',
        showStop: true,
        onStop: () => stopScreenShare(),
    });
    const location = createPrivacyRow({
        title: 'Location',
        iconName: 'find-location-symbolic',
        subtitle: 'In use',
    });

    for (const row of [camera, mic, share, location])
        parent.add_child(row.actor);

    const micInUse = () => {
        if (!mixer)
            return false;
        try {
            if (mixer.get_state() !== Gvc.MixerControlState.READY)
                return false;
            const source = mixer.get_default_source();
            if (!source || source.is_muted)
                return false;
            const outputs = mixer.get_source_outputs?.() ?? [];
            return outputs.length > 0;
        } catch (e) {
            return false;
        }
    };

    const locationInUse = () => {
        try {
            if (locationSettings && !locationSettings.get_boolean(LOCATION_ENABLED))
                return false;
        } catch (e) {}
        try {
            return !!geoclueProxy?.InUse;
        } catch (e) {
            return false;
        }
    };

    const syncAll = () => {
        let cameraOn = false;
        try {
            cameraOn = !!cameraMonitor?.cameras_in_use;
        } catch (e) {}
        camera.setVisible(cameraOn);

        const micOn = micInUse();
        mic.setVisible(micOn);

        const sharing = shareHandles.size > 0;
        share.setVisible(sharing);
        share.setStopVisible(sharing);
        share.setSubtitle(sharing
            ? `${shareHandles.size} session${shareHandles.size === 1 ? '' : 's'}`
            : 'Sharing');

        const locOn = locationInUse();
        location.setVisible(locOn);

        const any = cameraOn || micOn || sharing || locOn;
        try {
            sectionVisibleCb?.(any);
        } catch (e) {}
    };

    // Camera
    try {
        cameraMonitor = new Shell.CameraMonitor();
        track(cameraMonitor, cameraMonitor.connect('notify::cameras-in-use', () => syncAll()));
    } catch (e) {
        cameraMonitor = null;
    }
    cleanups.push(() => {
        cameraMonitor = null;
    });

    // Microphone
    try {
        mixer = new Gvc.MixerControl({name: 'dynamic-bar-privacy'});
        track(mixer, mixer.connect('state-changed', () => syncAll()));
        track(mixer, mixer.connect('default-source-changed', () => syncAll()));
        track(mixer, mixer.connect('stream-added', () => syncAll()));
        track(mixer, mixer.connect('stream-removed', () => syncAll()));
        mixer.open();
    } catch (e) {
        mixer = null;
    }
    cleanups.push(() => {
        try {
            mixer?.close?.();
        } catch (e) {}
        mixer = null;
    });

    // Screen share (remote access; not local screencast recording)
    try {
        remoteController = global.backend?.get_remote_access_controller?.() ?? null;
        if (remoteController) {
            track(remoteController, remoteController.connect('new-handle', (_o, handle) => {
                const recording = !!(handle.is_recording ?? handle.isRecording);
                if (recording)
                    return;
                shareHandles.add(handle);
                try {
                    track(handle, handle.connect('stopped', () => {
                        shareHandles.delete(handle);
                        syncAll();
                    }));
                } catch (e) {}
                syncAll();
            }));
        }
    } catch (e) {
        remoteController = null;
    }
    cleanups.push(() => {
        shareHandles.clear();
        remoteController = null;
    });

    // Location
    try {
        locationSettings = new Gio.Settings({schema_id: LOCATION_SCHEMA});
        track(locationSettings, locationSettings.connect(
            `changed::${LOCATION_ENABLED}`, () => syncAll()));
    } catch (e) {
        locationSettings = null;
    }
    try {
        geoclueProxy = new GeoclueManagerProxy(
            Gio.DBus.system,
            'org.freedesktop.GeoClue2',
            '/org/freedesktop/GeoClue2/Manager',
            (proxy, error) => {
                if (error) {
                    geoclueProxy = null;
                    syncAll();
                    return;
                }
                track(proxy, proxy.connect('g-properties-changed', () => syncAll()));
                syncAll();
            });
    } catch (e) {
        geoclueProxy = null;
    }
    cleanups.push(() => {
        try {
            locationSettings?.run_dispose?.();
        } catch (e) {}
        locationSettings = null;
        geoclueProxy = null;
    });

    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        syncAll();
        return GLib.SOURCE_REMOVE;
    });
    syncAll();

    return {
        refresh: syncAll,
        setSectionVisible: (cb) => {
            sectionVisibleCb = cb;
            syncAll();
        },
        destroy: () => {
            disconnectAll();
            for (const fn of cleanups) {
                try {
                    fn();
                } catch (e) {}
            }
            cleanups.length = 0;
        },
    };
}
