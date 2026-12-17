#!/bin/sh
# Compiles the Swift helper into the Tauri sidecar location.
set -e
# The Swift helper is macOS only; other platforms use the in-process stand-in.
if [ "$(uname)" != "Darwin" ]; then echo "no Swift helper to build on $(uname)"; exit 0; fi
cd "$(dirname "$0")/.."
TRIPLE="$(rustc -vV | sed -n 's/^host: //p')"
mkdir -p src-tauri/binaries
# main.swift is the entry point; the other files (screen.swift: the page and
# the marks on it) are compiled in with it.
swiftc -O -target arm64-apple-macos14.0 \
  -framework AppKit -framework ApplicationServices -framework AVFoundation \
  -framework CoreMedia -framework CoreText -framework CoreVideo \
  -framework PDFKit -framework ScreenCaptureKit -framework Vision -framework Speech \
  src-tauri/helper/*.swift -o "src-tauri/binaries/maven-native-$TRIPLE"
echo "built src-tauri/binaries/maven-native-$TRIPLE"
