import * as argon2 from 'argon2';
import * as crypto from 'crypto';
import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';

import { EncryptionManager } from './encryption';
import { DatabaseManager } from '../database/init';
import { logger } from '../utils/logger';

/**
 * AUTH — NO HARDCODED CREDENTIALS.
 *
 * The master password is ALWAYS chosen by the user during first-run enrollment.
 * There is no default, backdoor, or test password in this build. Any vault found
 * without an enrollment record presents the enrollment screen, nothing else.
 *
 * Key derivation follows the advertised design: per-user, randomly salted Argon2id.
 *   - passwordHash : Argon2id verifier (for CHECKING a submitted password)
 *   - salt         : unique 32-byte per-vault salt, stored alongside the verifier
 *   - masterKey    : Argon2id(password, salt) raw 32-byte output = AES-256 key
 * The same salt is restored during BIP39 recovery so derived keys remain identical.
 */

interface AuthDataV2 {
  version: 2;
  passwordHash: string;                                  // Argon2id verifier ONLY
  salt: string;                                          // base64(32-byte random salt) for key derivation
  keyParams: { memoryCost: number; timeCost: number; parallelism: number };
  enrolledAt: number;
  lastLogin?: number;
}

// Argon2id parameters for the VERIFICATION hash.
const HASH_PARAMS = { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 4 } as const;
// Argon2id parameters for MASTER KEY derivation (salted). Identical memory/time costs.
const KEY_PARAMS  = { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 4 } as const;

const SALT_LENGTH = 32;       // bytes — uniqueness domain for key derivation
const KEY_LENGTH  = 32;       // bytes — AES-256
const MIN_PASSWORD_LENGTH = 12;
const AUTH_FILE = 'auth.json';

export class AuthManager {
  private static instance: AuthManager;

  private authData: AuthDataV2 | null = null;
  private isAuthenticated = false;
  private failedAttempts = 0;
  private readonly MAX_ATTEMPTS = 5;
  private readonly LOCKOUT_DURATION = 30 * 60 * 1000; // 30 minutes
  private lockoutUntil = 0;
  private loaded = false;

  private constructor() {
    this.loadAuthSync();
  }

  static getInstance(): AuthManager {
    if (!AuthManager.instance) {
      AuthManager.instance = new AuthManager();
    }
    return AuthManager.instance;
  }

  private getVaultPath(): string {
    return path.join(app.getPath('userData'), 'vault');
  }

  private getAuthFilePath(): string {
    return path.join(this.getVaultPath(), AUTH_FILE);
  }

  private loadAuthSync(): void {
    try {
      const authFile = this.getAuthFilePath();
      if (fs.existsSync(authFile)) {
        const raw = JSON.parse(fs.readFileSync(authFile, 'utf-8')) as unknown;
        if (this.isAuthDataV2(raw)) {
          this.authData = raw;
        } else {
          // Legacy/unversioned auth file (e.g. from a pre-hardening build): refuse silent
          // migration because v1 had no per-vault salt and its keys cannot be recovered.
          logger.warn('Legacy auth.json detected without per-vault salt; fresh enrollment required for security.');
        }
      }
    } catch (err: any) {
      logger.error('Failed to load auth data:', this.redactError(err));
    } finally {
      this.loaded = true;
    }
  }

  private isAuthDataV2(raw: unknown): raw is AuthDataV2 {
    return (
      typeof raw === 'object' &&
      raw !== null &&
      'version' in raw &&
      (raw as any).version === 2 &&
      typeof (raw as any).passwordHash === 'string' &&
      typeof (raw as any).salt === 'string'
    );
  }

  /**
   * Is a master password already enrolled? Drives first-run UI.
   * Returns false until the enrollment file has been loaded OR no file exists.
   */
  isEnrolled(): boolean {
    return this.loaded && !!this.authData?.passwordHash;
  }

  /**
   * FIRST-RUN ENROLLMENT. Create a brand-new vault guarded by a USER-CHOSEN
   * master password. Derives BOTH the Argon2id verifier and the salted-Argon2id
   * AES-256 master key in one call, and wires the key into DB encryption.
   */
  async enroll(password: string): Promise<void> {
    if (this.isEnrolled()) {
      throw new Error('Vault is already enrolled');
    }
    this.validatePassword(password);

    const salt = crypto.randomBytes(SALT_LENGTH);

    // Verifier: lets us CHECK future passwords without exposing the key material.
    const passwordHash = await argon2.hash(password, HASH_PARAMS);

    // Master key: salted Argon2id, raw 32-byte output used DIRECTLY as the AES-256 key.
    const masterKey = (await argon2.hash(password, {
      ...KEY_PARAMS,
      salt,
      raw: true,
    })) as unknown as Buffer;

    this.authData = {
      version: 2,
      passwordHash,
      salt: salt.toString('base64'),
      keyParams: { ...KEY_PARAMS },
      enrolledAt: Date.now(),
    };

    await this.saveAuthData();
    await this.setMasterKey(masterKey);
  }

