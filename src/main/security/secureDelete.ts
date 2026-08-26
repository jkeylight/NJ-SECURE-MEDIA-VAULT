import * as fs from 'fs';
import * as crypto from 'crypto';
import * as path from 'path';

export class SecureDeleteManager {
  private static instance: SecureDeleteManager;

  private constructor() {}

  static getInstance(): SecureDeleteManager {
    if (!SecureDeleteManager.instance) {
      SecureDeleteManager.instance = new SecureDeleteManager();
    }
    return SecureDeleteManager.instance;
  }

  async secureDeleteFile(
    filePath: string,
    passes: number = 35,
    onProgress?: (pass: number, totalPasses: number) => void
  ): Promise<void> {
    const stats = await fs.promises.stat(filePath);
    const fileSize = stats.size;
    
    // Open file for writing
    const fd = await fs.promises.open(filePath, 'r+');
    
    try {
      const patterns = this.generatePatterns();
      
      for (let pass = 0; pass < passes; pass++) {
        const pattern = patterns[pass % patterns.length];
        
        // Write pattern across entire file
        await this.writePattern(fd, fileSize, pattern);
        
        // Flush to disk
        await fd.sync();
        
        // For final passes, use random data
        if (pass >= passes - 5) {
          await this.writeRandomData(fd, fileSize);
          await fd.sync();
        }
        
        if (onProgress) {
          onProgress(pass + 1, passes);
        }
      }
      
      // Truncate file to zero
      await fd.truncate(0);
      await fd.sync();
      
    } finally {
      await fd.close();
    }
    
    // Rename file to obfuscate name
    const randomName = crypto.randomBytes(32).toString('hex');
    const newPath = path.join(path.dirname(filePath), randomName);
    await fs.promises.rename(filePath, newPath);
    
    // Delete file
    await fs.promises.unlink(newPath);
    
    // Flush directory
    await this.flushDirectory(path.dirname(filePath));
  }

  private generatePatterns(): Buffer[] {
    return [
      Buffer.from('00000000', 'hex'),  // All zeros
      Buffer.from('FFFFFFFF', 'hex'),  // All ones
      Buffer.from('55555555', 'hex'),  // Alternating 0/1
      Buffer.from('AAAAAAAA', 'hex'),  // Alternating 1/0
      Buffer.from('33333333', 'hex'),  // Random pattern 1
      Buffer.from('CCCCCCCC', 'hex'),  // Random pattern 2
      Buffer.from('66666666', 'hex'),  // Random pattern 3
      Buffer.from('99999999', 'hex'),  // Random pattern 4
    ];
  }

  private async writePattern(
    fd: fs.promises.FileHandle,
    fileSize: number,
    pattern: Buffer
  ): Promise<void> {
    const chunkSize = 1024 * 1024; // 1MB chunks
    let written = 0;
    
    while (written < fileSize) {
      const remaining = fileSize - written;
      const toWrite = Math.min(chunkSize, remaining);
      
      // Create buffer of repeated pattern
      const buffer = Buffer.alloc(toWrite);
      for (let i = 0; i < toWrite; i++) {
        buffer[i] = pattern[i % pattern.length];
      }
      
      await fd.write(buffer, 0, toWrite, written);
      written += toWrite;
    }
  }

  private async writeRandomData(
    fd: fs.promises.FileHandle,
    fileSize: number
  ): Promise<void> {
    const chunkSize = 1024 * 1024;
    let written = 0;
    
    while (written < fileSize) {
      const remaining = fileSize - written;
      const toWrite = Math.min(chunkSize, remaining);
      
      const randomBuffer = crypto.randomBytes(toWrite);
      await fd.write(randomBuffer, 0, toWrite, written);
      written += toWrite;
    }
  }

  private async flushDirectory(directoryPath: string): Promise<void> {
    // On Windows, this forces directory metadata update
    if (process.platform === 'win32') {
      const dirHandle = await fs.promises.open(directoryPath, 'r');
      await dirHandle.sync();
      await dirHandle.close();
    }
  }

  async secureDeleteFolder(
    folderPath: string,
    passes: number = 35,
    onProgress?: (pass: number, totalPasses: number, file: string) => void
  ): Promise<void> {
    const files = await this.getAllFiles(folderPath);
    
    for (const file of files) {
      await this.secureDeleteFile(file, passes, 
        (pass, total) => onProgress?.(pass, total, file)
      );
    }
    
    // Remove empty directories
    await this.removeEmptyDirectories(folderPath);
  }

  private async getAllFiles(dirPath: string): Promise<string[]> {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    
    const files = await Promise.all(
      entries.map(async (entry) => {
        const fullPath = path.join(dirPath, entry.name);
        
        if (entry.isDirectory()) {
          return this.getAllFiles(fullPath);
        } else {
          return [fullPath];
        }
      })
    );
    
    return files.flat();
  }

  private async removeEmptyDirectories(dirPath: string): Promise<void> {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      
      if (entry.isDirectory()) {
        await this.removeEmptyDirectories(fullPath);
      }
    }
    
    // Try to remove directory (will fail if not empty)
    try {
      await fs.promises.rmdir(dirPath);
    } catch (error) {
      // Directory not empty, ignore
    }
  }
}
