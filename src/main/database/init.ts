import Database from 'better-sqlite3';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import { app } from 'electron';

import { logger } from '../utils/logger';

/**
 * Database Manager — SQLite with an AES-256-GCM wrapper around the file.
 *
 * Threat model & lifecycle (corrected from the previous build):
 *   - The plaintext working copy (vault.db, WAL mode) lives only while a session
 *     key is active. When the DB is written to disk ENCRYPTED (vault.db.enc), it
 *     CANNOT be opened again until the user authenticates and the key is supplied.
 *   - Therefore opening is LAZY and KEY-GATED: the database is not opened at
 *     singleton construction. The first data access after login triggers a safe
 *     decrypt-and-open. On a brand-new install (no files yet) a plaintext DB is
 *     created; it is encrypted on logout/quit once a key exists.
 *   - Encrypt-on-exit is ATOMIC and crash-safe: checkpoint WAL -> encrypt to
 *     .tmp -> fsync -> rename -> fsync dir -> remove plaintext. A crash mid-way
 *     can never leave BOTH a partial ciphertext and a deleted plaintext.
 */
const DB_NAME = 'vault.db';
const ENC_NAME = 'vault.db.enc';

export class DatabaseManager {
  private static instance: DatabaseManager;

  private db: Database.Database | null = null;
  private dbPath: string;
  private encDbPath: string;
  private dbKey: Buffer | null = null;
  private opened = false;
  private opening = false;
  private openLock = new Int32Array(new SharedArrayBuffer(4));

  private constructor() {
    this.dbPath    = path.join(app.getPath('userData'), DB_NAME);
    this.encDbPath = path.join(app.getPath('userData'), ENC_NAME);
    // NOTE: do NOT attempt to open or decrypt here — the session key does not
    // exist at construction time. Opening is deferred to first data access.
  }

  static getInstance(): DatabaseManager {
    if (!DatabaseManager.instance) {
      DatabaseManager.instance = new DatabaseManager();
    }
    return DatabaseManager.instance;
  }

  /**
   * Supply the key that protects the database file. Typically called immediately
   * after successful enrollment/login (the key is the salted-Argon2id master key).
   * If an encrypted snapshot already exists on disk, it is decrypted/opened now.
   */
  setDatabaseEncryptionKey(key: Buffer): void {
    const keyBuf = Buffer.isBuffer(key) ? key : Buffer.from(key);
    if (keyBuf.length !== 32) {
      throw new Error('Database key must be 32 bytes (AES-256)');
    }
    this.dbKey = keyBuf;
    // If a locked (.enc-only) database is waiting, open it now that we have the key.
    if (!this.opened && fs.existsSync(this.encDbPath) && !fs.existsSync(this.dbPath)) {
      this.ensureOpen();
    }
  }

  clearDatabaseEncryptionKey(): void {
    if (this.dbKey) {
      this.dbKey.fill(0);
      this.dbKey = null;
    }
  }

  getDatabase(): Database.Database {
    this.ensureOpen();
    return this.db!;
  }

  /** Get the raw path of the working (plaintext) database — for reporting only. */
  getDatabasePath(): string {
    return this.dbPath;
  }

  private ensureOpen(): void {
    if (this.opened && this.db) return;

    // Spinlock: guards against interleaved first-access from concurrently
    // awaited IPC handlers in the single main-process thread.
    while (Atomics.compareExchange(this.openLock, 0, 0, 1) !== 0) {
      Atomics.wait(this.openLock, 0, 1, 10);
    }
    try {
      if (this.opened && this.db) return;              // double-check
      this.opening = true;

      if (fs.existsSync(this.encDbPath)) {
        if (!this.dbKey) {
          throw new Error('Vault locked: encrypted database present. Log in to unlock.');
        }
        this.decryptAtomic(this.encDbPath, this.dbPath);
      }

      this.db = new Database(this.dbPath);
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('foreign_keys = ON');
      this.db.pragma('synchronous = FULL');            // durability for security-sensitive writes
      this.initializeSchema();
      this.opened = true;
    } catch (err: any) {
      logger.error('Failed to open database:', this.redactError(err));
      throw err;
    } finally {
      this.opening = false;
      Atomics.store(this.openLock, 0, 0);
    }
  }

  /**
   * Encrypt the database file to disk (called on logout/quit). Crash-safe:
   * WAL is checkpointed first, ciphertext is written to a temp file, fsync'd,
   * atomically renamed, directory fsync'd, THEN the plaintext is removed.
   */
  async encryptDatabase(): Promise<void> {
    if (!this.dbKey || !this.db) {
      logger.warn('DB encryption skipped: no key / DB not open');
      return;
    }

    try {
      // 1. Flush the WAL into the main file so the snapshot is complete.
      this.db.pragma('wal_checkpoint(TRUNCATE)');

      const tmpPath = this.encDbPath + '.tmp';
      const plainData = fs.readFileSync(this.dbPath);

      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', this.dbKey, iv);
      const encrypted = Buffer.concat([cipher.update(plainData), cipher.final()]);
      const blob = Buffer.concat([iv, cipher.getAuthTag(), encrypted]);

      // 2. Atomic ciphertext write.
      const fd = fs.openSync(tmpPath, 'w');
      try {
        fs.writeSync(fd, blob);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmpPath, this.encDbPath);
      this.syncDir(path.dirname(this.encDbPath));

      // 3. Remove plaintext (vault.db). On next launch it is decrypted with the key.
      fs.unlinkSync(this.dbPath);
      this.syncDir(path.dirname(this.dbPath));

      this.db.close();
      this.db = null;
      this.opened = false;

      logger.info('Database encrypted at rest (atomic snapshot written)');
    } catch (err: any) {
      logger.error('Failed to encrypt database:', this.redactError(err));
      throw err;
    }
  }

