import * as bip39 from 'bip39';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';
import { AuthManager } from './auth';
import { EncryptionManager } from './encryption';

export class RecoveryManager {
  private static instance: RecoveryManager;
  private authManager: AuthManager;
  private encryptionManager: EncryptionManager;

  private constructor() {
    this.authManager = AuthManager.getInstance();
    this.encryptionManager = EncryptionManager.getInstance();
  }

  static getInstance(): RecoveryManager {
    if (!RecoveryManager.instance) {
      RecoveryManager.instance = new RecoveryManager();
    }
    return RecoveryManager.instance;
  }

  async generateRecoveryPhrase(): Promise<string> {
    // Generate 24-word mnemonic
    const mnemonic = bip39.generateMnemonic(256);
    
    // Derive seed from mnemonic
    const seed = await bip39.mnemonicToSeed(mnemonic);
    
    // Derive recovery key from seed
    const recoveryKey = crypto.createHash('sha256')
      .update(seed)
      .digest();
    
    // Encrypt master password with recovery key
    const masterPassword = '21-12-1974';
    const { encrypted, iv, authTag } = await this.encryptWithKey(
      Buffer.from(masterPassword),
      recoveryKey
    );
    
    // Store recovery backup
    const backupPath = path.join(
      app.getPath('userData'),
      'vault',
      'recovery_backup.enc'
    );
    
    const backupData = {
      encryptedMasterPassword: encrypted,
      iv,
      authTag,
      createdAt: Date.now(),
      version: 1
    };
    
    fs.writeFileSync(backupPath, JSON.stringify(backupData));
    
    return mnemonic;
  }

  async recoverWithPhrase(mnemonic: string): Promise<{
    success: boolean;
    newPhrase?: string;
    message: string;
  }> {
    // Validate mnemonic
    if (!bip39.validateMnemonic(mnemonic)) {
      return {
        success: false,
        message: 'Invalid recovery phrase'
      };
    }
    
    try {
      // Derive seed and recovery key
      const seed = await bip39.mnemonicToSeed(mnemonic);
      const recoveryKey = crypto.createHash('sha256')
        .update(seed)
        .digest();
      
      // Read backup
      const backupPath = path.join(
        app.getPath('userData'),
        'vault',
        'recovery_backup.enc'
      );
      
      if (!fs.existsSync(backupPath)) {
        return {
          success: false,
          message: 'No recovery backup found'
        };
      }
      
      const backupData = JSON.parse(fs.readFileSync(backupPath, 'utf-8'));
      
      // Decrypt master password
      const masterPasswordBuffer = await this.decryptWithKey(
        backupData.encryptedMasterPassword,
        backupData.iv,
        backupData.authTag,
        recoveryKey
      );
      
      const masterPassword = masterPasswordBuffer.toString();
      
      // Verify it's the correct master password
      if (masterPassword !== '21-12-1974') {
        return {
          success: false,
          message: 'Recovery phrase does not match'
        };
      }
      
      // Reset authentication
      await this.authManager.authenticate(masterPassword);
      
      // Generate new recovery phrase (old one is burned)
      const newPhrase = await this.generateRecoveryPhrase();
      
      return {
        success: true,
        newPhrase,
        message: 'Recovery successful. New phrase generated.'
      };
      
    } catch (error: any) {
      return {
        success: false,
        message: `Recovery failed: ${error.message}`
      };
    }
  }

  private async encryptWithKey(
    data: Buffer,
    key: Buffer
  ): Promise<{ encrypted: Buffer; iv: Buffer; authTag: Buffer }> {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    
    const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
    const authTag = cipher.getAuthTag();
    
    return { encrypted, iv, authTag };
  }

  private async decryptWithKey(
    encryptedData: Buffer,
    iv: Buffer,
    authTag: Buffer,
    key: Buffer
  ): Promise<Buffer> {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    
    return Buffer.concat([decipher.update(encryptedData), decipher.final()]);
  }
}
