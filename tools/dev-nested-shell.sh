#!/bin/bash
#
# dev-nested-shell.sh — Run the "dynamic-bar" GNOME Shell extension inside a
# headless, nested GNOME Shell so it can be loaded/tested without a physical
# GNOME session.
#
# This is a DEV/TEST harness only (not shipped with the extension). It is
# idempotent: it (re)creates the extension symlink, presets dconf to auto-enable
# the extension, compiles the GSettings schema, starts a virtual X display, a
# mocked system bus with logind, and finally a nested GNOME Shell.
#
# The extension targets GNOME Shell 49/50; the cloud VM ships GNOME Shell 46, so
# extension-version validation is disabled. See AGENTS.md for caveats.
#
# Usage:
#   tools/dev-nested-shell.sh            # start everything and keep shell running
#
# Logs:
#   /tmp/gnome-shell.log   (shell + extension output)
#   /tmp/logind-mock.log   (mocked logind)
#   /tmp/xvfb.log          (virtual display)
#
set -x

UUID="dynamicbar@sehajj"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXT_DIR="$HOME/.local/share/gnome-shell/extensions"

export XDG_RUNTIME_DIR=/tmp/xdg-runtime
mkdir -p "$XDG_RUNTIME_DIR"; chmod 700 "$XDG_RUNTIME_DIR"
# Clear any stale "safe mode" flag left by a previous crashed shell.
rm -f "$XDG_RUNTIME_DIR/gnome-shell-disable-extensions"

export DISPLAY=:99
export LIBGL_ALWAYS_SOFTWARE=1
export GALLIUM_DRIVER=llvmpipe
export NO_AT_BRIDGE=1

# --- 1. Install the extension (symlink) + compile its schema ---
mkdir -p "$EXT_DIR"
ln -sfn "$REPO_DIR" "$EXT_DIR/$UUID"
glib-compile-schemas "$REPO_DIR/schemas/"

# --- 2. Preset dconf: disable version validation + auto-enable extension ---
dbus-run-session -- bash -c "
  gsettings set org.gnome.shell disable-extension-version-validation true
  gsettings set org.gnome.shell enabled-extensions \"['$UUID']\"
"

# --- 3. Virtual X display ---
if ! DISPLAY=:99 xdpyinfo >/dev/null 2>&1; then
  Xvfb :99 -screen 0 1920x1080x24 -ac +extension GLX +render -noreset > /tmp/xvfb.log 2>&1 &
  sleep 3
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

# --- 5. Nested GNOME Shell (own session bus) + status readout ---
dbus-run-session -- bash -c '
  gnome-shell --nested --wayland &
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
  wait $SHELL_PID
'
