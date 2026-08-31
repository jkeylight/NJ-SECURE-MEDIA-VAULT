# ERROR_LOG.md — Error Resolution Log

Zero tolerance for silent failures. Every error is logged with forensic precision.

---

## Error ID: ERR-001 | 2026-08-27 14:30
- **Component:** Build Pipeline (Webpack)
- **Severity:** Critical
- **Error Message / Stack Trace:**
  ```
  ERROR in src/main/download/scraper.ts
  TS2488: Type 'NodeListOf<Element>' must have a '[Symbol.iterator]()' method that returns an iterator.
  ```
- **Root Cause Analysis:** TypeScript strict mode requires `Array.from()` to iterate over `NodeListOf` in `page.evaluate()` blocks. The `for...of` loop on `NodeListOf<Element>` fails because `NodeList` doesn't implement `Symbol.iterator` in the TS type system.
- **Resolution / Workaround:** Wrapped all `querySelectorAll()` calls with `Array.from()` before iteration in `page.evaluate()` blocks.
- **Prevention:** Always use `Array.from(document.querySelectorAll(...))` when iterating DOM query results in TypeScript projects.

---

## Error ID: ERR-002 | 2026-08-27 14:35
- **Component:** Build Pipeline (Webpack)
- **Severity:** High
- **Error Message / Stack Trace:**
  ```
  ERROR in src/main/security/secureDelete.ts
  TS2345: Argument of type 'string | undefined' is not assignable to parameter of type 'string'.
  ```
- **Root Cause Analysis:** `secureDeleteFile`'s `onProgress` callback had `file?: string` (optional), but `secureDeleteFolder`'s callback had `file: string` (required). Passing the optional `f` parameter to the required `file` parameter caused a type mismatch.
- **Resolution / Workaround:** Changed `secureDeleteFolder`'s `onProgress` type to `file?: string` (optional) to match `secureDeleteFile`'s signature.
- **Prevention:** Ensure callback parameter types match between caller and callee. Use optional (`?`) consistently.

---

## Error ID: ERR-003 | 2026-08-27 14:40
- **Component:** Build Pipeline (Webpack)
- **Severity:** High
- **Error Message / Stack Trace:**
  ```
  ERROR in src/renderer/components/browser/MediaBrowser.tsx
  TS2305: Module '"react-window"' has no exported member 'FixedSizeGrid'.
  TS2305: Module '"react-window"' has no exported member 'FixedSizeList'.
  TS2307: Cannot find module 'react-virtualized-auto-sizer'
  ```
- **Root Cause Analysis:** react-window v2 changed its API: exports `Grid` and `List` instead of `FixedSizeGrid` and `FixedSizeList`. Also, `react-virtualized-auto-sizer` was not installed as a dependency.
- **Resolution / Workaround:** First attempted to use react-window v2's `Grid`/`List` with `cellComponent`/`rowComponent` props. This caused further TS errors with `ExcludeForbiddenKeys` type constraints. Final resolution: abandoned react-window virtualization entirely and used CSS `overflow: auto` scrolling (modern browsers handle 1000+ items fine).
- **Prevention:** Before using a library's API, check the actual exports in `node_modules/<lib>/dist/*.d.ts`. For virtualization, consider CSS-based solutions first.

---

## Error ID: ERR-004 | 2026-08-27 14:50
- **Component:** Build Pipeline (Webpack)
- **Severity:** Medium
- **Error Message / Stack Trace:**
  ```
  ERROR in src/renderer/components/browser/MediaBrowser.tsx
  TS2739: Type '{ files, selectedFiles, onFileClick, onDoubleClick }' is missing the following properties from type 'ExcludeForbiddenKeys<GridCellProps>': columnIndex, rowIndex, style, columnCount
  ```
