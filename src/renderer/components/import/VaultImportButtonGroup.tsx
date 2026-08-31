/**
 * "Add File / Add Folder / Add Images" entry point into the encrypted vault.
 *
 * UX contract:
 *   - "Add File"   -> opens the OS file picker (multi-select); every supported
 *                     media file is ingested one-by-one into the vault.
 *   - "Add Folder" -> opens the OS folder picker; the whole tree is scanned
 *                     recursively (skipping node_modules/.git etc.) and each
 *                     supported media file is imported.
 *   - "Add Images" -> opens the OS image picker (images only).
 *
 * Ingestion runs entirely in the main process: secure path validation, optional
 * metadata scrubbing, streaming AES-256-GCM encryption, integrity registration,
 * thumbnail generation, then Gutmann secure deletion of the plaintext source.
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { motion } from 'framer-motion';
import { useVaultStore } from '../../store/vaultStore';
import { Button } from '../common/Button';

// -- local shape mirrors src/main/services/localImportService.ts -------------
interface ImportOptions {
  defaultFolder?: string;
  scrubMetadata?: boolean;
  aiTags?: boolean;
  concurrency?: number;
}

interface ImportItemResult {
  ok: boolean;
  skipped?: boolean;
  skipReason?: string;
  filename: string;
  size?: number;
  mediaType?: string;
  extension?: string;
  fileId?: string;
  error?: string;
  tags?: string[];
}

interface ImportJob {
  id: string;
  kind: 'file' | 'folder' | 'images';
  options: ImportOptions | Record<string, unknown>;
  targetFolderId: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  totalItems: number;
  processed: number;
  successful: number;
  failedCount: number;
  items: ImportItemResult[];
  startedAt: number;
  completedAt?: number;
}

interface ImportProgressEvent {
  jobId: string;
  status: ImportJob['status'];
  kind: ImportJob['kind'];
  totalItems: number;
  processed: number;
  successful: number;
  failedCount: number;
  currentItem?: string;
  lastError?: string;
  completedAt?: number;
}

export const VaultImportButtonGroup: React.FC = () => {
  const { folders, currentFolder, loadFiles, importJobs, addImportJob, updateImportProgress, removeImportJob } =
    useVaultStore();

  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [options, setOptions] = useState<ImportOptions>({
    scrubMetadata: true,
    aiTags: false,
    concurrency: 4,
  });

  useEffect(() => {
    if (!selectedFolderId && folders.length) {
      setSelectedFolderId(currentFolder || folders[0].id);
    }
  }, [folders.length, currentFolder, selectedFolderId]);

  const effectiveFolder = selectedFolderId ?? currentFolder ?? folders[0]?.id;

  const handleAddFile = async () => {
    try {
      const { jobId, targetFolderId } = await window.electronAPI.import.addFile(options);
      addImportJob(jobId, { id: jobId, kind: 'file', options, targetFolderId, status: 'queued', items: [], totalItems: 0, processed: 0, successful: 0, failedCount: 0, startedAt: Date.now() });
    } catch (err: any) {
      console.error('Add file cancelled / failed:', err?.message ?? err);
    }
  };

  const handleAddFolder = async () => {
    try {
      const { jobId, targetFolderId } = await window.electronAPI.import.addFolder(options);
      addImportJob(jobId, { id: jobId, kind: 'folder', options, targetFolderId, status: 'queued', items: [], totalItems: 0, processed: 0, successful: 0, failedCount: 0, startedAt: Date.now() });
    } catch (err: any) {
      console.error('Add folder cancelled / failed:', err?.message ?? err);
    }
  };

  const handleAddImages = async () => {
    try {
      const { jobId, targetFolderId } = await window.electronAPI.import.addImages(options);
      addImportJob(jobId, { id: jobId, kind: 'images', options, targetFolderId, status: 'queued', items: [], totalItems: 0, processed: 0, successful: 0, failedCount: 0, startedAt: Date.now() });
    } catch (err: any) {
      console.error('Add images cancelled / failed:', err?.message ?? err);
    }
  };

  const onProgress = useCallback((ev: ImportProgressEvent) => {
    updateImportProgress(ev);
    if (ev.status === 'completed') {
      loadFiles(effectiveFolder!);
      setTimeout(() => removeImportJob(ev.jobId), 5000);
    } else if (ev.status === 'failed' && ev.completedAt) {
      setTimeout(() => removeImportJob(ev.jobId), 5000);
    }
  }, [effectiveFolder, loadFiles, updateImportProgress, removeImportJob]);

  const registered = useRef(false);
  useEffect(() => {
    if (!registered.current) {
      registered.current = true;
      window.electronAPI.import.onImportProgress(onProgress);
    }
  }, [onProgress]);

  const percent = (job: ImportJob) => (job.totalItems === 0 ? 100 : Math.round((job.processed / job.totalItems) * 100));

  return (
    <motion.div
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      className="vault-import-bar"
    >
      <div className="vault-import-header">
        <div className="vault-import-title">
          <strong>Import from this device</strong>
          <span className="vault-import-subtitle">
            Files are encrypted (AES-256-GCM), metadata-scrubbed, and the originals wiped once stored.
          </span>
        </div>

        <div className="vault-import-controls">
          <select
            className="vault-folder-select"
            value={selectedFolderId ?? ''}
            onChange={(e) => setSelectedFolderId(e.target.value || null)}
            title="Where imported items will be placed"
          >
            <option value="">(auto) current folder</option>
            {folders.map((f: { id: string; name: string }) => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>

          <button
            className={`vault-settings-toggle${showSettings ? ' active' : ''}`}
            onClick={() => setShowSettings((s) => !s)}
            title="Import options"
            type="button"
          >
            Options
          </button>
        </div>
      </div>

      {showSettings && (
        <div className="vault-import-options">
          <label className="vault-option-row">
            <input
              type="checkbox"
              checked={!!options.scrubMetadata}
              onChange={(e) => setOptions((o) => ({ ...o, scrubMetadata: e.target.checked }))}
            />
            <span>Scrub EXIF/GPS/camera/author/date metadata before encrypting</span>
          </label>
          <label className="vault-option-row">
            <input
              type="checkbox"
              checked={!!options.aiTags}
              onChange={(e) => setOptions((o) => ({ ...o, aiTags: e.target.checked }))}
            />
            <span>Apply AI image tags (slow; requires the on-device model to be loaded)</span>
          </label>
          <label className="vault-option-row">
            <span>Parallel workers</span>
            <input
              type="number"
              min={1}
              max={16}
              value={options.concurrency}
              onChange={(e) => setOptions((o) => ({ ...o, concurrency: Number(e.target.value) || 4 }))}
              className="vault-concurrency-input"
            />
          </label>
        </div>
      )}

      <div className="vault-import-buttons">
        <Button variant="primary" size="md" onClick={handleAddFile} icon="📄">
          Add File
        </Button>
        <Button variant="primary" size="md" onClick={handleAddFolder} icon="📁">
          Add Folder
        </Button>
        <Button variant="secondary" size="md" onClick={handleAddImages} icon="🖼">
          Add Images
        </Button>
      </div>

      {Object.values(importJobs).length > 0 && (
        <div className="vault-import-jobs">
          {Object.values(importJobs).map((job: ImportJob) => (
            <div key={job.id} className={`vault-job ${job.status}`}>
              <div className="vault-job-head">
                <strong className="vault-job-kind">{job.kind === 'file' ? 'Adding file' : job.kind === 'folder' ? 'Importing folder' : 'Importing images'}</strong>
                <span className="vault-job-progress-text">
                  {job.processed}/{job.totalItems} processed —{' '}
                  {job.successful} added{job.failedCount ? ` · ${job.failedCount} failed` : ''}
                </span>
                <button
                  className="vault-job-close"
                  onClick={() => removeImportJob(job.id)}
                  type="button"
                  title="Dismiss"
                >
                  ×
                </button>
              </div>
              <div className="vault-job-bar-bg">
                <div
                  className={`vault-job-bar${job.status === 'failed' ? ' vault-job-bar-failed' : ''}`}
                  style={{ width: `${percent(job)}%` }}
                  role="progressbar"
                  aria-valuenow={percent(job)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                />
              </div>
              {(job.items.some((i) => !i.ok) && job.status !== 'running') && (
                <div className="vault-job-failures">
                  Failed:{' '}
                  {job.items
                    .filter((i) => !i.ok)
                    .slice(0, 6)
                    .map((i) => (
                      <span key={i.filename} className="vault-job-fail-item">
                        {i.filename}
                        {' (' + (i.skipReason || i.error || 'unknown error') + ')'}
                        {' · '}
                      </span>
                    ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </motion.div>
  );
};
