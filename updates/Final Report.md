Below are Git Bash commands you can run on **your own machine** to install the full toolchain that’s blocked in this sandbox:

- Rust toolchain: `cargo`, `rustc`, `rustup`
- Node/JS tools: `node`, `pnpm`, and the JS ecosystem used by Tauri, `svelte-check`, `vite` (installed via `pnpm install`)

---

## 1. Install Rust (cargo, rustc, rustup)

```bash
# Install rustup (Rust toolchain manager)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh

# Load Rust into the current shell (or open a new Git Bash window)
source "$HOME/.cargo/env"

# Set a stable default toolchain
rustup default stable

# Ensure MSVC target is present on Windows (required for Tauri)
rustup target add x86_64-pc-windows-msvc

# Sanity checks
cargo --version
rustc --version
```

---

## 2. Install Node.js LTS (with npm)

### Windows (using winget)

```bash
# In Git Bash on Windows (requires winget / App Installer)
winget install --id OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements

# Open a new Git Bash window, then:
node --version
npm --version
```

### macOS (Homebrew)

```bash
brew install node@22 || brew install node
node --version
npm --version
```

### Linux/macOS (official tarball fallback, no brew)

```bash
# Get latest LTS metadata
version=$(curl -s https://nodejs.org/dist/index.json | grep -m1 '"version"' | sed 's/.*"\(v[^"]*\)".*/\1/')
arch=$(uname -m)
case "$arch" in
  x86_64|amd64) arch="x64" ;;
  aarch64|arm64) arch="arm64" ;;
esac
os=$( [ "$(uname -s)" = "Darwin" ] && echo "darwin" || echo "linux" )

url="https://nodejs.org/dist/${version}/node-${version}-${os}-${arch}.tar.xz"
mkdir -p "$HOME/aether-node"
curl -sSfL -o "/tmp/node.tar.xz" "$url"
tar -xJf "/tmp/node.tar.xz" -C "$HOME/aether-node" --strip-components=1
rm -f "/tmp/node.tar.xz"

# Add to PATH
export PATH="$HOME/aether-node/bin:$PATH"
printf 'export PATH="$HOME/aether-node/bin:$PATH"\n' >> "$HOME/.bashrc"

node --version
npm --version
```

---

## 3. Enable pnpm via Corepack

```bash
# Enable Corepack (bundled with modern Node)
corepack enable

# Activate pnpm (uses version pinned in package.json if present)
corepack prepare pnpm@activate --activate 2>/dev/null || corepack prepare pnpm --activate

pnpm --version
```

---

## 4. Install Tauri build prerequisites (Windows)

```bash
# Visual Studio C++ Build Tools + Windows SDK (needs elevation, large download)
winget install Microsoft.VisualStudio.2022.BuildTools \
  --silent --accept-package-agreements --accept-source-agreements \
  --override "--quiet --wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"

# Edge WebView2 Runtime (usually already present on Windows 11)
winget install Microsoft.WebView2 --silent --accept-package-agreements --accept-source-agreements
```

On macOS/Linux, Tauri uses Xcode toolchain or system GCC + pkg-config instead; follow Tauri’s platform-specific prerequisites.

---

## 5. Install JS dev tools (tauri CLI, svelte-check, vite) via pnpm

These are normally declared in the project’s `package.json` and are installed by `pnpm install`. From the repo root:

```bash
corepack enable           # safe to repeat
pnpm install              # installs tauri CLI (JS), svelte-check, vite, etc. as dev dependencies
```

If you want global Tauri CLI as well:

```bash
pnpm dlx tauri@latest --help   # run tauri via pnpm dlx
# or, if you prefer a global install:
pnpm add -g @tauri-apps/cli
```

---

## 6. Build and test after installing the toolchain

From the repo root, once all the above is done:

```bash
corepack enable
pnpm install
cargo fetch

cargo test -p aether-core
pnpm --filter @aether-stream/desktop check
pnpm --filter @aether-stream/desktop build
pnpm build   # runs the Tauri build (tauri build --ci)
```

Those commands together give you a complete local toolchain for `cargo`, `rustc`, `rustup`, `node`, `pnpm`, `tauri` (CLI), `svelte-check`, and `vite`, all runnable from Git Bash.