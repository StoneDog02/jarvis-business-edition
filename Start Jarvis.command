#!/bin/zsh
# Double-click this file to start Jarvis. Keep the window open while you use it.
cd "${0:A:h}" || exit 1

# Node.js may be installed with nvm, which a double-clicked script doesn't load by itself.
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && source "$NVM_DIR/nvm.sh" >/dev/null 2>&1
[ -x /opt/homebrew/bin/node ] && export PATH="/opt/homebrew/bin:$PATH"

if ! command -v node >/dev/null 2>&1; then
  echo "Jarvis couldn't start."
  echo "Node.js isn't installed on this Mac (Jarvis needs it to run)."
  echo ""
  echo "What to do:"
  echo "1. Ask for help installing Node.js (the free LTS version from nodejs.org)."
  echo "2. Then double-click Start Jarvis again."
  read -k 1 "?Press any key to close this window."
  exit 1
fi

# First start only: fetch Jarvis's one helper package into this folder (not system-wide).
if [ ! -d node_modules/@anthropic-ai/sdk ]; then
  echo "Getting Jarvis ready for the first time (this takes a few seconds)…"
  if ! npm install --no-audit --no-fund --silent; then
    echo ""
    echo "Jarvis couldn't start: it couldn't download what it needs."
    echo "Check the internet connection, then double-click Start Jarvis again."
    read -k 1 "?Press any key to close this window."
    exit 1
  fi
fi

node server/index.js
