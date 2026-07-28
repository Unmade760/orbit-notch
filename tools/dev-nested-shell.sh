#!/bin/bash
#
# dev-nested-shell.sh — Run the "dynamic-bar" GNOME Shell extension inside a
# throwaway, headless GNOME Shell so it can be loaded/tested without a physical
# GNOME session.
#
# This is a DEV/TEST harness only (not shipped with the extension). It is
# idempotent: it (re)creates the extension symlink, compiles the GSettings
# schema, presets dconf to auto-enable the extension, mocks logind on a private
# system bus, and starts GNOME Shell.
#
# It auto-adapts to the installed GNOME Shell version:
#   * GNOME <= 47  -> Xvfb + `gnome-shell --nested --wayland`
#   * GNOME >= 48  -> `gnome-shell --headless --virtual-monitor WxH --wayland`
#                     (the `--nested` flag was removed)
# and it only disables extension-version validation when the running GNOME
# Shell is NOT one of the versions declared in metadata.json. See AGENTS.md.
#
# Usage:
#   tools/dev-nested-shell.sh            # start everything and keep shell running
#
# Logs:
#   /tmp/gnome-shell.log   (shell + extension output)
#   /tmp/logind-mock.log   (mocked logind)
#   /tmp/xvfb.log          (virtual display, legacy mode only)
#
set -x

UUID="dynamicbar@sehajj"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXT_DIR="$HOME/.local/share/gnome-shell/extensions"

export XDG_RUNTIME_DIR=/tmp/xdg-runtime
mkdir -p "$XDG_RUNTIME_DIR"; chmod 700 "$XDG_RUNTIME_DIR"
# Clear any stale "safe mode" flag left by a previous crashed shell.
rm -f "$XDG_RUNTIME_DIR/gnome-shell-disable-extensions"

export LIBGL_ALWAYS_SOFTWARE=1
export GALLIUM_DRIVER=llvmpipe
export NO_AT_BRIDGE=1
# Ambient GSETTINGS_SCHEMA_DIR (e.g. pointing only at the extension schemas/)
# hides system schemas like org.gnome.shell and aborts shell startup.
unset GSETTINGS_SCHEMA_DIR

# --- 0. Pick shell mode based on GNOME version ---
SHELL_MAJOR="$(gnome-shell --version 2>/dev/null | grep -oE '[0-9]+' | head -1)"
if gnome-shell --help-all 2>&1 | grep -qE '(^|[[:space:]])--nested\b'; then
    SHELL_MODE="nested"   # GNOME <= 47
    export DISPLAY=:99
else
    SHELL_MODE="headless" # GNOME >= 48 (no --nested)
fi
echo "Detected GNOME Shell $SHELL_MAJOR -> mode: $SHELL_MODE"

# --- 1. Install the extension (symlink) + compile its schema ---
mkdir -p "$EXT_DIR"
ln -sfn "$REPO_DIR" "$EXT_DIR/$UUID"
glib-compile-schemas "$REPO_DIR/schemas/"

# --- 2. Preset dconf: auto-enable extension + version validation as needed ---
# On a base that ships a declared-target version (e.g. Ubuntu 26.04 -> GNOME 50)
# the extension loads without disabling validation.
if grep -qE "\"${SHELL_MAJOR}\"" "$REPO_DIR/metadata.json"; then
    VALIDATION_DISABLED=false
    echo "GNOME Shell $SHELL_MAJOR is a declared target -> keeping version validation ON"
else
    VALIDATION_DISABLED=true
    echo "GNOME Shell $SHELL_MAJOR is NOT in metadata.json shell-version -> disabling version validation"
fi
dbus-run-session -- bash -c "
  gsettings set org.gnome.shell disable-extension-version-validation $VALIDATION_DISABLED
  gsettings set org.gnome.shell enabled-extensions \"['$UUID']\"
"

# --- 3. Virtual X display (legacy nested mode only) ---
if [ "$SHELL_MODE" = "nested" ]; then
  if ! DISPLAY=:99 xdpyinfo >/dev/null 2>&1; then
    Xvfb :99 -screen 0 1920x1080x24 -ac +extension GLX +render -noreset > /tmp/xvfb.log 2>&1 &
    sleep 3
  fi
fi

# --- 4. Mocked system bus with logind (GNOME Shell refuses to start without it) ---
SYS_SOCK=/tmp/sysbus/system_bus_socket
mkdir -p /tmp/sysbus
cat > /tmp/sysbus.conf <<EOF
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-BUS Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>system</type>
  <listen>unix:path=${SYS_SOCK}</listen>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
    <allow user="*"/>
  </policy>
</busconfig>
EOF
rm -f "$SYS_SOCK"
dbus-daemon --config-file=/tmp/sysbus.conf --fork
export DBUS_SYSTEM_BUS_ADDRESS="unix:path=${SYS_SOCK}"
sleep 1
python3 -m dbusmock --system -t logind > /tmp/logind-mock.log 2>&1 &
sleep 2

# --- 5. GNOME Shell (own session bus) + status readout ---
if [ "$SHELL_MODE" = "nested" ]; then
  GS_CMD="gnome-shell --nested --wayland"
else
  GS_CMD="gnome-shell --headless --virtual-monitor 1920x1080 --wayland"
fi

dbus-run-session -- bash -c '
  '"$GS_CMD"' &
  SHELL_PID=$!
  for i in $(seq 1 30); do
    if gdbus introspect --session --dest org.gnome.Shell --object-path /org/gnome/Shell >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  sleep 3
  echo "=== enabled extensions ==="
  gnome-extensions list --enabled
  echo "=== extension info ==="
  gnome-extensions info '"$UUID"'
  echo "DBUS_SESSION_BUS_ADDRESS=$DBUS_SESSION_BUS_ADDRESS"
  # Phase 1 floating geometry: confirm schema keys exist and extension stayed ACTIVE
  echo "=== phase1 geometry schema ==="
  export GSETTINGS_SCHEMA_DIR="'"$REPO_DIR"'/schemas"
  gsettings get org.gnome.shell.extensions.dynamic-bar snap-edge || true
  gsettings get org.gnome.shell.extensions.dynamic-bar pill-x || true
  gsettings get org.gnome.shell.extensions.dynamic-bar pill-y || true
  gsettings get org.gnome.shell.extensions.dynamic-bar snap-to-edges || true
  gsettings get org.gnome.shell.extensions.dynamic-bar side-edge-orientation || true
  gsettings get org.gnome.shell.extensions.dynamic-bar snap-radius || true
  gsettings get org.gnome.shell.extensions.dynamic-bar edge-corner-style || true
  wait $SHELL_PID
'
