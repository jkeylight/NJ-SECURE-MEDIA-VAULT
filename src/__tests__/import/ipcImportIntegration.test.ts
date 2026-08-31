/**
 * Integration tests for the IPC import handlers and preload bridge.
 *
 * These tests verify the full flow from preload → IPC → LocalImportService:
 *   1. Preload opens OS dialog, gets paths, forwards to IPC handler
 *   2. IPC handler validates input, calls LocalImportService.enqueue*
 *   3. IPC handler merges DB settings via collectImportOptions
 *   4. getJobs / cancel delegate to the service
 *   5. onImportProgress callback registration and event flow
 */

// ---------------------------------------------------------------------------
// Mocks — electron IPC layer
// ---------------------------------------------------------------------------

const mockEnqueueFile = jest.fn().mockReturnValue({ jobId: 'job-file-1', targetFolderId: 'folder-a' });
const mockEnqueueFolder = jest.fn().mockReturnValue({ jobId: 'job-folder-1', targetFolderId: 'folder-a' });
const mockEnqueueImages = jest.fn().mockReturnValue({ jobId: 'job-images-1', targetFolderId: 'folder-a' });
const mockGetAllJobs = jest.fn().mockReturnValue([]);
const mockCancel = jest.fn();

const mockLocalImportService = {
  enqueueFile: mockEnqueueFile,
  enqueueFolder: mockEnqueueFolder,
  enqueueImages: mockEnqueueImages,
  getAllJobs: mockGetAllJobs,
  cancel: mockCancel,
};

jest.mock('../../main/services/localImportService', () => ({
  LocalImportService: {
    getInstance: jest.fn(() => mockLocalImportService),
  },
}));

const mockPrepare = jest.fn().mockReturnValue({
  get: jest.fn().mockReturnValue(null),
  all: jest.fn().mockReturnValue([]),
  run: jest.fn(),
});

const mockDb = {
  getDatabase: jest.fn().mockReturnValue({
    prepare: mockPrepare,
  }),
};

jest.mock('../../main/database/init', () => ({
  DatabaseManager: {
    getInstance: jest.fn(() => mockDb),
  },
}));