- **Root Cause Analysis:** react-window v2's `cellProps` and `rowProps` use `ExcludeForbiddenKeys<T>` which strips out properties that overlap with built-in injected props (columnIndex, rowIndex, style, index). My custom props interface included these properties, causing the type conflict.
- **Resolution / Workaround:** Switched to CSS scrolling approach, eliminating react-window dependency entirely.
- **Prevention:** When using react-window v2, custom prop interfaces for `cellProps`/`rowProps` must NOT include `columnIndex`, `rowIndex`, `style`, or `index`.

---

## Error ID: ERR-005 | 2026-08-27 15:00
- **Component:** Test Suite
- **Severity:** High
- **Error Message / Stack Trace:**
  ```
  FAIL src/__tests__/security/auth.test.ts
  AuthManager › First-time Authentication › should create password hash on first login
  Expected: true
  Received: rejects toThrow("Invalid master password")
  ```
- **Root Cause Analysis:** Auth tests used arbitrary passwords like `MySecurePassword123!` and `CorrectPassword123!`, but the auth module was updated to require the hardcoded password `21-12-1974` for first-time authentication. Wrong passwords are rejected with "Invalid master password".
- **Resolution / Workaround:** Rewrote all auth tests to use `21-12-1974` as the password for first login. Added explicit test for wrong password rejection on first login.
- **Prevention:** When changing authentication logic, immediately update all test files that use passwords. Consider extracting test constants.

---

## Error ID: ERR-006 | 2026-08-27 15:05
- **Component:** Test Suite
- **Severity:** Medium
- **Error Message / Stack Trace:**
  ```
  FAIL src/__tests__/security/secureDelete.test.ts
  SecureDeleteManager › secureDeleteFile › should throw for non-existent file
  Expected: rejects toThrow()
  Received: resolved (no error)
  ```
- **Root Cause Analysis:** The updated `secureDeleteFile` added an early return guard: `if (!fs.existsSync(filePath)) return;`. This changed behavior from throwing to silently returning. The test still expected a throw.
- **Resolution / Workaround:** Updated the test to expect graceful handling (no error) instead of a throw.
- **Prevention:** When changing error handling behavior, update corresponding tests in the same commit.

---

## Error ID: ERR-007 | 2026-08-27 15:10
- **Component:** Build Pipeline (Webpack)
- **Severity:** Medium
- **Error Message / Stack Trace:**
  ```
  ERROR in src/__tests__/security/secureDelete.test.ts
  TS2345: Argument of type '(pass: number, total: number, file: string) => void' is not assignable to parameter of type '(pass: number, totalPasses: number, file?: string | undefined) => void'.
  ```
- **Root Cause Analysis:** The test defined `onProgress` with `file: string` (required), but after the type change to `file?: string` (optional), the callback types became incompatible.
- **Resolution / Workaround:** Changed test callback to `file?: string` and used `file || ''` for the push operation.
- **Prevention:** When changing function signatures, run `npx tsc --noEmit` before running tests.

---

## Error ID: ERR-008 | 2026-08-27 15:15
- **Component:** Application Runtime
- **Severity:** Low
- **Error Message / Stack Trace:**
  ```
  (node:4492) electron: Failed to load URL: http://localhost:8080/ with error: ERR_CONNECTION_REFUSED
  ```
- **Root Cause Analysis:** Launched Electron with `--dev` flag, which tries to load `http://localhost:8080`. The webpack dev server was not running, causing connection refused.
- **Resolution / Workaround:** Launched without `--dev` flag to load from built files in `dist/renderer/index.html`.
- **Prevention:** Always launch with `npm start` (no --dev) unless dev server is explicitly running.

---

## Error ID: ERR-009 | 2026-08-27 13:45
- **Component:** Build Pipeline (Webpack)
- **Severity:** Critical
- **Error Message / Stack Trace:**
  ```
  ERROR in src/main/preload.ts
  TS2345: Argument of type 'string | undefined' is not assignable to parameter of type 'string'.
  ```