  /** Decrypt an encrypted snapshot into the working plaintext file (atomic). */
  private decryptAtomic(encPath: string, plainPath: string): void {
    try {
      const encrypted = fs.readFileSync(encPath);
      if (encrypted.length < 12 + 16) {
        throw new Error('Encrypted database file is corrupt or truncated');
      }
      const iv = encrypted.slice(0, 12);
      const authTag = encrypted.slice(-16);
      const data = encrypted.slice(12, -16);

      const decipher = crypto.createDecipheriv('aes-256-gcm', this.dbKey!, iv);
      decipher.setAuthTag(authTag);
      const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);

      const tmpPath = plainPath + '.tmp';
      const fd = fs.openSync(tmpPath, 'w');
      try {
        fs.writeSync(fd, decrypted);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmpPath, plainPath);
      this.syncDir(path.dirname(plainPath));
    } catch (err: any) {
      logger.error('Failed to decrypt database:', this.redactError(err));
      throw new Error('Unable to unlock database: wrong key or corrupt file');
    }
  }

  private syncDir(dirPath: string): void {
    try {
      const fd = fs.openSync(dirPath, 'r');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
    } catch {
      /* best-effort; fsync is not available everywhere (e.g. some non-POSIX) */
    }
  }

  private redactError(err: unknown): string {
    const msg = String((err as Error)?.message ?? err);
    return msg.replace(/["']?[A-Za-z0-9+/]{20,}={0,2}["']?/g, '[REDACTED]');
  }

  private initializeSchema() {
    this.db!.exec(`
      -- Files table
      CREATE TABLE IF NOT EXISTS files (
        id TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        original_name TEXT NOT NULL,
        file_path TEXT NOT NULL,
        file_size INTEGER,
        mime_type TEXT,
        media_type TEXT CHECK(media_type IN ('image', 'video', 'audio', 'other')),
        extension TEXT,
        source_url TEXT,
        downloaded_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        encrypted INTEGER DEFAULT 1,
        encryption_key_id TEXT,
        checksum TEXT,
        metadata_status TEXT DEFAULT 'unknown',
        folder_id TEXT,
        FOREIGN KEY (folder_id) REFERENCES folders(id)
      );

      -- Folders table
      CREATE TABLE IF NOT EXISTS folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        parent_id TEXT,
        encrypted INTEGER DEFAULT 1,
        password_protected INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (parent_id) REFERENCES folders(id)
      );

      -- Download history
      CREATE TABLE IF NOT EXISTS downloads (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL,
        media_type TEXT,
        quality TEXT,
        file_size INTEGER,
        status TEXT CHECK(status IN ('pending', 'downloading', 'completed', 'failed', 'cancelled')),
        error_message TEXT,
        started_at DATETIME,
        completed_at DATETIME,
        downloaded_to TEXT,
        metadata_scrubbed INTEGER DEFAULT 0
      );

      -- Security events
      CREATE TABLE IF NOT EXISTS security_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_type TEXT NOT NULL,
        description TEXT,
        severity TEXT CHECK(severity IN ('info', 'warning', 'critical')),
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      -- Metadata scrub history
      CREATE TABLE IF NOT EXISTS scrub_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_id TEXT,
        metadata_removed TEXT,
        backup_location TEXT,
        scrubbed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (file_id) REFERENCES files(id)
      );

      -- Tags
      CREATE TABLE IF NOT EXISTS tags (
        id TEXT PRIMARY KEY,
        name TEXT UNIQUE NOT NULL,
        color TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      -- File tags junction
      CREATE TABLE IF NOT EXISTS file_tags (
        file_id TEXT,
        tag_id TEXT,
        PRIMARY KEY (file_id, tag_id),
        FOREIGN KEY (file_id) REFERENCES files(id),
        FOREIGN KEY (tag_id) REFERENCES tags(id)
      );

      -- Settings
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      -- Templates
      CREATE TABLE IF NOT EXISTS templates (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        config TEXT NOT NULL,
        builtin INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      -- Projects
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        urls TEXT DEFAULT '[]',
        settings TEXT DEFAULT '{}',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      -- VAULT INTEGRITY REGISTRY: per-file keyed HMAC-SHA256 of the encrypted .dat.
      -- Allows "Verify Vault" to detect tampering/corruption of media at rest.
      CREATE TABLE IF NOT EXISTS file_integrity (
        file_id TEXT PRIMARY KEY,
        hmac_base64 TEXT NOT NULL,
        algorithm TEXT DEFAULT 'hmac-sha256',
        key_version INTEGER DEFAULT 1,
        computed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (file_id) REFERENCES files(id)
      );

      -- Create indexes
      CREATE INDEX IF NOT EXISTS idx_files_media_type ON files(media_type);
      CREATE INDEX IF NOT EXISTS idx_files_folder ON files(folder_id);
      CREATE INDEX IF NOT EXISTS idx_downloads_status ON downloads(status);
      CREATE INDEX IF NOT EXISTS idx_files_checksum ON files(checksum);
      CREATE INDEX IF NOT EXISTS idx_file_integrity_file ON file_integrity(file_id);
      CREATE INDEX IF NOT EXISTS idx_templates_name ON templates(name);
      CREATE INDEX IF NOT EXISTS idx_projects_name ON projects(name);
    `);
  }
}
