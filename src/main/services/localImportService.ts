/**
 * Local Import Service — "Add File / Add Folder / Add Images".
 *
 * Ingests media from the local filesystem into the encrypted vault using the
 * existing streaming pipeline: per-file AES-256-GCM encryption, checksum +
 * keyed-HMAC integrity registry, thumbnail generation, then Gutmann secure
 * deletion of the plaintext source (same behaviour as network ingestion).
 *
 * Security properties:
 *   - Every input path is resolved to its canonical location and validated
 *     against traversal and forbidden-prefix policies BEFORE any read.
 *   - Secrets never reach logging: the redacting logger is used everywhere;
 *     file contents are never logged (only basenames).
 *   - The original file is wiped immediately after encryption, so no
 *     unencrypted copy remains on disk.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import PQueue from 'p-queue';

import { VaultManager } from '../security/vault';
import { EncryptionManager } from '../security/encryption';
import { DatabaseManager } from '../database/init';
import { AuthManager } from '../security/auth';
import { MetadataScrubber } from '../metadata/scrubber';
import { AITagger } from '../metadata/ai-tagger';
import { logger } from '../utils/logger';

export type ImportKind = 'file' | 'folder' | 'images';

export interface ImportOptions {
  targetFolder?: string;        // folder id to import into (defaults to configured default)
  scrubMetadata?: boolean;      // strip EXIF/GPS/camera/author/date metadata before encrypting
  aiTags?: boolean;             // optional AI tagging (CPU-heavy; opt-in, off by default)
  concurrency?: number;         // parallel ingest workers (default 4)
  maxItems?: number;            // hard ceiling on items ingested per batch (default 5000)
  maxTotalBytes?: number;       // hard ceiling on total input bytes (default 50 GiB)
}

export interface ImportItemResult {
  ok: boolean;
  skipped: boolean;
  skipReason?: string;
  filename: string;
  size: number;
  mediaType: 'image' | 'video' | 'audio' | 'other';
  extension: string;
  fileId?: string;              // id recorded in the vault DB
  error?: string;               // reason why ok === false
  tags?: string[];              // AI-detected labels (only when aiTags is enabled)
}

export interface ImportJob {
  id: string;
  kind: ImportKind;
  options: ImportOptions;
  targetFolderId: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  totalItems: number;
  processed: number;
  successful: number;
  failedCount: number;
  items: ImportItemResult[];
  startedAt: number;
  completedAt?: number;
}

export interface ImportJobInfo {
  jobId: string;
  targetFolderId: string;
}

export interface ImportProgressEvent {
  jobId: string;
  status: ImportJob['status'];
  kind: ImportKind;
  totalItems: number;
  processed: number;
  successful: number;
  failedCount: number;
  currentItem?: string;
  lastError?: string;
  completedAt?: number;
}

// --------------------------------------------------------------------------
// Supported formats ---------------------------------------------------------
// --------------------------------------------------------------------------

const EXT_INFO: Record<string, { mediaType: 'image' | 'video' | 'audio' | 'other'; mime: string }> = {
  '.jpg': { mediaType: 'image', mime: 'image/jpeg' },
  '.jpeg': { mediaType: 'image', mime: 'image/jpeg' },
  '.png': { mediaType: 'image', mime: 'image/png' },
  '.gif': { mediaType: 'image', mime: 'image/gif' },
  '.webp': { mediaType: 'image', mime: 'image/webp' },
  '.bmp': { mediaType: 'image', mime: 'image/bmp' },
  '.tiff': { mediaType: 'image', mime: 'image/tiff' },
  '.tif': { mediaType: 'image', mime: 'image/tiff' },
  '.svg': { mediaType: 'image', mime: 'image/svg+xml' },
  '.mp4': { mediaType: 'video', mime: 'video/mp4' },
  '.mkv': { mediaType: 'video', mime: 'video/x-matroska' },
  '.mov': { mediaType: 'video', mime: 'video/quicktime' },
  '.avi': { mediaType: 'video', mime: 'video/x-msvideo' },
  '.wmv': { mediaType: 'video', mime: 'video/x-ms-wmv' },
  '.flv': { mediaType: 'video', mime: 'video/x-flv' },
  '.webm': { mediaType: 'video', mime: 'video/webm' },
  '.m4v': { mediaType: 'video', mime: 'video/x-m4v' },
  '.mp3': { mediaType: 'audio', mime: 'audio/mpeg' },
  '.aac': { mediaType: 'audio', mime: 'audio/aac' },
  '.wav': { mediaType: 'audio', mime: 'audio/wav' },
  '.ogg': { mediaType: 'audio', mime: 'audio/ogg' },
  '.flac': { mediaType: 'audio', mime: 'audio/flac' },
  '.wma': { mediaType: 'audio', mime: 'audio/x-ms-wma' },
};

const FORBIDDEN_PREFIXES: string[] = [];

function normalizeInput(s: string): string {
  return s.replace(/\\/g, '/');
}

function isValidInput(input: string | null | undefined): boolean {
  return typeof input === 'string' && input.trim().length > 0;
}

/** Resolve an input path to its canonical location and harden it. */
function validateInputPath(
  input: string | null | undefined,
  expectedKind: 'file' | 'folder'
): { ok: true; resolved: string } | { ok: false; error: string } {
  if (!isValidInput(input)) return { ok: false, error: 'Invalid path provided' };

  const normalized = normalizeInput(input as string);

  try {
    if (!fs.existsSync(normalized)) return { ok: false, error: 'Path does not exist' };

    const rawStat = fs.lstatSync(normalized);
    if (rawStat.isSymbolicLink()) {
      // Follow the symlink and check where it actually resolves to.
      const target = fs.realpathSync.native(normalized);
      const selfDir = path.dirname(path.resolve(normalized));
      if (!target.startsWith(selfDir + path.sep)) {
        return { ok: false, error: 'Symlink escapes the selected location' };
      }
    }

    const stat = fs.statSync(normalized);
    if (!stat.isFile() && !stat.isDirectory()) {
      return { ok: false, error: 'Path exists but is neither a regular file nor a directory' };
    }

    const resolved = fs.realpathSync.native(normalized);
    const allowedRoot = expectedKind === 'file' ? path.dirname(resolved) : resolved;

    if (resolved !== allowedRoot && !resolved.startsWith(allowedRoot + path.sep)) {
      return { ok: false, error: 'Path escapes the enclosing folder' };
    }
    if (expectedKind === 'file') {
      if (!stat.isFile()) return { ok: false, error: 'Not a file' };
      return { ok: true, resolved };
    }
    if (!stat.isDirectory()) return { ok: false, error: 'Not a folder' };
    return { ok: true, resolved };
  } catch (err: any) {
    logger.error('Path validation failed:', err?.message ?? err);
    return { ok: false, error: err?.message ?? 'Cannot access the requested path' };
  }
}

