import * as argon2 from 'argon2';
import * as crypto from 'crypto';
import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';

import { EncryptionManager } from './encryption';

export class AuthManager {
  private static instance: AuthManager;
  private masterPasswordHash: string | null = null;
  private sessionKey: Buffer | null = null;
  private isAuthenticated = false;
  private failedAttempts = 0;
  private readonly MAX_ATTEMPTS = 5;
  private readonly LOCKOUT_DURATION = 30 * 60 * 1000; // 30 minutes
  private lockoutUntil: number = 0;

  private constructor() {
    this.initializeAuth();
  }

  static getInstance(): AuthManager {
    if (!AuthManager.instance) {
      AuthManager.instance = new AuthManager();
    }
    return AuthManager.instance;
  }

  private async initializeAuth() {
    const vaultPath = this.getVaultPath();
    const authFile = path.join(vaultPath, 'auth.json');
    
    if (fs.existsSync(authFile)) {
      const authData = JSON.parse(fs.readFileSync(authFile, 'utf-8'));
      this.masterPasswordHash = authData.masterPasswordHash;
    }
  }

  private getVaultPath(): string {
    return path.join(app.getPath('userData'), 'vault');
  }

  async authenticate(password: string): Promise<boolean> {
    // Check if locked out
    if (Date.now() < this.lockoutUntil) {
      throw new Error(`Account locked. Try again in ${Math.ceil((this.lockoutUntil - Date.now()) / 60000)} minutes`);
    }

    // Verify password
    if (!this.masterPasswordHash) {
      // First time setup - create hash
      this.masterPasswordHash = await argon2.hash(password, {
        type: argon2.argon2id,
        memoryCost: 65536,
        timeCost: 3,
        parallelism: 4
      });
      await this.saveAuthData();
      this.isAuthenticated = true;
      return true;
    }

    const isValid = await argon2.verify(this.masterPasswordHash, password);
    
    if (isValid) {
      this.failedAttempts = 0;
      this.isAuthenticated = true;
      this.sessionKey = await this.deriveSessionKey(password);
      return true;
    } else {
      this.failedAttempts++;
      
      if (this.failedAttempts >= this.MAX_ATTEMPTS) {
        this.lockoutUntil = Date.now() + this.LOCKOUT_DURATION;
        this.failedAttempts = 0;
        throw new Error('Too many failed attempts. Account locked for 30 minutes');
      }
      
      throw new Error(`Invalid password. ${this.MAX_ATTEMPTS - this.failedAttempts} attempts remaining`);
    }
  }

  private async deriveSessionKey(password: string): Promise<Buffer> {
    const salt = crypto.randomBytes(32);
    
    return new Promise((resolve, reject) => {
      crypto.pbkdf2(password, salt, 1000000, 32, 'sha512', (err, key) => {
        if (err) reject(err);
        else resolve(key);
      });
    });
  }

  private async saveAuthData() {
    const vaultPath = this.getVaultPath();
    if (!fs.existsSync(vaultPath)) {
      fs.mkdirSync(vaultPath, { recursive: true });
    }
    
    const authData = {
      masterPasswordHash: this.masterPasswordHash,
      createdAt: Date.now(),
      lastLogin: Date.now()
    };
    
    fs.writeFileSync(
      path.join(vaultPath, 'auth.json'),
      JSON.stringify(authData, null, 2)
    );
  }

  getSessionKey(): Buffer | null {
    return this.sessionKey;
  }

  isLoggedIn(): boolean {
    return this.isAuthenticated;
  }

  logout() {
    this.isAuthenticated = false;
    this.sessionKey = null;
    EncryptionManager.getInstance().clearMasterKey();
  }
}