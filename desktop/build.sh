#!/bin/bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
app="$root/desktop/Agent Control Center.app"
mkdir -p "$app/Contents/MacOS"
swiftc -module-cache-path "$root/desktop/.module-cache" -O -framework Cocoa -framework WebKit "$root/desktop/AgentControl.swift" -o "$app/Contents/MacOS/AgentControl"
mkdir -p "$app/Contents/Resources"
APP="$app" /usr/bin/python3 - <<'PY'
import os,plistlib
with open(os.environ['APP']+'/Contents/Info.plist','wb') as f:
 plistlib.dump(dict(CFBundleExecutable='AgentControl',CFBundleIdentifier='org.agentcontrolcenter.agent-control',CFBundleName='Agent Control Center',CFBundlePackageType='APPL',CFBundleVersion='1',NSAppTransportSecurity={'NSAllowsLocalNetworking':True}),f)
PY
echo "$app"
