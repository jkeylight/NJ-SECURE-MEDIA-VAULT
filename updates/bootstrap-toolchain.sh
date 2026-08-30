#!/usr/bin/env bash
#
# AETHER-STREAM - Full Toolchain Bootstrap (Git Bash / Unix shell)
# ------------------------------------------------------------------------------
# Purpose:
#   Downloads and installs EVERY tool this sandbox blocks, so you can build
#   AETHER-STREAM completely on your own machine:
#       cargo / rustc / rustup        (Rust toolchain, MSVC target on Windows)
#       node / npm                    (Node.js LTS)
#       corepack -> pnpm              (workspace package manager pinned in package.json)
#       Visual Studio C++ Build Tools (REQUIRED by Tauri on Windows)
#       Microsoft Edge WebView2       (required runtime on Windows; often preinstalled)
#
# How to run (from a Git Bash window, Administrator where elevation is requested):
#   curl -fsSL https://raw.githubusercontent.com/jkeylight/nj-AETHER-STREAM/main/scripts/bootstrap-toolchain.sh -o bootstrap-toolchain.sh
#   bash ./bootstrap-toolchain.sh
#
# After it finishes: CLOSE every terminal window and open a FRESH one so PATH
# changes take effect, then run the verification block at the bottom of this file.
#
# Forensic record: this script exists because the review sandbox denies invocation
# of node/pnpm/cargo/rustc/vite/svelte-check/tauri (see docs/ERROR_LOG.md ERR-008).
# All installations happen LOCALLY on your machine; nothing here runs in the sandbox.
#
set -euo pipefail

# ---------- coloured logging --------------------------------------------------
log()  { printf '\033[1;34m[AETHER] %s\033[0m\n' "$*"; }
ok()   { printf '\033[1;32m[AETHER] OK   %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m[AETHER] WARN %s\033[0m\n' "$*" >&2; }
fail() { printf '\033[1;31m[AETHER] FAIL %s\033[0m\n' "$*" >&2; exit 1; }

is_admin() {
  # Best-effort admin detection (Windows: net session; Unix: id -u)
  if command -v net >/dev/null 2>&1; then
    net session >/dev/null 2>&1
  else
    [ "$(id -u)" = "0" ]
  fi
}

require_winget() {
  if command -v winget >/dev/null 2>&1; then
    ok "winget found: $(winget --version 2>/dev/null || echo unknown)"
    return 0
  fi
  warn "winget NOT found. Automated Windows package installs will be skipped."
  warn "Install App Installer from the Microsoft Store to enable winget, or run"
  warn "the manual commands printed below."
  return 1
}

