#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
APP="$DIR/CmdVNotch.app"
BIN="$APP/Contents/MacOS/CmdVNotch"

mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>CmdVNotch</string>
  <key>CFBundleIdentifier</key>
  <string>app.cmdv.notch</string>
  <key>CFBundleName</key>
  <string>⌘V Notch</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
PLIST

echo "Compiling CmdVNotch.app with swiftc..."
swiftc -O \
  -framework AppKit \
  -framework WebKit \
  -framework Carbon \
  "$DIR/Sources/main.swift" \
  -o "$BIN"

chmod +x "$BIN"
echo "Built: $APP"