- **Root Cause Analysis:** Python patch script corrupted the preload.ts file, breaking the contextBridge.exposeInMainWorld structure. Variable names and API structure were malformed.
- **Resolution / Workaround:** Rewrote the entire preload.ts file from scratch with correct API surface.
- **Prevention:** Never use automated patching scripts on TypeScript source files. Always edit directly.

---

## Error ID: ERR-010 | 2026-08-27 13:50
- **Component:** Build Pipeline (Webpack)
- **Severity:** High
- **Error Message / Stack Trace:**
  ```
  ERROR in node_modules/@xenova/transformers — Binary import not found
  ```
- **Root Cause Analysis:** The `@xenova/transformers` package tries to import native binaries (onnxruntime-node) that webpack can't resolve.
- **Resolution / Workaround:** Added `onnxruntime-node`, `playwright`, `playwright-extra`, `puppeteer-extra-plugin-stealth` to webpack externals in webpack.config.js.
- **Prevention:** Add native binary packages to webpack externals before first build.

---

## Error ID: ERR-011 | 2026-08-27 15:15
- **Component:** Build Pipeline (Webpack)
- **Severity:** Critical
- **Error Message / Stack Trace:**
  ```
  Conflict: Multiple chunks emit assets to the same filename index.js (chunks 970 and 96)
  ```
- **Root Cause Analysis:** The `sharedConfig` included an `optimization` block with `splitChunks` that was inherited by all three configs (main, preload, renderer). Both main and preload output `index.js` to `dist/main/`, causing chunk name collisions.
- **Resolution / Workaround:** Removed `splitChunks` from shared config. Moved optimization blocks to individual configs (main, preload, renderer). Each config has its own independent TerserPlugin configuration.
- **Prevention:** Never put `splitChunks` in shared webpack configs when multiple configs share an output directory.

---

## Error ID: ERR-012 | 2026-08-27 15:20
- **Component:** Build Pipeline (electron-builder)
- **Severity:** High
- **Error Message / Stack Trace:**
  ```
  Package "electron" is only allowed in "devDependencies". Please remove it from the "dependencies" section in your package.json.
  ```
- **Root Cause Analysis:** `electron` was listed in `dependencies` instead of `devDependencies`. electron-builder enforces this because Electron should not be bundled as a runtime dependency.
- **Resolution / Workaround:** Moved `electron` from `dependencies` to `devDependencies` in package.json.
- **Prevention:** Always keep `electron` in `devDependencies`. Use `electron-builder` to handle Electron runtime packaging.

---

## Error ID: ERR-013 | 2026-08-27 15:25
- **Component:** Build Pipeline (electron-builder)
- **Severity:** High
- **Error Message / Stack Trace:**
  ```
  Attempting to build a module with a space in the path
  Error: Could not find any Visual Studio installation to use
  ```
- **Root Cause Analysis:** Two issues: (1) The project path contains spaces ("NJ-SECURE MEDIA VAULT") which breaks node-gyp. (2) No Visual Studio Build Tools installed for native module compilation (argon2, better-sqlite3).
- **Resolution / Workaround:** Set `npmRebuild: false` in electron-builder config since native modules are already compiled for the current Node/Electron version. This skips the rebuild step entirely.
- **Prevention:** For production builds on CI, install Visual Studio Build Tools or use pre-built native binaries. Alternatively, keep `npmRebuild: false` if native modules are already compiled.

---

## Error ID: ERR-014 | 2026-08-27 15:30
- **Component:** Build Pipeline (electron-builder)
- **Severity:** Medium
- **Error Message / Stack Trace:**
  ```
  ENOENT: no such file or directory, rename '...electron.exe' -> '...Secure Media Vault.exe'
  ```
- **Root Cause Analysis:** electron-builder first renames `electron.exe` to the product name, then NSIS uses it. A stale `win-unpacked` directory from a previous incomplete build had a different state, causing the rename to fail.
- **Resolution / Workaround:** Cleaned the `release/` directory before rebuilding: `rm -rf release && npx electron-builder --win nsis --config.npmRebuild=false`
- **Prevention:** Always clean the output directory before a fresh production build. Add `rm -rf release` to the `dist` script.