# =========================== 1. RUST (rustup) ================================
install_rust() {
  log "=== Step 1/5: Installing Rust via rustup ==="

  if command -v cargo >/dev/null 2>&1; then
    local ver; ver=$(cargo --version)
    ok "Rust already present: $ver  (skipping install)"
    return 0
  fi

  if [ "$(uname -s)" = "Darwin" ] || [ "$(uname -s)" = "Linux" ]; then
    # macOS / Linux: official curl-to-sh installer
    log "Downloading rustup (Unix)..."
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain stable
    [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
    ok "Rust installed (Unix path)."
    return 0
  fi

  # Windows (Git Bash): try rustup-init.exe so we keep control of the profile flow
  local tmp="/tmp/aether-rustup-init.exe"
  rm -f "$tmp"
  log "Downloading rustup-init.exe for Windows..."
  if ! curl --proto '=https' --tlsv1.2 -sSfL -o "$tmp" https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe; then
    warn "Direct rustup-init.exe download failed; falling back to curl-to-sh..."
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain stable --default-host x86_64-pc-windows-msvc
    . "$HOME/.cargo/env" 2>/dev/null || true
    ok "Rust installed (fallback curl-to-sh path)."
    return 0
  fi

  log "Running rustup-init in non-interactive mode (-y, default profile)..."
  "$tmp" -y --no-modify-path --default-toolchain stable --default-host x86_64-pc-windows-msvc --profile default
  rm -f "$tmp"

  export PATH="$HOME/.cargo/bin:$PATH"
  ok "Rust installed (Windows path). You must open a NEW Git Bash window after this script."
}

ensure_rust_target() {
  # Tauri on Windows REQUIRES the MSVC target/toolchain. Ensure it explicitly.
  log "Ensuring x86_64-pc-windows-msvc target is active (Tauri requirement)..."
  if ! rustup target list --installed | grep -q "x86_64-pc-windows-msvc"; then
    rustup target add x86_64-pc-windows-msvc
  fi
  ok "Target present."
}

# =========================== 2. NODE.JS LTS ===================================
install_node() {
  log "=== Step 2/5: Installing Node.js LTS ==="

  if command -v node >/dev/null 2>&1; then
    ok "Node.js already present: $(node --version)  (skipping install)"
    return 0
  fi

  if [ "$(uname -s)" != "MINGW"* ] && [ "$(uname -s)" != "MSYS"* ]; then
    if command -v brew >/dev/null 2>&1; then
      log "Installing Node.js LTS via Homebrew..."
      brew install node@22 || brew install node
      ok "Node.js installed via Homebrew."
      return 0
    fi
    warn "No Homebrew. Installing Node.js via official binary tarball..."
    local version arch os url
    version=$(curl -s https://nodejs.org/dist/index.json | grep -m1 '"version"' | sed 's/.*"\(v[^"]*\)".*/\1/')
    arch=$(uname -m)
    case "$arch" in x86_64|amd64) arch="x64";; aarch64|arm64) arch="arm64";; esac
    os=$( [ "$(uname -s)" = "Darwin" ] && echo "darwin" || echo "linux" )
    url="https://nodejs.org/dist/${version}/node-${version}-${os}-${arch}.tar.xz"
    log "Downloading ${url}"
    mkdir -p "$HOME/aether-node"
    curl -sSfL -o "/tmp/node.tar.xz" "$url"
    tar -xJf "/tmp/node.tar.xz" -C "$HOME/aether-node" --strip-components=1
    export PATH="$HOME/aether-node/bin:$PATH"
    printf 'export PATH="$HOME/aether-node/bin:$PATH"\n' >> "$HOME/.bashrc" 2>/dev/null || true
    rm -f "/tmp/node.tar.xz"
    ok "Node.js ${version} extracted to \$HOME/aether-node."
    return 0
  fi

  # ---------- Windows path ----------
  if command -v winget >/dev/null 2>&1; then
    log "Installing Node.js LTS via winget (this may request UAC elevation)..."
    winget install --id OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements \
      || winget install --id OpenJS.NodeJS --silent --accept-package-agreements --accept-source-agreements \
      || fail "winget Node.js install failed. Install manually from https://nodejs.org/"
    ok "Node.js installed via winget. A fresh terminal session may be needed for PATH."
    return 0
  fi

  warn "winget unavailable. Downloading Node.js LTS .msi for silent install..."
  warn "You will need Administrator rights for the next step."
  local version msi
  version=$(curl -s https://nodejs.org/dist/index.json | grep -m1 '"version"' | sed 's/.*"\(v[^"]*\)".*/\1/')
  msi="/tmp/node-${version}-x64.msi"
  rm -f "$msi"
  curl -sSfL -o "$msi" "https://nodejs.org/dist/${version}/node-${version}-x64.msi"
  if is_admin; then
    log "Running silent MSI install (admin context)..."
    msiexec /i "$msi" /quiet ADDLOCAL=ALL || fail "msiexec install failed"
  else
    warn "Not running as admin. Running MSI in passive mode (may prompt you)..."
    msiexec /i "$msi" /passive ADDLOCAL=ALL || fail "msiexec install failed"
  fi
  rm -f "$msi"
  ok "Node.js MSI staged. OPEN A NEW GIT BASH WINDOW for PATH to refresh."
}

# =========================== 3. PNPM VIA COREPACK =============================
install_pnpm() {
  log "=== Step 3/5: Enabling Corepack and preparing pnpm ==="

  if ! command -v node >/dev/null 2>&1; then
    fail "node not found. Run Step 2 first (or restart your terminal)."
  fi

  if command -v pnpm >/dev/null 2>&1; then
    ok "pnpm already present: $(pnpm --version)  (skipping)"
    return 0
  fi

  log "Enabling corepack and activating pnpm (version pinned by repo package.json/packageManager field)..."
  if ! corepack --version >/dev/null 2>&1; then
    warn "corepack binary missing; installing corepack globally via npm..."
    npm install -g corepack
  fi
  corepack enable pnpm
  corepack prepare pnpm@activate --activate 2>/dev/null || corepack prepare pnpm --activate
  ok "pnpm ready: $(pnpm --version)"
}

# =========================== 4. TAURI WINDOWS PREREQUISITES ====================
install_tauri_deps_windows() {
  log "=== Step 4/5: Tauri prerequisites for Windows ==="

  case "$(uname -s)" in
    MINGW*|MSYS*) : ;;
    *) ok "Non-Windows host ($(uname -s)); Tauri deps section skipped."; return 0 ;;
  esac

  if ! require_winget; then
    echo ""
    echo ">>> MANUAL STEPS (run yourself if winget is unavailable):"
    echo "    1) Visual Studio Build Tools 2022:"
    echo "       winget install Microsoft.VisualStudio.2022.BuildTools --override \"--quiet --wait --passive --add Microsoft.VisualStudio.Workload.VCTools\""
    echo "       When prompted, ensure workloads Desktop development with C++ and Windows 10/11 SDK are selected."
    echo "    2) Edge WebView2 Runtime (usually preinstalled on Windows 11; required at RUNTIME):"
    echo "       winget install Microsoft.WebView2"
    echo ""
    return 0
  fi

  # 4a. Microsoft C++ Build Tools (+ Windows SDK) - REQUIRED to compile the Rust
  #     Tauri crate and link the native binary on Windows. Large; needs elevation.
  log "Installing Visual Studio C++ Build Tools (this is large and may take several minutes)..."
  if ! is_admin; then
    warn "NOT running as administrator. The Build Tools install may prompt for elevation or fail."
    warn "If it fails, re-run this script from an Administrator Git Bash window."
  fi
  if winget install --id Microsoft.VisualStudio.2022.BuildTools \
       --silent --accept-package-agreements --accept-source-agreements \
       --override "--quiet --wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"; then
    ok "Visual Studio C++ Build Tools installed."
  else
    warn "winget Build Tools install did not complete cleanly."
    echo ""
    echo ">>> Retry manually (Administrator shell):"
    echo "    winget install Microsoft.VisualStudio.2022.BuildTools --override \"--quiet --wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended\""
    echo "    OR download from https://visualstudio.microsoft.com/downloads/ -> Build Tools for Visual Studio 2022"
    echo ""
  fi

  # 4b. WebView2 runtime - needed to RUN the app on Windows (preinstalled on Win11).
  log "Checking/installing Edge WebView2 Runtime..."
  if winget install --id Microsoft.WebView2 --silent --accept-package-agreements --accept-source-agreements 2>/dev/null; then
    ok "Edge WebView2 Runtime installed."
  else
    warn "WebView2 install skipped/failed. It is PREINSTALLED on Windows 11 and most Windows 10 machines;"
    warn "the Tauri bundler emits a warning rather than failing. If you hit a WebView2 error at runtime,"
    warn "download the evergreen installer from https://developer.microsoft.com/en-us/microsoft-edge/webview2/"
  fi
}

