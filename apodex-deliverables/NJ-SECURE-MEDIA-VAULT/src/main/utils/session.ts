import { clipboard } from 'electron';

import { DatabaseManager } from '../database/init';
import { logger } from './logger';

/**
 * Session-hygiene helpers. All clipboard wiping honours the user's
 * "clearClipboardOnLock" preference (default ON = secure default).
 */
export function shouldClearClipboard(): boolean {
  try {
    const db = DatabaseManager.getInstance().getDatabase();
    const row = db.prepare("SELECT value FROM settings WHERE key = 'security'").get() as any;
    if (!row?.value) return true; // no preference set -> secure default: ON
    const parsed = JSON.parse(String(row.value));
    return parsed.clearClipboardOnLock !== false;
  } catch (err: any) {
    logger.warn('Could not read clipboard setting, defaulting to clear:', err?.message ?? err);
    return true; // fail-closed: wipe by default
  }
}

export function clearClipboardSecurely(): void {
  if (!shouldClearClipboard()) {
    return;
  }
  try {
    clipboard.writeText('[Secure Media Vault] Clipboard cleared on lock/logout for your security');
  } catch (err: any) {
    logger.warn('Failed to clear clipboard:', err?.message ?? err);
  }
}
