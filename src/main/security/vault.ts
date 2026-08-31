import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { app } from 'electron';

import { EncryptionManager } from './encryption';
import { DatabaseManager } from '../database/init';
import { logger } from '../utils/logger';

/**
 * Vault Manager — every downloaded byte is encrypted at rest.
 * The OS sees only random .dat files; decrypted content never persists.
 *
 * Streaming encryption: Download Stream -> AES-256-GCM Cipher -> Encrypted .dat
 * After import, the plaintext original is securely wiped (Gutmann 35-pass).
 *
 * Integrity: each .dat is registered with a per-folder-keyed HMAC-SHA256 so
 * "Verify Vault" can detect tampering/corruption of media stored at rest.
 */
const THUMB_MAX_SIZE = 50 * 1024 * 1024; // skip thumb gen for sources > 50MB (avoid OOM)

export class VaultManager {
  private static instance: VaultManager;
  private vaultPath: string;
  private encryptionManager: EncryptionManager;
  private databaseManager: DatabaseManager;
  private folderKeys: Map<string, Buffer> = new Map();
  private decryptedFolders: Set<string> = new Set();
  private initialized = false;

  private constructor() {
    this.vaultPath = path.join(app.getPath('userData'), 'vault');
    this.encryptionManager = EncryptionManager.getInstance();
    this.databaseManager = DatabaseManager.getInstance();
    // NOTE: initializeVault() is deliberately NOT called here. The database is
    // locked until the user authenticates; initialization runs post-login only.
  }

  static getInstance(): VaultManager {
    if (!VaultManager.instance) {
      VaultManager.instance = new VaultManager();
    }
    return VaultManager.instance;
  }

