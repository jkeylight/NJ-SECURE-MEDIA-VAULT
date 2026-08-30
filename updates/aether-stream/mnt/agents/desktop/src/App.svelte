<script lang="ts">
  import { motion } from "@humanspeak/svelte-motion";
  import { invoke } from "@tauri-apps/api/core";
  import { listen, type Event, type UnlistenFn } from "@tauri-apps/api/event";
  import CinematicLockScreen from "./lib/CinematicLockScreen.svelte";
  import CinematicDownloadCard from "./lib/CinematicDownloadCard.svelte";
  import type { DownloadSnapshot, ChunkSnapshot, DownloadStatus } from "./lib/types";

  interface AuthStatus {
    configured: boolean;
    unlocked: boolean;
    biometric_available: boolean;
    failed_attempts: number;
    retry_after_seconds: number;
  }

  interface DownloadRow {
    id: string;
    url: string;
    destination: string;
    total_bytes: number | null;
    completed_bytes: number | null;
    status: string;
    last_error: string | null;
  }

  type CoreEventType = "state" | "chunk" | "progress" | "finished" | "failed";

  interface CoreEventBase {
    type: CoreEventType;
    id: string;
  }

  interface StateEvent extends CoreEventBase {
    type: "state";
    state: string;
  }

  interface ChunkEvent extends CoreEventBase {
    type: "chunk";
    chunk_index: number;
    chunk_count: number;
    state: string;
    completed_bytes: number;
    expected_bytes: number;
  }

  interface ProgressEvent extends CoreEventBase {
    type: "progress";
    completed_bytes: number;
    total_bytes: number | null;
    speed_bps: number;
    active_chunks: number;
    chunk_count: number;
  }

  interface FinishedEvent extends CoreEventBase {
    type: "finished";
    bytes_written: number;
    total_bytes: number | null;
    chunk_count: number;
    ranged: boolean;
  }

  interface FailedEvent extends CoreEventBase {
    type: "failed";
    message: string;
  }

  type CoreEvent = StateEvent | ChunkEvent | ProgressEvent | FinishedEvent | FailedEvent;

  interface SystemInfo {
    transport: string;
    telemetry: boolean;
    persistence: string;
    encryption: string;
  }

  const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

  let auth = $state<AuthStatus>({
    configured: false,
    unlocked: false,
    biometric_available: false,
    failed_attempts: 0,
    retry_after_seconds: 0,
  });
  let downloads = $state<DownloadSnapshot[]>([]);
  let queueError = $state<string | null>(null);
  let systemLoading = $state(true);
  let sysInfo = $state<SystemInfo | null>(null);

  let transferOpen = $state(false);
  let importOpen = $state(false);
  let paletteOpen = $state(false);
  let aboutOpen = $state(false);

  let tfUrl = $state("");
  let tfDest = $state("");
  let submitError = $state<string | null>(null);

  let importText = $state("");
  let importDest = $state("~/Downloads");
  let importResult = $state<string | null>(null);

  const pausedByUser = new Map<string, boolean>();

  function errorMessage(e: unknown): string {
    if (e instanceof Error) return e.message;
    if (e !== null && typeof e === "object" && "message" in e) {
      const message = (e as Record<string, unknown>).message;
      return typeof message === "string" ? message : String(e);
    }
    return String(e);
  }

  function nameFromUrl(url: string): string {
    try {
      const u = new URL(url);
      const segments = u.pathname.split("/").filter(Boolean);
      const candidate = decodeURIComponent(segments.pop() || u.hostname) || url;
      return candidate.replace(/[<>:"/\\|?*]/g, "_");
    } catch {
      return url.replace(/[<>:"/\\|?*]/g, "_");
    }
  }

  function engineStateToStatus(state: string): DownloadStatus {
    switch (state) {
      case "queued": return "queued";
      case "probing": return "downloading";
      case "downloading": return "downloading";
      case "assembling": return "downloading";
      case "complete": return "complete";
      case "cancelled": return "cancelled";
      case "failed": return "failed";
      default: return "queued";
    }
  }

  function chunkStateFrom(state: string): ChunkSnapshot["state"] {
    if (state === "complete") return "complete";
    if (state === "cancelled" || state === "failed" || state === "error") return "error";
    return "active";
  }

  function estimateEta(completed: number, total: number | null, speedBps: number): number | null {
    if (!total || speedBps <= 0 || completed >= total) return null;
    return Math.max(0, Math.ceil((total - completed) / speedBps));
  }

  function buildChunks(targetCount: number, ratio: number, current: ChunkSnapshot[]): ChunkSnapshot[] {
    const out: ChunkSnapshot[] = current.slice(0, targetCount);
    while (out.length < targetCount) {
      out.push({ index: out.length, state: "pending", progress: 0, throughputBps: 0 });
    }
    const active = Math.max(0, Math.min(targetCount, Math.ceil(ratio * targetCount)));
    for (let i = 0; i < targetCount; i++) {
      const existing = current[i];
      out[i] = {
        index: i,
        state: existing?.state === "complete" ? "complete" : i < active ? "active" : "pending",
        progress: existing?.progress ?? (ratio > 0 ? ratio : 0),
        throughputBps: existing?.throughputBps ?? 0,
      };
    }
    return out;
  }

  async function loadQueue() {
    if (!isTauri) return;
    queueError = null;
    try {
      const rows = await invoke<DownloadRow[]>("list_downloads");
      downloads = rows.map((row): DownloadSnapshot => ({
        id: row.id,
        name: nameFromUrl(row.url),
        source: row.url,
        destination: row.destination,
        totalBytes: row.total_bytes ?? 0,
        completedBytes: row.completed_bytes ?? 0,
        speedBps: 0,
        etaSeconds: null,
        status: engineStateToStatus(row.status),
        protocol: "HTTP/3",
        chunks: [],
        encrypted: true,
        lastError: row.last_error ?? undefined,
      }));
      void refreshSystemInfo();
    } catch (e) {
      queueError = `Could not load the queue from the vault: ${errorMessage(e)}`;
      downloads = [];
    }
  }

  async function refreshSystemInfo() {
    if (!isTauri) return;
    try {
      sysInfo = await invoke<SystemInfo>("system_info");
    } catch {
      sysInfo = null;
    }
  }

  function upsertShell(event: CoreEvent & { id: string }) {
    let item = downloads.find((d) => d.id === event.id);
    if (item) return item;
    item = {
      id: event.id,
      name: `Transfer ${event.id.slice(0, 8)}`,
      source: "",
      destination: "",
      totalBytes: 0,
      completedBytes: 0,
      speedBps: 0,
      etaSeconds: null,
      status: "queued",
      protocol: "HTTP/3",
      chunks: [],
      encrypted: true,
    };
    downloads = [item, ...downloads.filter((d) => d.id !== event.id)];
    invoke<DownloadRow>("get_download", { id: event.id })
      .then((row) => {
        if (row) {
          item!.name = nameFromUrl(row.url);
          item!.source = row.url;
          item!.destination = row.destination;
          if (row.total_bytes) item!.totalBytes = row.total_bytes;
        }
      })
      .catch(() => {});
    return item;
  }

  function applyCoreEvent(event: CoreEvent) {
    const item = upsertShell(event);
    const wasUserPaused = pausedByUser.get(event.id) ?? false;

    switch (event.type) {
      case "state": {
        const next = engineStateToStatus(event.state);
        item.status = wasUserPaused && (next === "cancelled" || next === "failed") ? "paused" : next;
        if (next === "complete" || next === "cancelled" || next === "failed") {
          pausedByUser.delete(event.id);
        }
        break;
      }
      case "chunk": {
        const idx = event.chunk_index;
        const prog = event.expected_bytes > 0 ? event.completed_bytes / event.expected_bytes : 0;
        while (item.chunks.length <= idx) {
          item.chunks.push({ index: item.chunks.length, state: "pending", progress: 0, throughputBps: 0 });
        }
        item.chunks[idx] = {
          index: idx,
          state: chunkStateFrom(event.state),
          progress: prog,
          throughputBps: item.chunks[idx].throughputBps,
        };
        break;
      }
      case "progress": {
        item.completedBytes = event.completed_bytes;
        if (event.total_bytes !== null) item.totalBytes = event.total_bytes;
        item.speedBps = event.speed_bps;
        item.etaSeconds = estimateEta(item.completedBytes, item.totalBytes, event.speed_bps);
        const ratio = item.totalBytes > 0 ? item.completedBytes / item.totalBytes : 0;
        item.chunks = buildChunks(event.chunk_count, ratio, item.chunks);
        if (item.status === "queued") item.status = "downloading";
        break;
      }
      case "finished": {
        item.status = "complete";
        item.completedBytes = event.bytes_written;
        if (event.total_bytes) item.totalBytes = event.total_bytes;
        item.speedBps = 0;
        item.etaSeconds = null;
        item.chunks = item.chunks.map((c) => ({ ...c, state: "complete", progress: 1 }));
        item.lastError = undefined;
        pausedByUser.delete(event.id);
        break;
      }
      case "failed": {
        item.status = wasUserPaused ? "paused" : "failed";
        item.lastError = event.message;
        item.speedBps = 0;
        item.etaSeconds = null;
        pausedByUser.delete(event.id);
        break;
      }
    }
  }

  async function handlePause(id: string) {
    const item = downloads.find((d) => d.id === id);
    if (!item) return;
    try {
      if (item.status === "paused") {
        await invoke<string>("resume_download", { id });
        pausedByUser.delete(id);
        item.status = "queued";
        item.lastError = undefined;
      } else {
        pausedByUser.set(id, true);
        await invoke<string>("cancel_download", { id });
        item.status = "paused";
        item.lastError = undefined;
      }
    } catch (e) {
      pausedByUser.delete(id);
      item.lastError = errorMessage(e);
    }
  }

  async function handleCancel(id: string) {
    const item = downloads.find((d) => d.id === id);
    if (!item) return;
    pausedByUser.delete(id);
    try {
      await invoke<string>("cancel_download", { id });
      item.status = "cancelled";
      item.lastError = undefined;
      item.speedBps = 0;
      item.etaSeconds = null;
    } catch (e) {
      item.lastError = errorMessage(e);
    }
  }

  async function handleReveal(id: string) {
    const item = downloads.find((d) => d.id === id);
    if (!item) return;
    try {
      await invoke<string>("open_destination", { id });
    } catch (e) {
      item.lastError = `Could not reveal destination: ${errorMessage(e)}`;
    }
  }

  function openTransfer() {
    transferOpen = true;
    paletteOpen = false;
    submitError = null;
    tfDest = `~/Downloads/${nameFromUrl(tfUrl || "new-transfer")}`;
  }

  function closeTransfer() {
    transferOpen = false;
    submitError = null;
  }

  async function submitTransfer() {
    if (!isTauri) return;
    submitError = null;
    const url = tfUrl.trim();
    const destination = tfDest.trim();
    if (!url) {
      submitError = "A source URL is required.";
      return;
    }
    try {
      new URL(url);
    } catch {
      submitError = "The URL is not valid (include http:// or https://).";
      return;
    }
    if (!destination) {
      submitError = "A destination path is required.";
      return;
    }
    try {
      const id = await invoke<string>("enqueue_download", { url, destination });
      downloads = [{
        id,
        name: nameFromUrl(url),
        source: url,
        destination,
        totalBytes: 0,
        completedBytes: 0,
        speedBps: 0,
        etaSeconds: null,
        status: "queued",
        protocol: "HTTP/3",
        chunks: [],
        encrypted: true,
      }, ...downloads];
      closeTransfer();
    } catch (e) {
      submitError = `The engine rejected the transfer: ${errorMessage(e)}`;
    }
  }

  function openImport() {
    importOpen = true;
    paletteOpen = false;
    importResult = null;
  }

  function closeImport() {
    importOpen = false;
    importResult = null;
  }

  async function submitImport() {
    if (!isTauri) return;
    importResult = null;
    const lines = importText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) {
      importResult = "No URLs were provided.";
      return;
    }
    const report: string[] = [];
    for (const line of lines) {
      let parsed: URL;
      try {
        parsed = new URL(line);
      } catch {
        report.push(`Skipped invalid URL: ${line}`);
        continue;
      }
      if (!/^https?:$/.test(parsed.protocol)) {
        report.push(`Skipped unsupported scheme (${parsed.protocol}): ${line}`);
        continue;
      }
      const destination = `${importDest}/${nameFromUrl(line)}`;
      try {
        const id = await invoke<string>("enqueue_download", { url: line, destination });
        downloads = [{
          id,
          name: nameFromUrl(line),
          source: line,
          destination,
          totalBytes: 0,
          completedBytes: 0,
          speedBps: 0,
          etaSeconds: null,
          status: "queued",
          protocol: "HTTP/3",
          chunks: [],
          encrypted: true,
        }, ...downloads];
        report.push(`Enqueued: ${nameFromUrl(line)} (${id.slice(0, 8)})`);
      } catch (e) {
        report.push(`Failed to enqueue ${line}: ${errorMessage(e)}`);
      }
    }
    importResult = report.join("\n");
    closeImport();
  }

  async function copyDiagnostics() {
    const payload = JSON.stringify({ at: new Date().toISOString(), isTauri, auth: { configured: auth.configured, unlocked: auth.unlocked, biometric_available: auth.biometric_available }, sysInfo, transfers: downloads.length }, null, 2);
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(payload);
        return;
      }
      throw new Error("Clipboard API unavailable");
    } catch (e) {
      queueError = `Could not copy diagnostics to the clipboard: ${errorMessage(e)}. Falling back to a JSON export.`;
      await exportQueue();
    }
  }

  async function lockVault() {
    if (!isTauri) return;
    try {
      await invoke("lock_app");
      auth.unlocked = false;
      queueError = null;
    } catch (e) {
      queueError = `Could not lock the vault: ${errorMessage(e)}`;
    }
  }

  async function exportQueue() {
    const payload = JSON.stringify({ exportedAt: new Date().toISOString(), sysInfo, downloads }, null, 2);
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(payload);
      } catch {
        // fall through to file download
      }
    }
    const blob = new Blob([payload], { type: "application/json" });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = `aether-queue-${Date.now()}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(href);
    paletteOpen = false;
  }

  function togglePalette() {
    paletteOpen = !paletteOpen;
    aboutOpen = false;
  }

  let unlisten: UnlistenFn | undefined;
  let previousUnlocked = $state(false);

  onMount(() => {
    if (!isTauri) {
      systemLoading = false;
      return;
    }
    (async () => {
      try {
        auth = await invoke<AuthStatus>("auth_status");
      } catch (e) {
        queueError = `The vault service is unreachable: ${errorMessage(e)}. Reload the app to retry.`;
      } finally {
        systemLoading = false;
      }
      try {
        unlisten = await listen<CoreEvent>("download://event", (ev) => applyCoreEvent(ev.payload));
      } catch (e) {
        console.error("could not subscribe to download://event", e);
      }
    })();
    return () => {
      unlisten?.();
    };
  });

  $effect(() => {
    if (auth.unlocked !== previousUnlocked) {
      previousUnlocked = auth.unlocked;
      if (auth.unlocked && isTauri) {
        loadQueue();
      }
    }
  });

  function formatBytes(bytes: number): string {
    if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
    if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
    if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(0)} KB`;
    return `${bytes} B`;
  }
