# AGENTS.md

## Cursor Cloud specific instructions

### What this is
`dynamic-bar` (uuid `dynamicbar@sehajj`) is a **GNOME Shell extension** (ESM /
GNOME 45+ style) that replaces the default top bar with an expandable "notch".
It is plain JavaScript run by GNOME Shell's `gjs` engine — there is **no
`package.json`, bundler, or automated test framework**. `extension.js` is the
entry point; feature code lives in `modules/` (and `modules/qs/*` for the custom
Quick Settings). Settings schema is in `schemas/`.

### Lint / validate (no runtime needed)
- JS syntax check any file: `node --check <file.js>` (all `*.js` should pass).
- Compile/validate the GSettings schema: `glib-compile-schemas schemas/`.
  This produces `schemas/gschemas.compiled`, which is a **generated artifact**
  (git-ignored) and is required before the extension can read its settings.

### Environment (GNOME Shell 50 via Dockerfile)
The Cloud Agent environment is defined by `.cursor/environment.json` +
`.cursor/Dockerfile`, based on **Ubuntu 26.04 LTS (GNOME Shell 50)** — a
declared target of the extension (see `metadata.json` `shell-version`). Make
environment changes in `.cursor/Dockerfile`, not via snapshots. (If a previously
saved snapshot/Override environment keeps loading instead of the Dockerfile,
delete that saved environment so the committed Dockerfile is used.)

### Run the extension (headless GNOME Shell)
Use the dev harness — idempotent, and it auto-adapts to the GNOME version:
```
tools/dev-nested-shell.sh          # keeps a GNOME Shell running
```
It symlinks the repo into `~/.local/share/gnome-shell/extensions/`, compiles the
schema, presets dconf to auto-enable the extension, mocks `logind`, and starts
the shell. On **GNOME 48+** (incl. 50) it runs
`gnome-shell --headless --virtual-monitor 1920x1080 --wayland` (the `--nested`
flag was removed); on older GNOME it falls back to Xvfb + `--nested`. Logs:
`/tmp/gnome-shell.log`, `/tmp/logind-mock.log` (and `/tmp/xvfb.log` in legacy
mode).

Confirm it loaded: `gnome-extensions info dynamicbar@sehajj` should report
`State: ACTIVE`. To drive the *running* shell (enable / disable, lifecycle),
export the `DBUS_SESSION_BUS_ADDRESS` the harness prints to
`/tmp/gnome-shell.log`:
```
export DBUS_SESSION_BUS_ADDRESS=$(grep -o 'unix:path=/tmp/dbus-[^ ]*' /tmp/gnome-shell.log | tail -1)
gnome-extensions disable dynamicbar@sehajj   # runs disable()
gnome-extensions enable  dynamicbar@sehajj   # runs enable()
```

### Non-obvious caveats (important)
- **Version validation:** on the GNOME 50 base the extension loads with
  validation **ON** (no workaround). The harness only sets
  `org.gnome.shell disable-extension-version-validation true` when the running
  GNOME major is *not* listed in `metadata.json` (e.g. if run on an older GNOME
  like 46, where it also triggers `St`/`Clutter` `already disposed` teardown
  criticals — those are version-gap artifacts, not necessarily bugs on 49/50).
- **logind is mandatory:** GNOME Shell refuses to start without `logind` on the
  *system* bus. Headless there is none, so the harness mocks it with
  `python3-dbusmock`. Symptom if missing: `Failed to create socket` /
  `StartServiceByName for org.freedesktop.login1` and the shell exits. The mock
  is imperfect (expect `_loginUser is null` / a `dbus.UInt32` TypeError warning
  at startup) but the shell still comes up.
- **Headless has no framebuffer:** in `--headless` mode there is no X display,
  so `ffmpeg`/`x11grab` can't capture it and `org.gnome.Shell.Screenshot` is
  denied (no real session). Verify via `gnome-extensions info` / the
  `org.gnome.Shell.Extensions.GetExtensionInfo` D-Bus method instead of images.
- **Headless GL:** requires `XDG_RUNTIME_DIR` (`0700`) and software rendering
  (`LIBGL_ALWAYS_SOFTWARE=1`, `GALLIUM_DRIVER=llvmpipe`) — the harness sets these.
- **Safe-mode flag:** a crashed shell leaves
  `$XDG_RUNTIME_DIR/gnome-shell-disable-extensions`; while present, GNOME Shell
  silently disables *all* extensions. The harness deletes it on start.
- **Prefs UI (`prefs.js`) needs GTK/Adwaita**, not the shell; it is not
  exercised by the harness.
