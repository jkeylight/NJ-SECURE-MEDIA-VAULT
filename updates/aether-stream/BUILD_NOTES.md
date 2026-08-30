# AETHER-STREAM -- Build Notes

## Short version
This repository is source-complete but not yet runtime-verified. The desktop frontend
entrypoint (App.svelte, CinematicLockScreen.svelte) was missing from earlier deliverables
despite log entries claiming deployment (see ERROR_LOG.md, ERR-015). Both files are now
authored. No build has been executed in the sandbox that produced this tree (node/cargo
are denied there); the first real build must run on a provisioned host using the commands below.

## Layout (dual-prefix)
The project is written so it works under either of two directory views that this environment
alternates between:
- apps/desktop, apps/extension (canonical; matches workspace + Cargo config)
- mnt/agents/desktop, mnt/agents/extension (mirror)

Both contain byte-identical source. pnpm-workspace.yaml lists both prefixes so the JS
workspace resolves no matter which view is active. The Rust workspace member points at
apps/desktop/src-tauri; if you boot from the mnt/agents view, build from inside
mnt/agents/desktop/src-tauri (its Cargo.toml is self-sufficient) or copy the subtree
to apps/ first.

## One-time host provisioning
Rust stable, Node LTS (20+), and your OS's Tauri prerequisites (libwebkit/libgtk on Linux,
Xcode on macOS, WebView2/MSVC on Windows).

## Exact build and smoke-test sequence
```bash
corepack enable
pnpm install --frozen-lockfile
cargo fetch
cargo test -p aether-core
pnpm --filter @aether-stream/desktop check
pnpm --filter @aether-stream/desktop build        # -> apps/desktop/dist
pnpm --filter @aether-stream/extension build      # -> apps/extension/dist
pnpm --filter @aether-stream/p2p-adapter build
pnpm --filter @aether-stream/data prisma:generate
pnpm build                                        # Tauri bundle (rust toolchain required)
# or, during iteration: pnpm --filter @aether-stream/desktop tauri dev
```

## Smoke test (manual)
1. First launch -> enroll a vault passphrase (>= 10 chars). Lock/unlock to confirm.
2. New transfer -> paste a real HTTP(S) URL -> confirm a queue row appears and progresses
   from live download://event payloads (no demo data remains in App.svelte).
3. Cancel an in-flight transfer -> status becomes Interrupted and progress stops.
4. Pause -> re-enqueues via resume_download (currently restarts from byte 0; checkpointed
   resume is ROADMAP Phase 3, not implemented).
5. Completed row -> Reveal file opens the OS file manager at the destination.
6. Give an invalid URL -> the banner shows the actual backend error.

Log every cycle into docs/TTD_LOG.md; every failure into docs/ERROR_LOG.md.
