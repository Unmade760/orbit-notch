#!/usr/bin/env bash
# Practical clipboard history self-test against a running headless shell.
set -euo pipefail

DEST=org.gnome.Shell.Extensions.DynamicBar.Clipboard
OBJ=/org/gnome/Shell/Extensions/DynamicBar/Clipboard

if [[ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ]]; then
  DBUS_SESSION_BUS_ADDRESS=$(grep -o 'unix:path=/tmp/dbus-[^, ]*' /tmp/gnome-shell.log | tail -1)
  export DBUS_SESSION_BUS_ADDRESS
fi
echo "DBUS=$DBUS_SESSION_BUS_ADDRESS"

dbus_call() {
  local method=$1
  shift
  gdbus call --session --dest "$DEST" --object-path "$OBJ" --method "$DEST.$method" "$@"
}

echo "=== wait for D-Bus name ==="
owned=0
for _ in $(seq 1 30); do
  if gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus \
      --method org.freedesktop.DBus.NameHasOwner "$DEST" 2>/dev/null | grep -q true; then
    owned=1
    break
  fi
  sleep 0.4
done
if [[ "$owned" != 1 ]]; then
  echo "FAIL: D-Bus name not owned"
  exit 1
fi
echo "name owned"

save_list() {
  local out=$1
  local raw
  raw=$(dbus_call ListJson)
  python3 -c '
import json, re, sys
raw = sys.argv[1].strip()
m = re.match(r"^\('\''(.*)'\''\,\)$", raw, re.S) or re.match(r"^\(\"(.*)\"\,\)$", raw, re.S)
s = m.group(1) if m else raw
try:
    arr = json.loads(s)
except Exception:
    arr = json.loads(s.encode().decode("unicode_escape"))
open(sys.argv[2], "w").write(json.dumps(arr, indent=2))
print(json.dumps(arr, indent=2))
' "$raw" "$out"
}

echo "=== Clear ==="
dbus_call Clear >/dev/null
sleep 0.2

echo "=== PushText hello-clipboard-1 ==="
dbus_call PushText "hello-clipboard-1" >/dev/null
sleep 0.6
save_list /tmp/clip-list.json
python3 -c '
import json
arr=json.load(open("/tmp/clip-list.json"))
assert any(i.get("text")=="hello-clipboard-1" for i in arr), arr
print("OK captured text1, count", len(arr))
'

echo "=== PushText hello-clipboard-2 ==="
dbus_call PushText "hello-clipboard-2" >/dev/null
sleep 0.6
save_list /tmp/clip-list.json
python3 -c '
import json
arr=json.load(open("/tmp/clip-list.json"))
assert arr[0].get("text")=="hello-clipboard-2", arr
old=next(i for i in arr if i.get("text")=="hello-clipboard-1")
open("/tmp/clip-old-id","w").write(old["id"])
print("OK captured text2; old id", old["id"])
'

echo "=== Restore older text ==="
OLD_ID=$(cat /tmp/clip-old-id)
dbus_call Restore "$OLD_ID"
sleep 0.3
GOT=$(dbus_call GetClipboardText)
echo "GetClipboardText => $GOT"
python3 -c '
import sys
got=sys.argv[1]
assert "hello-clipboard-1" in got, got
print("OK restore wrote text1 to clipboard")
' "$GOT"

echo "=== PushUris ==="
echo "sample file body" > /tmp/example-clip-file.txt
dbus_call PushUris "['file:///tmp/example-clip-file.txt']" >/dev/null
sleep 0.7
save_list /tmp/clip-list.json
python3 -c '
import json
arr=json.load(open("/tmp/clip-list.json"))
uri_items=[i for i in arr if i.get("type")=="uri"]
assert uri_items, arr
ok=any(
  "example-clip-file" in (i.get("snippet") or "") or
  any("example-clip-file" in u for u in (i.get("uris") or []))
  for i in uri_items)
assert ok, uri_items
print("OK captured uri", uri_items[0])
open("/tmp/clip-uri-id","w").write(uri_items[0]["id"])
'

echo "=== Restore URI then check mimetypes ==="
dbus_call Restore "$(cat /tmp/clip-uri-id)"
sleep 0.3
MIMES=$(dbus_call GetMimetypes)
echo "mimes: $MIMES"
echo "$MIMES" | grep -q "text/uri-list" || { echo "FAIL: uri-list not on clipboard after restore: $MIMES"; exit 1; }
echo "OK uri restore set text/uri-list"

echo "=== disk cache ==="
ls -la ~/.cache/dynamic-bar/clipboard/
echo "--- history.json ---"
cat ~/.cache/dynamic-bar/clipboard/history.json
echo
echo "=== PASS ==="
