import { spawn } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import { EventEmitter } from 'events';

export class YtDlpManager extends EventEmitter {
  private static instance: YtDlpManager;
  private ytdlpPath: string;
  private ffmpegPath: string;

  private constructor() {
    super();
    this.ytdlpPath = path.join(
      process.resourcesPath,
      'bin',
      'yt-dlp.exe'
    );
    this.ffmpegPath = path.join(
      process.resourcesPath,
      'bin',
      'ffmpeg.exe'
    );
  }

  static getInstance(): YtDlpManager {
    if (!YtDlpManager.instance) {
      YtDlpManager.instance = new YtDlpManager();
    }
    return YtDlpManager.instance;
  }

  async extractInfo(url: string): Promise<any> {
    return new Promise((resolve, reject) => {
      const args = [
        url,
        '--dump-json',
        '--no-playlist',
        '--no-warnings'
      ];

      const process = spawn(this.ytdlpPath, args);
      let output = '';
      let errorOutput = '';

      process.stdout.on('data', (data) => {
        output += data.toString();
      });

      process.stderr.on('data', (data) => {
        errorOutput += data.toString();
      });

      process.on('close', (code) => {
        if (code === 0) {
          try {
            const info = JSON.parse(output);
            resolve(info);
          } catch (error) {
            reject(new Error('Failed to parse video info'));
          }
        } else {
          reject(new Error(errorOutput || 'Failed to extract info'));
        }
      });
    });
  }

  async download(
    url: string,
    outputPath: string,
    options: DownloadOptions = {}
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const args = this.buildDownloadArgs(url, outputPath, options);
      
      const process = spawn(this.ytdlpPath, args);
      
      process.stdout.on('data', (data) => {
        const progress = this.parseProgress(data.toString());
        if (progress) {
          this.emit('progress', progress);
        }
      });

      process.stderr.on('data', (data) => {
        this.emit('log', data.toString());
      });

      process.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`Download failed with code ${code}`));
        }
      });
    });
  }

  private buildDownloadArgs(
    url: string,
    outputPath: string,
    options: DownloadOptions
  ): string[] {
    const args = [
      url,
      '-f', options.format || 'bestvideo+bestaudio/best',
      '--merge-output-format', options.mergeFormat || 'mp4',
      '-o', outputPath,
      '--newline',
      '--no-playlist'
    ];

    if (options.maxQuality) {
      args.push('--format-sort', 'res,fps,codec:h264');
    }

    if (options.downloadSubtitles) {
      args.push('--write-subs', '--write-auto-subs', '--sub-langs', 'all');
    }

    if (options.embedMetadata) {
      args.push('--embed-metadata', '--embed-thumbnail');
    }

    if (options.cookiesFromBrowser) {
      args.push('--cookies-from-browser', options.cookiesFromBrowser);
    }

    if (options.proxy) {
      args.push('--proxy', options.proxy);
    }

    if (options.rateLimit) {
      args.push('--limit-rate', options.rateLimit);
    }

    return args;
  }

  private parseProgress(data: string): DownloadProgress | null {
    const match = data.match(/\[download\]\s+(\d+\.?\d*)%\s+of\s+([\d.]+\w+)\s+at\s+([\d.]+\w+\/s)/);
    
    if (match) {
      return {
        percent: parseFloat(match[1]),
        totalSize: match[2],
        speed: match[3],
        eta: this.extractEta(data)
      };
    }
    
    return null;
  }

  private extractEta(data: string): string | null {
    const match = data.match(/ETA\s+(\d+:\d+)/);
    return match ? match[1] : null;
  }
}

interface DownloadOptions {
  format?: string;
  mergeFormat?: string;
  maxQuality?: boolean;
  downloadSubtitles?: boolean;
  embedMetadata?: boolean;
  cookiesFromBrowser?: string;
  proxy?: string;
  rateLimit?: string;
}

interface DownloadProgress {
  percent: number;
  totalSize: string;
  speed: string;
  eta: string | null;
}
