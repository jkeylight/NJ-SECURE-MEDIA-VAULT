import Database from 'better-sqlite3';
import * as path from 'path';
import { app } from 'electron';

export class DatabaseManager {
  private static instance: DatabaseManager;
  private db: Database.Database;

  private constructor() {
    const dbPath = path.join(app.getPath('userData'), 'vault.db');
    this.db = new Database(dbPath);
    this.initializeSchema();
  }

  static getInstance(): DatabaseManager {
    if (!DatabaseManager.instance) {
      DatabaseManager.instance = new DatabaseManager();
    }
    return DatabaseManager.instance;
  }

  private initializeSchema() {
    this.db.exec(`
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

      -- Create indexes
      CREATE INDEX IF NOT EXISTS idx_files_media_type ON files(media_type);
      CREATE INDEX IF NOT EXISTS idx_files_folder ON files(folder_id);
      CREATE INDEX IF NOT EXISTS idx_downloads_status ON downloads(status);
      CREATE INDEX IF NOT EXISTS idx_files_checksum ON files(checksum);
    `);
  }

  getDatabase(): Database.Database {
    return this.db;
  }

  close() {
    this.db.close();
  }
}
