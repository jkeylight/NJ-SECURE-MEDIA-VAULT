<script lang="ts">
  import { motion } from "@humanspeak/svelte-motion";

  interface Props {
    configured?: boolean;
    unlocked?: boolean;
    biometricAvailable?: boolean;
    failedAttempts?: number;
    retryAfterSeconds?: number;
    loading?: boolean;
    error?: string | null;
    preview?: boolean;
    onEnrollAttempt: (password: string) => Promise<void>;
    onUnlockAttempt: (password: string) => Promise<void>;
    onUnlockBiometricAttempt: () => Promise<void>;
  }

  let {
    configured = false,
    unlocked = false,
    biometricAvailable = false,
    failedAttempts = 0,
    retryAfterSeconds = 0,
    loading: incomingLoading = false,
    error: incomingError = null,
    preview = false,
    onEnrollAttempt,
    onUnlockAttempt,
    onUnlockBiometricAttempt,
  }: Props = $props();

  let passphrase = $state("");
  let confirm = $state("");
  let agreeTerms = $state(false);
  let localError = $state<string | null>(null);
  let busy = $state(false);

  const prefersReducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const externalError = $derived(incomingError);
  const effectiveError = $derived(localError ?? externalError);
  const lockedOut = $derived(failedAttempts >= 5 && retryAfterSeconds > 0);
  const attemptsRemaining = $derived(Math.max(0, 5 - failedAttempts));

  function clearLocal() {
    localError = null;
  }

  function errorMessage(e: unknown): string {
    if (e instanceof Error) return e.message;
    if (e !== null && typeof e === "object" && "message" in e) {
      const message = (e as Record<string, unknown>).message;
      return typeof message === "string" ? message : String(e);
    }
    return String(e);
  }

  async function handleEnroll(event: Event) {
    event.preventDefault();
    clearLocal();
    if (passphrase.length < 10) {
      localError = "Vault passphrase must be at least 10 characters.";
      return;
    }
    if (passphrase !== confirm) {
      localError = "The two passphrases do not match.";
      return;
    }
    if (!agreeTerms) {
      localError = "Confirm the recovery statement to continue.";
      return;
    }
    busy = true;
    try {
      await onEnrollAttempt(passphrase);
      passphrase = "";
      confirm = "";
      agreeTerms = false;
    } catch (e) {
      localError = errorMessage(e);
    } finally {
      busy = false;
    }
  }

  async function handleUnlock(event: Event) {
    event.preventDefault();
    clearLocal();
    if (!passphrase.trim()) {
      localError = "Enter your vault passphrase.";
      return;
    }
    busy = true;
    try {
      await onUnlockAttempt(passphrase);
      passphrase = "";
    } catch (e) {
      localError = errorMessage(e);
    } finally {
      busy = false;
    }
  }

  async function handleBiometric() {
    clearLocal();
    busy = true;
    try {
      await onUnlockBiometricAttempt();
    } catch (e) {
      localError = errorMessage(e);
    } finally {
      busy = false;
    }
  }
</script>