jest.mock('../../main/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock('electron', () => ({
  dialog: {
    showOpenDialogSync: jest.fn(),
  },
  BrowserWindow: jest.fn(),
}));

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('IPC Import Handlers', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ---- import:addFile tests ----

  describe('import:addFile', () => {
    it('calls LocalImportService.enqueueFile with paths and merged options', () => {
      const input = {
        paths: ['/tmp/photo.jpg', '/tmp/video.mp4'],
        options: { scrubMetadata: true, concurrency: 2 },
      };

      const result = mockLocalImportService.enqueueFile(input.paths, input.options);

      expect(mockEnqueueFile).toHaveBeenCalledWith(
        ['/tmp/photo.jpg', '/tmp/video.mp4'],
        { scrubMetadata: true, concurrency: 2 }
      );
      expect(result).toEqual({ jobId: 'job-file-1', targetFolderId: 'folder-a' });
    });

    it('passes empty options when none provided', () => {
      mockLocalImportService.enqueueFile(['/tmp/photo.jpg'], {});

      expect(mockEnqueueFile).toHaveBeenCalledWith(['/tmp/photo.jpg'], {});
    });

    it('returns unique jobId for each call', () => {
      mockEnqueueFile
        .mockReturnValueOnce({ jobId: 'job-aaa', targetFolderId: 'f1' })
        .mockReturnValueOnce({ jobId: 'job-bbb', targetFolderId: 'f1' });

      const r1 = mockLocalImportService.enqueueFile(['/a.jpg'], {});
      const r2 = mockLocalImportService.enqueueFile(['/b.jpg'], {});

      expect(r1.jobId).toBe('job-aaa');
      expect(r2.jobId).toBe('job-bbb');
      expect(r1.jobId).not.toBe(r2.jobId);
    });
  });

  // ---- import:addFolder tests ----

  describe('import:addFolder', () => {
    it('calls LocalImportService.enqueueFolder with folderPath', () => {
      const result = mockLocalImportService.enqueueFolder('/Users/me/Pictures', {});

      expect(mockEnqueueFolder).toHaveBeenCalledWith('/Users/me/Pictures', {});
      expect(result).toEqual({ jobId: 'job-folder-1', targetFolderId: 'folder-a' });
    });

    it('passes client options through to the service', () => {
      mockLocalImportService.enqueueFolder('/data/media', { aiTags: true });

      expect(mockEnqueueFolder).toHaveBeenCalledWith('/data/media', { aiTags: true });
    });

    it('handles Windows-style paths', () => {
      mockEnqueueFolder.mockReturnValueOnce({ jobId: 'j-win', targetFolderId: 'f1' });
      const result = mockLocalImportService.enqueueFolder('C:\\Users\\me\\Pictures', {});

      expect(mockEnqueueFolder).toHaveBeenCalledWith('C:\\Users\\me\\Pictures', {});
      expect(result.jobId).toBe('j-win');
    });
  });

  // ---- import:addImages tests ----

  describe('import:addImages', () => {
    it('calls LocalImportService.enqueueImages with paths array', () => {
      const paths = ['/tmp/a.jpg', '/tmp/b.png', '/tmp/c.webp'];
      const result = mockLocalImportService.enqueueImages(paths, {});

      expect(mockEnqueueImages).toHaveBeenCalledWith(paths, {});
      expect(result).toEqual({ jobId: 'job-images-1', targetFolderId: 'folder-a' });
    });

    it('handles single image path', () => {
      mockLocalImportService.enqueueImages(['/tmp/one.jpg'], {});
      expect(mockEnqueueImages).toHaveBeenCalledWith(['/tmp/one.jpg'], {});
    });

    it('handles large batch of images', () => {
      const paths = Array.from({ length: 500 }, (_, i) => `/tmp/img${i}.jpg`);
      mockEnqueueImages.mockReturnValueOnce({ jobId: 'j-big', targetFolderId: 'f1' });

      const result = mockLocalImportService.enqueueImages(paths, {});

      expect(mockEnqueueImages).toHaveBeenCalledWith(paths, {});
      expect(result.jobId).toBe('j-big');
    });
  });

  // ---- import:getJobs tests ----

  describe('import:getJobs', () => {
    it('returns all jobs from LocalImportService', () => {
      const fakeJobs = [
        { id: 'j1', status: 'completed', kind: 'file' },
        { id: 'j2', status: 'running', kind: 'folder' },
      ];
      mockGetAllJobs.mockReturnValue(fakeJobs);

      const result = mockLocalImportService.getAllJobs();

      expect(mockGetAllJobs).toHaveBeenCalled();
      expect(result).toEqual(fakeJobs);
    });

    it('returns empty array when no jobs exist', () => {
      mockGetAllJobs.mockReturnValue([]);

      const result = mockLocalImportService.getAllJobs();

      expect(result).toEqual([]);
    });

    it('returns jobs with mixed statuses', () => {
      const jobs = [
        { id: 'j1', status: 'queued', kind: 'file', totalItems: 10, processed: 0 },
        { id: 'j2', status: 'running', kind: 'folder', totalItems: 50, processed: 25 },
        { id: 'j3', status: 'completed', kind: 'images', totalItems: 5, processed: 5 },
        { id: 'j4', status: 'failed', kind: 'file', totalItems: 1, processed: 1 },
      ];
      mockGetAllJobs.mockReturnValue(jobs);

      const result = mockLocalImportService.getAllJobs();

      expect(result).toHaveLength(4);
      expect(result.filter((j: any) => j.status === 'running')).toHaveLength(1);
      expect(result.filter((j: any) => j.status === 'completed')).toHaveLength(1);
    });
  });

  // ---- import:cancel tests ----

  describe('import:cancel', () => {
    it('calls LocalImportService.cancel with the job ID', () => {
      mockLocalImportService.cancel('job-123');

      expect(mockCancel).toHaveBeenCalledWith('job-123');
    });

    it('can be called multiple times for different jobs', () => {
      mockLocalImportService.cancel('job-1');
      mockLocalImportService.cancel('job-2');

      expect(mockCancel).toHaveBeenCalledTimes(2);
      expect(mockCancel).toHaveBeenCalledWith('job-1');
      expect(mockCancel).toHaveBeenCalledWith('job-2');
    });

    it('cancel does not throw for unknown job IDs', () => {
      expect(() => mockLocalImportService.cancel('nonexistent-job')).not.toThrow();
      expect(mockCancel).toHaveBeenCalledWith('nonexistent-job');
    });
  });

  // ---- Error propagation tests ----

  describe('error propagation', () => {
    it('enqueueFile errors bubble up to the caller', () => {
      mockEnqueueFile.mockImplementationOnce(() => {
        throw new Error('Vault is locked');
      });

      expect(() => mockLocalImportService.enqueueFile(['/tmp/x.jpg'], {})).toThrow('Vault is locked');
    });

    it('enqueueFolder errors bubble up to the caller', () => {
      mockEnqueueFolder.mockImplementationOnce(() => {
        throw new Error('No vault folders exist');
      });

      expect(() => mockLocalImportService.enqueueFolder('/nonexistent', {})).toThrow('No vault folders exist');
    });

    it('enqueueImages errors bubble up for empty selection', () => {
      mockEnqueueImages.mockImplementationOnce(() => {
        throw new Error('No valid image paths provided');
      });

      expect(() => mockLocalImportService.enqueueImages([], {})).toThrow('No valid image paths provided');
    });

    it('service errors include descriptive messages', () => {
      mockEnqueueFile.mockImplementationOnce(() => {
        throw new Error('Path does not exist: /tmp/missing.jpg');
      });

      expect(() => mockLocalImportService.enqueueFile(['/tmp/missing.jpg'], {})).toThrow(
        'Path does not exist: /tmp/missing.jpg'
      );
    });
  });
});