  /**
   * Prepare the vault directory structure and default folders.
   * Called AFTER successful enrollment/login, when the database is unlocked.
   */
  initialize(): void {
    if (this.initialized) return;
    try {
      const directories = ['encrypted_data', 'temp', 'metadata_backups', 'thumbnails', 'keys'];
      directories.forEach((dir) => {
        const dirPath = path.join(this.vaultPath, dir);
        if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
      });
      this.createDefaultFolders();
      this.initialized = true;
      logger.info('Vault initialized');
    } catch (err: any) {
      logger.error('Failed to initialize vault:', this.redactError(err));
      throw err;
    }
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  private createDefaultFolders() {
    const db = this.databaseManager.getDatabase();
    const defaultFolders = [
      { id: 'default_images', name: 'Images', parent_id: null },
      { id: 'default_videos', name: 'Videos', parent_id: null },
      { id: 'default_downloads', name: 'Downloads', parent_id: null },
      { id: 'default_archive', name: 'Archive', parent_id: null },
    ];
    const insertFolder = db.prepare(`
      INSERT OR REPLACE INTO folders (id, name, parent_id, encrypted, password_protected)
      VALUES (?, ?, ?, 0, 0)
    `);
    defaultFolders.forEach((folder) => insertFolder.run(folder.id, folder.name, folder.parent_id));
  }

  /** Create an encrypted folder with optional password protection. */
  async createEncryptedFolder(name: string, password?: string, parentId?: string): Promise<string> {
    const folderId = crypto.randomUUID();
    const db = this.databaseManager.getDatabase();

    let folderKey: Buffer | null = null;
    const keyPath = path.join(this.vaultPath, 'keys', `${folderId}.key`);

    if (password) {
      folderKey = this.encryptionManager.generateFolderKey();
      const salt = crypto.randomBytes(32);
      const passwordKey = await this.encryptionManager.deriveKeyFromPassword(password, salt);
      // Encrypt the folder key with the password-derived key (not the master key)
      // so that unlockFolder can decrypt it using only the user's password.
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', passwordKey, iv);
      const encrypted = Buffer.concat([cipher.update(folderKey), cipher.final()]);
      const authTag = cipher.getAuthTag();
      const encryptedKeyFile = Buffer.concat([salt, iv, authTag, encrypted]);
      fs.writeFileSync(keyPath, encryptedKeyFile);
    } else {
      folderKey = this.encryptionManager.generateFolderKey();
      const { encrypted, iv, authTag } = await this.encryptionManager.encryptBuffer(folderKey);
      const encryptedKeyFile = Buffer.concat([iv, authTag, encrypted]);
      fs.writeFileSync(keyPath, encryptedKeyFile);
    }

    if (folderKey) this.folderKeys.set(folderId, folderKey);

    db.prepare(`
      INSERT INTO folders (id, name, parent_id, encrypted, password_protected)
      VALUES (?, ?, ?, ?, ?)
    `).run(folderId, name, parentId, 1, password ? 1 : 0);

    const folderPath = path.join(this.vaultPath, 'encrypted_data', folderId);
    fs.mkdirSync(folderPath, { recursive: true });

    return folderId;
  }

  async unlockFolder(folderId: string, password?: string): Promise<boolean> {
    const db = this.databaseManager.getDatabase();
    const folder = db.prepare(`SELECT * FROM folders WHERE id = ?`).get(folderId) as any;
    if (!folder) throw new Error('Folder not found');

    const keyPath = path.join(this.vaultPath, 'keys', `${folderId}.key`);
    if (!fs.existsSync(keyPath)) throw new Error('Folder key file not found');

    const encryptedKey = fs.readFileSync(keyPath);

    if (!folder.password_protected) {
      const iv = encryptedKey.slice(0, 12);
      const authTag = encryptedKey.slice(12, 28);
      const encryptedData = encryptedKey.slice(28);
      const folderKey = await this.encryptionManager.decryptBuffer(encryptedData, iv, authTag);
      this.folderKeys.set(folderId, folderKey);
      this.decryptedFolders.add(folderId);
      return true;
    }

    if (!password) throw new Error('Password required for this folder');
    const salt = encryptedKey.slice(0, 32);
    const iv = encryptedKey.slice(32, 44);
    const authTag = encryptedKey.slice(44, 60);
    const encryptedData = encryptedKey.slice(60);

    const passwordKey = await this.encryptionManager.deriveKeyFromPassword(password, salt);
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', passwordKey, iv);
      decipher.setAuthTag(authTag);
      const folderKey = Buffer.concat([decipher.update(encryptedData), decipher.final()]);
      this.folderKeys.set(folderId, folderKey);
      this.decryptedFolders.add(folderId);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Store a file in the vault with STREAMING ENCRYPTION.
   * Layout: [IV 12B][Ciphertext][AuthTag 16B]. The plaintext original is then
   * securely wiped. A keyed HMAC of the ciphertext is recorded for integrity checks.
   */
  async storeFile(filePath: string, folderId: string, metadata: FileMetadata): Promise<string> {
    const fileId = crypto.randomUUID();
    const db = this.databaseManager.getDatabase();

    const folderKey = this.folderKeys.get(folderId);
    if (!folderKey) throw new Error('Folder not unlocked');

    const encryptedPath = path.join(this.vaultPath, 'encrypted_data', folderId, `${fileId}.dat`);
    await this.streamingEncrypt(filePath, encryptedPath, folderKey);

    // Checksum of the ORIGINAL file (before secure deletion) — informational.
    const checksum = await this.calculateChecksum(filePath);

    db.prepare(`
      INSERT INTO files (
        id, filename, original_name, file_path, file_size, mime_type, media_type,
        extension, source_url, encrypted, encryption_key_id, checksum, folder_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    `).run(
      fileId,
      path.basename(encryptedPath),
      metadata.originalName,
      encryptedPath,
      metadata.size,
      metadata.mimeType,
      metadata.mediaType,
      metadata.extension,
      metadata.sourceUrl,
      folderId,
      checksum,
      folderId
    );

    // Register a keyed HMAC over the encrypted blob (tamper detection).
    this.recordIntegrity(fileId, encryptedPath, folderKey);

    if (metadata.mediaType === 'image' || (metadata.mediaType === 'video' && metadata.size <= THUMB_MAX_SIZE)) {
      try {
        await this.generateThumbnail(encryptedPath, fileId, folderId);
      } catch (thumbErr: any) {
        logger.warn('Thumbnail generation failed (non-fatal):', this.redactError(thumbErr));
      }
    }

    const { SecureDeleteManager } = await import('./secureDelete');
    await SecureDeleteManager.getInstance().secureDeleteFile(filePath, 35);

    return fileId;
  }

  private async streamingEncrypt(inputPath: string, outputPath: string, key: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const input = fs.createReadStream(inputPath);
      const output = fs.createWriteStream(outputPath);

      output.write(iv);
      input.pipe(cipher).pipe(output).on('finish', () => {
        fs.appendFileSync(outputPath, cipher.getAuthTag());
        resolve();
      }).on('error', reject);
    });
  }

  private recordIntegrity(fileId: string, encryptedPath: string, folderKey: Buffer): void {
    const data = fs.readFileSync(encryptedPath);
    const hmac = crypto.createHmac('sha256', folderKey).update(data).digest('base64');
    const db = this.databaseManager.getDatabase();
    db.prepare(`
      INSERT OR REPLACE INTO file_integrity (file_id, hmac_base64, algorithm, key_version, computed_at)
      VALUES (?, ?, 'hmac-sha256', 1, CURRENT_TIMESTAMP)
    `).run(fileId, hmac);
  }

