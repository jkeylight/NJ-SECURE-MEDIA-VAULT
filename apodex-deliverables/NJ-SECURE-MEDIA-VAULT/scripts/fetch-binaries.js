#!/usr/bin/env node
/**
 * Fetches the native binaries required by NJ-SECURE-MEDIA-VAULT into bin/.
 *
 * These binaries are NOT committed (too large; .gitignored) and must be present
 * before packaging, otherwise video/audio downloads will silently fail at runtime.
 *
 * Sources (official releases only):
 *   - yt-dlp        : https://github.com/yt-dlp/yt-dlp
 *   - ffmpeg/ffprobe: https://github.com/BtbN/FFmpeg-Builds (Win/macOS/Linux),
 *                     with fallback to the ffmpeg-static / ffprobe-static npm packages.
 *
 * Usage:  node scripts/fetch-binaries.js
 * Exits 0 if every required binary is present afterwards, 1 (with instructions)
 * otherwise. A failed fetch never deletes previously-working binaries.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execSync } = require('child_process');

const BIN_DIR = path.join(__dirname, '..', 'bin');
const IS_WIN = process.platform === 'win32';

function log() { console.log('[fetch-binaries]', ...arguments); }
function warn() { console.warn('[fetch-binaries]', ...arguments); }

function exists(name) {
  const cand = path.join(BIN_DIR, name);
  return fs.existsSync(cand) && fs.statSync(cand).size > 1024;
}

function mkdirp(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    log('Downloading', url);
    const tmp = dest + '.tmp';
    mkdirp(path.dirname(dest));
    function follow(location) {
      https.get(location, { timeout: 120000 }, (res) => {
        if (res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 307) {
          res.destroy();
          follow(res.headers.location);
          return;
        }
        if (res.statusCode !== 200) {
          res.destroy(new Error('HTTP ' + res.statusCode));
          return;
        }
        const file = fs.createWriteStream(tmp);
        let downloaded = 0;
        const total = parseInt(res.headers['content-length'] || '0', 10);
        res.on('data', (chunk) => {
          downloaded += chunk.length;
          if (total > 0) {
            process.stdout.write('\r  progress: ' + ((downloaded / total * 100).toFixed(0)) + '%');
          }
        });
        res.pipe(file);
        file.on('finish', () => {
          file.close();
          if (fs.existsSync(tmp)) { fs.renameSync(tmp, dest); process.stdout.write('\n'); resolve(dest); }
          else reject(new Error('temp file vanished'));
        });
      }).on('error', (err) => {
        try { fs.unlinkSync(tmp); } catch (_) {}
        reject(err);
      });
    }
    follow(url);
  });
}

async function fetchYtDlp() {
  const name = IS_WIN ? 'yt-dlp.exe' : 'yt-dlp';
  if (exists(name)) return void log('yt-dlp already present:', name);
  const url = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/' + name;
  await download(url, path.join(BIN_DIR, name));
  if (!IS_WIN) fs.chmodSync(path.join(BIN_DIR, name), 0o755);
  log('yt-dlp ready:', name);
}

function extractZip(zipPath, outDir) {
  try {
    execSync('unzip -o -j "' + zipPath + '" "bin/*" -d "' + outDir + '"', { stdio: ['ignore', 'pipe', 'pipe'] });
    return true;
  } catch (e) {
    throw new Error('unzip not available (' + e.message + ')');
  }
}

async function fetchFFmpegBtbn() {
  let archiveUrl, ext;
  if (IS_WIN) {
    archiveUrl = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip';
    ext = '.zip';
  } else if (process.platform === 'darwin') {
    archiveUrl = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-macos64-gpl.zip';
    ext = '.zip';
  } else {
    archiveUrl = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz';
    ext = '.tar.xz';
  }
  const names = IS_WIN ? ['ffmpeg.exe', 'ffprobe.exe'] : ['ffmpeg', 'ffprobe'];
  const tmp = path.join(BIN_DIR, 'ffmpeg-archive' + ext);
  await download(archiveUrl, tmp);

  if (ext === '.zip') {
    extractZip(tmp, BIN_DIR);
  } else {
    try {
      execSync('tar -xJf "' + tmp + '" -C "' + BIN_DIR + '" --strip-components=1 bin/ffmpeg bin/ffprobe', { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e1) {
      try {
        execSync('tar -xf "' + tmp + '" -C "' + BIN_DIR + '" --wildcards \'*/bin/ffmpeg\' \'*/bin/ffprobe\'', { stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (e2) { throw new Error('tar extraction failed'); }
    }
  }
  fs.unlinkSync(tmp);
  for (const f of names) {
    const p = path.join(BIN_DIR, f);
    if (!fs.existsSync(p)) throw new Error('extracted ffmpeg suite missing ' + f);
    try { fs.chmodSync(p, 0o755); } catch (_) {}
  }
  log('ffmpeg suite ready:', names.join(', '));
}

