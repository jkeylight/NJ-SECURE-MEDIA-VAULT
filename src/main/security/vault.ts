import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { app } from 'electron';
import { EncryptionManager } from './encryption';
import { DatabaseManager } from '../database/init';

export class VaultManager {
  private static instance: VaultManager;
  private vaultPath: string;
  private encryptionManager: EncryptionManager;
  private databaseManager: DatabaseManager;
  private folderKeys: Map<string, Buffer> = new Map();
  private decryptedFolders: Set<string> = new Set();

  private constructor() {
    this.vaultPath = path.join(app.getPath('userData'), 'vault');
    this.encryptionManager = EncryptionManager.getInstance();
    this.databaseManager = DatabaseManager.getInstance();
    this.initializeVault();
  }

  static getInstance(): VaultManager {
    if (!VaultManager.instance) {
      VaultManager.instance = new VaultManager();
    }
    return VaultManager.instance;
  }

  private initializeVault() {
    const directories = [
      'encrypted_data',
      'temp',
      'metadata_backups',
      'thumbnails',
      'keys'
    ];

    directories.forEach(dir => {
      const dirPath = path.join(this.vaultPath, dir);
      if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
      }
    });

    // Create default folders
    this.createDefaultFolders();
  }

  private createDefaultFolders() {
    const db = this.databaseManager.getDatabase();
    
    const defaultFolders = [
      { id: 'default_images', name: 'Images', parent_id: null },
      { id: 'default_videos', name: 'Videos', parent_id: null },
      { id: 'default_downloads', name: 'Downloads', parent_id: null },
      { id: 'default_archive', name: 'Archive', parent_id: null }
    ];

    const insertFolder = db.prepare(`
      INSERT OR IGNORE INTO folders (id, name, parent_id)
      VALUES (?, ?, ?)
    `);

    defaultFolders.forEach(folder => {
      insertFolder.run(folder.id, folder.name, folder.parent_id);
    });
  }

  async createEncryptedFolder(
    name: string,
    password?: string,
    parentId?: string
  ): Promise<string> {
    const folderId = crypto.randomUUID();
    const db = this.databaseManager.getDatabase();
    
    let folderKey: Buffer | null = null;
    let encryptedKey: Buffer | null = null;
    
    if (password) {
      folderKey = this.encryptionManager.generateFolderKey();
      
      // Derive key from password
      const salt = crypto.randomBytes(32);
      const passwordKey = await this.encryptionManager.deriveKeyFromPassword(password, salt);
      
      // Encrypt folder key with password-derived key
      const { encrypted, iv, authTag } = await this.encryptionManager.encryptBuffer(folderKey);
      
      encryptedKey = Buffer.concat([salt, iv, authTag, encrypted]);
    } else {
      folderKey = this.encryptionManager.generateFolderKey();
    }

    // Store folder key
    if (folderKey) {
      this.folderKeys.set(folderId, folderKey);
      
      // Encrypt folder key with master key for storage
      const { encrypted, iv, authTag } = await this.encryptionManager.encryptBuffer(folderKey);
      const encryptedFolderKey = Buffer.concat([iv, authTag, encrypted]);
      
      const keyPath = path.join(this.vaultPath, 'keys', `${folderId}.key`);
      fs.writeFileSync(keyPath, encryptedFolderKey);
    }

    // Insert folder into database
    const insertFolder = db.prepare(`
      INSERT INTO folders (id, name, parent_id, encrypted, password_protected)
      VALUES (?, ?, ?, ?, ?)
    `);
    
    insertFolder.run(
      folderId,
      name,
      parentId,
      1,
      password ? 1 : 0
    );

    // Create physical directory
    const folderPath = path.join(this.vaultPath, 'encrypted_data', folderId);
    fs.mkdirSync(folderPath, { recursive: true });

    return folderId;
  }

  async unlockFolder(folderId: string, password?: string): Promise<boolean> {
    const db = this.databaseManager.getDatabase();
    
    const folder = db.prepare(`
      SELECT * FROM folders WHERE id = ?
    `).get(folderId) as any;

    if (!folder) {
      throw new Error('Folder not found');
    }

    if (!folder.password_protected) {
      // Folder not password protected, use master key
      const keyPath = path.join(this.vaultPath, 'keys', `${folderId}.key`);
      const encryptedKey = fs.readFileSync(keyPath);
      
      const iv = encryptedKey.slice(0, 12);
      const authTag = encryptedKey.slice(12, 28);
      const encryptedData = encryptedKey.slice(28);
      
      const folderKey = await this.encryptionManager.decryptBuffer(
        encryptedData,
        iv,
        authTag
      );
      
      this.folderKeys.set(folderId, folderKey);
      this.decryptedFolders.add(folderId);
      return true;
    }

    if (!password) {
      throw new Error('Password required for this folder');
    }

    // Verify password and decrypt folder key
    const keyPath = path.join(this.vaultPath, 'keys', `${folderId}.key`);
    const encryptedKey = fs.readFileSync(keyPath);
    
    // Extract salt and derive key from password
    const salt = encryptedKey.slice(0, 32);
    const iv = encryptedKey.slice(32, 44);
    const authTag = encryptedKey.slice(44, 60);
    const encryptedData = encryptedKey.slice(60);
    
    const passwordKey = await this.encryptionManager.deriveKeyFromPassword(password, salt);
    
    try {
      // Create temporary encryption manager with password key
      const tempEncryption = EncryptionManager.getInstance();
      const originalKey = tempEncryption.getSessionKey();
      tempEncryption.setMasterKey(passwordKey);
      
      const folderKey = await tempEncryption.decryptBuffer(
        encryptedData,
        iv,
        authTag
      );
      
      // Restore original key
      tempEncryption.setMasterKey(originalKey!);
      
      this.folderKeys.set(folderId, folderKey);
      this.decryptedFolders.add(folderId);
      return true;
    } catch (error) {
      return false;
    }
  }

  async storeFile(
    filePath: string,
    folderId: string,
    metadata: FileMetadata
  ): Promise<string> {
    const fileId = crypto.randomUUID();
    const db = this.databaseManager.getDatabase();
    
    // Get folder key
    const folderKey = this.folderKeys.get(folderId);
    if (!folderKey) {
      throw new Error('Folder not unlocked');
    }

    // Encrypt file
    const encryptedPath = path.join(
      this.vaultPath,
      'encrypted_data',
      folderId,
      `${fileId}.enc`
    );

    await this.encryptFileWithKey(filePath, encryptedPath, folderKey);

    // Calculate checksum
    const checksum = await this.calculateChecksum(filePath);

    // Insert into database
    const insertFile = db.prepare(`
      INSERT INTO files (
        id, filename, original_name, file_path, file_size,
        mime_type, media_type, extension, source_url,
        encrypted, encryption_key_id, checksum, folder_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    `);

    insertFile.run(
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

    // Securely delete original file
    const { SecureDeleteManager } = await import('./secureDelete');
    await SecureDeleteManager.getInstance().secureDeleteFile(filePath, 3);

    return fileId;
  }

  private async encryptFileWithKey(
    inputPath: string,
    outputPath: string,
    key: Buffer
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      
      const input = fs.createReadStream(inputPath);
      const output = fs.createWriteStream(outputPath);
      
      // Write IV
      output.write(iv);
      
      input
        .pipe(cipher)
        .pipe(output)
        .on('finish', () => {
          const authTag = cipher.getAuthTag();
          fs.appendFileSync(outputPath, authTag);
          resolve();
        })
        .on('error', reject);
    });
  }

  async retrieveFile(fileId: string, outputPath: string): Promise<void> {
    const db = this.databaseManager.getDatabase();
    
    const file = db.prepare(`
      SELECT * FROM files WHERE id = ?
    `).get(fileId) as any;

    if (!file) {
      throw new Error('File not found');
    }

    const folderKey = this.folderKeys.get(file.folder_id);
    if (!folderKey) {
      throw new Error('Folder not unlocked');
    }

    await this.decryptFileWithKey(file.file_path, outputPath, folderKey);
  }

  private async decryptFileWithKey(
    inputPath: string,
    outputPath: string,
    key: Buffer
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const fileBuffer = fs.readFileSync(inputPath);
      const iv = fileBuffer.slice(0, 12);
      const authTag = fileBuffer.slice(-16);
      const encryptedData = fileBuffer.slice(12, -16);
      
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(authTag);
      
      const output = fs.createWriteStream(outputPath);
      
      output.on('finish', resolve);
      
      output.write(decipher.update(encryptedData));
      output.write(decipher.final());
      output.end();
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

  async listFiles(
    folderId?: string,
    mediaType?: 'image' | 'video' | 'audio' | 'other'
  ): Promise<any[]> {
    const db = this.databaseManager.getDatabase();
    
    let query = 'SELECT * FROM files';
    const params: any[] = [];
    
    if (folderId || mediaType) {
      const conditions = [];
      
      if (folderId) {
        conditions.push('folder_id = ?');
        params.push(folderId);
      }
      
      if (mediaType) {
        conditions.push('media_type = ?');
        params.push(mediaType);
      }
      
      query += ' WHERE ' + conditions.join(' AND ');
    }
    
    query += ' ORDER BY downloaded_at DESC';
    
    return db.prepare(query).all(...params);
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
}

interface FileMetadata {
  originalName: string;
  size: number;
  mimeType: string;
  mediaType: 'image' | 'video' | 'audio' | 'other';
  extension: string;
  sourceUrl?: string;
}
