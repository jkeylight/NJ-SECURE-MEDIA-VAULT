/**
 * REGRESSION SUITE — hardening guarantees that must never erode.
 *
 * These tests scan the actual source tree. If any fails, a security property
 * has silently regressed and the commit MUST NOT be merged:
 *   1. No hardcoded credentials, backdoors, or silent auto-login anywhere.
 *   2. No fixed-salt key derivation (master key must use a per-vault salt).
 *   3. No plaintext secrets reaching logs (production source must use the
 *      redacting logger; bare console.* is banned from src/main).
 */
import * as fs from 'fs';
import * as path from 'path';

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const EXCLUDE = [/__tests__/, /__mocks__/, /node_modules/, /dist/, /release/, /\.git/];

function shouldScan(file: string): boolean {
  return !EXCLUDE.some((p) => p.test(file)) && /\.(ts|tsx|js|jsx)$/.test(file);
}

function* walk(dir: string): IterableIterator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!EXCLUDE.some((p) => p.test(full))) yield* walk(full);
    } else if (shouldScan(full)) {
      yield full;
    }
  }
}

interface Hit { file: string; line: number; desc: string }

describe('Security regression scans', () => {
  let files: string[];

  beforeAll(() => {
    files = Array.from(walk(PROJECT_ROOT));
    expect(files.length).toBeGreaterThan(20); // sanity: we actually scanned something
  });

  it('contains no hardcoded credentials, backdoors, or fixed salts', () => {
    const patterns = [
      { re: /['"`]21-12-1974['"`]/, desc: 'hardcoded master password "21-12-1974"' },
      { re: /\bHARDCODED_MASTER_PASSWORD\b/i, desc: 'HARDCODED_MASTER_PASSWORD identifier' },
      { re: /\bautoLogin\s*\(\s*\)/, desc: 'autoLogin() silent credential use' },
      { re: /\bnj-secure-media-vault-salt\b/i, desc: 'fixed PBKDF2 salt string' },
      { re: /["']password["']\s*:\s*["'][^"']{4,}["']/i, desc: 'possible literal password value' },
    ];
    const hits: Hit[] = [];
    for (const file of files) {
      if (/secrets\.test\.ts$/.test(file)) continue; // this file defines the patterns
      const lines = fs.readFileSync(file, 'utf-8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        for (const { re, desc } of patterns) {
          if (re.test(lines[i])) hits.push({ file, line: i + 1, desc });
        }
      }
    }
    expect(hits).toEqual([]);
  });


  it('does not leak secrets via bare console.* in main-process source', () => {
    const hits: Hit[] = [];
    const logPattern = /\bconsole\.(log|error|warn|info|debug|trace)\s*\(/;
    for (const file of files) {
      if (!/src[/\\]main[/\\]/.test(file)) continue; // renderer uses UI toasts
      if (/utils[/\\]logger\.ts$/.test(file)) continue; // intentional console redactor

      const lines = fs.readFileSync(file, 'utf-8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (logPattern.test(lines[i])) {
          hits.push({ file, line: i + 1, desc: 'bare console.* in src/main (use redacting logger)' });
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it('contains no suspicious default-credential identifiers', () => {
    const re = /(defaultPassword|DEFAULT_PASSWORD|fallbackPassword|testPassword|guestPassword)/i;
    const hits: Hit[] = [];
    for (const file of files) {
      if (/secrets\.test\.ts$/.test(file)) continue;
      const lines = fs.readFileSync(file, 'utf-8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) hits.push({ file, line: i + 1, desc: 'suspicious default credential' });
      }
    }
    expect(hits).toEqual([]);
  });

  it('lists no files outside the scanned source tree', () => {
    // Defensive: the scanner must only touch intended sources.
    for (const f of files) {
      // PROJECT_ROOT is src/; verify no file escapes above it.
      expect(path.relative(PROJECT_ROOT, f).startsWith('..')).toBe(false);
    }
  });
});
