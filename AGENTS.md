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

### Run the extension (headless nested GNOME Shell)
Use the dev harness — it is idempotent and sets everything up:
```
tools/dev-nested-shell.sh          # keeps a nested GNOME Shell running
```
It symlinks the repo into `~/.local/share/gnome-shell/extensions/`, presets
dconf to auto-enable the extension, starts Xvfb + a mocked system bus, and
launches `gnome-shell --nested --wayland`. Logs: `/tmp/gnome-shell.log`
(shell + extension), `/tmp/logind-mock.log`, `/tmp/xvfb.log`.

Confirm it loaded: `gnome-extensions info dynamicbar@sehajj` should report
`State: ACTIVE`. To drive the *running* shell from another terminal (enable /
disable, screenshots), export the `DBUS_SESSION_BUS_ADDRESS` that the harness
prints to `/tmp/gnome-shell.log`, e.g.:
```
export DISPLAY=:99
export DBUS_SESSION_BUS_ADDRESS=$(grep -o 'unix:path=/tmp/dbus-[^ ]*' /tmp/gnome-shell.log | tail -1)
gnome-extensions disable dynamicbar@sehajj   # runs disable()
gnome-extensions enable  dynamicbar@sehajj   # runs enable()
ffmpeg -y -f x11grab -video_size 1920x1080 -i :99 -frames:v 1 -vf 'crop=800:640:0:0' shot.png
```

### Non-obvious caveats (important)
- **Version mismatch:** the extension targets GNOME Shell **49/50**, but the
  cloud VM ships GNOME Shell **46**. The harness disables
  `org.gnome.shell disable-extension-version-validation` so it will load. Because
  of the version gap, GNOME-46 `St`/`Clutter` may log `already disposed` /
  "callback during GC" **criticals during `disable()` and Overview teardown**.
  These are 46-vs-target artifacts, not necessarily bugs on 49/50 — do not
  "fix" them without confirming on real 49/50.
- **logind is mandatory:** GNOME Shell refuses to start without `logind` on the
  *system* bus. Headless, there is none, so the harness mocks it with
  `python3-dbusmock`. Symptom if missing: `Failed to create socket` /
  `StartServiceByName for org.freedesktop.login1` and the shell exits.
- **Headless GL / display:** requires `XDG_RUNTIME_DIR` set to a `0700` dir and
  software rendering (`LIBGL_ALWAYS_SOFTWARE=1`, `GALLIUM_DRIVER=llvmpipe`).
- **Safe-mode flag:** a crashed shell leaves
  `$XDG_RUNTIME_DIR/gnome-shell-disable-extensions`; while present, GNOME Shell
  silently disables *all* extensions. The harness deletes it on start.
- **Prefs UI (`prefs.js`) needs GTK/Adwaita**, not the shell; it is not
  exercised by the nested-shell harness.
