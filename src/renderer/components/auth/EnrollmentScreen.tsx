import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import { Button } from '../common/Button';
import { Input } from '../common/Input';

/**
 * FIRST-RUN ENROLLMENT. There is NO default or hard-coded master password in this
 * build — the user MUST choose one here. This screen appears exactly once per vault.
 */
export const EnrollmentScreen: React.FC = () => {
  const navigate = useNavigate();

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const MIN_LENGTH = 12;

  const strengthScore =
    password.length >= 16 ? 3 : password.length >= MIN_LENGTH ? 2 : password.length >= 8 ? 1 : 0;
  const strengthLabel = ['Too short', 'Weak', 'Good', 'Strong'][strengthScore];
  const strengthColor = ['#ef4444', '#f59e0b', '#3b82f6', '#10b981'][strengthScore];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (password.length < MIN_LENGTH) {
      setError(`Master password must be at least ${MIN_LENGTH} characters`);
      return;
    }
    if (password !== confirm) {
      setError('Passwords do not match');
      return;
    }

    setIsLoading(true);
    try {
      const ok = await window.electronAPI.auth.enroll(password);
      if (ok) {
        // Next step: generate and display the BIP39 recovery phrase.
        navigate('/enrollment-complete', { replace: true });
      } else {
        setError('Enrollment failed. Please try again.');
      }
    } catch (err: any) {
      setError(err?.message || 'Enrollment failed');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="login-screen">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5 }}
        className="login-container"
      >
        <div className="login-header">
          <div className="logo">🔒</div>
          <h1>Create Your Vault</h1>
          <p className="subtitle">Choose a Master Password — there is no default and no backdoor</p>
        </div>

        <form onSubmit={handleSubmit} className="login-form">
          <div className="input-group">
            <label htmlFor="password">Master Password</label>
            <div className="password-input-wrapper">
              <Input
                id="password"
                type={showPw ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={`At least ${MIN_LENGTH} characters`}
                autoFocus
                disabled={isLoading}
              />
              <button
                type="button"
                className="password-toggle"
                onClick={() => setShowPw(!showPw)}
              >
                {showPw ? '🙈' : '👁'}
              </button>
            </div>
          </div>

          <div className="strength-meter" style={{ marginTop: 8 }}>
            <div style={{ display: 'flex', gap: 4 }}>
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  style={{
                    flex: 1,
                    height: 6,
                    borderRadius: 3,
                    background: i <= strengthScore - 1 ? strengthColor : '#33334a',
                    transition: 'background 0.2s',
                  }}
                />
              ))}
            </div>
            <div style={{ fontSize: 12, color: strengthColor, marginTop: 4 }}>{strengthLabel}</div>
          </div>

          <div className="input-group" style={{ marginTop: 16 }}>
            <label htmlFor="confirm">Confirm Master Password</label>
            <Input
              id="confirm"
              type={showPw ? 'text' : 'password'}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="Re-enter your master password"
              disabled={isLoading}
            />
          </div>

          {error && (
            <div className="error-message" style={{ marginTop: 12 }}>
              ⚠️ {error}
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            disabled={isLoading || !password || !confirm}
            fullWidth
            style={{ marginTop: 16 }}
          >
            {isLoading ? 'Creating Vault...' : 'Create Vault'}
          </Button>

          <div className="warning-box" style={{ marginTop: 20 }}>
            <p className="warning-text" style={{ margin: 0 }}>
              ⚠️ If you forget this password, your media is lost forever. On the next
              screen you will receive a recovery phrase — write it down and store it
              somewhere safe. Nobody can recover your vault without it.
            </p>
          </div>
        </form>

        <div className="login-footer" style={{ marginTop: 20 }}>
          🔐 AES-256 • 🛡 Argon2id (salted) • 💾 Local Only
        </div>
      </motion.div>
    </div>
  );
};