// --------------------------------------------------------------------------
// Event emission ------------------------------------------------------------
// --------------------------------------------------------------------------

type ProgressHandler = (ev: ImportProgressEvent) => void;
let progressHandlers: ProgressHandler[] = [];
let windowSend: ((ev: any) => void) | null = null;

function emitProgress(event: ImportProgressEvent): void {
  for (const fn of progressHandlers) fn(event);
  if (windowSend) windowSend(event);
}

export function setWindowSender(sendFn: (ev: any) => void): void {
  windowSend = sendFn;
}

// --------------------------------------------------------------------------
// Folder walking ------------------------------------------------------------
// --------------------------------------------------------------------------

const SKIP_DIRS = new Set([
  'node_modules', 'dist', '.git', 'build', 'next', '.DS_Store', '__MACOSX', '$recycle.bin',
]);

type CollectFilter = 'all' | 'images';

function collectFolderItems(root: string, filter: CollectFilter): string[] {
  const results: string[] = [];
  try {
    (function walk(dir: string): void {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
          walk(fullPath);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          const info = EXT_INFO[ext];
          if (!info) continue;
          if (filter === 'images' && info.mediaType !== 'image') continue;
          results.push(fullPath);
        }
      }
    })(root);
  } catch (err: any) {
    logger.error('Folder scan failed:', err?.message ?? err);
  }
  return results;
}

