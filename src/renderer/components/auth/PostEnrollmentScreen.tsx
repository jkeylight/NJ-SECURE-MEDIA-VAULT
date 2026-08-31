import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../store/authStore';
import { Button } from '../common/Button';

/**
 * POST-ENROLLMENT: Generates and displays the BIP39 recovery phrase.
 * This screen appears immediately after the user creates their master password.
 * The phrase must be acknowledged before the user can proceed to the dashboard.
 */
export const PostEnrollmentScreen: React.FC = () => {
  const navigate = useNavigate();

  const [phrase, setPhrase] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const generate = async () => {
      try {
        const result = await window.electronAPI.recovery.generatePhrase();
        if (!cancelled) {
          if (result) {
            setPhrase(result);
          } else {
            setError('Failed to generate recovery phrase');
          }
        }
      } catch (err: any) {
        if (!cancelled) {
          setError(err?.message || 'Failed to generate recovery phrase');
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };
    generate();
    return () => { cancelled = true; };
  }, []);

  const handleCopy = async () => {
    if (phrase) {
      try {
        await navigator.clipboard.writeText(phrase);
        setCopied(true);
        setTimeout(() => setCopied(false), 3000);
      } catch {
        // Fallback: select the text for manual copy
      }
    }
  };

  const handleProceed = async () => {
    // Set authenticated so the dashboard is accessible
    useAuthStore.setState({ isAuthenticated: true });
    navigate('/dashboard', { replace: true });
  };

  if (isLoading) {
    return (
      <div className="login-screen">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="login-container"
        >
          <div className="login-header">
            <div className="logo">🔑</div>
            <h1>Generating Recovery Phrase...</h1>
          </div>
          <div className="loading-spinner" style={{ margin: '24px auto' }} />
        </motion.div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="login-screen">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="login-container"
        >
          <div className="login-header">
            <div className="logo">⚠️</div>
            <h1>Recovery Phrase Error</h1>
            <p className="subtitle">{error}</p>
          </div>
          <div style={{ marginTop: 20 }}>
            <Button variant="primary" onClick={() => {
              setError(null);
              setIsLoading(true);
              window.electronAPI.recovery.generatePhrase().then((result) => {
                if (result) {
                  setPhrase(result);
                  setError(null);
                } else {
                  setError('Failed to generate recovery phrase');
                }
                setIsLoading(false);
              }).catch((err: any) => {
                setError(err?.message || 'Failed to generate recovery phrase');
                setIsLoading(false);
              });
            }}>
              Retry
            </Button>
            <Button variant="ghost" onClick={handleProceed} style={{ marginLeft: 12 }}>
              Skip for Now
            </Button>
          </div>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="login-screen">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5 }}
        className="login-container"
        style={{ maxWidth: 600 }}
      >
        <div className="login-header">
          <div className="logo">🔑</div>
          <h1>Your Recovery Phrase</h1>
          <p className="subtitle">
            Write down these words and store them somewhere safe. If you forget your
            master password, this is the ONLY way to recover your vault.
          </p>
        </div>

        <div className="warning-box" style={{ marginTop: 16 }}>
          <p className="warning-text" style={{ margin: 0 }}>
            ⚠️ This phrase will NOT be shown again. Store it offline — not in a
            password manager or cloud service. Anyone with this phrase can reset
            your vault password.
          </p>
        </div>

        {phrase && (
          <div
            className="phrase-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, 1fr)',
              gap: 8,
              marginTop: 20,
            }}
          >
            {phrase.split(' ').map((word, index) => (
              <div
                key={index}
                style={{
                  background: '#1a1a2e',
                  border: '1px solid #33334a',
                  borderRadius: 6,
                  padding: '8px 10px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <span
                  style={{
                    color: '#666',
                    fontSize: 11,
                    minWidth: 18,
                  }}
                >
                  {index + 1}.
                </span>
                <span style={{ color: '#e2e8f0', fontSize: 13, fontWeight: 500 }}>
                  {word}
                </span>
              </div>
            ))}
          </div>
        )}

        <Button
          variant="ghost"
          size="sm"
          fullWidth
          onClick={handleCopy}
          icon="📋"
          style={{ marginTop: 16 }}
        >
          {copied ? '✓ Copied to Clipboard' : 'Copy Phrase to Clipboard'}
        </Button>

        <div
          style={{
            marginTop: 20,
            padding: 12,
            background: '#1a1a2e',
            borderRadius: 8,
            border: '1px solid #33334a',
          }}
        >
          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              style={{ marginTop: 3 }}
            />
            <span style={{ color: '#94a3b8', fontSize: 13 }}>
              I have written down my recovery phrase and stored it in a safe place.
              I understand that without this phrase, my vault CANNOT be recovered
              if I forget my master password.
            </span>
          </label>
        </div>

        <Button
          variant="primary"
          fullWidth
          disabled={!acknowledged}
          onClick={handleProceed}
          style={{ marginTop: 16 }}
        >
          Enter My Vault
        </Button>

        <div className="login-footer" style={{ marginTop: 20 }}>
          🔐 AES-256 • 🛡 Argon2id (salted) • 💾 Local Only
        </div>
      </motion.div>
    </div>
  );
};
