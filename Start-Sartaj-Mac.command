#!/bin/bash
cd "$(dirname "$0")" || exit 1

pause() {
  echo
  read -r -p "Press Return to close this window. "
}

if ! command -v node >/dev/null 2>&1; then
  echo "Sartaj needs Node.js, and it is not installed on this Mac yet."
  echo
  echo "Please install the LTS version from https://nodejs.org"
  echo "Then double-click Start-Sartaj-Mac.command again."
  pause
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "Installing Sartaj. This can take a minute the first time."
  if ! npm install; then
    echo
    echo "The install did not finish. Check your internet connection and try again."
    pause
    exit 1
  fi
fi

echo "Starting Sartaj..."
echo "Keep this window open while you practice."
echo "If the browser does not open, go to http://localhost:3000"
echo

(sleep 2 && open "http://localhost:3000") &
node server.js
status=$?

echo
echo "Sartaj stopped."
pause
exit "$status"