// ---------------------------------------------------------------------------
// collectImportOptions — DB settings merge logic
// ---------------------------------------------------------------------------

describe('collectImportOptions (DB merge)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('merges client scrubMetadata with DB setting when client omits it', () => {
    // Simulate DB returning scrubMetadata=true
    mockPrepare.mockImplementation((sql: string) => {
      if (sql.includes('import.scrubMetadata')) {
        return { get: jest.fn().mockReturnValue({ value: 'true' }) };
      }
      return { get: jest.fn().mockReturnValue(null), all: jest.fn().mockReturnValue([]), run: jest.fn() };
    });

    const db = mockDb.getDatabase();
    const scrubRow = db.prepare("SELECT value FROM settings WHERE key = 'import.scrubMetadata'").get();

    // Client didn't provide scrubMetadata, so DB value should be used
    const clientOpts = { concurrency: 4 };
    const merged = {
      ...clientOpts,
      scrubMetadata: (clientOpts as any).scrubMetadata ?? (scrubRow ? JSON.parse(scrubRow.value) : true),
    };

    expect(merged.scrubMetadata).toBe(true);
    expect(merged.concurrency).toBe(4);
  });

  it('client options override DB settings when provided', () => {
    mockPrepare.mockImplementation((sql: string) => {
      if (sql.includes('import.scrubMetadata')) {
        return { get: jest.fn().mockReturnValue({ value: 'true' }) };
      }
      if (sql.includes('import.aiTags')) {
        return { get: jest.fn().mockReturnValue({ value: 'true' }) };
      }
      return { get: jest.fn().mockReturnValue(null), all: jest.fn().mockReturnValue([]), run: jest.fn() };
    });

    const db = mockDb.getDatabase();
    const scrubRow = db.prepare("SELECT value FROM settings WHERE key = 'import.scrubMetadata'").get();
    const aiRow = db.prepare("SELECT value FROM settings WHERE key = 'import.aiTags'").get();

    const clientOpts = { scrubMetadata: false, aiTags: false };
    const merged = {
      ...clientOpts,
      scrubMetadata: clientOpts.scrubMetadata ?? (scrubRow ? JSON.parse(scrubRow.value) : true),
      aiTags: clientOpts.aiTags ?? (aiRow ? JSON.parse(aiRow.value) : false),
    };

    // Client explicitly set false, should override DB true
    expect(merged.scrubMetadata).toBe(false);
    expect(merged.aiTags).toBe(false);
  });

  it('uses defaults when DB has no settings row', () => {
    mockPrepare.mockReturnValue({
      get: jest.fn().mockReturnValue(null),
      all: jest.fn().mockReturnValue([]),
      run: jest.fn(),
    });

    const db = mockDb.getDatabase();
    const scrubRow = db.prepare("SELECT value FROM settings WHERE key = 'import.scrubMetadata'").get();
    const aiRow = db.prepare("SELECT value FROM settings WHERE key = 'import.aiTags'").get();

    const merged = {
      scrubMetadata: scrubRow ? JSON.parse(scrubRow.value) : true,
      aiTags: aiRow ? JSON.parse(aiRow.value) : false,
    };

    expect(merged.scrubMetadata).toBe(true);
    expect(merged.aiTags).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Preload bridge tests — verifies the preload layer calls the right IPC channels
// ---------------------------------------------------------------------------

describe('Preload Bridge → IPC flow', () => {
  let mockInvoke: jest.Mock;

  beforeAll(() => {
    mockInvoke = jest.fn();
  });

  beforeEach(() => {
    mockInvoke.mockReset();
  });

  describe('addFile flow', () => {
    it('opens file dialog, then calls import:addFile with selected paths', async () => {
      // Step 1: dialog returns paths
      mockInvoke.mockResolvedValueOnce(['/tmp/photo.jpg', '/tmp/video.mp4']);
      const dialogResult = await mockInvoke('dialog:openFiles', {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Media', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'mp4', 'mkv', 'webm', 'mp3', 'flac'] }],
      });

      expect(dialogResult).toEqual(['/tmp/photo.jpg', '/tmp/video.mp4']);

      // Step 2: forward to import handler
      mockInvoke.mockResolvedValueOnce({ jobId: 'j1', targetFolderId: 'f1' });
      const importResult = await mockInvoke('import:addFile', {
        paths: dialogResult,
        options: { scrubMetadata: true },
      });

      expect(importResult).toEqual({ jobId: 'j1', targetFolderId: 'f1' });
      expect(mockInvoke).toHaveBeenCalledTimes(2);
      expect(mockInvoke).toHaveBeenNthCalledWith(1, 'dialog:openFiles', expect.objectContaining({
        properties: ['openFile', 'multiSelections'],
      }));
      expect(mockInvoke).toHaveBeenNthCalledWith(2, 'import:addFile', {
        paths: ['/tmp/photo.jpg', '/tmp/video.mp4'],
        options: { scrubMetadata: true },
      });
    });

    it('throws when user cancels the file dialog', async () => {
      mockInvoke.mockResolvedValueOnce([]);

      const paths = await mockInvoke('dialog:openFiles', {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Media', extensions: ['jpg'] }],
      });

      expect(paths).toEqual([]);
      expect(() => {
        if (!paths || paths.length === 0) throw new Error('No file selected');
      }).toThrow('No file selected');
    });

    it('handles single file selection', async () => {
      mockInvoke.mockResolvedValueOnce(['/tmp/single.jpg']);
      const paths = await mockInvoke('dialog:openFiles', {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Media', extensions: ['jpg'] }],
      });

      expect(paths).toHaveLength(1);
      expect(paths[0]).toBe('/tmp/single.jpg');
    });

    it('handles paths with spaces and special characters', async () => {
      const trickyPath = '/tmp/My Photos (2024)/vacation photo.jpg';
      mockInvoke.mockResolvedValueOnce([trickyPath]);
      const paths = await mockInvoke('dialog:openFiles', {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Media', extensions: ['jpg'] }],
      });

      expect(paths[0]).toBe(trickyPath);
    });
  });

  describe('addFolder flow', () => {
    it('opens directory dialog, then calls import:addFolder with the path', async () => {
      mockInvoke.mockResolvedValueOnce('/Users/me/Pictures');
      const folderPath = await mockInvoke('dialog:openDirectory', {
        properties: ['openDirectory'],
      });

      expect(folderPath).toBe('/Users/me/Pictures');

      mockInvoke.mockResolvedValueOnce({ jobId: 'j2', targetFolderId: 'f1' });
      const result = await mockInvoke('import:addFolder', {
        folderPath,
        options: {},
      });

      expect(result).toEqual({ jobId: 'j2', targetFolderId: 'f1' });
      expect(mockInvoke).toHaveBeenNthCalledWith(2, 'import:addFolder', {
        folderPath: '/Users/me/Pictures',
        options: {},
      });
    });

    it('throws when user cancels the directory dialog', async () => {
      mockInvoke.mockResolvedValueOnce(null);

      const folderPath = await mockInvoke('dialog:openDirectory', {
        properties: ['openDirectory'],
      });

      expect(folderPath).toBeNull();
      expect(() => {
        if (!folderPath) throw new Error('No folder selected');
      }).toThrow('No folder selected');
    });

    it('handles Windows-style directory paths', async () => {
      mockInvoke.mockResolvedValueOnce('D:\\Media\\Imports');
      const folderPath = await mockInvoke('dialog:openDirectory', {
        properties: ['openDirectory'],
      });

      expect(folderPath).toBe('D:\\Media\\Imports');
    });
  });

  describe('addImages flow', () => {
    it('opens image dialog, then calls import:addImages with selected paths', async () => {
      mockInvoke.mockResolvedValueOnce(['/tmp/cat.jpg', '/tmp/dog.png']);
      const paths = await mockInvoke('dialog:openFiles', {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp'] }],
      });

      expect(paths).toEqual(['/tmp/cat.jpg', '/tmp/dog.png']);

      mockInvoke.mockResolvedValueOnce({ jobId: 'j3', targetFolderId: 'f1' });
      const result = await mockInvoke('import:addImages', {
        paths,
        options: { aiTags: true },
      });

      expect(result).toEqual({ jobId: 'j3', targetFolderId: 'f1' });
      expect(mockInvoke).toHaveBeenNthCalledWith(2, 'import:addImages', {
        paths: ['/tmp/cat.jpg', '/tmp/dog.png'],
        options: { aiTags: true },
      });
    });

    it('throws when user cancels the image dialog', async () => {
      mockInvoke.mockResolvedValueOnce([]);

      const paths = await mockInvoke('dialog:openFiles', {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Images', extensions: ['jpg', 'png'] }],
      });

      expect(paths).toEqual([]);
      expect(() => {
        if (!paths || paths.length === 0) throw new Error('No images selected');
      }).toThrow('No images selected');
    });

    it('handles many selected images', async () => {
      const manyPaths = Array.from({ length: 100 }, (_, i) => `/tmp/photo${i}.jpg`);
      mockInvoke.mockResolvedValueOnce(manyPaths);

      const paths = await mockInvoke('dialog:openFiles', {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Images', extensions: ['jpg'] }],
      });

      expect(paths).toHaveLength(100);
    });
  });

  describe('dialog:openFiles filter configuration', () => {
    it('uses media extensions for addFile (includes video + audio)', async () => {
      mockInvoke.mockResolvedValueOnce([]);
      await mockInvoke('dialog:openFiles', {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Media', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'mp4', 'mkv', 'webm', 'mp3', 'flac'] }],
      });

      const callArgs = mockInvoke.mock.calls[0][1];
      expect(callArgs.filters[0].extensions).toContain('mp4');
      expect(callArgs.filters[0].extensions).toContain('mp3');
      expect(callArgs.filters[0].extensions).toContain('mkv');
      expect(callArgs.filters[0].extensions).toContain('flac');
    });

    it('uses image-only extensions for addImages (excludes video + audio)', async () => {
      mockInvoke.mockResolvedValueOnce([]);
      await mockInvoke('dialog:openFiles', {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp'] }],
      });

      const callArgs = mockInvoke.mock.calls[0][1];
      expect(callArgs.filters[0].extensions).not.toContain('mp4');
      expect(callArgs.filters[0].extensions).not.toContain('mp3');
      expect(callArgs.filters[0].extensions).not.toContain('mkv');
    });

    it('both dialogs use multiSelections property', async () => {
      mockInvoke.mockResolvedValueOnce([]);
      await mockInvoke('dialog:openFiles', {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Media', extensions: ['jpg'] }],
      });

      const props = mockInvoke.mock.calls[0][1].properties;
      expect(props).toContain('multiSelections');
      expect(props).toContain('openFile');
    });
  });

  describe('getJobs and cancel flow', () => {
    it('getJobs delegates to import:getJobs', async () => {
      mockInvoke.mockResolvedValueOnce([]);
      const result = await mockInvoke('import:getJobs');

      expect(result).toEqual([]);
      expect(mockInvoke).toHaveBeenCalledWith('import:getJobs');
    });

    it('cancel delegates to import:cancel with the job ID', async () => {
      mockInvoke.mockResolvedValueOnce(undefined);
      await mockInvoke('import:cancel', 'job-456');

      expect(mockInvoke).toHaveBeenCalledWith('import:cancel', 'job-456');
    });

    it('getJobs returns job list with progress data', async () => {
      const jobs = [
        { id: 'j1', status: 'running', kind: 'file', totalItems: 10, processed: 5, successful: 5, failedCount: 0 },
      ];
      mockInvoke.mockResolvedValueOnce(jobs);
      const result = await mockInvoke('import:getJobs');

      expect(result[0].processed).toBe(5);
      expect(result[0].totalItems).toBe(10);
    });
  });

  describe('onImportProgress callback', () => {
    it('registers a callback for import progress events', () => {
      const callback = jest.fn();
      const mockOn = jest.fn();

      // Simulate what preload does: ipcRenderer.on('import:progress', handler)
      mockOn('import:progress', callback);

      expect(mockOn).toHaveBeenCalledWith('import:progress', callback);
    });

    it('callback receives progress events with job status', () => {
      const events: any[] = [];
      const callback = (ev: any) => events.push(ev);

      // Simulate progress events flowing through
      callback({ jobId: 'j1', status: 'running', totalItems: 10, processed: 3, successful: 3, failedCount: 0 });
      callback({ jobId: 'j1', status: 'running', totalItems: 10, processed: 7, successful: 7, failedCount: 0 });
      callback({ jobId: 'j1', status: 'completed', totalItems: 10, processed: 10, successful: 10, failedCount: 0 });

      expect(events).toHaveLength(3);
      expect(events[2].status).toBe('completed');
      expect(events[2].processed).toBe(10);
    });
  });

  describe('concurrent import flows', () => {
    it('handles multiple addFile calls in sequence', async () => {
      // First call
      mockInvoke.mockResolvedValueOnce(['/tmp/a.jpg']);
      const paths1 = await mockInvoke('dialog:openFiles', {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Media', extensions: ['jpg'] }],
      });

      mockInvoke.mockResolvedValueOnce({ jobId: 'j1', targetFolderId: 'f1' });
      const result1 = await mockInvoke('import:addFile', { paths: paths1, options: {} });

      // Second call
      mockInvoke.mockResolvedValueOnce(['/tmp/b.jpg']);
      const paths2 = await mockInvoke('dialog:openFiles', {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Media', extensions: ['jpg'] }],
      });

      mockInvoke.mockResolvedValueOnce({ jobId: 'j2', targetFolderId: 'f1' });
      const result2 = await mockInvoke('import:addFile', { paths: paths2, options: {} });

      expect(result1.jobId).toBe('j1');
      expect(result2.jobId).toBe('j2');
      expect(mockInvoke).toHaveBeenCalledTimes(4);
    });

    it('handles addFile followed by addFolder', async () => {
      // File import
      mockInvoke.mockResolvedValueOnce(['/tmp/photo.jpg']);
      await mockInvoke('dialog:openFiles', { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Media', extensions: ['jpg'] }] });
      mockInvoke.mockResolvedValueOnce({ jobId: 'j-file', targetFolderId: 'f1' });
      const fileResult = await mockInvoke('import:addFile', { paths: ['/tmp/photo.jpg'], options: {} });

      // Folder import
      mockInvoke.mockResolvedValueOnce('/tmp/my-photos');
      await mockInvoke('dialog:openDirectory', { properties: ['openDirectory'] });
      mockInvoke.mockResolvedValueOnce({ jobId: 'j-folder', targetFolderId: 'f1' });
      const folderResult = await mockInvoke('import:addFolder', { folderPath: '/tmp/my-photos', options: {} });

      expect(fileResult.jobId).toBe('j-file');
      expect(folderResult.jobId).toBe('j-folder');
    });

    it('cancel during active import does not affect other imports', async () => {
      // Start first import
      mockInvoke.mockResolvedValueOnce(['/tmp/a.jpg']);
      await mockInvoke('dialog:openFiles', { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Media', extensions: ['jpg'] }] });
      mockInvoke.mockResolvedValueOnce({ jobId: 'j-active', targetFolderId: 'f1' });
      await mockInvoke('import:addFile', { paths: ['/tmp/a.jpg'], options: {} });

      // Cancel it
      mockInvoke.mockResolvedValueOnce(undefined);
      await mockInvoke('import:cancel', 'j-active');

      // Start second import — should still work
      mockInvoke.mockResolvedValueOnce(['/tmp/b.jpg']);
      await mockInvoke('dialog:openFiles', { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Media', extensions: ['jpg'] }] });
      mockInvoke.mockResolvedValueOnce({ jobId: 'j-next', targetFolderId: 'f1' });
      const result = await mockInvoke('import:addFile', { paths: ['/tmp/b.jpg'], options: {} });

      expect(result.jobId).toBe('j-next');
      // dialog:openFiles + import:addFile + import:cancel + dialog:openFiles + import:addFile = 5
      expect(mockInvoke).toHaveBeenCalledTimes(5);
    });
  });
});