  private validatePassword(password: string): void {
    if (typeof password !== 'string' || password.length === 0) {
      throw new Error('Master password is required');
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`Master password must be at least ${MIN_PASSWORD_LENGTH} characters`);
    }
  }

  /**
   * Authenticate an already-enrolled user. NEVER auto-enrolls, NEVER accepts a
   * default credential. Wrong-password attempts are rate-limited with lockout.
   */
  async authenticate(password: string): Promise<boolean> {
    if (Date.now() < this.lockoutUntil) {
      throw new Error(`Account locked. Try again in ${Math.ceil((this.lockoutUntil - Date.now()) / 60000)} minutes`);
    }

    if (!this.isEnrolled()) {
      throw new Error('Vault not enrolled. Please create a master password.');
    }

    const isValid = await argon2.verify(this.authData!.passwordHash, password);

    if (isValid) {
      this.failedAttempts = 0;
      this.isAuthenticated = true;
      this.authData!.lastLogin = Date.now();
      await this.saveAuthData();

      // Derive the EXACT same master key using the salt stored at enrollment.
      const masterKey = (await argon2.hash(password, {
        ...KEY_PARAMS,
        salt: Buffer.from(this.authData!.salt, 'base64'),
        raw: true,
      })) as unknown as Buffer;
      await this.setMasterKey(masterKey);
      return true;
    }

    this.failedAttempts++;
    if (this.failedAttempts >= this.MAX_ATTEMPTS) {
      this.lockoutUntil = Date.now() + this.LOCKOUT_DURATION;
      this.failedAttempts = 0;
      throw new Error('Too many failed attempts. Account locked for 30 minutes');
    }

    throw new Error(`Invalid password. ${this.MAX_ATTEMPTS - this.failedAttempts} attempts remaining`);
  }

  /**
   * Restore the password verifier + salt from a BIP39 recovery blob. Storing the
   * salt alongside the hash is essential: without it, post-recovery key derivation
   * would produce a different AES key and the vault would be permanently unreadable.
   */
  async resetMasterPassword(passwordHash: string, salt: string): Promise<void> {
    if (!this.authData) {
      throw new Error('Vault not enrolled');
    }
    this.authData.passwordHash = passwordHash;
    this.authData.salt = salt;
    await this.saveAuthData();
  }

  isLoggedIn(): boolean {
    return this.isAuthenticated;
  }

  isLockedOut(): boolean {
    return Date.now() < this.lockoutUntil;
  }

  logout(): void {
    this.isAuthenticated = false;
    this.failedAttempts = 0;
    EncryptionManager.getInstance().clearMasterKey();
    DatabaseManager.getInstance().clearDatabaseEncryptionKey();
  }

  getMasterPasswordHash(): string | null {
    return this.authData?.passwordHash ?? null;
  }

  getKeyParams(): { memoryCost: number; timeCost: number; parallelism: number } | null {
    return this.authData?.keyParams ?? null;
  }

  /** Return the stored verifier + salt as a pair. Used by the recovery flow so that
   *  post-recovery key derivation reproduces the identical master key. */
  getAuthCredentials(): { passwordHash: string; salt: string } | null {
    if (!this.authData) return null;
    return { passwordHash: this.authData.passwordHash, salt: this.authData.salt };
  }

  private async setMasterKey(masterKey: Buffer): Promise<void> {
    // Wire the derived AES-256 key into the encryption and database layers.
    EncryptionManager.getInstance().setMasterKey(masterKey);
    DatabaseManager.getInstance().setDatabaseEncryptionKey(masterKey);
  }

  private async saveAuthData(): Promise<void> {
    const vaultPath = this.getVaultPath();
    if (!fs.existsSync(vaultPath)) {
      fs.mkdirSync(vaultPath, { recursive: true });
    }
    fs.writeFileSync(this.getAuthFilePath(), JSON.stringify(this.authData, null, 2));
  }

  private redactError(err: unknown): string {
    const msg = String((err as Error)?.message ?? err);
    return msg.replace(/["']?[A-Za-z0-9+/]{20,}={0,2}["']?/g, '[REDACTED]');
  }
}
