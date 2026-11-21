#!/bin/sh
# Assembles the Firefox add-on into ~/Maven/extension-firefox and zips it as
# ~/Maven/maven-reader.xpi (unsigned: upload it to addons.mozilla.org as
# "On your own" to get a signed copy Firefox keeps after restarts).
set -e
here="$(cd "$(dirname "$0")/.." && pwd)"
out="$HOME/Maven/extension-firefox"
mkdir -p "$out"
cp "$here/extension-firefox/manifest.json" "$here/extension-firefox/background.js" "$out/"
cp "$here/extension/content.js" "$here/extension/Readability.js" "$here/extension/icon128.png" "$out/"
rm -f "$HOME/Maven/maven-reader.xpi"
(cd "$out" && zip -qr -X "$HOME/Maven/maven-reader.xpi" manifest.json background.js content.js Readability.js icon128.png)
echo "Firefox add-on: $out"
echo "Package:        $HOME/Maven/maven-reader.xpi"
