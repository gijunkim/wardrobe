import { homedir } from 'node:os';
import path from 'node:path';

export const dataRoot = path.resolve(process.env.WARDROBE_DATA_DIR || path.join(homedir(),
  process.platform === 'darwin' ? 'Library/Application Support/Wardrobe' : '.local/share/wardrobe'));

export function keychainIdentity(env = process.env) {
  const service = env.WARDROBE_KEYCHAIN_SERVICE ?? 'dev.wardrobe.local';
  const account = env.WARDROBE_KEYCHAIN_ACCOUNT ?? 'default';
  for (const value of [service, account]) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)) {
      throw new Error('Invalid Keychain identifier');
    }
  }
  return { service, account };
}