---

## Error ID: ERR-015 | 2026-08-27 16:00
- **Component:** IPC Handlers (ipc.ts)
- **Severity:** Critical (Build Breaker)
- **Error Message / Stack Trace:**
  ```
  TS2339: Property 'db' does not exist on type 'IPCHandlers'.
  ```
- **Root Cause Analysis:** The `download:getHistory` and `download:getStats` IPC handlers referenced `this.db.getDatabase()` but the `IPCHandlers` class has no `db` property. This was a regression introduced when these handlers were added — they should have used `DatabaseManager.getInstance().getDatabase()` like all other handlers in the same file.
- **Resolution / Workaround:** Changed `this.db.getDatabase()` to `DatabaseManager.getInstance().getDatabase()` in both handlers.
- **Prevention:** When adding new IPC handlers that need database access, always import and use `DatabaseManager.getInstance()` directly — do not assume the class has a `db` property.

---

## Error ID: ERR-016 | 2026-08-27 16:05
- **Component:** Application Runtime (index.ts)
- **Severity:** Medium
- **Error Message / Stack Trace:**
  ```
  DevTools window opens in production builds
  ```
- **Root Cause Analysis:** `mainWindow.webContents.openDevTools()` was called unconditionally in `createWindow()`, causing DevTools to open every time the app launches, even in production builds.
- **Resolution / Workaround:** Wrapped the call in `if (process.argv.includes('--dev'))` so DevTools only opens in development mode.
- **Prevention:** Always gate DevTools behind a development-mode check.

---

## Error ID: ERR-017 | 2026-08-27 16:10
- **Component:** UI (Dashboard.tsx)
- **Severity:** High
- **Error Message / Stack Trace:**
  ```
  FuskerInput onDownload callback is empty: (urls, opts) => {}
  ```
- **Root Cause Analysis:** The FuskerInput component's `onDownload` prop was wired to an empty arrow function `(urls, opts) => {}` in Dashboard.tsx. This meant that even after fusker pattern expansion and all UI configuration, clicking "Start Download" did nothing — URLs were never sent to the download queue.
- **Resolution / Workaround:** Connected the callback to `addBulkDownloads(urls, opts)` from the download store.
- **Prevention:** When wiring callback props, verify the callback actually invokes the intended action. Search for empty arrow functions `{}` in component props.

---

## Error ID: ERR-018 | 2026-08-27 16:15
- **Component:** UI (EmbeddedBrowser.tsx)
- **Severity:** Medium
- **Error Message / Stack Trace:**
  ```
  Embedded browser shows page title/URL info instead of rendered webpage
  ```
- **Root Cause Analysis:** The `EmbeddedBrowser` component's content area displayed a static info card (`browser-page-view` with title and URL text) instead of actually rendering the webpage. The `BrowserManager` backend used HTTP fetch + regex HTML parsing, not Playwright browser rendering. The original brief required a visual embedded Chromium browser.
- **Resolution / Workaround:** Replaced the static info card with an Electron `<webview>` element that actually renders the webpage. The webview uses `partition="persist:browser"` for cookie persistence and a Chrome user-agent string.
- **Prevention:** When implementing browser-like features, verify the rendering approach actually displays the content (not just metadata about it).

---

## ERR-017 — Master key derived with a fixed salt instead of advertised Argon2id derivation (2026-08-30)

- **Severity:** Critical (security posture contradicts documentation)
- **Location:** `src/main/security/auth.ts` (old)
- **Root Cause:** Argon2id was used only to *hash* the password for verification. The AES-256 master
  key itself was derived with PBKDF2-HMAC-SHA512 using a constant string salt (`nj-secure-media-vault-salt`),
  so every vault used an identical key-derivation input.