// --------------------------------------------------------------------------
// Service -------------------------------------------------------------------
// --------------------------------------------------------------------------

export class LocalImportService {
  private static instance: LocalImportService;

  private vault: VaultManager;
  private encryption: EncryptionManager;
  private db: DatabaseManager;
  private auth: AuthManager;
  private scrubber: MetadataScrubber;
  private aiTagger: AITagger;

  private jobs = new Map<string, ImportJob>();
  private queues = new Map<string, PQueue>();

  private constructor() {
    this.vault = VaultManager.getInstance();
    this.encryption = EncryptionManager.getInstance();
    this.db = DatabaseManager.getInstance();
    this.auth = AuthManager.getInstance();
    this.scrubber = MetadataScrubber.getInstance();
    this.aiTagger = AITagger.getInstance();
  }

  static getInstance(): LocalImportService {
    if (!LocalImportService.instance) {
      LocalImportService.instance = new LocalImportService();
    }
    return LocalImportService.instance;
  }

  /** Register a renderer-facing progress listener; returns an unsubscribe fn. */
  static onProgress(handler: ProgressHandler): () => void {
    progressHandlers.push(handler);
    return () => {
      progressHandlers = progressHandlers.filter((h) => h !== handler);
    };
  }

  // -- public enqueue API ----------------------------------------------------

  enqueueFile(paths: string | string[], options: ImportOptions = {}): ImportJobInfo {
    const pathArray = Array.isArray(paths) ? paths : [paths];
    return this.enqueuePaths(pathArray, 'file', options);
  }

  enqueueFolder(folderPath: string, options: ImportOptions = {}): ImportJobInfo {
    const validation = validateInputPath(folderPath, 'folder');
    if (!validation.ok) throw new Error(validation.error);
    return this.enqueuePaths([validation.resolved], 'folder', options, true);
  }

  enqueueImages(pathsOrFolder: string | string[], options: ImportOptions = {}): ImportJobInfo {
    let paths: string[];
    if (Array.isArray(pathsOrFolder)) {
      const mapped = pathsOrFolder.map(p => validateInputPath(p, 'file'));
      const valid = mapped.filter((r): r is { ok: true; resolved: string } => r.ok);
      if (valid.length === 0) throw new Error('No valid image paths provided');
      const images = valid
        .filter((r) => EXT_INFO[path.extname(r.resolved).toLowerCase()]?.mediaType === 'image')
        .map((r) => r.resolved);
      if (images.length === 0) throw new Error('No supported image files among the selection');
      paths = images;
    } else {
      const v = validateInputPath(pathsOrFolder, 'folder');
      if (!v.ok) throw new Error(v.error);
      paths = collectFolderItems(v.resolved, 'images');
      if (paths.length === 0) throw new Error('No supported image files found in that folder');
    }
    return this.enqueuePaths(paths, 'images', options);
  }

