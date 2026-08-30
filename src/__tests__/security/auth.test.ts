/**
 * Tests for AuthManager (security/auth.ts) — HARDENED BUILD.
 *
 * This build contains NO hardcoded master password. The vault MUST be enrolled
 * with a user-chosen password on first run; there is no default, backdoor, or
 * auto-enrollment. Every test below verifies that contract rather than working
 * around it.
 *
 * Master key derivation: per-user salted Argon2id (a random 32-byte salt is
 * generated at enrollment and stored alongside the Argon2id verifier).
 */
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

const TEST_ROOT = path.join(os.tmpdir(), 'smv-auth-test-' + Math.random().toString(36).slice(2));

// ---- Mocks -----------------------------------------------------------------
jest.mock('electron', () => ({
  app: {
    getPath: jest.fn((name: string) => {
      if (name === 'userData') return TEST_ROOT;
      return os.tmpdir();
    }),
  },
}));

// Shared mock instances — must be the SAME reference returned by every
// getInstance() call so that call-tracking in tests works correctly.
const mockEncInstance = {
  setMasterKey: jest.fn(),
  clearMasterKey: jest.fn(),
  getSessionKey: jest.fn(() => Buffer.alloc(32)),
};
const mockDbInstance = {
  setDatabaseEncryptionKey: jest.fn(),
  clearDatabaseEncryptionKey: jest.fn(),
  getDatabase: jest.fn(),
  encryptDatabase: jest.fn(),
};

jest.mock('../../main/security/encryption', () => ({
  EncryptionManager: {
    getInstance: jest.fn(() => mockEncInstance),
  },
}));

jest.mock('../../main/database/init', () => ({
  DatabaseManager: {
    getInstance: jest.fn(() => mockDbInstance),
  },
}));

import { AuthManager } from '../../main/security/auth';
import { EncryptionManager } from '../../main/security/encryption';
import { DatabaseManager } from '../../main/database/init';

const STRONG_PASSWORD = 'correct-horse-battery-staple-2026!';
const WRONG_PASSWORD = 'entirely-wrong-password-9999';
const WEAK_PASSWORD = 'short';