function tryStaticPackages() {
  let used = false;
  for (const [pkg, name] of [['ffmpeg-static', 'ffmpeg'], ['ffprobe-static', 'ffprobe']]) {
    const target = IS_WIN ? (name + '.exe') : name;
    if (exists(target)) continue;
    try {
      const src = require.resolve(pkg + '/' + target);
      const dest = path.join(BIN_DIR, path.basename(src));
      fs.copyFileSync(src, dest);
      try { fs.chmodSync(dest, 0o755); } catch (_) {}
      log('Copied ' + name + ' from npm package ' + pkg);
      used = true;
    } catch (_) {
      warn('Could not resolve ' + name + ' from ' + pkg + ' (optional fallback)');
    }
  }
  return used;
}

async function main() {
  mkdirp(BIN_DIR);
  const results = {};

  try { await fetchYtDlp(); results.ytdlp = true; }
  catch (e) { warn('yt-dlp fetch failed: ' + e.message); results.ytdlp = false; }

  try { await fetchFFmpegBtbn(); results.ffmpeg = true; }
  catch (e) {
    warn('ffmpeg suite fetch failed: ' + e.message);
    warn('Trying fallback: ffmpeg-static / ffprobe-static npm packages...');
    tryStaticPackages();
    results.ffmpeg = exists(IS_WIN ? 'ffmpeg.exe' : 'ffmpeg') && exists(IS_WIN ? 'ffprobe.exe' : 'ffprobe');
  }

  const missing = [];
  if (!results.ytdlp && !exists(IS_WIN ? 'yt-dlp.exe' : 'yt-dlp')) missing.push('yt-dlp');
  if (!results.ffmpeg) {
    if (!exists(IS_WIN ? 'ffmpeg.exe' : 'ffmpeg')) missing.push('ffmpeg');
    if (!exists(IS_WIN ? 'ffprobe.exe' : 'ffprobe')) missing.push('ffprobe');
  }

  log('--- result ---');
  log('bin/: ' + BIN_DIR);
  (IS_WIN ? ['yt-dlp.exe', 'ffmpeg.exe', 'ffprobe.exe'] : ['yt-dlp', 'ffmpeg', 'ffprobe']).forEach(function (n) {
    const p = path.join(BIN_DIR, n);
    log('  ' + n + ': ' + (fs.existsSync(p) ? (fs.statSync(p).size / 1024 / 1024).toFixed(1) + ' MB' : 'MISSING'));
  });

  if (missing.length) {
    warn('');
    warn('Missing binaries: ' + missing.join(', '));
    warn('Video/audio downloads will not work until these are provided.');
    warn('Options:');
    warn('  1. Re-run this script with network access: node scripts/fetch-binaries.js');
    warn('  2. Place the executables manually into bin/ (they may stay out of git).');
    warn(IS_WIN ? '     Windows: yt-dlp.exe  ffmpeg.exe  ffprobe.exe' : '     Unix: yt-dlp  ffmpeg  ffprobe');
    process.exit(1);
  }

  log('All binaries present. Run `npm run build && electron-builder --win` next.');
}

main().catch(function (e) {
  warn('Fatal: ' + e);
  process.exit(1);
});
