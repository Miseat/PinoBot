#!/usr/bin/env bash
# PinoBot one-line installer for Linux / macOS
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/Miseat/PinoBot/main/install.sh | bash
# Optional env vars:
#   PINOBOT_VERSION (e.g. v0.1.0; defaults to latest release including pre-release)
#   PINOBOT_HOME    (defaults to $HOME/.pinobot)
#   PINOBOT_BIN_DIR (defaults to $HOME/.local/bin)

set -euo pipefail

REPO="Miseat/PinoBot"
DEFAULT_VERSION="v0.1.0"
INSTALL_HOME="${PINOBOT_HOME:-$HOME/.pinobot}"
BIN_DIR="${PINOBOT_BIN_DIR:-$HOME/.local/bin}"
APP_DIR="$INSTALL_HOME/app"
TMP_DIR="$(mktemp -d)"

cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo "==> PinoBot installer (Linux/macOS)"

# 1. Verify Node.js >= 22.5.0
if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js is required (>= 22.5.0). Install it from https://nodejs.org/ and re-run." >&2
  exit 1
fi
NODE_VER_RAW="$(node -v)"
NODE_CLEAN="${NODE_VER_RAW#v}"
NODE_MAJOR="${NODE_CLEAN%%.*}"
NODE_REST="${NODE_CLEAN#*.}"
NODE_MINOR="${NODE_REST%%.*}"
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 5 ]; }; then
  echo "Error: Node.js $NODE_VER_RAW is too old. PinoBot requires Node.js >= 22.5.0." >&2
  exit 1
fi
echo "    Node.js $NODE_VER_RAW OK"

# 2. Check downloader
if ! command -v curl >/dev/null 2>&1; then
  echo "Error: curl is required." >&2
  exit 1
fi

# 3. Resolve target version (supports pre-releases via /releases?per_page=1)
VERSION="${PINOBOT_VERSION:-}"
if [ -z "$VERSION" ]; then
  API_JSON="$(curl -fsSL -H "User-Agent: PinoBot-Installer" "https://api.github.com/repos/$REPO/releases?per_page=1" 2>/dev/null || true)"
  VERSION="$(node -e "try{const d=JSON.parse(process.argv[1]);console.log((d&&d[0]&&d[0].tag_name)||'')}catch{}" "$API_JSON" || true)"
fi
if [ -z "$VERSION" ]; then
  echo "    Could not query latest release API, falling back to $DEFAULT_VERSION"
  VERSION="$DEFAULT_VERSION"
fi
case "$VERSION" in
  v*) ;;
  *) VERSION="v$VERSION" ;;
esac

ARCHIVE_NAME="pinobot-${VERSION}-runtime.tar.gz"
BASE_URL="https://github.com/$REPO/releases/download/$VERSION"
ARCHIVE_PATH="$TMP_DIR/$ARCHIVE_NAME"
SUMS_PATH="$TMP_DIR/SHA256SUMS.txt"

echo "    Target version: $VERSION"
echo "    Install home  : $INSTALL_HOME"
echo "    Binary dir    : $BIN_DIR"

echo "==> Downloading $ARCHIVE_NAME ..."
curl -fL --progress-bar "$BASE_URL/$ARCHIVE_NAME" -o "$ARCHIVE_PATH"
curl -fsSL "$BASE_URL/SHA256SUMS.txt" -o "$SUMS_PATH"

# 4. Verify SHA-256
EXPECTED_HASH="$(grep -E "[[:space:]]\*?${ARCHIVE_NAME}$" "$SUMS_PATH" | awk '{print $1}' | head -n 1 | tr '[:upper:]' '[:lower:]')"
if [ -z "$EXPECTED_HASH" ]; then
  echo "Error: SHA256 entry for $ARCHIVE_NAME not found in SHA256SUMS.txt" >&2
  exit 1
fi
if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL_HASH="$(sha256sum "$ARCHIVE_PATH" | awk '{print $1}' | tr '[:upper:]' '[:lower:]')"
elif command -v shasum >/dev/null 2>&1; then
  ACTUAL_HASH="$(shasum -a 256 "$ARCHIVE_PATH" | awk '{print $1}' | tr '[:upper:]' '[:lower:]')"
else
  echo "Error: sha256sum or shasum is required to verify download integrity." >&2
  exit 1
fi
if [ "$ACTUAL_HASH" != "$EXPECTED_HASH" ]; then
  echo "Error: SHA256 mismatch! Expected $EXPECTED_HASH, got $ACTUAL_HASH" >&2
  exit 1
fi
echo "    SHA256 verified OK"

# 5. Extract and replace ONLY app dir (preserve data/secrets/user-plugins)
mkdir -p "$TMP_DIR/extract" "$INSTALL_HOME" "$BIN_DIR"
tar -xzf "$ARCHIVE_PATH" -C "$TMP_DIR/extract"
if [ ! -f "$TMP_DIR/extract/pinobot-runtime/bin/pinobot.js" ]; then
  echo "Error: Invalid runtime archive layout: missing pinobot-runtime/bin/pinobot.js" >&2
  exit 1
fi
rm -rf "$APP_DIR"
mv "$TMP_DIR/extract/pinobot-runtime" "$APP_DIR"

# 6. Install wrapper binary
cat > "$BIN_DIR/pinobot" <<EOF
#!/usr/bin/env bash
exec node --no-warnings "$APP_DIR/bin/pinobot.js" "\$@"
EOF
chmod +x "$BIN_DIR/pinobot"

echo ""
echo "PinoBot $VERSION installed successfully!"
echo "Run these commands to get started:"
echo "  pinobot                 # Start console at http://127.0.0.1:3210"
echo "  pinobot --port 5140     # Start on custom port"
echo "  pinobot doctor          # Check environment"
echo "  pinobot --version       # Print version"

case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *)
    echo ""
    echo "Note: $BIN_DIR is not in your PATH. Add this line to your ~/.bashrc or ~/.zshrc:"
    echo "  export PATH=\"$BIN_DIR:\$PATH\""
    ;;
esac