describe('AuthManager (hardened, no default credentials)', () => {
  let manager: AuthManager;
  const encMock = mockEncInstance as jest.Mocked<any>;
  const dbMock = mockDbInstance as jest.Mocked<any>;
  const authVaultDir = path.join(TEST_ROOT, 'vault');

  beforeAll(() => {
    if (!fs.existsSync(TEST_ROOT)) fs.mkdirSync(TEST_ROOT, { recursive: true });
    if (!fs.existsSync(authVaultDir)) fs.mkdirSync(authVaultDir, { recursive: true });
  });

  afterAll(() => {
    try { fs.rmSync(TEST_ROOT, { recursive: true, force: true }); } catch {}
  });

  beforeEach(() => {
    // Fresh instance per test so enrollment state never leaks between cases.
    (AuthManager as any).instance = undefined;
    const authFile = path.join(authVaultDir, 'auth.json');
    if (fs.existsSync(authFile)) fs.unlinkSync(authFile);
    jest.clearAllMocks();
    // Restore the electron mock in case a previous test overwrote it.
    (require('electron').app.getPath as jest.Mock).mockImplementation((name: string) => {
      if (name === 'userData') return TEST_ROOT;
      return os.tmpdir();
    });
    manager = AuthManager.getInstance();
  });

  afterEach(() => {
    manager.logout();
    (AuthManager as any).instance = undefined;
  });

  describe('Singleton', () => {
    it('returns the same instance', () => {
      expect(AuthManager.getInstance()).toBe(AuthManager.getInstance());
    });
  });

  describe('First-run state: NOTHING is enrolled by default', () => {
    it('reports not enrolled on a pristine vault directory', () => {
      expect(manager.isEnrolled()).toBe(false);
      expect(manager.isLoggedIn()).toBe(false);
    });

    it('REJECTS authentication before enrollment (no auto-enroll, no default credential)', async () => {
      await expect(manager.authenticate(STRONG_PASSWORD)).rejects.toThrow(/not enrolled/i);
      await expect(manager.authenticate('')).rejects.toThrow(/not enrolled/i);
      expect(manager.isLoggedIn()).toBe(false);
    });

    it('refuses to enroll a weak password (< 12 chars)', async () => {
      await expect(manager.enroll(WEAK_PASSWORD)).rejects.toThrow(/at least 12/i);
      expect(manager.isEnrolled()).toBe(false);
    });

    it('refuses empty/null enrollment input', async () => {
      await expect(manager.enroll('')).rejects.toThrow(/required/i);
      // @ts-expect-error deliberate bad input
      await expect(manager.enroll(null)).rejects.toThrow();
    });
  });

  describe('User-driven enrollment', () => {
    it('enrolls a strong user-chosen password and persists verifier + salt', async () => {
      await manager.enroll(STRONG_PASSWORD);

      expect(manager.isEnrolled()).toBe(true);
      expect(manager.isLoggedIn()).toBe(false); // login still explicit

      const authData = JSON.parse(fs.readFileSync(path.join(authVaultDir, 'auth.json'), 'utf-8'));
      expect(authData.version).toBe(2);
      expect(authData.passwordHash).toMatch(/^\$argon2id\$/);
      expect(typeof authData.salt).toBe('string');
      expect(Buffer.from(authData.salt, 'base64').length).toBe(32); // unique per-vault salt
      expect(authData.keyParams.memoryCost).toBeGreaterThan(1000);
    });

    it('derives the master key with salted Argon2id and wires it into DB encryption', async () => {
      await manager.enroll(STRONG_PASSWORD);

      expect(encMock.setMasterKey).toHaveBeenCalledTimes(1);
      expect(dbMock.setDatabaseEncryptionKey).toHaveBeenCalledTimes(1);
      const keyArg = encMock.setMasterKey.mock.calls[0][0];
      expect(Buffer.isBuffer(keyArg)).toBe(true);
      expect(keyArg.length).toBe(32);
    });

    it('cannot enroll twice (single enrollment per vault)', async () => {
      await manager.enroll(STRONG_PASSWORD);
      await expect(manager.enroll(STRONG_PASSWORD)).rejects.toThrow(/already enrolled/i);
    });

    it('uses a UNIQUE salt per enrollment (two vaults -> different hashes for the same password)', async () => {
      // Enroll vault #1 (main)
      await manager.enroll(STRONG_PASSWORD);
      const vaultA = JSON.parse(fs.readFileSync(path.join(authVaultDir, 'auth.json'), 'utf-8'));

      // Switch to a different userData and enroll vault #2
      const otherRoot = path.join(os.tmpdir(), 'smv-auth-other-' + Math.random().toString(36).slice(2));
      fs.mkdirSync(otherRoot, { recursive: true });
      const electronMock = require('electron').app.getPath as jest.Mock;
      electronMock.mockImplementation((name: string) => {
        if (name === 'userData') return otherRoot;
        return os.tmpdir();
      });
      (AuthManager as any).instance = undefined;
      const other = AuthManager.getInstance();
      await other.enroll(STRONG_PASSWORD);
      const vaultB = JSON.parse(fs.readFileSync(path.join(otherRoot, 'vault', 'auth.json'), 'utf-8'));

      expect(vaultA.salt).not.toBe(vaultB.salt);                    // different salts
      expect(vaultA.passwordHash).not.toBe(vaultB.passwordHash);    // therefore different verifiers
      other.logout();
      fs.rmSync(otherRoot, { recursive: true, force: true });
    });
  });

  describe('Post-enrollment authentication', () => {
    beforeEach(async () => {
      await manager.enroll(STRONG_PASSWORD);
    });

    it('accepts the correct user-chosen password', async () => {
      const ok = await manager.authenticate(STRONG_PASSWORD);
      expect(ok).toBe(true);
      expect(manager.isLoggedIn()).toBe(true);
    });

    it('rejects a wrong password with attempts remaining', async () => {
      await expect(manager.authenticate(WRONG_PASSWORD)).rejects.toThrow(/attempts remaining/i);
      expect(manager.isLoggedIn()).toBe(false);
    });

    it('locks out after 5 consecutive failures', async () => {
      for (let i = 0; i < 5; i++) {
        try { await manager.authenticate(WRONG_PASSWORD); } catch {}
      }
      await expect(manager.authenticate(STRONG_PASSWORD)).rejects.toThrow(/locked/i);
    });

    it('resets failed attempts after a successful login', async () => {
      try { await manager.authenticate(WRONG_PASSWORD); } catch {}
      try { await manager.authenticate(WRONG_PASSWORD); } catch {}
      await manager.authenticate(STRONG_PASSWORD);
      // A fresh correct attempt must still succeed (not locked):
      await expect(manager.authenticate(STRONG_PASSWORD)).resolves.toBe(true);
    });

    it('clears the session key on logout', async () => {
      await manager.authenticate(STRONG_PASSWORD);
      expect(manager.isLoggedIn()).toBe(true);
      manager.logout();
      expect(manager.isLoggedIn()).toBe(false);
      expect(encMock.clearMasterKey).toHaveBeenCalled();
      expect(dbMock.clearDatabaseEncryptionKey).toHaveBeenCalled();
    });
  });

  describe('Persistence across manager restarts', () => {
    it('loads an existing enrollment and authenticates with the original password', async () => {
      await manager.enroll(STRONG_PASSWORD);
      const storedHash = manager.getMasterPasswordHash();
      manager.logout();
      (AuthManager as any).instance = undefined;

      const resumed = AuthManager.getInstance();
      expect(resumed.isEnrolled()).toBe(true);
      const ok = await resumed.authenticate(STRONG_PASSWORD);
      expect(ok).toBe(true);
      expect(resumed.getMasterPasswordHash()).toBe(storedHash);
    });
  });

  describe('Security regressions (hardening guarantees)', () => {
    it('never writes the plaintext password to disk', async () => {
      await manager.enroll(STRONG_PASSWORD);
      const raw = fs.readFileSync(path.join(authVaultDir, 'auth.json'), 'utf-8');
      expect(raw).not.toContain(STRONG_PASSWORD);
      // The string "password" may appear only as the key name 'passwordHash'.
      expect(raw).not.toContain(JSON.stringify(STRONG_PASSWORD));
    });
  });
});
