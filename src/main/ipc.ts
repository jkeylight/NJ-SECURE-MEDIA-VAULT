import { ipcMain } from 'electron';
import { AuthManager } from './security/auth';
import { VaultManager } from './security/vault';
import { SecureDeleteManager } from './security/secureDelete';
import { DownloadQueueManager } from './download/queue';
import { MetadataScrubber } from './metadata/scrubber';
import { RecoveryManager } from './security/recovery';

export class IPCHandlers {
  private authManager: AuthManager;
  private vaultManager: VaultManager;
  private secureDeleteManager: SecureDeleteManager;
  private downloadQueueManager: DownloadQueueManager;
  private metadataScrubber: MetadataScrubber;
  private recoveryManager: RecoveryManager;

  constructor() {
    this.authManager = AuthManager.getInstance();
    this.vaultManager = VaultManager.getInstance();
    this.secureDeleteManager = SecureDeleteManager.getInstance();
    this.downloadQueueManager = DownloadQueueManager.getInstance();
    this.metadataScrubber = MetadataScrubber.getInstance();
    this.recoveryManager = RecoveryManager.getInstance();
    
    this.registerHandlers();
  }

  private registerHandlers() {
    // Authentication
    ipcMain.handle('auth:login', async (event, password: string) => {
      return this.authManager.authenticate(password);
    });

    ipcMain.handle('auth:logout', () => {
      this.authManager.logout();
      this.vaultManager.lockAllFolders();
    });

    ipcMain.handle('auth:isLoggedIn', () => {
      return this.authManager.isLoggedIn();
    });

    // Vault operations
    ipcMain.handle('vault:createFolder', async (event, name: string, password?: string) => {
      return this.vaultManager.createEncryptedFolder(name, password);
    });

    ipcMain.handle('vault:unlockFolder', async (event, folderId: string, password?: string) => {
      return this.vaultManager.unlockFolder(folderId, password);
    });

    ipcMain.handle('vault:lockFolder', (event, folderId: string) => {
      this.vaultManager.lockFolder(folderId);
    });

    ipcMain.handle('vault:listFiles', async (event, folderId?: string, mediaType?: string) => {
      return this.vaultManager.listFiles(folderId, mediaType as any);
    });

    // Download operations
    ipcMain.handle('download:add', async (event, url: string, options: any) => {
      return this.downloadQueueManager.addDownload(url, options);
    });

    ipcMain.handle('download:addBulk', async (event, urls: string[], options: any) => {
      return this.downloadQueueManager.addBulkDownloads(urls, options);
    });

    ipcMain.handle('download:pause', (event, downloadId: string) => {
      this.downloadQueueManager.pauseDownload(downloadId);
    });

    ipcMain.handle('download:resume', (event, downloadId: string) => {
      this.downloadQueueManager.resumeDownload(downloadId);
    });

    ipcMain.handle('download:cancel', (event, downloadId: string) => {
      this.downloadQueueManager.cancelDownload(downloadId);
    });

    ipcMain.handle('download:getActive', () => {
      return this.downloadQueueManager.getActiveDownloads();
    });

    // Metadata operations
    ipcMain.handle('metadata:scan', async (event, filePath: string) => {
      return this.metadataScrubber.scanMetadata(filePath);
    });

    ipcMain.handle('metadata:scrub', async (event, filePath: string, options: any) => {
      return this.metadataScrubber.scrubMetadata(filePath, options);
    });

    ipcMain.handle('metadata:bulkScrub', async (event, filePaths: string[], options: any) => {
      return this.metadataScrubber.bulkScrub(filePaths, options);
    });

    // Secure deletion
    ipcMain.handle('delete:secure', async (event, filePath: string, passes: number) => {
      return this.secureDeleteManager.secureDeleteFile(filePath, passes);
    });

    ipcMain.handle('delete:secureFolder', async (event, folderPath: string, passes: number) => {
      return this.secureDeleteManager.secureDeleteFolder(folderPath, passes);
    });

    // Recovery
    ipcMain.handle('recovery:generatePhrase', async () => {
      return this.recoveryManager.generateRecoveryPhrase();
    });

    ipcMain.handle('recovery:recover', async (event, phrase: string) => {
      return this.recoveryManager.recoverWithPhrase(phrase);
    });

    // Settings
    ipcMain.handle('settings:get', (event, key: string) => {
      const db = require('./database/init').DatabaseManager.getInstance().getDatabase();
      const result = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      return result ? JSON.parse(result.value) : null;
    });

    ipcMain.handle('settings:set', (event, key: string, value: any) => {
      const db = require('./database/init').DatabaseManager.getInstance().getDatabase();
      db.prepare(`
        INSERT OR REPLACE INTO settings (key, value)
        VALUES (?, ?)
      `).run(key, JSON.stringify(value));
    });
  }
}
