import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useDownloadStore } from '../../store/downloadStore';
import { Progress } from '../common/Progress';
import { Button } from '../common/Button';

export const DownloadQueue: React.FC = () => {
  const {
    activeDownloads,
    completedDownloads,
    failedDownloads,
    pauseDownload,
    resumeDownload,
    cancelDownload,
    clearCompleted
  } = useDownloadStore();

  const allDownloads = [...activeDownloads, ...completedDownloads, ...failedDownloads];

  if (allDownloads.length === 0) {
    return null;
  }

  return (
    <div className="download-queue">
      <div className="queue-header">
        <h3 className="queue-title">
          ⬇ Downloads
          <span className="queue-count">
            {activeDownloads.length} active
          </span>
        </h3>
        
        <div className="queue-actions">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => clearCompleted()}
          >
            Clear Completed
          </Button>
        </div>
      </div>
      
      <div className="queue-list">
        <AnimatePresence>
          {allDownloads.map(download => (
            <motion.div
              key={download.id}
              initial={{ opacity: 0, y: -20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
              className={`download-item download-${download.status}`}
            >
              <div className="download-info">
                <div className="download-header">
                  <span className="download-icon">
                    {download.status === 'completed' ? '✅' :
                     download.status === 'failed' ? '❌' :
                     download.status === 'paused' ? '⏸' : '⬇'}
                  </span>
                  
                  <span className="download-url" title={download.url}>
                    {download.metadata?.title || download.url}
                  </span>
                  
                  <span className={`download-status status-${download.status}`}>
                    {download.status}
                  </span>
                </div>
                
                {download.metadata && (
                  <div className="download-metadata">
                    <span>Quality: {download.metadata.quality || 'Maximum'}</span>
                    <span>Format: {download.metadata.format || 'MP4'}</span>
                    {download.metadata.filesize && (
                      <span>Size: {formatSize(download.metadata.filesize)}</span>
                    )}
                  </div>
                )}
                
                {download.status === 'downloading' && (
                  <div className="download-progress">
                    <Progress
                      value={download.progress || 0}
                      showPercentage
                      variant="primary"
                    />
                    
                    <div className="download-speed">
                      {download.speed && <span>{download.speed}</span>}
                      {download.eta && <span>ETA: {download.eta}</span>}
                    </div>
                  </div>
                )}
                
                {download.error && (
                  <div className="download-error">
                    ⚠️ {download.error}
                  </div>
                )}
              </div>
              
              <div className="download-actions">
                {download.status === 'downloading' && (
                  <Button
                    variant="warning"
                    size="sm"
                    onClick={() => pauseDownload(download.id)}
                    icon="⏸"
                  >
                    Pause
                  </Button>
                )}
                
                {download.status === 'paused' && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => resumeDownload(download.id)}
                    icon="▶"
                  >
                    Resume
                  </Button>
                )}
                
                {(download.status === 'downloading' || download.status === 'paused' || download.status === 'pending') && (
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => cancelDownload(download.id)}
                    icon="❌"
                  >
                    Cancel
                  </Button>
                )}
                
                {download.status === 'completed' && download.fileId && (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="📁"
                  >
                    Open
                  </Button>
                )}
              </div>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}