</script>

{#if systemLoading}
  <div class="aether-loader">
    <div class="aether-loader__ring"></div>
    <p class="aether-loader__text">Contacting the local vault…</p>
  </div>
{:else}
  <CinematicLockScreen
    configured={auth.configured}
    unlocked={auth.unlocked}
    biometricAvailable={auth.biometric_available}
    failedAttempts={auth.failed_attempts}
    retryAfterSeconds={auth.retry_after_seconds}
    loading={systemLoading}
    error={queueError}
    preview={!isTauri}
    onEnrollAttempt={async (password: string) => {
      await invoke<AuthStatus>("enroll_password", { password });
      auth = await invoke<AuthStatus>("auth_status");
    }}
    onUnlockAttempt={async (password: string) => {
      await invoke<AuthStatus>("unlock_with_password", { password });
      auth = await invoke<AuthStatus>("auth_status");
    }}
    onUnlockBiometricAttempt={async () => {
      await invoke<AuthStatus>("unlock_with_biometric");
      auth = await invoke<AuthStatus>("auth_status");
    }}
  >
    {#snippet children()}
      <div class="app-shell">
        <header class="app-header">
          <div class="app-header__left">
            <div class="app-header__logo" aria-hidden="true"></div>
            <div>
              <h1 class="app-header__title">AETHER-STREAM</h1>
              <p class="app-header__status">
                {#if sysInfo}
                  {sysInfo.transport} · {sysInfo.persistence} · {sysInfo.encryption} · telemetry {sysInfo.telemetry ? "on" : "off"}
                {:else}
                  HTTP/3-first · encrypted queue · zero telemetry
                {/if}
              </p>
            </div>
          </div>
          <div class="app-header__actions">
            <button class="aether-btn aether-btn--ghost app-header__btn" type="button" onclick={togglePalette} aria-label="Open command palette">
              Command palette
            </button>
            <button class="aether-btn aether-btn--primary app-header__btn" type="button" onclick={openTransfer}>
              New transfer
            </button>
            <button class="aether-btn aether-btn--ghost" type="button" onclick={lockVault} title="Lock the vault (requires passphrase again)">
              Lock vault
            </button>
          </div>
        </header>

        {#if !isTauri}
          <div role="status" class="aether-alert aether-alert--info" style="margin: 0 1rem 1rem;">
            Preview mode: the Tauri backend is not attached, so transfers cannot actually run. Buttons log to the console.
          </div>
        {/if}

        {#if queueError}
          <div role="alert" class="aether-alert aether-alert--error app-banner">
            <span>{queueError}</span>
            <button class="aether-btn aether-btn--ghost" type="button" onclick={() => queueError = null}>Dismiss</button>
          </div>
        {/if}

        <main class="app-main">
          {#if downloads.length === 0 && queueError === null}
            <div class="aether-empty">
              <h2 class="aether-empty__title">No transfers yet</h2>
              <p class="aether-empty__text">Add a URL to begin. Every byte shown below comes from the local engine, never from demo data.</p>
              <div style="display: flex; gap: 0.75rem; justify-content: center;">
                <button class="aether-btn aether-btn--primary" style="width: auto;" type="button" onclick={openTransfer}>Start a new transfer</button>
                <button class="aether-btn aether-btn--ghost" style="width: auto;" type="button" onclick={openImport}>Import URLs</button>
              </div>
            </div>
          {:else}
            <section class="app-grid" aria-label="Download queue">
              {#each downloads as download (download.id)}
                <CinematicDownloadCard
                  download={download}
                  onPause={handlePause}
                  onCancel={handleCancel}
                  onReveal={handleReveal}
                />
              {/each}
            </section>
          {/if}
        </main>
      </div>
    {/snippet}
  </CinematicLockScreen>
{/if}

{#if transferOpen}
  <div class="aether-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="transfer-title" onclick={(e) => e.target === e.currentTarget && closeTransfer()}>
    <div class="aether-modal">
      <div class="aether-modal__header">
        <h2 id="transfer-title" class="aether-modal__title">New transfer</h2>
        <button class="aether-btn aether-btn--ghost" style="width: auto;" type="button" onclick={closeTransfer} aria-label="Close">✕</button>
      </div>
      <div class="aether-modal__body">
        <label class="aether-label">
          <span class="aether-label__text">Source URL</span>
          <input class="aether-input" type="url" placeholder="https://example.com/file.zip" bind:value={tfUrl} disabled={systemLoading} />
        </label>
        <label class="aether-label" style="margin-top: 1rem;">
          <span class="aether-label__text">Destination path</span>
          <input class="aether-input" type="text" placeholder="~/Downloads/file.zip" bind:value={tfDest} disabled={systemLoading} />
        </label>
        <p class="aether-hint" style="margin-top: 0.5rem; text-align: left;">Use an absolute path for certainty. Relative paths resolve according to your platform conventions.</p>
        {#if submitError}
          <div role="alert" class="aether-alert aether-alert--error" style="margin-top: 1rem;">{submitError}</div>
        {/if}
      </div>
      <div class="aether-modal__footer">
        <button class="aether-btn aether-btn--ghost" style="width: auto;" type="button" onclick={closeTransfer}>Cancel</button>
        <button class="aether-btn aether-btn--primary" style="width: auto;" type="button" onclick={submitTransfer} disabled={!tfUrl.trim() || !tfDest.trim()}>Start transfer</button>
      </div>
    </div>
  </div>
{/if}

{#if importOpen}
  <div class="aether-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="import-title" onclick={(e) => e.target === e.currentTarget && closeImport()}>
    <div class="aether-modal">
      <div class="aether-modal__header">
        <h2 id="import-title" class="aether-modal__title">Import transfers</h2>
        <button class="aether-btn aether-btn--ghost" style="width: auto;" type="button" onclick={closeImport} aria-label="Close">✕</button>
      </div>
      <div class="aether-modal__body">
        <label class="aether-label">
          <span class="aether-label__text">One URL per line</span>
          <textarea class="aether-input" placeholder="https://example.com/one.zip&#10;https://example.com/two.tar.zst" rows={8} bind:value={importText} disabled={systemLoading} style="resize: vertical;"></textarea>
        </label>
        <label class="aether-label" style="margin-top: 1rem;">
          <span class="aether-label__text">Base destination folder</span>
          <input class="aether-input" type="text" bind:value={importDest} disabled={systemLoading} />
        </label>
        {#if importResult}
          <pre class="aether-alert aether-alert--info" style="margin-top: 1rem; white-space: pre-wrap; font-family: ui-monospace, monospace; font-size: 0.775rem; max-height: 200px; overflow: auto;">{importResult}</pre>
        {/if}
      </div>
      <div class="aether-modal__footer">
        <button class="aether-btn aether-btn--ghost" style="width: auto;" type="button" onclick={closeImport}>Close</button>
        <button class="aether-btn aether-btn--primary" style="width: auto;" type="button" onclick={submitImport} disabled={!importText.trim()}>Enqueue all</button>
      </div>
    </div>
  </div>
{/if}

{#if paletteOpen}
  <div class="aether-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="palette-title" onclick={(e) => e.target === e.currentTarget && (paletteOpen = false)}>
    <div class="aether-modal" style="max-width: 420px;">
      <div class="aether-modal__header">
        <h2 id="palette-title" class="aether-modal__title">Command palette</h2>
        <button class="aether-btn aether-btn--ghost" style="width: auto;" type="button" onclick={() => paletteOpen = false} aria-label="Close">✕</button>
      </div>
      <div class="aether-modal__body" style="display: grid; gap: 0.5rem;">
        <button class="aether-btn aether-btn--ghost" style="justify-content: flex-start;" type="button" onclick={openTransfer}>Start a new transfer</button>
        <button class="aether-btn aether-btn--ghost" style="justify-content: flex-start;" type="button" onclick={openImport}>Import URLs…</button>
        <button class="aether-btn aether-btn--ghost" style="justify-content: flex-start;" type="button" onclick={exportQueue}>Export queue (JSON)</button>
        <button class="aether-btn aether-btn--ghost" style="justify-content: flex-start;" type="button" onclick={() => { copyDiagnostics(); paletteOpen = false; }}>Copy diagnostics</button>
        <button class="aether-btn aether-btn--ghost" style="justify-content: flex-start;" type="button" onclick={() => { aboutOpen = true; paletteOpen = false; }}>About AETHER-STREAM</button>
        <div style="height: 1px; background: rgba(255,255,255,0.06); margin: 0.25rem 0;"></div>
        <button class="aether-btn aether-btn--danger" style="justify-content: flex-start;" type="button" onclick={lockVault}>Lock vault</button>
      </div>
    </div>
  </div>
{/if}

{#if aboutOpen}
  <div class="aether-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="about-title" onclick={(e) => e.target === e.currentTarget && (aboutOpen = false)}>
    <div class="aether-modal" style="max-width: 460px;">
      <div class="aether-modal__header">
        <h2 id="about-title" class="aether-modal__title">About AETHER-STREAM</h2>
        <button class="aether-btn aether-btn--ghost" style="width: auto;" type="button" onclick={() => aboutOpen = false} aria-label="Close">✕</button>
      </div>
      <div class="aether-modal__body">
        <p style="margin: 0 0 0.75rem; color: #cbd5e1; line-height: 1.55;">
          A privacy-first, local-first download and data-ingestion engine. HTTP/3-first segmented transport, an Argon2id-gated encrypted SQLCipher queue (key held in the OS keychain), and zero telemetry.
        </p>
        <ul style="margin: 0; padding-left: 1.1rem; color: #94a3b8; font-size: 0.85rem; line-height: 1.6;">
          <li>Queue rows you see here come from the local database and live engine events — no mock data remains.</li>
          <li>Pause today performs a tagged cancel and re-enqueues on resume (restarts from byte 0 until checkpoint/resume lands in ROADMAP Phase 3).</li>
          <li>No downloads leave this machine unless you explicitly enqueue a cloud destination.</li>
        </ul>
      </div>
      <div class="aether-modal__footer">
        <button class="aether-btn aether-btn--primary" style="width: auto;" type="button" onclick={() => aboutOpen = false}>Close</button>
      </div>
    </div>
  </div>
{/if}

<motion.div
  class="aether-corner-mark"
  initial={{ opacity: 0 }}
  animate={{ opacity: 1 }}
  transition={{ duration: 0.8, delay: 0.3 }}
>
  v0.1.0 · {isTauri ? "native shell attached" : "browser preview"}
</motion.div>

<div class="aether-scanline" aria-hidden="true"></div>

<style>
  .aether-loader {
    position: fixed;
    inset: 0;
    display: grid;
    place-items: center;
    background: radial-gradient(1200px 700px at 50% -20%, rgba(103, 232, 249, 0.08), transparent 55%), linear-gradient(180deg, #080a0f, #0d1119);
  }
  .aether-loader__ring {
    width: 56px; height: 56px; border-radius: 50%;
    border: 3px solid rgba(103, 232, 249, 0.15);
    border-top-color: rgba(103, 232, 249, 0.85);
    animation: spin 1s linear infinite;
    margin-bottom: 1rem;
  }
  .aether-loader__text { color: #94a3b8; font-size: 0.9rem; letter-spacing: 0.05em; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .app-shell { min-height: 100vh; display: flex; flex-direction: column; }
  .app-header {
    display: flex; align-items: center; justify-content: space-between; gap: 1rem;
    padding: 1rem 1.25rem; border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    background: rgba(13, 17, 25, 0.55); backdrop-filter: blur(12px); position: sticky; top: 0; z-index: 10;
  }
  .app-header__left { display: flex; align-items: center; gap: 0.9rem; min-width: 0; }
  .app-header__logo { width: 34px; height: 34px; border-radius: 10px; flex-shrink: 0;
    background: radial-gradient(circle at 30% 30%, rgba(103, 232, 249, 0.9), rgba(34, 211, 238, 0.6) 60%, rgba(6, 182, 212, 0.75));
    box-shadow: 0 0 20px rgba(103, 232, 249, 0.35); }
  .app-header__title { margin: 0; font-size: 1rem; font-weight: 700; letter-spacing: -0.02em; color: #f1f5f9; }
  .app-header__status { margin: 0.1rem 0 0; font-size: 0.7rem; color: #64748b; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.05em; text-transform: uppercase; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 60vw; }
  .app-header__actions { display: flex; align-items: center; gap: 0.6rem; }
  .app-header__btn { width: auto; padding: 0.5rem 0.85rem; font-size: 0.8rem; }
  .app-main { flex: 1; padding: 1.25rem; display: grid; align-content: start; }
  .app-grid { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); }
  .app-banner { margin: 0 1.25rem 1rem; }
  .aether-corner-mark {
    position: fixed; bottom: 0.6rem; right: 0.75rem; z-index: 2000;
    font-size: 0.625rem; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    letter-spacing: 0.08em; text-transform: uppercase; color: #475569;
  }
  .aether-scanline {
    position: fixed; inset: 0; pointer-events: none; z-index: 3000;
    background: repeating-linear-gradient(0deg, rgba(255,255,255,0.015) 0px, rgba(255,255,255,0.015) 1px, transparent 1px, transparent 3px);
    mix-blend-mode: overlay; opacity: 0.35;
  }
  @media (prefers-reduced-motion: reduce) {
    .aether-loader__ring { animation-duration: 2s; }
    .aether-scanline { display: none; }
  }
  @media (max-width: 700px) {
    .app-header { flex-direction: column; align-items: stretch; }
    .app-header__actions { justify-content: stretch; }
    .app-header__btn { flex: 1; }
  }
</style>
