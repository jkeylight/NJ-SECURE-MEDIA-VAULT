import { create } from 'zustand';
import { ipcRenderer } from 'electron';

interface DownloadTask {
  id: string;
  url: string;
  status: 'pending' | 'downloading' | 'paused' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  speed?: string;
  eta?: string;
  metadata?: any;
  error?: string;
  fileId?: string;
}

interface DownloadState {
  activeDownloads: DownloadTask[];
  completedDownloads: DownloadTask[];
  failedDownloads: DownloadTask[];
  isDownloading: boolean;
  
  addDownload: (url: string, options?: any) => Promise<string>;
  addBulkDownloads: (urls: string[], options?: any) => Promise<string[]>;
  pauseDownload: (id: string) => Promise<void>;
  resumeDownload: (id: string) => Promise<void>;
  cancelDownload: (id: string) => Promise<void>;
  updateProgress: (progress: any) => void;
  clearCompleted: () => void;
}

export const useDownloadStore = create<DownloadState>((set, get) => ({
  activeDownloads: [],
  completedDownloads: [],
  failedDownloads: [],
  isDownloading: false,

  addDownload: async (url: string, options?: any) => {
    const id = await ipcRenderer.invoke('download:add', url, options);
    
    set(state => ({
      activeDownloads: [...state.activeDownloads, {
        id,
        url,
        status: 'pending',
        progress: 0
      }],
      isDownloading: true
    }));
    
    return id;
  },

  addBulkDownloads: async (urls: string[], options?: any) => {
    const ids = await ipcRenderer.invoke('download:addBulk', urls, options);
    
    const newTasks = urls.map((url, index) => ({
      id: ids[index],
      url,
      status: 'pending' as const,
      progress: 0
    }));
    
    set(state => ({
      activeDownloads: [...state.activeDownloads, ...newTasks],
      isDownloading: true
    }));
    
    return ids;
  },

  pauseDownload: async (id: string) => {
    await ipcRenderer.invoke('download:pause', id);
    
    set(state => ({
      activeDownloads: state.activeDownloads.map(task =>
        task.id === id ? { ...task, status: 'paused' } : task
      )
    }));
  },

  resumeDownload: async (id: string) => {
    await ipcRenderer.invoke('download:resume', id);
    
    set(state => ({
      activeDownloads: state.activeDownloads.map(task =>
        task.id === id ? { ...task, status: 'pending' } : task
      )
    }));
  },

  cancelDownload: async (id: string) => {
    await ipcRenderer.invoke('download:cancel', id);
    
    set(state => ({
      activeDownloads: state.activeDownloads.filter(task => task.id !== id)
    }));
  },

  updateProgress: (progress: any) => {
    set(state => ({
      activeDownloads: state.activeDownloads.map(task =>
        task.id === progress.id ? { ...task, ...progress } : task
      )
    }));
  },

  clearCompleted: () => {
    set(state => ({
      completedDownloads: [],
      failedDownloads: []
    }));
  }
}));