# =========================== 5. VERIFY + REPORT ===============================
verify_all() {
  log "=== Step 5/5: Verification (run in a FRESH terminal after this script) ==="
  echo ""
  local missing=0
  for cmd in rustc cargo node npm; do
    if command -v "$cmd" >/dev/null 2>&1; then
      ok "$cmd: $($cmd --version 2>/dev/null | head -1)"
    else
      fail "$cmd: NOT FOUND on PATH"
      missing=$((missing+1))
    fi
  done
  for cmd in pnpm corepack; do
    if command -v "$cmd" >/dev/null 2>&1; then
      ok "$cmd: $($cmd --version 2>/dev/null | head -1)"
    else
      warn "$cmd: NOT FOUND (reopen terminal or run: corepack enable pnpm)"
    fi
  done
  echo ""
  if [ "$missing" -eq 0 ]; then
    ok "Core toolchain is present. If on Windows, RESTART your terminal now."
    echo ""
    log "Next: bootstrap AETHER-STREAM itself (from repo root):"
    echo "    corepack enable"
    echo "    pnpm install"
    echo "    cargo fetch"
    echo "    cargo test -p aether-core"
    echo "    pnpm --filter @aether-stream/desktop check"
    echo "    pnpm --filter @aether-stream/desktop build"
    echo "    pnpm --filter @aether-stream/extension build"
    echo "    pnpm --filter @aether-stream/p2p-adapter build"
    echo "    pnpm --filter @aether-stream/data prisma:validate"
    echo "    pnpm build                      # Tauri native build (wraps tauri build --ci)"
    echo ""
    log "When green, smoke-test:"
    echo "    pnpm --filter @aether-stream/desktop tauri dev"
  else
    fail "Toolchain incomplete - address the missing items above before building."
  fi
}

# =========================== MAIN =============================================
main() {
  log "AETHER-STREAM toolchain bootstrap starting..."
  log "This installs: rustup, cargo, rustc, node, npm, pnpm, C++ Build Tools, WebView2."
  log "Estimated time: 5-30 minutes depending on connection and machine (Build Tools are large)."
  echo ""
  install_rust
  ensure_rust_target
  install_node
  install_pnpm
  install_tauri_deps_windows
  echo ""
  verify_all
}

main "$@"
