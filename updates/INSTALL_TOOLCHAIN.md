# AETHER-STREAM - Toolchain Installation (Git Bash)

**Why this exists:** the review sandbox denies invocation of `node`/`pnpm`/`cargo`/`rustc`/`vite`/`svelte-check`/`tauri` (see `ERROR_LOG.md` ERR-008). These commands must be run **locally on your own machine**. All installer URLs below were verified reachable (HTTP 200) at time of writing.

---

## Option A - Fully automated (recommended)

A single script installs Rust, Node.js LTS, pnpm (via Corepack), and the Tauri Windows prerequisites, then verifies everything:

```bash
curl -fsSL https://raw.githubusercontent.com/jkeylight/nj-AETHER-STREAM/main/scripts/bootstrap-toolchain.sh -o bootstrap-toolchain.sh
chmod +x bootstrap-toolchain.sh
bash ./bootstrap-toolchain.sh
```

The script (`scripts/bootstrap-toolchain.sh`) is idempotent: it skips any tool already present.

---

## Option B - Manual, step by step

### 1. Rust (cargo / rustc / rustup)

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
source "$HOME/.cargo/env"      # or open a new Git Bash window
rustup default stable
rustup target add x86_64-pc-windows-msvc   # REQUIRED by Tauri on Windows
```

Verify: `cargo --version && rustc --version`

### 2. Node.js LTS

**Windows (winget):**
```bash
winget install --id OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements
```

**macOS (Homebrew):**
```bash
brew install node@22 || brew install node
```

Verify: `node --version && npm --version`

### 3. pnpm (via Corepack, bundled with Node)

```bash
corepack enable
corepack prepare pnpm@activate --activate
pnpm --version
```

### 4. Tauri prerequisites - Windows only

**Visual Studio C++ Build Tools + Windows SDK** (required to compile/link the native binary; several GB, needs elevation):
```bash
winget install Microsoft.VisualStudio.2022.BuildTools --override "--passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

**Edge WebView2 Runtime** (preinstalled on Windows 11; required at runtime):
```bash
winget install Microsoft.WebView2 --silent --accept-package-agreements --accept-source-agreements
```

---

## After installation

Close **every** terminal window and open a fresh Git Bash so PATH updates apply, then from the repo root:

```bash
corepack enable
pnpm install
cargo fetch

cargo test -p aether-core
pnpm --filter @aether-stream/desktop check
pnpm --filter @aether-stream/desktop build
pnpm --filter @aether-stream/extension build
pnpm --filter @aether-stream/p2p-adapter build
pnpm --filter @aether-stream/data prisma:validate
pnpm build                      # wraps `tauri build --ci`
```

Smoke-test the running app:
```
pnpm --filter @aether-stream/desktop tauri dev
```

Log every run in `TTD_LOG.md`; log every failure in `ERROR_LOG.md` per project directive.

---

## Known remaining blockers (unrelated to tooling)

- `apps/desktop/src/App.svelte` and `apps/desktop/src/lib/CinematicLockScreen.svelte` are absent from the shipped tree while `main.ts` imports both - frontend module resolution will fail until restored.
- Engine-level pause/resume and checkpoint manifests are not implemented (`resume_download` restarts from byte 0).
- No native artifact has been produced in the sandbox (ERR-008); build output must come from your machine.