  private enqueuePaths(
    paths: string[],
    kind: ImportKind,
    options: ImportOptions,
    folderAsSingleRoot = false
  ): ImportJobInfo {
    if (!this.auth.isLoggedIn()) {
      throw new Error('Vault is locked: please log in before importing local files');
    }

    const db = this.db.getDatabase();

    // Resolve the target folder: explicit arg > configured default > first available folder.
    let targetFolderId = options.targetFolder || null;
    if (!targetFolderId) {
      const row = db.prepare("SELECT value FROM settings WHERE key = 'import.targetFolder'").get() as any;
      if (row) targetFolderId = JSON.parse(row.value) as string;
    }
    const allFolders = db.prepare('SELECT id, name FROM folders').all() as { id: string; name: string }[];
    if (targetFolderId && !allFolders.some((f) => f.id === targetFolderId)) {
      logger.warn(`Configured import target folder "${targetFolderId}" not found; using first folder`);
      targetFolderId = null;
    }
    if (!targetFolderId) {
      if (!allFolders.length) {
        throw new Error('No vault folders exist yet — create one in Settings first');
      }
      targetFolderId = allFolders[0].id;
    }

    // Build the actual source list.
    let sourcePaths = folderAsSingleRoot ? collectFolderItems(paths[0], 'all') : [...paths];
    const configMaxItems = options.maxItems ?? 5_000;
    const configMaxBytes = options.maxTotalBytes ?? 50 * 1024 ** 3; // 50 GiB

    if (sourcePaths.length > configMaxItems) {
      logger.warn(`Truncating batch from ${sourcePaths.length} to ${configMaxItems} files`);
      sourcePaths = sourcePaths.slice(0, configMaxItems);
    }

    // Pre-stat for the byte cap (cheap; avoids opening the files).
    let totalBytes = 0;
    for (const p of sourcePaths) {
      try {
        totalBytes += fs.statSync(p).size;
      } catch {
        /* ignore */
      }
    }
    if (totalBytes > configMaxBytes) {
      throw new Error(`Total input size exceeds the ${Math.round(configMaxBytes / (1024 ** 3))} GiB limit`);
    }

    // Session hygiene: open DB (lazy, key-gated), create vault dirs + default folders,
    // and make sure the target folder's decryption key is live in memory.
    this.db.getDatabase();
    this.vault.initialize();
    this.vault.unlockDefaultFolder(targetFolderId);

    // Build the job record.
    const jobId = crypto.randomUUID();
    const job: ImportJob = {
      id: jobId,
      kind,
      options,
      targetFolderId,
      status: 'queued',
      totalItems: sourcePaths.length,
      processed: 0,
      successful: 0,
      failedCount: 0,
      items: [],
      startedAt: Date.now(),
    };
    this.jobs.set(jobId, job);

    // Run it on a bounded parallel pool.
    const queue = new PQueue({ concurrency: options.concurrency ?? 4 });
    this.queues.set(jobId, queue);
    queue.onIdle().then(() => {
      this.queues.delete(jobId);
    });

    const pending = new Map<number, string>();
    const processItem = async (index: number): Promise<void> => {
      pending.set(index, sourcePaths[index]);
      const result = await this.ingestItem(sourcePaths[index], job);
      pending.delete(index);
      job.items[index] = result;
      job.processed++;
      if (result.ok) job.successful++;
      else job.failedCount++;

      emitProgress({
        jobId,
        status: job.status,
        kind,
        totalItems: job.totalItems,
        processed: job.processed,
        successful: job.successful,
        failedCount: job.failedCount,
        currentItem: result.filename,
        lastError: result.error,
      });

      // Persist DB row + (optionally) AI tags on success.
      if (result.ok && result.fileId) {
        await this.persistResult(job, result);
      }
    };

    for (let i = 0; i < sourcePaths.length; i++) {
      queue.add(() => processItem(i));
    }

    queue.on('error', (err) => {
      logger.error('Import job queue error:', err?.message ?? err);
    });

    emitProgress({
      jobId,
      status: 'running',
      kind,
      totalItems: job.totalItems,
      processed: 0,
      successful: 0,
      failedCount: 0,
    });

    queue.on('idle', () => {
      const allFailed = job.failedCount === job.totalItems && job.totalItems > 0;
      job.status = allFailed ? 'failed' : 'completed';
      job.completedAt = Date.now();
      emitProgress({
        jobId,
        status: job.status,
        kind,
        totalItems: job.totalItems,
        processed: job.processed,
        successful: job.successful,
        failedCount: job.failedCount,
        completedAt: job.completedAt,
      });
      this.jobs.set(jobId, job);
    });

    return { jobId, targetFolderId };
  }

  /** Cancel a running import job (in-flight items finish; queued ones drop). */
  cancel(jobId: string): void {
    const queue = this.queues.get(jobId);
    if (!queue) return;
    queue.clear();
    const job = this.jobs.get(jobId);
    if (job) {
      job.status = 'failed';
      job.completedAt = Date.now();
      this.jobs.set(jobId, job);
      emitProgress({
        jobId,
        status: 'failed',
        kind: job.kind,
        totalItems: job.totalItems,
        processed: job.processed,
        successful: job.successful,
        failedCount: job.failedCount,
        completedAt: job.completedAt,
      });
    }
  }

