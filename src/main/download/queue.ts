import { EventEmitter } from 'events';
import PQueue from 'p-queue';
import { YtDlpManager } from './ytdlp';
import * as path from 'path';
import * as fs from 'fs';
import { VaultManager } from '../security/vault';
import { DatabaseManager } from '../database/init';
import * as crypto from 'crypto';

export class DownloadQueueManager extends EventEmitter {
  private static instance: DownloadQueueManager;
  private queue: PQueue;
  private ytdlp: YtDlpManager;
  private vault: VaultManager;
  private db: DatabaseManager;
  private activeDownloads: Map<string, DownloadTask> = new Map();
  private downloadHistory: DownloadRecord[] = [];

  private constructor() {
    super();
    this.queue = new PQueue({ concurrency: 3 });
    this.ytdlp = YtDlpManager.getInstance();
    this.vault = VaultManager.getInstance();
    this.db = DatabaseManager.getInstance();
    
    this.setupEventListeners();
  }

  static getInstance(): DownloadQueueManager {
    if (!DownloadQueueManager.instance) {
      DownloadQueueManager.instance = new DownloadQueueManager();
    }
    return DownloadQueueManager.instance;
  }

  private setupEventListeners() {
    this.ytdlp.on('progress', (progress) => {
      this.emit('download:progress', progress);
    });
  }

  async addDownload(
    url: string,
    options: DownloadOptions
  ): Promise<string> {
    const downloadId = crypto.randomUUID();
    
    const task: DownloadTask = {
      id: downloadId,
      url,
      options,
      status: 'pending',
      progress: 0,
      createdAt: Date.now()
    };

    this.activeDownloads.set(downloadId, task);
    
    // Add to database
    const db = this.db.getDatabase();
    db.prepare(`
      INSERT INTO downloads (id, url, status, started_at)
      VALUES (?, ?, 'pending', CURRENT_TIMESTAMP)
    `).run(downloadId, url);

    // Add to queue
    this.queue.add(() => this.processDownload(task));

    this.emit('download:added', task);
    
    return downloadId;
  }

  async addBulkDownloads(
    urls: string[],
    options: DownloadOptions
  ): Promise<string[]> {
    const downloadIds: string[] = [];
    
    for (const url of urls) {
      const id = await this.addDownload(url, options);
      downloadIds.push(id);
    }
    
    return downloadIds;
  }

  private async processDownload(task: DownloadTask): Promise<void> {
    task.status = 'downloading';
    task.startedAt = Date.now();
    
    this.emit('download:started', task);
    
    try {
      // Extract info first
      const info = await this.ytdlp.extractInfo(task.url);
      
      task.metadata = {
        title: info.title,
        duration: info.duration,
        thumbnail: info.thumbnail,
        uploader: info.uploader,
        filesize: info.filesize,
        formats: info.formats
      };
      
      // Determine output path
      const tempPath = path.join(
        this.vault.getVaultPath(),
        'temp',
        `${task.id}_${Date.now()}.mp4`
      );
      
      // Download to temp
      await this.ytdlp.download(task.url, tempPath, task.options);
      
      // Store in vault
      const folderId = task.options.folderId || 'default_downloads';
      
      const fileId = await this.vault.storeFile(tempPath, folderId, {
        originalName: `${info.title || 'download'}.mp4`,
        size: fs.statSync(tempPath).size,
        mimeType: 'video/mp4',
        mediaType: 'video',
        extension: 'mp4',
        sourceUrl: task.url
      });
      
      task.status = 'completed';
      task.completedAt = Date.now();
      task.progress = 100;
      task.fileId = fileId;
      
      this.emit('download:completed', task);
      
      // Update database
      const db = this.db.getDatabase();
      db.prepare(`
        UPDATE downloads 
        SET status = 'completed', 
            completed_at = CURRENT_TIMESTAMP,
            downloaded_to = ?,
            file_size = ?
        WHERE id = ?
      `).run(fileId, info.filesize, task.id);
      
    } catch (error: any) {
      task.status = 'failed';
      task.error = error.message;
      
      this.emit('download:failed', task);
      
      // Update database
      const db = this.db.getDatabase();
      db.prepare(`
        UPDATE downloads 
        SET status = 'failed', 
            error_message = ?
        WHERE id = ?
      `).run(error.message, task.id);
      
      // Retry logic
      task.retryCount = task.retryCount || 0;
      if (task.retryCount < (task.options.maxRetries || 3)) {
        task.retryCount++;
        task.status = 'pending';
        
        setTimeout(() => {
          this.queue.add(() => this.processDownload(task));
        }, Math.pow(2, task.retryCount) * 1000); // Exponential backoff
        
        this.emit('download:retry', task);
      }
    } finally {
      this.activeDownloads.delete(task.id);
    }
  }

  pauseDownload(downloadId: string) {
    const task = this.activeDownloads.get(downloadId);
    if (task && task.status === 'downloading') {
      task.status = 'paused';
      this.emit('download:paused', task);
    }
  }

  resumeDownload(downloadId: string) {
    const task = this.activeDownloads.get(downloadId);
    if (task && task.status === 'paused') {
      task.status = 'pending';
      this.queue.add(() => this.processDownload(task));
      this.emit('download:resumed', task);
    }
  }

  cancelDownload(downloadId: string) {
    const task = this.activeDownloads.get(downloadId);
    if (task) {
      task.status = 'cancelled';
      this.activeDownloads.delete(downloadId);
      this.emit('download:cancelled', task);
    }
  }

  getActiveDownloads(): DownloadTask[] {
    return Array.from(this.activeDownloads.values());
  }

  getDownloadHistory(): DownloadRecord[] {
    return this.downloadHistory;
  }

  setConcurrency(concurrency: number) {
    this.queue.concurrency = concurrency;
  }
}

interface DownloadTask {
  id: string;
  url: string;
  options: DownloadOptions;
  status: 'pending' | 'downloading' | 'paused' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  metadata?: any;
  error?: string;
  retryCount?: number;
  fileId?: string;
}

interface DownloadOptions {
  folderId?: string;
  format?: string;
  maxQuality?: boolean;
  downloadSubtitles?: boolean;
  embedMetadata?: boolean;
  cookiesFromBrowser?: string;
  proxy?: string;
  rateLimit?: string;
  maxRetries?: number;
}

interface DownloadRecord {
  id: string;
  url: string;
  status: string;
  fileId?: string;
  completedAt?: number;
  error?: string;
}
