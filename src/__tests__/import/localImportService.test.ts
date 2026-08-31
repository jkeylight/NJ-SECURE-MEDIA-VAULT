/**
 * Unit tests for LocalImportService - "Add File / Add Folder / Add Images".
 *
 * These tests verify ingestion plumbing, secure path validation, and progress
 * reporting. They mock the real filesystem so they run fast and deterministically.
 */

import * as fs from 'fs';
import * as path from 'path';

jest.mock('../../main/security/vault');
jest.mock('../../main/security/encryption');
jest.mock('../../main/database/init');
jest.mock('../../main/security/auth');
jest.mock('../../main/metadata/scrubber');
jest.mock('../../main/metadata/ai-tagger');
jest.mock('../../main/utils/logger');

const { LocalImportService } = require('../../main/services/localImportService');
const { DatabaseManager } = require('../../main/database/init');
const { VaultManager } = require('../../main/security/vault');
const { AuthManager } = require('../../main/security/auth');
const { MetadataScrubber } = require('../../main/metadata/scrubber');
const { AITagger } = require('../../main/metadata/ai-tagger');
const { logger } = require('../../main/utils/logger');

describe('LocalImportService', () => {
  let workDir: string;
  let fakeDb: any;
  let fakeVault: any;

  beforeAll(() => {
    workDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'smv-import-test-'));
  });

  afterAll(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    // Reset the singleton so each test gets a fresh instance with fresh mocks
    (LocalImportService as any).instance = undefined;

    // Clean the workDir between tests (but keep the directory itself)
    for (const entry of fs.readdirSync(workDir)) {
      const full = path.join(workDir, entry);
      fs.rmSync(full, { recursive: true, force: true });
    }

    fakeDb = {
      getDatabase: jest.fn().mockReturnValue({
        prepare: jest.fn((sql: string) => ({
          get: jest.fn(() => null),
          all: jest.fn(() => [
            { id: 'default_images', name: 'Images' },
            { id: 'default_videos', name: 'Videos' },
          ]),
          run: jest.fn(),
        })),
        transaction: jest.fn((fn: () => void) => fn),
      }),
    };

    fakeVault = {
      initialize: jest.fn(),
      unlockDefaultFolder: jest.fn(),
      storeFile: jest
        .fn()
        .mockImplementation((_filePath: string) => Promise.resolve(`file-${path.basename(_filePath)}`)),
    };

    (DatabaseManager.getInstance as jest.Mock).mockReturnValue(fakeDb);
    (VaultManager.getInstance as jest.Mock).mockReturnValue(fakeVault);
    (AuthManager.getInstance as jest.Mock).mockReturnValue({ isLoggedIn: () => true });
    (MetadataScrubber.getInstance as jest.Mock).mockReturnValue({ scrubMetadata: jest.fn().mockResolvedValue({ success: true }) });
    (AITagger.getInstance as jest.Mock).mockReturnValue({ tagImage: jest.fn().mockResolvedValue([]) });
    (logger.info as jest.Mock).mockClear();
    (logger.warn as jest.Mock).mockClear();
    (logger.error as jest.Mock).mockClear();
  });

  it('rejects an empty path via enqueueImages', () => {
    expect(() => LocalImportService.getInstance().enqueueImages('')).toThrow('Invalid path provided');
  });

  it('rejects a non-existent path via enqueueImages', () => {
    const bad = path.join(workDir, 'no-such-file.png');
    expect(() => LocalImportService.getInstance().enqueueImages([bad])).toThrow('No valid image paths provided');
  });

  it('accepts a valid image file and streams it into the vault', async () => {
    const tmpFile = path.join(workDir, 'photo.jpg');
    fs.writeFileSync(tmpFile, Buffer.alloc(1024));

    const info = LocalImportService.getInstance().enqueueFile(tmpFile);
    expect(info.jobId).toBeTruthy();
    expect(info.targetFolderId).toBeTruthy();

    await waitForIdle();
    const job = LocalImportService.getInstance().getJob(info.jobId)!;
    expect(job.status).toBe('completed');
    expect(job.successful).toBe(1);
    expect(job.failedCount).toBe(0);
    expect(fakeVault.storeFile).toHaveBeenCalledWith(
      tmpFile,
      expect.any(String),
      expect.objectContaining({ originalName: 'photo.jpg', mediaType: 'image', extension: '.jpg' })
    );
  });

  it('rejects unsupported file formats with a clear message', async () => {
    const txt = path.join(workDir, 'notes.txt');
    fs.writeFileSync(txt, 'hello');
    const info = LocalImportService.getInstance().enqueueFile(txt);
    await waitForIdle();
    const job = LocalImportService.getInstance().getJob(info.jobId)!;
    expect(job.failedCount).toBe(1);
    expect(job.items[0].error).toBe('Unsupported format');
  });

  it('scans a folder recursively and ingests supported files only', async () => {
    const img1 = path.join(workDir, 'a.jpg');
    const vid = path.join(workDir, 'b.mp4');
    const txt = path.join(workDir, 'c.txt');       // unsupported -> dropped
    const subdir = path.join(workDir, 'nested');
    fs.mkdirSync(subdir, { recursive: true });
    fs.writeFileSync(img1, '');
    fs.writeFileSync(vid, '');
    fs.writeFileSync(txt, '');

    const info = LocalImportService.getInstance().enqueueFolder(workDir);
    await waitForIdle();
    const job = LocalImportService.getInstance().getJob(info.jobId)!;
    expect(job.successful).toBe(2);
  });

  it('emits progress events matching final counts on mixed results', async () => {
    const events: any[] = [];
    const unsub = LocalImportService.onProgress((ev: any) => events.push(ev));

    // Use enqueueFile with a batch of paths (mixed supported/unsupported)
    const good = path.join(workDir, 'good.png');
    const bad = path.join(workDir, 'bad.unknown');
    fs.writeFileSync(good, '');
    fs.writeFileSync(bad, '');

    LocalImportService.getInstance().enqueueFile([good, bad]);
    await waitForIdle();

    expect(events.some((e: any) => e.status === 'running')).toBe(true);
    expect(events.some((e: any) => e.status === 'completed')).toBe(true);
    const last = events[events.length - 1];
    expect(last?.successful).toBe(1);
    expect(last?.failedCount).toBe(1);
    unsub();
  });

  it('honours maxItems and caps the batch', async () => {
    for (let i = 0; i < 100; i++) {
      fs.writeFileSync(path.join(workDir, `f${i}.jpg`), Buffer.alloc(1));
    }
    const info = LocalImportService.getInstance().enqueueFolder(workDir, { maxItems: 10 });
    await waitForIdle();
    const job = LocalImportService.getInstance().getJob(info.jobId)!;
    expect(job.totalItems).toBeLessThanOrEqual(10);
  });

  it('passes scrubMetadata through to MetadataScrubber for images/videos', async () => {
    const img = path.join(workDir, 'img.jpg');
    fs.writeFileSync(img, '');
    LocalImportService.getInstance().enqueueFile(img, { scrubMetadata: true });
    await waitForIdle();
    expect(MetadataScrubber.getInstance().scrubMetadata).toHaveBeenCalled();
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });
});

function waitForIdle(): Promise<void> {
  return new Promise((resolve) => {
    const start = Date.now();
    const interval = setInterval(() => {
      if (Date.now() - start > 5000 || LocalImportService.getInstance().getAllJobs().every((j: any) => j.status === 'completed' || j.status === 'failed')) {
        clearInterval(interval);
        resolve();
      }
    }, 50);
  });
}
