#!/usr/bin/env bash
# iOS walkthrough on the iPhone simulator, made from smoke.sh (Smoke test on an emulator: camera, GPS fix, one stamped photo saved to the gallery.)
# Run by .github/workflows/ios-sim.yml: SMOKE_HEAD=ios-head.sh scripts/smoke/ios-smoke.sh <App.app> <out>
PKG=com.anuragstpl.fieldstamp
source "$(dirname "$0")/ios-head.sh"
HERE="$(cd "$(dirname "$0")" && pwd)"
shot 01-camera
connect
js "JSON.stringify({banner: getComputedStyle(document.documentElement).getPropertyValue('--banner'), top: getComputedStyle(document.documentElement).getPropertyValue('--top'), gps: document.getElementById('gps-text').innerText, chip: document.getElementById('project-chip-name').innerText, video: [document.getElementById('video').videoWidth, document.getElementById('video').videoHeight], camMsg: document.getElementById('cam-message').hidden ? '' : document.getElementById('cam-message-text').innerText})"
for i in $(seq 1 5); do adb emu geo fix 77.3653 28.6271 201 >/dev/null 2>&1; sleep 2; done
js "JSON.stringify({gps: document.getElementById('gps-text').innerText})"
shot 02-before-shot
js "document.getElementById('shutter').click(), 'clicked'"
sleep 10
js "JSON.stringify({toast: document.getElementById('toast').innerText, thumb: document.getElementById('last-thumb-img').hidden ? 'none' : 'shown'})"
shot 03-after-shot
adb shell content query --uri content://media/external/images/media --projection _display_name:relative_path:_size:width:height > "$OUT/media.txt" 2>&1 || true
cat "$OUT/media.txt"
F=$(adb shell ls /sdcard/DCIM/FieldStamp/*/ 2>/dev/null | head -5 | tr -d '\r'); echo "files: $F"
adb shell 'for f in /sdcard/DCIM/FieldStamp/*/*.jpg; do echo $f; done' | tr -d '\r' | head -1 > "$OUT/first.txt"
P=$(cat "$OUT/first.txt"); [ -n "$P" ] && adb pull "$P" "$OUT/saved-photo.jpg"
js "document.querySelector('[data-tab=projects]').click(), 'projects'"; sleep 3; shot 04-projects
js "document.querySelector('[data-tab=map]').click(), 'map'"; sleep 3; shot 05-map
js "document.querySelector('[data-tab=camera]').click(), document.getElementById('btn-layout').click(), 'layout'"; sleep 3; shot 06-layout
finish
