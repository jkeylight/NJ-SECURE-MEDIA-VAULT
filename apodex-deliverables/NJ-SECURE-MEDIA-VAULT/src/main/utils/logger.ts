import { app } from 'electron';

/**
 * Redacting security logger for NJ-SECURE-MEDIA-VAULT.
 *
 * PRINCIPLE: No secret material may ever reach any log sink (console, file, IPC,
 * renderer). Every logged value passes through a deterministic redaction pipeline.
 *
 * Redacted patterns:
 *   - Base64 key material / long tokens (>= 40 base64 chars, optional padding)
 *   - Hex secrets (>= 40 hex chars)
 *   - password=/token=/secret=/api_key=/Bearer-style credential pairs
 *   - BIP39 mnemonic word runs (12+ lowercase words)
 *   - Absolute vault/userData paths -> <vault>
 *
 * Used throughout src/main so that debugging output cannot leak credentials,
 * even in error paths. Replace console.{log,error,warn} with logger.{info,error,warn}.
 */

const REDACTORS: Array<(s: string) => string> = [
  // Base64-ish key material and long opaque tokens.
  (s) => s.replace(/\b[A-Za-z0-9+/]{40,}={0,2}\b/g, '[REDACTED_KEY]'),
  // Long hex secrets.
  (s) => s.replace(/\b[0-9a-fA-F]{40,}\b/g, '[REDACTED_HEX]'),
  // credential=... and Bearer ... pairs.
  (s) =>
    s.replace(
      /((?:(?:password|passwd|pwd|secret|token|api_?key)\s*[:=]\s*)|(?:bearer|authorization)\s+)([^\s'"]{3,})/gi,
      '$1[REDACTED]'
    ),
  // BIP39-like mnemonic runs: 12+ space-separated lowercase words.
  (s) => s.replace(/(?:^|[\s"'(])(?:[a-z]{3,})(?:\s+[a-z]{3,}){11,}(?=[\s)"'.]|$)/g, '[REDACTED_PHRASE]'),
];

function getUserDataPrefix(): string {
  try {
    return app.getPath('userData');
  } catch {
    return '';
  }
}

function redact(value: unknown): string {
  if (value === null || value === undefined) {
    return String(value);
  }

  let out: string;
  if (typeof value === 'object') {
    try {
      out = JSON.stringify(value);
    } catch {
      out = String(value);
    }
  } else {
    out = String(value);
  }

  for (const fn of REDACTORS) {
    out = fn(out);
  }

  const prefix = getUserDataPrefix();
  if (prefix && prefix.length > 0) {
    out = out.split(prefix).join('<vault>');
  }

  return out;
}

export const logger = {
  debug: (...args: unknown[]): void => {
    console.debug('[SMV]', ...args.map(redact));
  },
  info: (...args: unknown[]): void => {
    console.info('[SMV]', ...args.map(redact));
  },
  warn: (...args: unknown[]): void => {
    console.warn('[SMV]', ...args.map(redact));
  },
  error: (...args: unknown[]): void => {
    console.error('[SMV]', ...args.map(redact));
  },
};