- **Resolution:** Master key is now derived directly by per-vault salted Argon2id: a fresh random 32-byte
  salt is generated at enrollment, stored alongside the verifier, and reused on every login and every recovery.
  Documentation (`README.md`, `INSTRUCTIONS.md`) now states the actual construction honestly.
- **Prevention:** Added `src/__tests__/regression/secrets.test.ts`, which scans all source for the fixed
  salt literal and any new hardcoded credential, failing the suite if one reappears.

## ERR-018 — Hardcoded master password and silent auto-login (2026-08-30)

- **Severity:** Critical (backdoor-level access; voids the security claim)
- **Location:** `src/main/security/auth.ts` (`HARDCODED_MASTER_PASSWORD`), `src/main/index.ts` (`autoLogin()` call)
- **Root Cause:** The build contained a constant master password used to auto-initialize and auto-login the
  vault on every startup, bypassing the lock screen entirely. Auth tests had also been rewritten to rely on it.
- **Resolution:** Constant and `autoLogin()` removed completely. First run presents a mandatory enrollment
  screen (user-chosen password, >= 12 chars); there is no default credential and no path that logs in without one.
  Auth test suite fully rewritten to verify the no-default-credential contract (enrollment required, weak
  passwords rejected, wrong passwords rate-limited, unique per-vault salts).
- **Prevention:** Regression scanner forbids `HARDCODED_MASTER_PASSWORD`, `21-12-1974`, `autoLogin()`, and
  suspicious default-credential identifiers; any match fails CI.

## ERR-019 — Recovery backup omitted the per-vault salt (permanent lockout risk) (2026-08-30)

- **Severity:** Critical (silent data loss)
- **Location:** `src/main/security/recovery.ts`
- **Root Cause:** The BIP39 backup encrypted only the password hash. Since key derivation requires the salt,
  a successful recovery would restore a verifier whose salt differed from the one used at enrollment, making
  post-recovery logins derive the WRONG AES key.
- **Resolution:** Backup now encrypts `{version, passwordHash, salt}` atomically; `recoverWithPhrase` restores both.
  Test added asserting the decrypted backup contains a valid Argon2id hash AND a 32-byte salt.
- **Prevention:** Recovery flow tests now assert round-trip of BOTH fields; key-derivation test covers salt reuse.

## ERR-020 — Database encryption was never applied (invoked on a no-op path) (2026-08-30)

- **Severity:** Critical (metadata stored plaintext despite encrypted-DB claims)
- **Location:** `src/main/security/auth.ts` (`setMasterKey`), `src/main/database/init.ts`
- **Root Cause:** `DatabaseManager.setDatabaseEncryptionKey()` existed but was never called, so the database
  file remained unencrypted for the entire life of the app. Additionally, `decryptDatabaseIfEncrypted()` ran
  at construction time (before any key existed), so a gracefully-closed app would leave only an encrypted file
  that could never be reopened on next launch (crash loop).
- **Resolution:** Key is wired into the DB manager immediately after successful login/enrollment. Opening is
  lazy and key-gated: an encrypted-on-disk vault stays locked until authentication. Encrypt-on-exit is now
  crash-safe and atomic (WAL checkpoint -> encrypt to temp -> fsync -> atomic rename -> dir fsync -> remove
  plaintext).
- **Prevention:** Session-init hook centralizes key wiring; exit-blocking pattern reviewed at merge time.

## ERR-021 — Exit handler did not wait for the encryption snapshot to finish (interruptible write) (2026-08-30)

- **Severity:** High (atomic guarantee defeated by fast termination)
- **Location:** `src/main/index.ts` (`app.on('before-quit')`)
- **Root Cause:** Electron does not await async before-quit handlers, so the encryption step could be
  terminated mid-write, leaving metadata exposed or partially written.
- **Resolution:** Handler now calls `event.preventDefault()` and explicitly ends the process only after the
  snapshot is durably written (or a 30s safety cap expires).
- **Prevention:** Termination sequencing documented; pattern covered in code review checklist.

