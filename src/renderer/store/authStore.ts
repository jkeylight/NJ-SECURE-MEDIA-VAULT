import { create } from 'zustand';
import { ipcRenderer } from 'electron';

interface AuthState {
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  failedAttempts: number;
  isLocked: boolean;
  lockoutUntil: number | null;
  
  login: (password: string) => Promise<boolean>;
  logout: () => Promise<void>;
  checkAuth: () => Promise<void>;
  resetFailedAttempts: () => void;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  isAuthenticated: false,
  isLoading: false,
  error: null,
  failedAttempts: 0,
  isLocked: false,
  lockoutUntil: null,

  login: async (password: string) => {
    set({ isLoading: true, error: null });
    
    try {
      const result = await ipcRenderer.invoke('auth:login', password);
      
      if (result) {
        set({ 
          isAuthenticated: true, 
          isLoading: false,
          failedAttempts: 0,
          error: null
        });
        return true;
      }
      
      return false;
    } catch (error: any) {
      set({ 
        isLoading: false,
        error: error.message,
        failedAttempts: get().failedAttempts + 1
      });
      return false;
    }
  },

  logout: async () => {
    await ipcRenderer.invoke('auth:logout');
    set({ 
      isAuthenticated: false,
      error: null
    });
  },

  checkAuth: async () => {
    const isLoggedIn = await ipcRenderer.invoke('auth:isLoggedIn');
    set({ isAuthenticated: isLoggedIn });
  },

  resetFailedAttempts: () => {
    set({ failedAttempts: 0, error: null });
  }
}));