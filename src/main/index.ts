import { app, BrowserWindow, protocol } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { IPCHandlers } from './ipc';
import { DatabaseManager } from './database/init';
import { EncryptionManager } from './security/encryption';
import { autoUpdater } from 'electron-updater';

let mainWindow: BrowserWindow | null = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
    icon: path.join(__dirname, '../../resources/icons/app.ico')
  });

  if (process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://localhost:8080');
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  // Initialize Database
  DatabaseManager.getInstance();

  // Register IPC Handlers
  new IPCHandlers();

  // Configure Auto-Updater
  autoUpdater.checkForUpdatesAndNotify();

  // Register Custom In-Memory Streaming Protocol
  protocol.handle('vault', async (req) => {
    try {
      const url = req.url.replace('vault://', '');
      let filePath = decodeURIComponent(url);
      
      // Windows absolute path handling (e.g. vault:///C:/path -> C:/path)
      if (process.platform === 'win32' && filePath.startsWith('/')) {
        filePath = filePath.substring(1);
      }

      const encryptionManager = EncryptionManager.getInstance();
      if (!encryptionManager.getSessionKey()) {
        return new Response('Vault locked', { status: 401 });
      }

      if (!fs.existsSync(filePath)) {
        return new Response('Not found', { status: 404 });
      }

      const fileBuffer = fs.readFileSync(filePath);
      const iv = fileBuffer.slice(0, 12);
      const authTag = fileBuffer.slice(-16);
      const encryptedData = fileBuffer.slice(12, -16);
      
      const decryptedBuffer = await encryptionManager.decryptBuffer(encryptedData, iv, authTag);
      
      // Guess mime type roughly from extension if needed, else stream generic
      let contentType = 'application/octet-stream';
      if (filePath.endsWith('.mp4')) contentType = 'video/mp4';
      if (filePath.endsWith('.jpg') || filePath.endsWith('.jpeg')) contentType = 'image/jpeg';
      if (filePath.endsWith('.png')) contentType = 'image/png';
      
      return new Response(decryptedBuffer as any, {
        headers: { 'Content-Type': contentType }
      });
    } catch (error) {
      console.error('Vault protocol error:', error);
      return new Response('Internal Server Error', { status: 500 });
    }
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
