#!/bin/sh
# Keeps the HTTP server running in the background on macOS, starting at login.
# Usage: scripts/service.sh install | uninstall | status
set -eu

LABEL=com.youtube-mcp.server
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/youtube-mcp.log"
ROOT=$(cd "$(dirname "$0")/.." && pwd)
DOMAIN="gui/$(id -u)"

stop() {
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || return 0
  # bootout returns before the server has stopped, and starting again too early fails.
  while launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; do sleep 0.2; done
}

case "${1:-}" in
  install)
    [ -f "$ROOT/build/http.js" ] || { echo "Run npm run build first." >&2; exit 1; }
    stop
    mkdir -p "$(dirname "$PLIST")" "$(dirname "$LOG")"
    plutil -create xml1 "$PLIST"
    plutil -insert Label -string "$LABEL" "$PLIST"
    plutil -insert ProgramArguments -json '[]' "$PLIST"
    plutil -insert ProgramArguments.0 -string "$(command -v node)" "$PLIST"
    plutil -insert ProgramArguments.1 -string "$ROOT/build/http.js" "$PLIST"
    plutil -insert WorkingDirectory -string "$ROOT" "$PLIST"
    plutil -insert RunAtLoad -bool true "$PLIST"
    plutil -insert KeepAlive -bool true "$PLIST"
    plutil -insert StandardErrorPath -string "$LOG" "$PLIST"
    launchctl bootstrap "$DOMAIN" "$PLIST"
    echo "Installed. Log: $LOG"
    ;;
  uninstall)
    stop
    rm -f "$PLIST"
    echo "Removed."
    ;;
  status)
    launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -E '^	(state|pid|last exit code)' || echo "Not installed."
    ;;
  *)
    echo "Usage: $0 install | uninstall | status" >&2
    exit 2
    ;;
esac