  /** Retrieve and DECRYPT a file to disk (authenticated session required). */
  async retrieveFile(fileId: string, outputPath: string): Promise<void> {
    const db = this.databaseManager.getDatabase();
    const file = db.prepare(`SELECT * FROM files WHERE id = ?`).get(fileId) as any;
    if (!file) throw new Error('File not found');

    const folderKey = this.folderKeys.get(file.folder_id);
    if (!folderKey) throw new Error('Folder not unlocked');

    await this.decryptFileWithKey(file.file_path, outputPath, folderKey);
  }

  /** Streaming decryption for the vault:// protocol (in-memory). */
  async decryptToBuffer(fileId: string): Promise<Buffer> {
    const db = this.databaseManager.getDatabase();
    const file = db.prepare(`SELECT * FROM files WHERE id = ?`).get(fileId) as any;
    if (!file) throw new Error('File not found');

    const folderKey = this.folderKeys.get(file.folder_id);
    if (!folderKey) throw new Error('Folder not unlocked');

    const fileBuffer = fs.readFileSync(file.file_path);
    const iv = fileBuffer.slice(0, 12);
    const authTag = fileBuffer.slice(-16);
    const encryptedData = fileBuffer.slice(12, -16);

    return this.encryptionManager.decryptBuffer(encryptedData, iv, authTag);
  }