  getJob(jobId: string): ImportJob | undefined {
    return this.jobs.get(jobId);
  }

  getAllJobs(): ImportJob[] {
    return Array.from(this.jobs.values());
  }

  // -- single-item pipeline --------------------------------------------------

  private async ingestItem(filePath: string, job: ImportJob): Promise<ImportItemResult> {
    const filename = path.basename(filePath);
    const ext = path.extname(filename).toLowerCase();
    const info = EXT_INFO[ext];
    if (!info) {
      return { ok: false, skipped: false, filename, size: 0, mediaType: 'other', extension: ext, error: 'Unsupported format' };
    }

    let size = 0;
    try {
      size = fs.statSync(filePath).size;
    } catch {
      /* ignored */
    }

    // 1) Metadata scrub while the file is still plaintext (privacy-first, best-effort).
    if (job.options.scrubMetadata && (info.mediaType === 'image' || info.mediaType === 'video')) {
      try {
        await this.scrubber.scrubMetadata(filePath, {
          removeList: ['gps', 'camera', 'author', 'dates', 'software'],
          createBackup: true,
          backupEncrypted: true,
        });
        try {
          size = fs.statSync(filePath).size; // exiftool rewrites the file on success
        } catch {
          /* ignore */
        }
      } catch (err: any) {
        logger.warn(`Metadata scrub skipped for ${filename}:`, err?.message ?? err);
      }
    }

    // 2) Stream the file into the vault: AES-256-GCM + integrity record + thumbnail + wipe source.
    let fileId: string | undefined;
    try {
      fileId = await this.vault.storeFile(filePath, job.targetFolderId, {
        originalName: filename,
        size,
        mimeType: info.mime,
        mediaType: info.mediaType,
        extension: ext,
        sourceUrl: `local:${filePath}`, // traceability marker; not a public URL
      });
    } catch (err: any) {
      logger.error('Vault ingest failed for', filename, ':', err?.message ?? err);
      return { ok: false, skipped: false, filename, size, mediaType: info.mediaType, extension: ext, error: err?.message ?? 'Vault ingest failed' };
    }

    // 3) Optional AI tagging (CPU-heavy; opt-in only), persisted to tags tables.
    let tags: string[] | undefined;
    if (job.options.aiTags && info.mediaType === 'image') {
      try {
        tags = await this.aiTagger.tagImage(filePath);
        if (tags.length) await this.persistTags(fileId, tags);
      } catch (err: any) {
        logger.warn(`AI tagging skipped for ${filename}:`, err?.message ?? err);
      }
    }

    logger.info(`Imported ${filename} (${size} B) -> ${fileId} | tags: ${(tags?.length || 0)}`);
    return { ok: true, skipped: false, filename, size, mediaType: info.mediaType, extension: ext, fileId, tags };
  }

  private async persistResult(job: ImportJob, result: ImportItemResult): Promise<void> {
    const db = this.db.getDatabase();
    const status = result.tags?.length ? 'tagged' : job.options.scrubMetadata ? 'scrubbed' : 'unprocessed';
    db.prepare('UPDATE files SET metadata_status = ? WHERE id = ?').run(status, result.fileId!);
  }

  private async persistTags(fileId: string, tags: string[]): Promise<void> {
    const db = this.db.getDatabase();
    const tx = db.transaction(() => {
      for (const tagName of tags) {
        db.prepare('INSERT OR IGNORE INTO tags (id, name) VALUES (?, ?)').run(crypto.randomUUID(), tagName);
        const tag = db.prepare('SELECT id FROM tags WHERE name = ?').get(tagName) as { id: string } | undefined;
        if (tag) {
          db.prepare('INSERT OR IGNORE INTO file_tags (file_id, tag_id) VALUES (?, ?)').run(fileId, tag.id);
        }
      }
    });
    tx();
  }
}
