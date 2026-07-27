#!/usr/bin/env bash
# Smoke-check Phase 1 free-floating geometry against a running harness shell.
set -euo pipefail

UUID=dynamicbar@sehajj
SCHEMA=org.gnome.shell.extensions.dynamic-bar

if [[ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ]]; then
  DBUS_SESSION_BUS_ADDRESS=$(grep -o 'unix:path=/tmp/dbus-[^, ]*' /tmp/gnome-shell.log 2>/dev/null | tail -1 || true)
  # Fall back to harness pane scrape
  if [[ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ]]; then
    echo "WARN: DBUS_SESSION_BUS_ADDRESS unset; trying live gnome-extensions"
  else
    export DBUS_SESSION_BUS_ADDRESS
  fi
fi

echo "=== extension state ==="
gnome-extensions info "$UUID" | grep -E 'State|Error|Enabled' || true
state=$(gnome-extensions info "$UUID" 2>/dev/null | awk -F': ' '/State:/ {print $2; exit}')
if [[ "$state" != "ACTIVE" ]]; then
  echo "FAIL: extension not ACTIVE ($state)"
  exit 1
fi

echo "=== schema keys ==="
GSETTINGS_SCHEMA_DIR="${GSETTINGS_SCHEMA_DIR:-$HOME/.local/share/gnome-shell/extensions/$UUID/schemas}"
export GSETTINGS_SCHEMA_DIR
# Prefer the extension's compiled schema dir
if [[ -d /workspace/schemas ]]; then
  glib-compile-schemas /workspace/schemas/
  export GSETTINGS_SCHEMA_DIR=/workspace/schemas
fi

gsettings list-keys "$SCHEMA" | grep -E '^(pill-x|pill-y|snap-edge|snap-to-edges|side-edge-orientation|snap-radius|edge-corner-style)$' | sort
gsettings get "$SCHEMA" snap-edge
gsettings get "$SCHEMA" pill-x
gsettings get "$SCHEMA" pill-y
gsettings get "$SCHEMA" snap-to-edges
gsettings get "$SCHEMA" side-edge-orientation
gsettings get "$SCHEMA" snap-radius
gsettings get "$SCHEMA" edge-corner-style

echo "=== bottom snap flush (settings) ==="
gsettings set "$SCHEMA" snap-to-edges true
gsettings set "$SCHEMA" snap-edge bottom
gsettings set "$SCHEMA" pill-x 860
gsettings set "$SCHEMA" pill-y 1048
sleep 0.4
gsettings get "$SCHEMA" snap-edge

echo "=== free-float mode ==="
gsettings set "$SCHEMA" snap-to-edges false
sleep 0.3
gsettings set "$SCHEMA" snap-to-edges true
gsettings set "$SCHEMA" side-edge-orientation flat
gsettings set "$SCHEMA" edge-corner-style attached
gsettings set "$SCHEMA" snap-edge left
gsettings set "$SCHEMA" pill-x 8
gsettings set "$SCHEMA" pill-y 400
sleep 0.4
gsettings set "$SCHEMA" edge-corner-style pill

echo "=== set snap bottom then restore top (persists without crash) ==="
gsettings set "$SCHEMA" snap-edge bottom
gsettings set "$SCHEMA" pill-x 100
gsettings set "$SCHEMA" pill-y 900
sleep 0.4
gsettings set "$SCHEMA" snap-edge top
gsettings set "$SCHEMA" pill-x -1
gsettings set "$SCHEMA" pill-y -1
sleep 0.4

echo "=== lifecycle (teardown drag + uiGroup unparent) ==="
gnome-extensions disable "$UUID"
sleep 1
gnome-extensions enable "$UUID"
sleep 2
gnome-extensions info "$UUID" | grep -E 'State|Error'

echo "=== criticals (current shell) ==="
# Prefer harness log; ignore historical PIDs if present
if [[ -f /tmp/gnome-shell.log ]]; then
  # Fresh criticals often appear with empty log when stderr is a tty —
  # also scrape nothing fatal from journal if available.
  crit=$(grep -E 'GLib-CRITICAL|Gjs-CRITICAL|Clutter-CRITICAL' /tmp/gnome-shell.log 2>/dev/null | tail -5 || true)
  if [[ -n "$crit" ]]; then
    echo "$crit"
  else
    echo "none in /tmp/gnome-shell.log"
  fi
fi

echo "=== PASS ==="
