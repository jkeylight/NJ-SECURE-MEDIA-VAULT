import * as bip39 from 'bip39';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';

import { AuthManager } from './auth';
import { EncryptionManager } from './encryption';
import { logger } from '../utils/logger';

/**
 * BIP39 recovery — restores the password verifier AND its per-vault salt so that
 * post-recovery key derivation reproduces the identical AES-256 master key.
 *
 * IMPORTANT: recovery.ts does NOT store or recover the master key itself; it
 * restores the Argon2id verifier + salt. The user then logs in with their
 * remembered password, which deterministically re-derives the same vault key.
 * Phrase semantics:
 *   - Phrase strength: 256 bits of entropy = 32 words (generateMnemonic(256)).
 *   - Single-use: a fresh phrase is issued after every successful recovery,
 *     invalidating the one just used.
 *   - The phrase protects only the verifier blob; the vault data remains
 *     AES-256-GCM encrypted under the master key.
 */
const BACKUP_FILE = 'recovery_backup.enc';
const BACKUP_VERSION = 2;

export class RecoveryManager {
  private static instance: RecoveryManager;
  private authManager: AuthManager;
  private encryptionManager: EncryptionManager;

  private constructor() {
    this.authManager = AuthManager.getInstance();
    this.encryptionManager = EncryptionManager.getInstance();
  }

  static getInstance(): RecoveryManager {
    if (!RecoveryManager.instance) {
      RecoveryManager.instance = new RecoveryManager();
    }
    return RecoveryManager.instance;
  }

  private getVaultPath(): string {
    return path.join(app.getPath('userData'), 'vault');
  }

  private getBackupPath(): string {
    return path.join(this.getVaultPath(), BACKUP_FILE);
  }

  async generateRecoveryPhrase(): Promise<string> {
    // 256 bits of entropy => 24-word mnemonic.
    const mnemonic = bip39.generateMnemonic(256);
    const seed = await bip39.mnemonicToSeed(mnemonic);
    const recoveryKey = crypto.createHash('sha256').update(seed).digest();

    const creds = this.authManager.getAuthCredentials();
    if (!creds || !creds.passwordHash || !creds.salt) {
      throw new Error('Cannot generate recovery phrase: no master password enrolled');
    }

    // Encrypt BOTH the verifier and the salt as one atomic blob. Omitting the salt
    // would break key derivation after recovery (permanent lockout).
    const payload = Buffer.from(
      JSON.stringify({
        version: BACKUP_VERSION,
        passwordHash: creds.passwordHash,
        salt: creds.salt,
      })
    );

    const { encrypted, iv, authTag } = await this.encryptWithKey(payload, recoveryKey);

    const backupData = {
      version: BACKUP_VERSION,
      payload: encrypted.toString('base64'),
      iv: iv.toString('base64'),
      authTag: authTag.toString('base64'),
      createdAt: Date.now(),
    };

    const vaultPath = this.getVaultPath();
    if (!fs.existsSync(vaultPath)) {
      fs.mkdirSync(vaultPath, { recursive: true });
    }

    fs.writeFileSync(this.getBackupPath(), JSON.stringify(backupData, null, 2));
    logger.info('Recovery phrase generated for enrolled vault');

    return mnemonic;
  }

  async recoverWithPhrase(mnemonic: string): Promise<{
    success: boolean;
    newPhrase?: string;
    message: string;
  }> {
    if (!bip39.validateMnemonic(mnemonic)) {
      return { success: false, message: 'Invalid recovery phrase' };
    }

    try {
      const backupPath = this.getBackupPath();
      if (!fs.existsSync(backupPath)) {
        return { success: false, message: 'No recovery backup found' };
      }

      const backupData = JSON.parse(fs.readFileSync(backupPath, 'utf-8'));

      const seed = await bip39.mnemonicToSeed(mnemonic);
      const recoveryKey = crypto.createHash('sha256').update(seed).digest();

      const decrypted = await this.decryptWithKey(
        Buffer.from(backupData.payload, 'base64'),
        Buffer.from(backupData.iv, 'base64'),
        Buffer.from(backupData.authTag, 'base64'),
        recoveryKey
      );

      const blob = JSON.parse(decrypted.toString());
      if (blob.version !== BACKUP_VERSION || !blob.passwordHash || typeof blob.salt !== 'string') {
        return { success: false, message: 'Incompatible recovery backup version' };
      }

      await this.authManager.resetMasterPassword(String(blob.passwordHash), String(blob.salt));

      const newPhrase = await this.generateRecoveryPhrase();

      logger.info('Vault recovered via BIP39 phrase; new single-use phrase issued');

      return {
        success: true,
        newPhrase,
        message: 'Recovery successful. New phrase generated.',
      };
    } catch (error: any) {
      logger.error('Recovery failed:', this.redactError(error));
      return { success: false, message: `Recovery failed: ${error.message}` };
    }
  }

  private async encryptWithKey(data: Buffer, key: Buffer): Promise<{ encrypted: Buffer; iv: Buffer; authTag: Buffer }> {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return { encrypted, iv, authTag };
  }

  private async decryptWithKey(encryptedData: Buffer, iv: Buffer, authTag: Buffer, key: Buffer): Promise<Buffer> {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(encryptedData), decipher.final()]);
  }

  private redactError(err: unknown): string {
    const msg = String((err as Error)?.message ?? err);
    return msg.replace(/["']?[A-Za-z0-9+/]{20,}={0,2}["']?/g, '[REDACTED]');
  }
}