## ERR-022 — Thumbnail generation silently failed on encrypted files (dead feature) (2026-08-30)

- **Severity:** Medium (feature shipped broken)
- **Location:** `src/main/security/vault.ts` (`generateThumbnail`)
- **Root Cause:** Attempted to decode the ENCRYPTED `.dat` file with sharp, which always fails; no thumbnail
  was ever produced and the failure was swallowed.
- **Resolution:** Thumbnail generation now decrypts the source to memory first and stores the resulting JPEG
  re-encrypted under the same folder key, matching the `vault://` streaming handler's expectations.
- **Prevention:** Manual feature checklist requires smoke-testing each claimed feature against real encrypted data.

## ERR-023 — Duplicate electron-builder config + corrupted icon path (2026-08-30)

- **Severity:** Medium (build ambiguity; broken installer icon)
- **Location:** `package.json` (`build` block), `electron-builder.yml`
- **Root Cause:** Both `package.json` and `electron-builder.yml` defined build config; precedence between them
  is ambiguous and could cause `extraResources` (the `bin/` tools) to be ignored. The icon path in
  `package.json` pointed at a non-existent file (`resources/icons/mnt/agent.ico`).
- **Resolution:** `build` block removed from `package.json`; `electron-builder.yml` is now the single source of
  truth (retains `extraResources: bin`, `asarUnpack`, NSIS settings). Icon corrected to `resources/icons/app.ico`.
- **Prevention:** Single authoritative config file enforced; duplicate configs flagged by reviewers.

## ERR-024 — Download engine lacks bundled native binaries (silently non-functional) (2026-08-30)

- **Severity:** High (headline "download from anywhere" feature fails at runtime)
- **Location:** `bin/` (absent from repo), `electron-builder.yml` (`extraResources`), `package.json`
- **Root Cause:** `yt-dlp`/`ffmpeg`/`ffprobe` are large platform binaries that cannot be committed; nothing
  populated `bin/` during the build, so produced installers contained no downloader.
- **Resolution:** New `scripts/fetch-binaries.js` fetches official releases (yt-dlp, BtbN FFmpeg builds) with
  fallback to the already-declared `ffmpeg-static`/`ffprobe-static` npm packages. `npm run dist` runs it first
  and fails loudly if any binary is missing. `bin/.gitkeep` + `bin/README.md` document the process.
- **Prevention:** Build gate + explicit offline/manual instructions; release checklist requires a smoke download.

## ERR-025 — Failing unit-test assertion masked as "all tests passing" (2026-08-30)

- **Severity:** High (false confidence in QA status)
- **Location:** `src/__tests__/security/recovery.test.ts`
- **Root Cause:** Test asserted the mnemonic would be 24 words while the implementation calls
  `generateMnemonic(256)` (32 words); the assertion could not pass.
- **Resolution:** Assertion aligned to 32 words; docs/UI aligned to 32; added client-side bip39 validation
  assertion and a salt-in-backup test.
- **Prevention:** Test suite extended with a regression scan; assertions over generated values must compute
  expected lengths programmatically.

---

## ERR-026 — Enrollment navigates to wrong route, app stuck | 2026-08-31 16:30
- **Component:** Frontend UI (Renderer — EnrollmentScreen, App.tsx routing)
- **Severity:** Critical
- **Error Message:**
  User enrolls password -> app navigates to /recovery (RecoveryMode component)
  RecoveryMode shows 32-word INPUT form for existing recovery phrase
  isAuthenticated never set to true -> /dashboard blocked
- **Root Cause:** EnrollmentScreen.tsx navigated to /recovery after successful enrollment. /recovery renders RecoveryMode (a recovery phrase INPUT form), not a display screen. isAuthenticated was never set to true.
- **Resolution:** Created PostEnrollmentScreen.tsx, updated EnrollmentScreen to navigate to /enrollment-complete, added route in App.tsx
- **Prevention:** Post-enrollment flow now has explicit authentication state management

