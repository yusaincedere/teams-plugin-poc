#!/usr/bin/env bash
# Fails when the web server announces a wrong file type: browsers then download the page or refuse its scripts.
#   check-types.sh http://127.0.0.1:8090
set -euo pipefail
base=$1 failed=0
check() {
  local got
  got=$(curl -fsS -o /dev/null -w '%{content_type}' "$base$1")
  if [[ $got == $2* ]]; then echo "ok    $1  $got"; else echo "WRONG $1  '$got', expected $2"; failed=1; fi
}
page=$(curl -fsS "$base/teams/notes")
check / text/html
check /teams/notes text/html
while read -r file; do
  case $file in *.js) check "$file" application/javascript ;; *.css) check "$file" text/css ;; esac
done < <(grep -oE '/assets/[^"]+' <<<"$page")
check /notes-pcm-worklet.js application/javascript
check /ort/ort-wasm-simd-threaded.mjs text/javascript
check /ort/ort-wasm-simd-threaded.wasm application/wasm
check /vad/silero_vad_v5.onnx application/octet-stream
exit $failed
