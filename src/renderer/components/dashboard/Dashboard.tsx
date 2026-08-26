import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Header } from '../layout/Header';
import { Sidebar } from '../layout/Sidebar';
import { URLInput } from '../download/URLInput';
import { DownloadQueue } from '../download/DownloadQueue';
import { MediaBrowser } from '../browser/MediaBrowser';
import { SecureDelete } from '../security/SecureDelete';
import { useVaultStore } from '../../store/vaultStore';

export const Dashboard: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'overview' | 'download' | 'browser'>('overview');
  const [showSecureDelete, setShowSecureDelete] = useState(false);
  const { selectedFiles } = useVaultStore();

  const stats = {
    images: 1234,
    videos: 567,
    folders: 12,
    totalSize: '18.9 GB',
    downloadsToday: 25,
    downloadsWeek: 142
  };

  return (
    <div className="dashboard">
      <Header />
      
      <div className="dashboard-body">
        <Sidebar />
        
        <main className="dashboard-content">
          <div className="dashboard-tabs">
            <button
              className={`tab ${activeTab === 'overview' ? 'active' : ''}`}
              onClick={() => setActiveTab('overview')}
            >
              🏠 Overview
            </button>
            <button
              className={`tab ${activeTab === 'download' ? 'active' : ''}`}
              onClick={() => setActiveTab('download')}
            >
              ⬇ Download
            </button>
            <button
              className={`tab ${activeTab === 'browser' ? 'active' : ''}`}
              onClick={() => setActiveTab('browser')}
            >
              📁 Browser
            </button>
          </div>
          
          {selectedFiles.length > 0 && (
            <div className="selection-bar">
              <span>{selectedFiles.length} items selected</span>
              <button
                className="selection-action danger"
                onClick={() => setShowSecureDelete(true)}
              >
                🗑 Secure Delete
              </button>
            </div>
          )}
          
          {activeTab === 'overview' && (
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              className="dashboard-overview"
            >
              <div className="folder-grid">
                <FolderCard
                  icon="📁"
                  name="Images"
                  count={stats.images}
                  size="2.4 GB"
                  onClick={() => setActiveTab('browser')}
                />
                <FolderCard
                  icon="📁"
                  name="Videos"
                  count={stats.videos}
                  size="15.6 GB"
                  onClick={() => setActiveTab('browser')}
                />
                <FolderCard
                  icon="📁"
                  name="Archive"
                  count={89}
                  size="890 MB"
                  onClick={() => setActiveTab('browser')}
                />
                <NewFolderCard onClick={() => {}} />
              </div>

              <div className="stats-grid">
                <div className="stat-card">
                  <div className="stat-header">
                    <span className="stat-icon">💾</span>
                    <span className="stat-title">Storage Used</span>
                  </div>
                  <div className="stat-value-large">{stats.totalSize}</div>
                  <div className="storage-bar">
                    <div className="storage-fill" style={{ width: '18.9%' }} />
                  </div>
                  <div className="stat-detail">of 100 GB</div>
                </div>

                <div className="stat-card">
                  <div className="stat-header">
                    <span className="stat-icon">⬇</span>
                    <span className="stat-title">Downloads Today</span>
                  </div>
                  <div className="stat-value-large">{stats.downloadsToday}</div>
                  <div className="stat-detail">files downloaded</div>
                </div>

                <div className="stat-card">
                  <div className="stat-header">
                    <span className="stat-icon">📅</span>
                    <span className="stat-title">This Week</span>
                  </div>
                  <div className="stat-value-large">{stats.downloadsWeek}</div>
                  <div className="stat-detail">total downloads</div>
                </div>

                <div className="stat-card">
                  <div className="stat-header">
                    <span className="stat-icon">🔐</span>
                    <span className="stat-title">Encrypted Files</span>
                  </div>
                  <div className="stat-value-large">1,890</div>
                  <div className="stat-detail">100% encrypted</div>
                </div>
              </div>

              <div className="recent-activity">
                <h3 className="section-title">Recent Activity</h3>
                <div className="activity-list">
                  <ActivityItem
                    icon="⬇"
                    text="Downloaded 25 images from example.com"
                    time="14:32"
                  />
                  <ActivityItem
                    icon="🧹"
                    text="Scrubbed metadata from 10 files"
                    time="13:15"
                  />
                  <ActivityItem
                    icon="🗑"
                    text="Securely deleted 5 files (35-pass)"
                    time="11:45"
                  />
                  <ActivityItem
                    icon="📁"
                    text="Created new encrypted folder 'Personal'"
                    time="10:30"
                  />
                </div>
              </div>
            </motion.div>
          )}
          
          {activeTab === 'download' && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
            >
              <URLInput />
              <DownloadQueue />
            </motion.div>
          )}
          
          {activeTab === 'browser' && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
            >
              <MediaBrowser />
            </motion.div>
          )}
        </main>
      </div>

      <SecureDelete
        isOpen={showSecureDelete}
        onClose={() => setShowSecureDelete(false)}
        files={selectedFiles}
      />
    </div>
  );
};

const FolderCard: React.FC<{
  icon: string;
  name: string;
  count: number;
  size: string;
  onClick: () => void;
}> = ({ icon, name, count, size, onClick }) => (
  <motion.div
    whileHover={{ scale: 1.02 }}
    className="folder-card"
    onClick={onClick}
  >
    <div className="folder-icon">{icon}</div>
    <div className="folder-info">
      <h3>{name}</h3>
      <p>{count} files</p>
      <span>{size}</span>
    </div>
  </motion.div>
);

const NewFolderCard: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <motion.div
    whileHover={{ scale: 1.02 }}
    className="folder-card new-folder"
    onClick={onClick}
  >
    <div className="folder-icon">➕</div>
    <div className="folder-info">
      <h3>New Folder</h3>
      <p>Create encrypted folder</p>
    </div>
  </motion.div>
);

const ActivityItem: React.FC<{ icon: string; text: string; time: string }> = ({
  icon,
  text,
  time
}) => (
  <div className="activity-item">
    <span className="activity-icon">{icon}</span>
    <span className="activity-text">{text}</span>
    <span className="activity-time">{time}</span>
  </div>
);