{#if unlocked}
  {@render children?.()}
{:else}
  <motion.div
    class="aether-lockscreen"
    initial={{ opacity: 0 }}
    animate={{ opacity: 1 }}
    transition={{ duration: prefersReducedMotion ? 0 : 0.6, ease: [0.22, 1, 0.36, 1] }}
  >
    <div class="aether-lockscreen__backdrop"></div>
    <div class="aether-lockscreen__gradient aether-lockscreen__gradient--top"></div>
    <div class="aether-lockscreen__gradient aether-lockscreen__gradient--bottom"></div>

    <main class="aether-lockscreen__panel" aria-modal="true" role="dialog">
      <header class="aether-lockscreen__brand">
        <div class="aether-lockscreen__logo" aria-hidden="true"></div>
        <h1 class="aether-lockscreen__title">AETHER-STREAM</h1>
        <p class="aether-lockscreen__subtitle">
          {#if configured}
            Your queue vault is locked. Authenticate to continue this session.
          {:else}
            Local-first download engine. Create a vault passphrase to begin.
          {/if}
        </p>
        {#if preview}
          <span class="aether-lockscreen__preview">Preview mode — no Tauri backend attached</span>
        {/if}
      </header>

      {#if effectiveError}
        <div role="alert" class="aether-lockscreen__error">{effectiveError}</div>
      {/if}

      {#if lockedOut}
        <section class="aether-lockscreen__lockout" aria-live="polite">
          <p class="aether-lockscreen__lockout-title">Too many failed attempts</p>
          <p class="aether-lockscreen__lockout-body">
            The vault is sealed for
            <strong>{retryAfterSeconds} second{retryAfterSeconds === 1 ? "" : "s"}</strong>.
            Further guesses are blocked to protect the encrypted queue.
          </p>
        </section>
      {:else if configured}
        <form class="aether-lockscreen__form" onsubmit={handleUnlock} aria-label="Unlock vault">
          <label class="aether-field">
            <span class="aether-field__label">Vault passphrase</span>
            <input
              class="aether-field__input"
              type="password"
              placeholder="Enter passphrase"
              autocomplete="current-password"
              disabled={busy || lockedOut}
              bind:value={passphrase}
            />
          </label>
          <button
            class="aether-btn aether-btn--primary"
            type="submit"
            disabled={busy || !passphrase.trim() || lockedOut}
          >
            {#if busy}Unlocking…{:else}Unlock vault{/if}
          </button>
          {#if biometricAvailable}
            <button
              class="aether-btn aether-btn--ghost"
              type="button"
              onclick={handleBiometric}
              disabled={busy || lockedOut}
            >
              Unlock with biometrics
            </button>
          {/if}
          {#if failedAttempts > 0 && !lockedOut}
            <p class="aether-hint">
              {attemptsRemaining} attempt{attemptsRemaining === 1 ? "" : "s"} remaining before temporary lockout.
            </p>
          {/if}
        </form>
      {:else}
        <form class="aether-lockscreen__form" onsubmit={handleEnroll} aria-label="Create vault passphrase">
          <label class="aether-field">
            <span class="aether-field__label">Vault passphrase</span>
            <input
              class="aether-field__input"
              type="password"
              placeholder="At least 10 characters"
              autocomplete="new-password"
              disabled={busy}
              bind:value={passphrase}
            />
          </label>
          <label class="aether-field">
            <span class="aether-field__label">Confirm passphrase</span>
            <input
              class="aether-field__input"
              type="password"
              placeholder="Re-enter passphrase"
              autocomplete="new-password"
              disabled={busy}
              bind:value={confirm}
            />
          </label>
          <label class="aether-checkbox">
            <input type="checkbox" disabled={busy} bind:checked={agreeTerms} />
            <span>I understand that losing this passphrase means permanent loss of the encrypted queue. No recovery key is stored.</span>
          </label>
          <button
            class="aether-btn aether-btn--primary"
            type="submit"
            disabled={busy || passphrase.length < 10 || passphrase !== confirm || !agreeTerms}
          >
            {#if busy}Creating vault…{:else}Create vault passphrase{/if}
          </button>
          <p class="aether-hint">Argon2id verifier only. No telemetry, no cloud, no password recovery.</p>
        </form>
      {/if}
    </main>
  </motion.div>
{/if}

<style>
  .aether-lockscreen {
    position: fixed;
    inset: 0;
    z-index: 9999;
    display: grid;
    place-items: center;
    overflow: hidden;
  }
  .aether-lockscreen__backdrop {
    position: absolute;
    inset: 0;
    background: linear-gradient(180deg, #080a0f 0%, #0d1119 100%);
  }
  .aether-lockscreen__gradient {
    position: absolute;
    border-radius: 50%;
    filter: blur(80px);
    opacity: 0.35;
    pointer-events: none;
  }
  .aether-lockscreen__gradient--top {
    width: 520px;
    height: 520px;
    background: rgba(103, 232, 249, 0.14);
    top: -160px;
    right: -120px;
  }
  .aether-lockscreen__gradient--bottom {
    width: 420px;
    height: 420px;
    background: rgba(167, 139, 250, 0.12);
    bottom: -140px;
    left: -100px;
  }
  .aether-lockscreen__panel {
    position: relative;
    z-index: 1;
    width: 100%;
    max-width: 440px;
    padding: 2rem 1.75rem;
    margin: 1rem;
    border-radius: 1.25rem;
    border: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(13, 17, 25, 0.85);
    backdrop-filter: blur(24px);
    box-shadow: 0 25px 80px -30px rgba(0, 0, 0, 0.95);
  }
  .aether-lockscreen__brand {
    text-align: center;
    margin-bottom: 1.5rem;
  }
  .aether-lockscreen__logo {
    width: 56px;
    height: 56px;
    margin: 0 auto 0.9rem;
    border-radius: 14px;
    background: radial-gradient(circle at 30% 30%, rgba(103, 232, 249, 0.9), rgba(34, 211, 238, 0.6) 60%, rgba(6, 182, 212, 0.75));
    box-shadow: 0 0 30px rgba(103, 232, 249, 0.45), inset 0 0 20px rgba(255, 255, 255, 0.2);
  }
  .aether-lockscreen__title {
    margin: 0;
    font-size: 1.4rem;
    font-weight: 600;
    letter-spacing: -0.02em;
    background: linear-gradient(180deg, #ffffff, #94a3b8);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
    background-clip: text;
  }
  .aether-lockscreen__subtitle {
    margin: 0.5rem 0 0;
    font-size: 0.85rem;
    color: #94a3b8;
    line-height: 1.5;
  }
  .aether-lockscreen__preview {
    display: inline-block;
    margin-top: 0.6rem;
    font-size: 0.7rem;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    text-transform: uppercase;
    letter-spacing: 0.1em;
    color: #67e8f9;
    background: rgba(103, 232, 249, 0.10);
    padding: 0.25rem 0.6rem;
    border-radius: 9999px;
    border: 1px solid rgba(103, 232, 249, 0.25);
  }
  .aether-lockscreen__error {
    margin: 0 0 1.25rem;
    padding: 0.75rem 0.9rem;
    border-radius: 0.75rem;
    background: rgba(251, 113, 133, 0.10);
    border: 1px solid rgba(251, 113, 133, 0.35);
    color: #fecdd3;
    font-size: 0.825rem;
    line-height: 1.45;
    text-align: center;
  }
  .aether-lockscreen__lockout {
    text-align: center;
    padding: 0.5rem 0.25rem 1rem;
  }
  .aether-lockscreen__lockout-title {
    margin: 0 0 0.5rem;
    font-size: 1.05rem;
    font-weight: 600;
    color: #fca5a5;
  }
  .aether-lockscreen__lockout-body {
    margin: 0;
    font-size: 0.85rem;
    color: #94a3b8;
    line-height: 1.6;
  }
  .aether-lockscreen__form {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }
  .aether-field {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
  }
  .aether-field__label {
    font-size: 0.775rem;
    font-weight: 500;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: #cbd5e1;
  }
  .aether-field__input {
    width: 100%;
    padding: 0.7rem 0.85rem;
    border-radius: 0.65rem;
    background: rgba(2, 6, 23, 0.6);
    border: 1px solid rgba(255, 255, 255, 0.10);
    color: #f1f5f9;
    font-size: 0.95rem;
    outline: none;
    transition: border-color 160ms ease, box-shadow 160ms ease;
  }
  .aether-field__input:focus {
    border-color: rgba(103, 232, 249, 0.45);
    box-shadow: 0 0 0 3px rgba(103, 232, 249, 0.12);
  }
  .aether-field__input:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .aether-checkbox {
    display: flex;
    gap: 0.55rem;
    align-items: flex-start;
    font-size: 0.8rem;
    color: #cbd5e1;
    line-height: 1.45;
  }
  .aether-checkbox input {
    margin-top: 0.18rem;
    accent-color: #22d3ee;
  }
  @media (prefers-reduced-motion: reduce) {
    .aether-lockscreen__gradient {
      animation: none !important;
    }
  }
</style>
