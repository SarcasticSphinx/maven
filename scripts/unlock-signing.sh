#!/bin/sh
# Unlocks the local "Maven Local Signing" keychain so builds keep one stable
# signature (macOS ties Screen Recording, Accessibility and Microphone grants to it).
KC="$HOME/Library/Keychains/maven-signing.keychain-db"
PW_FILE="$HOME/Maven/signing/keychain-password"
if [ -f "$KC" ] && [ -f "$PW_FILE" ]; then
  security unlock-keychain -p "$(cat "$PW_FILE")" "$KC"
else
  echo "Maven signing keychain missing: builds will fail to sign." >&2
  exit 1
fi
