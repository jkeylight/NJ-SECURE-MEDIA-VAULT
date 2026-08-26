import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useVaultStore } from '../../store/vaultStore';

interface FilePreviewProps {
  file: any;
  onClose: () => void;
}

export const FilePreview: React.FC<FilePreviewProps> = ({ file, onClose }) => {
  const [showMetadata, setShowMetadata] = useState(false);
  const [isScrubbing, setIsScrubbing] = useState(false);
  
  const { selectFile } = useVaultStore();

  if (!file) return null;

  const handleDownload = () => {
    // Implement download logic
    console.log('Downloading file:', file.id);
  };

  const handleScrubMetadata = async () => {
    setIsScrubbing(true);
    // Implement metadata scrubbing
    await new Promise(resolve => setTimeout(resolve, 2000));
    setIsScrubbing(false);
  };

  const handleSecureDelete = () => {
    selectFile(file.id);
    onClose();
    // Open secure delete modal
  };

  return (
    <Modal
      isOpen={!!file}
      onClose={onClose}
      title={file.original_name}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button variant="secondary" onClick={handleDownload} icon="⬇">
            Download
          </Button>
          <Button
            variant="warning"
            onClick={handleScrubMetadata}
            loading={isScrubbing}
            icon="🧹"
          >
            {isScrubbing ? 'Scrubbing...' : 'Scrub Metadata'}
          </Button>
          <Button variant="danger" onClick={handleSecureDelete} icon="🗑">
            Delete
          </Button>
        </>
      }
    >
      <div className="file-preview">
        <div className="preview-main">
          {file.media_type === 'image' ? (
            <div className="image-preview">🖼</div>
          ) : (
            <div className="video-preview">🎥</div>
          )}
        </div>
        
        <div className="preview-details">
          <div className="detail-row">
            <span className="detail-label">Name:</span>
            <span className="detail-value">{file.original_name}</span>
          </div>
          
          <div className="detail-row">
            <span className="detail-label">Size:</span>
            <span className="detail-value">{formatFileSize(file.file_size)}</span>
          </div>
          
          <div className="detail-row">
            <span className="detail-label">Type:</span>
            <span className="detail-value">{file.media_type.toUpperCase()}</span>
          </div>
          
          <div className="detail-row">
            <span className="detail-label">Format:</span>
            <span className="detail-value">{file.extension.toUpperCase()}</span>
          </div>
          
          <div className="detail-row">
            <span className="detail-label">Source:</span>
            <span className="detail-value">{file.source_url || 'Unknown'}</span>
          </div>
          
          <div className="detail-row">
            <span className="detail-label">Downloaded:</span>
            <span className="detail-value">
              {new Date(file.downloaded_at).toLocaleString()}
            </span>
          </div>
          
          <div className="detail-row">
            <span className="detail-label">Encryption:</span>
            <span className="detail-value">
              <span className="status-badge encrypted">✅ AES-256-GCM</span>
            </span>
          </div>
          
          <div className="detail-row">
            <span className="detail-label">Metadata:</span>
            <span className="detail-value">
              <button
                className="link-button"
                onClick={() => setShowMetadata(!showMetadata)}
              >
                {showMetadata ? 'Hide' : 'View'} Metadata
              </button>
            </span>
          </div>
          
          {showMetadata && (
            <div className="metadata-preview">
              <h4>Metadata</h4>
              <div className="metadata-item">
                <span className="metadata-key">GPS Location:</span>
                <span className="metadata-value">37.7749° N, 122.4194° W</span>
                <span className="metadata-status warning">⚠️ Present</span>
              </div>
              <div className="metadata-item">
                <span className="metadata-key">Camera:</span>
                <span className="metadata-value">iPhone 15 Pro</span>
                <span className="metadata-status warning">⚠️ Present</span>
              </div>
              <div className="metadata-item">
                <span className="metadata-key">Author:</span>
                <span className="metadata-value">John Doe</span>
                <span className="metadata-status warning">⚠️ Present</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
