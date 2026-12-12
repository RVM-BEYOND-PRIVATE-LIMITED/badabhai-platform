#!/usr/bin/env bash
# Build obfuscated Android release bundles for the BadaBhai Flutter apps.
#
# BBF-SEC-007 / W-03: the release must be pointed at the production API and must
# not enable mocks. Both apps fail closed at startup if either is wrong; the
# checks here fail before spending a long build.
set -euo pipefail

: "${API_BASE_URL:?Set API_BASE_URL to the production API origin (https://...)}"
case "$API_BASE_URL" in
  https://*) ;;
  *) echo "API_BASE_URL must be an https origin" >&2; exit 1 ;;
esac

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

build() {
  local app="$1"
  echo "==> Building $app (obfuscated release)"
  (
    cd "$root/apps/$app"
    flutter build appbundle --release \
      --obfuscate --split-debug-info="build/symbols" \
      --dart-define=API_BASE_URL="$API_BASE_URL"
  )
}

build worker-app
build payer-app
