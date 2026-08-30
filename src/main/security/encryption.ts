import * as crypto from 'crypto';
import * as fs from 'fs';
import { Transform } from 'stream';

/**
 * Encryption engine. AES-256-GCM per-file with per-operation random IVs;
 * file layout [IV 12B][ciphertext][AuthTag 16B].
 *
 * RAM hygiene: the master key is a Node Buffer zeroed on clear(). Note that
 * JS-level wiping (Buffer.fill(0)) is best-effort — V8 may have moved/copied
 * the buffer, so this is NOT a hardware-backed secure wipe. Any claim of
 * "true RAM wiping via sodium-native" has been REMOVED from this build because
 * the guarded-buffer path was never implemented; we keep the explicit fill(0)
 * and document the actual guarantee honestly.
 */
const KEY_LENGTH = 32;

export class EncryptionManager {
  private static instance: EncryptionManager;
  private masterKey: Buffer | null = null;

  private constructor() {}

  static getInstance(): EncryptionManager {
    if (!EncryptionManager.instance) {
      EncryptionManager.instance = new EncryptionManager();
    }
    return EncryptionManager.instance;
  }

  setMasterKey(key: Buffer): void {
    const src = Buffer.isBuffer(key) ? key : Buffer.from(key);
    if (src.length !== KEY_LENGTH) {
      throw new Error(`Master key must be ${KEY_LENGTH} bytes, got ${src.length}`);
    }
    // Alloc then copy — keeps the key out of intermediate strings/arrays.
    this.masterKey = Buffer.allocUnsafe(KEY_LENGTH);
    src.copy(this.masterKey);
  }

  clearMasterKey(): void {
    if (this.masterKey) {
      this.masterKey.fill(0);   // best-effort in-place zeroing
      this.masterKey = null;
    }
  }

  getSessionKey(): Buffer | null {
    return this.masterKey;
  }

  /** Encrypt a file to disk: [IV][ciphertext][AuthTag]. */
  async encryptFile(filePath: string, outputPath?: string): Promise<string> {
    if (!this.masterKey) {
      throw new Error('Master key not set');
    }

    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.masterKey, iv);

    const input = fs.createReadStream(filePath);
    const outputPathFinal = outputPath || `${filePath}.enc`;
    const output = fs.createWriteStream(outputPathFinal);

    output.write(iv);

    return new Promise((resolve, reject) => {
      input
        .pipe(cipher)
        .pipe(output)
        .on('finish', () => {
          const authTag = cipher.getAuthTag();
          fs.appendFileSync(outputPathFinal, authTag);
          resolve(outputPathFinal);
        })
        .on('error', reject);
    });
  }

  /**
   * Decrypt a file to disk. AuthTag is verified by crypto; if verification fails,
   * the PARTIAL plaintext output is deleted so tampered/truncated data never leaks
   * to disk and no incomplete file is left behind.
   */
  async decryptFile(filePath: string, outputPath?: string): Promise<string> {
    if (!this.masterKey) {
      throw new Error('Master key not set');
    }

    const fileBuffer = fs.readFileSync(filePath);
    if (fileBuffer.length < 12 + 16) {
      throw new Error('Encrypted file too short');
    }
    const iv = fileBuffer.slice(0, 12);
    const authTag = fileBuffer.slice(-16);
    const encryptedData = fileBuffer.slice(12, -16);

    const decipher = crypto.createDecipheriv('aes-256-gcm', this.masterKey, iv);
    decipher.setAuthTag(authTag);

    const outputPathFinal = outputPath || filePath.replace(/\.enc$/, '');

    return new Promise((resolve, reject) => {
      const output = fs.createWriteStream(outputPathFinal);

      const cleanup = () => {
        output.destroy();
        fs.promises
          .unlink(outputPathFinal)
          .catch(() => { /* best-effort cleanup */ });
      };

      output.on('finish', () => resolve(outputPathFinal));
      output.on('error', cleanup);
      decipher.on('error', cleanup);

      try {
        output.write(decipher.update(encryptedData));
        output.write(decipher.final());
        output.end();
      } catch (err) {
        cleanup();
        reject(err);
      }
    });
  }

  async encryptBuffer(data: Buffer): Promise<{ encrypted: Buffer; iv: Buffer; authTag: Buffer }> {
    if (!this.masterKey) {
      throw new Error('Master key not set');
    }

    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.masterKey, iv);

    const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return { encrypted, iv, authTag };
  }

  async decryptBuffer(encryptedData: Buffer, iv: Buffer, authTag: Buffer): Promise<Buffer> {
    if (!this.masterKey) {
      throw new Error('Master key not set');
    }

    const decipher = crypto.createDecipheriv('aes-256-gcm', this.masterKey, iv);
    decipher.setAuthTag(authTag);

    return Buffer.concat([decipher.update(encryptedData), decipher.final()]);
  }

  generateFolderKey(): Buffer {
    return crypto.randomBytes(32);
  }

  /** Derive a key from a password using PBKDF2-HMAC-SHA512. Used ONLY for
   *  password-wrapped FOLDER keys, where the per-folder salt is stored in the
   *  .key file itself. NOT used for the vault master key. */
  deriveKeyFromPassword(password: string, salt: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      crypto.pbkdf2(password, salt, 1_000_000, 32, 'sha512', (err, key) => {
        if (err) reject(err);
        else resolve(key);
      });
    });
  }
}
