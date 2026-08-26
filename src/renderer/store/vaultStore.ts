import { create } from 'zustand';
import { ipcRenderer } from 'electron';

interface FileItem {
  id: string;
  filename: string;
  original_name: string;
  file_size: number;
  mime_type: string;
  media_type: 'image' | 'video' | 'audio' | 'other';
  extension: string;
  source_url: string;
  downloaded_at: string;
  folder_id: string;
}

interface Folder {
  id: string;
  name: string;
  parent_id: string | null;
  encrypted: number;
  password_protected: number;
}

interface VaultState {
  files: FileItem[];
  folders: Folder[];
  currentFolder: string | null;
  selectedFiles: string[];
  isLoading: boolean;
  isLocked: boolean;
  
  initializeVault: () => Promise<void>;
  loadFiles: (folderId?: string) => Promise<void>;
  loadFolders: () => Promise<void>;
  createFolder: (name: string, password?: string) => Promise<string>;
  unlockFolder: (folderId: string, password?: string) => Promise<boolean>;
  lockFolder: (folderId: string) => Promise<void>;
  selectFile: (fileId: string) => void;
  deselectFile: (fileId: string) => void;
  selectAll: () => void;
  clearSelection: () => void;
  setCurrentFolder: (folderId: string | null) => void;
}

export const useVaultStore = create<VaultState>((set, get) => ({
  files: [],
  folders: [],
  currentFolder: null,
  selectedFiles: [],
  isLoading: false,
  isLocked: true,

  initializeVault: async () => {
    set({ isLoading: true });
    
    await Promise.all([
      get().loadFolders(),
      get().loadFiles()
    ]);
    
    set({ isLoading: false, isLocked: false });
  },

  loadFiles: async (folderId?: string) => {
    const files = await ipcRenderer.invoke('vault:listFiles', folderId);
    set({ files });
  },

  loadFolders: async () => {
    const folders = await ipcRenderer.invoke('vault:listFolders');
    set({ folders });
  },

  createFolder: async (name: string, password?: string) => {
    const folderId = await ipcRenderer.invoke('vault:createFolder', name, password);
    await get().loadFolders();
    return folderId;
  },

  unlockFolder: async (folderId: string, password?: string) => {
    const success = await ipcRenderer.invoke('vault:unlockFolder', folderId, password);
    
    if (success) {
      await get().loadFiles(folderId);
    }
    
    return success;
  },

  lockFolder: async (folderId: string) => {
    await ipcRenderer.invoke('vault:lockFolder', folderId);
    await get().loadFiles();
  },

  selectFile: (fileId: string) => {
    set(state => ({
      selectedFiles: [...state.selectedFiles, fileId]
    }));
  },

  deselectFile: (fileId: string) => {
    set(state => ({
      selectedFiles: state.selectedFiles.filter(id => id !== fileId)
    }));
  },

  selectAll: () => {
    set(state => ({
      selectedFiles: state.files.map(file => file.id)
    }));
  },

  clearSelection: () => {
    set({ selectedFiles: [] });
  },

  setCurrentFolder: (folderId: string | null) => {
    set({ currentFolder: folderId });
    get().loadFiles(folderId || undefined);
  }
}));