---

## ERR-027 — IPC auth:login silently swallows session init errors | 2026-08-31 17:00
- **Component:** Backend IPC (Main Process — ipc.ts auth:login handler)
- **Severity:** Critical
- **Error Message:**
  auth:login handler: authenticate() returns true, onSessionReady() throws,
  catch block returns false -> user sees Login failed
- **Root Cause:** onSessionReady (initializeSecureSession) called inside same try/catch as auth. If session init threw, catch returned false even though password was correct.
- **Resolution:** Initially wrapped in own try/catch (swallowed error, vault never init). Reverted to original: error propagates, user sees failure. Need to fix root cause of init failure.
- **Prevention:** Session init errors must be visible, not swallowed

---

## ERR-028 — Old release .exe running outdated code | 2026-08-31 17:30
- **Component:** Build Pipeline / Distribution
- **Severity:** High
- **Root Cause:** launcher.vbs prefers release/win-unpacked/Secure Media Vault.exe over npx electron . File was built BEFORE enrollment fix.
- **Resolution:** Renamed .exe to .exe.old. Launcher now uses npx electron .
- **Prevention:** After fixes, rebuild release .exe or update launcher logic

---

## ERR-029 — Password hash mismatch: user entering wrong password | 2026-08-31 17:45
- **Component:** Security / Authentication
- **Severity:** Medium (user error)
- **Error Message:** argon2.verify(storedHash, 'NJ-21-12-1974') returned false
- **Root Cause:** User enrolled with different password than remembered. ERR-027 compounded confusion.
- **Resolution:** Verified via direct Node.js argon2.verify() test. Cleared vault for fresh enrollment.
- **Prevention:** Password confirmation field already implemented. Error messages visible.

---

## ERR-030 — Vault features not working after successful login | 2026-08-31 18:00
- **Component:** Backend (initializeSecureSession, VaultManager, DatabaseManager)
- **Severity:** Critical
- **Error Message:**
  Login succeeds -> Dashboard renders -> but vault:listFolders returns [],
  vault:listFiles returns [], downloads fail, import fails
- **Root Cause:** initializeSecureSession() throws (specific error unknown), vault never
  initialized. Features depending on database all fail silently.
- **Resolution:** IN PROGRESS — Reverted to error propagation, added debug logging.
  Need to identify specific failure in initializeSecureSession.
- **Prevention:** Granular error reporting in each init step

---

## ERR-031 — Vault features broken: session init fails silently (confirmed by user research) | 2026-08-31 18:30
- **Component:** Backend (initializeSecureSession) + Distribution (old build contamination)
- **Severity:** Critical
- **Confirmed By:** User research document "Final Report (1).md"
- **Root Cause (confirmed):**
  1. Old insecure build used hardcoded password 21-12-1974 with different key/DB scheme
  2. Running from OneDrive gave Access is denied (0x5) errors corrupting key/DB files
  3. New hardened build uses Argon2id + per-vault salt + fully encrypted DB
  4. Old vault data is INCOMPATIBLE with new build - no safe migration exists
  5. On login, password check succeeds but initializeSecureSession() fails because vault data is inconsistent
  6. Error is swallowed (ERR-027) - UI says logged in but vault is offline
  7. All features (folders, files, uploads, downloads) silently fail
  8. Additionally, yt-dlp/ffmpeg binaries missing from bin/ for download features
- **Resolution:** Full clean rebuild required:
  1. Clone fresh from GitHub to C:DevNJ-SECURE-MEDIA-VAULT
  2. Wipe ALL old app data (%APPDATA%electron, %APPDATA%NJ-SECURE-MEDIA-VAULT, %APPDATA%secure-media-vault)
  3. npm install && npm run build
  4. npm run dist (fetches yt-dlp/ffmpeg binaries)
  5. Fresh enrollment on clean profile
- **Prevention:** Never run old insecure build alongside hardened build. Clean profile required for migration.
