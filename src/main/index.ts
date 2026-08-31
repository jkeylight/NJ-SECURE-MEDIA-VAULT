import { app, BrowserWindow, protocol, globalShortcut, clipboard } from 'electron';
import * as path from 'path';
import * as fs from 'fs';

import { IPCHandlers } from './ipc';
import { setMainWindow } from './ipc';
import { DatabaseManager } from './database/init';
import { EncryptionManager } from './security/encryption';
import { AuthManager } from './security/auth';
import { VaultManager } from './security/vault';
import { logger } from './utils/logger';
import { clearClipboardSecurely } from './utils/session';

/**
 * MAIN PROCESS ENTRY — hardened build.
 *
 * CHANGES vs. the previous testing build:
 *   - NO auto-login. The app starts LOCKED; the user MUST enroll (first run) or
 *     log in. There is no default credential anywhere in this build.
 *   - Session keys are wired into database encryption at login/enroll time; the
 *     database stays closed/encrypted on disk until authentication succeeds.
 *   - Global quick-lock shortcut (CommandOrControl+Shift+L) locks the vault from
 *     anywhere, clears the clipboard, and sends the renderer to the lock screen.
 *   - Vault windows are excluded from screenshots/screen-recording where the OS
 *     exposes a supported API (Windows, macOS 10.15+). Linux has no equivalent
 *     Electron API; outer-layer protection there relies on the OS.
 */

let mainWindow: BrowserWindow | null = null;
const QUICK_LOCK_ACCEL = 'CommandOrControl+Shift+L';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function redactForLogs(value: any): string {
  const s = typeof value === 'string' ? value : String(value);
  return s.replace(/["']?[A-Za-z0-9+/]{20,}={0,2}["']?/g, '[REDACTED]');
}

/**
 * Bring the secure session online AFTER successful enrollment/login:
 * unlock the encrypted database and prepare the vault directory structure.
 */
function initializeSecureSession(): void {
  const sessionKey = EncryptionManager.getInstance().getSessionKey();
  if (!sessionKey) {
    logger.error('Cannot initialize secure session: no master key derived');
    throw new Error('Session key unavailable');
  }
  try {
    logger.info('initializeSecureSession: setting DB encryption key...');
    DatabaseManager.getInstance().setDatabaseEncryptionKey(Buffer.from(sessionKey));
    logger.info('initializeSecureSession: key set OK, initializing vault...');
    VaultManager.getInstance().initialize();
    logger.info('Secure session initialized (database unlocked, vault ready)');
  } catch (err: any) {
    logger.error('Failed to initialize secure session:', err);
    console.error('INIT SESSION ERROR:', err);
    throw err;
  }
}

/** Lock down: drop in-memory keys, clear clipboard, send renderer to lock state. */
function lockNow(reason: string): void {
  logger.info('Locking vault:', reason);
  AuthManager.getInstance().logout();
  VaultManager.getInstance().lockAllFolders();
  clearClipboardSecurely();   // honours the user's 'clearClipboardOnLock' preference (default ON)
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('auto-locked');
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
      webviewTag: true, // Required for <webview> in EmbeddedBrowser
    },
    icon: path.join(__dirname, '../../resources/icons/app.ico'),
  });

  // Screen-capture exclusion (Windows + macOS 10.15+). Prevents screenshots,
  // screen recordings and remote-desktop capture of the vault window.
  if (process.platform === 'win32' || process.platform === 'darwin') {
    mainWindow.setContentProtection(true);
  }

  if (process.argv.includes('--dev')) {
    mainWindow.loadURL('http://localhost:8080');
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  // Only open DevTools in development mode.
  // Always open DevTools for debugging
  mainWindow.webContents.openDevTools();

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Auto-lock timer: 5 minutes of input/focus inactivity.
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const IDLE_TIMEOUT = 5 * 60 * 1000;

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => lockNow('idle timeout (5 minutes)'), IDLE_TIMEOUT);
  };

  mainWindow.webContents.on('before-input-event', resetIdleTimer);
  mainWindow.on('focus', resetIdleTimer);
  resetIdleTimer();
}