  private async decryptFileWithKey(inputPath: string, outputPath: string, key: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      const fileBuffer = fs.readFileSync(inputPath);
      const iv = fileBuffer.slice(0, 12);
      const authTag = fileBuffer.slice(-16);
      const encryptedData = fileBuffer.slice(12, -16);

      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(authTag);

      const output = fs.createWriteStream(outputPath);
      output.on('finish', resolve);

      try {
        output.write(decipher.update(encryptedData));
        output.write(decipher.final());
        output.end();
      } catch (err) {
        output.destroy();
        fs.promises.unlink(outputPath).catch(() => {});
        reject(err);
      }
    });
  }

  private async calculateChecksum(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (data) => hash.update(data));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', reject);
    });
  }

  async listFiles(folderId?: string, mediaType?: 'image' | 'video' | 'audio' | 'other'): Promise<any[]> {
    const db = this.databaseManager.getDatabase();
    let query = 'SELECT * FROM files';
    const params: any[] = [];
    if (folderId || mediaType) {
      const conditions: string[] = [];
      if (folderId) { conditions.push('folder_id = ?'); params.push(folderId); }
      if (mediaType) { conditions.push('media_type = ?'); params.push(mediaType); }
      query += ' WHERE ' + conditions.join(' AND ');
    }
    query += ' ORDER BY downloaded_at DESC';
    return db.prepare(query).all(...params);
  }

  async listFolders(): Promise<any[]> {
    const db = this.databaseManager.getDatabase();
    return db.prepare('SELECT * FROM folders ORDER BY name').all();
  }

  async getFile(fileId: string): Promise<any> {
    const db = this.databaseManager.getDatabase();
    return db.prepare('SELECT * FROM files WHERE id = ?').get(fileId);
  }

  getVaultPath(): string {
    return this.vaultPath;
  }

  isFolderUnlocked(folderId: string): boolean {
    return this.decryptedFolders.has(folderId);
  }

  lockFolder(folderId: string) {
    this.folderKeys.delete(folderId);
    this.decryptedFolders.delete(folderId);
  }

  lockAllFolders() {
    this.folderKeys.clear();
    this.decryptedFolders.clear();
  }

  /**
   * Expose a target folder to decryption. Default folders created by
   * createDefaultFolders() only get DB rows - their master-key-wrapped .key
   * files are generated on the first unlock request so imports/downloads can
   * read the key in memory without requiring a per-folder password.
   */
  public async unlockDefaultFolder(folderId: string): Promise<void> {
    if (this.decryptedFolders.has(folderId) && this.folderKeys.has(folderId)) {
      return;
    }
    const keyPath = path.join(this.vaultPath, 'keys', folderId + '.key');
    if (!fs.existsSync(keyPath)) {
      // Key file doesn't exist yet — create it with a fresh random key.
      const folderKey = this.encryptionManager.generateFolderKey();
      const { encrypted, iv, authTag } = await this.encryptionManager.encryptBuffer(folderKey);
      fs.writeFileSync(keyPath, Buffer.concat([iv, authTag, encrypted]));
      this.folderKeys.set(folderId, folderKey);
    } else {
      // Key file exists — decrypt it with the master key and load into memory.
      const encryptedKey = fs.readFileSync(keyPath);
      const iv = encryptedKey.slice(0, 12);
      const authTag = encryptedKey.slice(12, 28);
      const encryptedData = encryptedKey.slice(28);
      const folderKey = await this.encryptionManager.decryptBuffer(encryptedData, iv, authTag);
      this.folderKeys.set(folderId, folderKey);
    }
    this.decryptedFolders.add(folderId);
  }

  /**
   * VERIFY VAULT INTEGRITY."""
   * compare it against the registry. Detects tampering, bit-rot, and truncation.
   */
  async verifyIntegrity(folderId?: string): Promise<{
    total: number;
    ok: number;
    tampered: string[];
    missing: string[];       // .dat missing from disk
    unregistered: string[];  // present on disk but no HMAC record
  }> {
    const db = this.databaseManager.getDatabase();
    const report = { total: 0, ok: 0, tampered: [] as string[], missing: [] as string[], unregistered: [] as string[] };

    let rows: any[];
    if (folderId) {
      rows = db.prepare('SELECT id, file_path, folder_id FROM files WHERE folder_id = ?').all(folderId) as any[];
    } else {
      rows = db.prepare('SELECT id, file_path, folder_id FROM files').all() as any[];
    }

    const recordQuery = db.prepare('SELECT hmac_base64 FROM file_integrity WHERE file_id = ?');

    for (const row of rows) {
      report.total++;
      const record = recordQuery.get(row.id) as any;

      if (!record) {
        report.unregistered.push(row.id);
        continue;
      }
      if (!fs.existsSync(row.file_path)) {
        report.missing.push(row.id);
        continue;
      }

      try {
        const folderKey = this.folderKeys.get(row.folder_id);
        if (!folderKey) {
          report.tampered.push(`${row.id} (folder locked - cannot verify)`);
          continue;
        }
        const data = fs.readFileSync(row.file_path);
        const hmac = crypto.createHmac('sha256', folderKey).update(data).digest('base64');
        if (hmac === record.hmac_base64) {
          report.ok++;
        } else {
          report.tampered.push(row.id);
        }
      } catch (err: any) {
        logger.warn('Integrity check failed for file:', row.id, this.redactError(err));
        report.tampered.push(row.id);
      }
    }

    return report;
  }

  /**
   * Generate a JPEG thumbnail (300px wide).
   * CORRECTED: source media lives ENCRYPTED on disk, so we decrypt to memory
   * first and store the thumbnail ENCRYPTED under the same folder key so the
   * vault:// streaming handler can decrypt it for display.
   */
  private async generateThumbnail(encryptedPath: string, fileId: string, folderId: string): Promise<void> {
    const thumbDir = path.join(this.vaultPath, 'thumbnails');
    if (!fs.existsSync(thumbDir)) fs.mkdirSync(thumbDir, { recursive: true });
    const thumbPath = path.join(thumbDir, `${fileId}_thumb.jpg`);
    const size = fs.statSync(encryptedPath).size;

    try {
      const sharp = require('sharp');
      const folderKey = this.folderKeys.get(folderId);
      if (!folderKey) {
        logger.warn('Cannot generate thumbnail: folder not unlocked', fileId);
        return;
      }
      if (size > THUMB_MAX_SIZE) {
        logger.warn('Skipping thumbnail for large source:', fileId, size);
        return;
      }

      const plain = await this.decryptToBuffer(fileId);
      const jpeg = await sharp(plain).resize({ width: 300, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();

      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', folderKey, iv);
      const ct = Buffer.concat([cipher.update(jpeg), cipher.final()]);
      fs.writeFileSync(thumbPath, Buffer.concat([iv, ct, cipher.getAuthTag()]));
    } catch (err: any) {
      // sharp unavailable or decode failed — display falls back to full decrypted stream.
      logger.warn('Thumbnail generation skipped:', fileId, this.redactError(err));
    }
  }

  private redactError(err: unknown): string {
    const msg = String((err as Error)?.message ?? err);
    return msg.replace(/["']?[A-Za-z0-9+/]{20,}={0,2}["']?/g, '[REDACTED]');
  }
}

interface FileMetadata {
  originalName: string;
  size: number;
  mimeType: string;
  mediaType: 'image' | 'video' | 'audio' | 'other';
  extension: string;
  sourceUrl?: string;
}