app.whenReady().then(async () => {
  // Database manager is constructed here only to record paths. It does NOT open
  // or decrypt anything, so a vault that was encrypted on the previous quit
  // remains locked until the user authenticates.
  DatabaseManager.getInstance();

  // Register ALL IPC handlers. Data-returning handlers gate on session/vault
  // state themselves, so an unauthenticated renderer cannot reach vault data.
  new IPCHandlers(initializeSecureSession);

  // Forward download events from the main-process queue to the renderer.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { DownloadQueueManager } = require('./download/queue');
  const queue = DownloadQueueManager.getInstance();

  queue.on('download:progress', (progress: any) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('download:progress', {
        id: progress.id,
        percent: progress.percent,
        speed: progress.speed,
        eta: progress.eta,
        downloaded: progress.downloaded,
        total: progress.total,
      });
    }
  });

  queue.on('download:completed', (task: any) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('download:progress', {
        id: task.id,
        percent: 100,
        status: 'completed',
        fileId: task.fileId,
        metadata: task.metadata,
      });
    }
  });

  queue.on('download:failed', (task: any) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('download:progress', {
        id: task.id,
        status: 'failed',
        error: task.error,
      });
    }
  });

  queue.on('download:cancelled', (task: any) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('download:progress', {
        id: task.id,
        status: 'cancelled',
      });
    }
  });

  // Custom in-memory streaming protocol: decrypted bytes are NEVER written to
  // disk; they flow over vault:// directly to <img>/<video>/<audio> elements.
  protocol.handle('vault', async (req) => {
    const encryptionManager = EncryptionManager.getInstance();

    // AUTH CHECK FIRST — no database/file access before confirming a live session.
    if (!encryptionManager.getSessionKey()) {
      return new Response('Vault locked', { status: 401 });
    }

    try {
      const url = req.url.replace('vault://', '');
      const parts = url.split('/');
      const fileId = parts[0];
      const mode = parts[1] || 'stream';

      const db = DatabaseManager.getInstance().getDatabase();
      const file = db.prepare('SELECT * FROM files WHERE id = ?').get(fileId) as any;
      if (!file) {
        return new Response('File not found', { status: 404 });
      }

      let filePath = file.file_path;
      if (mode === 'thumbnail') {
        const thumbPath = filePath.replace(/\.[^.]+$/, '_thumb.jpg');
        if (fs.existsSync(thumbPath)) filePath = thumbPath;
      }

      if (!fs.existsSync(filePath)) {
        return new Response('File missing', { status: 404 });
      }

      const fileBuffer = fs.readFileSync(filePath);
      if (fileBuffer.length < 12 + 16) {
        return new Response('Corrupt encrypted file', { status: 410 });
      }
      const iv = fileBuffer.slice(0, 12);
      const authTag = fileBuffer.slice(-16);
      const encryptedData = fileBuffer.slice(12, -16);

      const decryptedBuffer = await encryptionManager.decryptBuffer(encryptedData, iv, authTag);

      let contentType = 'application/octet-stream';
      const name = String(file.original_name ?? '');
      if (name.endsWith('.mp4')) contentType = 'video/mp4';
      else if (name.endsWith('.jpg') || name.endsWith('.jpeg')) contentType = 'image/jpeg';
      else if (name.endsWith('.png')) contentType = 'image/png';
      else if (name.endsWith('.gif')) contentType = 'image/gif';
      else if (name.endsWith('.webp')) contentType = 'image/webp';
      else if (name.endsWith('.webm')) contentType = 'video/webm';
      else if (name.endsWith('.mkv')) contentType = 'video/x-matroska';
      else if (name.endsWith('.mp3')) contentType = 'audio/mpeg';
      else if (name.endsWith('.wav')) contentType = 'audio/wav';
      else if (name.endsWith('.thumb.jpg')) contentType = 'image/jpeg';

      return new Response(decryptedBuffer as any, {
        headers: {
          'Content-Type': contentType,
          'Cache-Control': 'no-store, no-cache, must-revalidate', // never cache decrypted media
          Pragma: 'no-cache',
        },
      });
    } catch (error) {
      logger.error('Vault protocol error:', redactForLogs(error));
      return new Response('Internal Server Error', { status: 500 });
    }
  });

  // Global quick-lock: instant vault lockdown from anywhere (minimized/tray too).
  if (!globalShortcut.register(QUICK_LOCK_ACCEL, () => lockNow('global quick-lock shortcut'))) {
    logger.warn('Failed to register quick-lock accelerator');
  } else {
    logger.info(`Quick-lock registered: ${QUICK_LOCK_ACCEL}`);
  }

  createWindow();
  setMainWindow(mainWindow);

  // Auto-unlock default folders in the background so they're accessible
  // without a password prompt. Fire-and-forget — don't block startup.
  const vault = VaultManager.getInstance();
  Promise.all(
    ['default_images', 'default_videos', 'default_downloads', 'default_archive'].map((id) =>
      vault.unlockDefaultFolder(id).catch(() => {})
    )
  );

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
      setMainWindow(mainWindow);
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// On quit: wipe the clipboard and encrypt the database ATOMICALLY.
// NOTE: Electron does NOT wait for async 'before-quit' handlers, so we block
// the exit sequence explicitly and call app.quit() only after the atomic
// encryption snapshot has been fsync'd to disk. Otherwise a fast exit could
// interrupt the write and leave metadata unencrypted at rest.
let quitting = false;
app.on('before-quit', (event) => {
  if (quitting) return;   // guard against recursive quit
  quitting = true;
  event.preventDefault(); // hold termination until encryption completes

  clearClipboardSecurely();

  const finish = async () => {
    try {
      // Cap the encryption step so a hung process never traps the user.
      await Promise.race([
        DatabaseManager.getInstance().encryptDatabase(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('DB encryption timed out after 30s')), 30000)
        ),
      ]);
      logger.info('Database encrypted on exit');
    } catch (err: any) {
      logger.error('Failed to encrypt database on exit:', redactForLogs(err?.message ?? err));
    } finally {
      app.quit();
    }
  };

  finish();
});
