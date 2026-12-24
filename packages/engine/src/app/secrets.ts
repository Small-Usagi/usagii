import { AppError } from './router';
import type { AppStoreWorker } from './settings';

/** Where the key that encrypts the stored secrets lives. Tests use {@link memoryKeychain}. */
export interface Keychain {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
}

const SERVICE = 'app.usagii.desktop.engine';

/** Windows Credential Manager through Bun. */
export function systemKeychain(service = SERVICE): Keychain {
  return {
    get: (name) => Bun.secrets.get({ service, name }),
    set: (name, value) => Bun.secrets.set({ service, name, value }),
    delete: async (name) => {
      await Bun.secrets.delete({ service, name });
    },
  };
}

export function memoryKeychain(): Keychain {
  const entries = new Map<string, string>();
  return {
    get: async (name) => entries.get(name) ?? null,
    set: async (name, value) => {
      entries.set(name, value);
    },
    delete: async (name) => {
      entries.delete(name);
    },
  };
}

const MASTER_KEY = 'secret-store-key-v1';
const NONCE_BYTES = 12;
const MAX_SECRET_BYTES = 65_536;
const SECRET_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/;

/**
 * @primitive EngineSecretStore
 * @invariants
 * - Values are AES-256-GCM ciphertext in `app_secret` (migration v40), bound to their id. The key is in the
 *   Windows Credential Manager, so a copied or backed-up database is useless on its own.
 * - Fails closed: no key store means `secret_store_unavailable`, never plaintext on disk.
 * - Values never go into settings, events, logs, prompts or `app.result` payloads; only `has` / `ids` may.
 * - Ids are `<feature>:<owner>:<name>`, so removing an owner removes everything under its prefix.
 * @consumers MCP servers, integrations, saved passwords, project environment variables
 */
export class EngineSecretStore {
  private key: Promise<CryptoKey> | undefined;

  constructor(
    private readonly worker: AppStoreWorker,
    private readonly keychain: Keychain = systemKeychain(),
  ) {}

  async set(id: string, value: string): Promise<void> {
    if (!SECRET_ID.test(id)) throw new AppError('invalid_secret');
    const plain = new TextEncoder().encode(value);
    if (plain.length === 0 || plain.length > MAX_SECRET_BYTES) throw new AppError('invalid_secret');
    const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
    const cipher = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: new TextEncoder().encode(id) },
      await this.masterKey(),
      plain,
    );
    plain.fill(0);
    const blob = new Uint8Array(NONCE_BYTES + cipher.byteLength);
    blob.set(nonce);
    blob.set(new Uint8Array(cipher), NONCE_BYTES);
    await this.worker.appOp('putSecret', { id, blob });
  }

  /** The value, or `null` when there is none or it can no longer be read (for example on another computer). */
  async get(id: string): Promise<string | null> {
    const blob = await this.worker.appOp<Uint8Array | null>('getSecret', { id });
    if (!blob) return null;
    try {
      const plain = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: new Uint8Array(blob.slice(0, NONCE_BYTES)),
          additionalData: new TextEncoder().encode(id),
        },
        await this.masterKey(),
        new Uint8Array(blob.slice(NONCE_BYTES)),
      );
      return new TextDecoder().decode(plain);
    } catch (error) {
      if (error instanceof AppError) throw error;
      return null;
    }
  }

  async has(id: string): Promise<boolean> {
    return (await this.ids(id)).includes(id);
  }

  /** Ids that start with `prefix`. */
  ids(prefix = ''): Promise<string[]> {
    return this.worker.appOp<string[]>('listSecrets', { prefix });
  }

  async delete(id: string): Promise<void> {
    await this.worker.appOp('deleteSecrets', { ids: [id] });
  }

  async deleteAll(prefix: string): Promise<void> {
    if (!prefix) throw new AppError('invalid_secret');
    const ids = await this.ids(prefix);
    if (ids.length > 0) await this.worker.appOp('deleteSecrets', { ids });
  }

  private masterKey(): Promise<CryptoKey> {
    this.key ??= this.loadKey().catch((error: unknown) => {
      this.key = undefined;
      throw error instanceof AppError ? error : new AppError('secret_store_unavailable');
    });
    return this.key;
  }

  private async loadKey(): Promise<CryptoKey> {
    let encoded = await this.keychain.get(MASTER_KEY);
    if (!encoded) {
      encoded = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
      await this.keychain.set(MASTER_KEY, encoded);
    }
    const raw = Buffer.from(encoded, 'base64');
    if (raw.length !== 32) throw new AppError('secret_store_unavailable');
    return crypto.subtle.importKey('raw', new Uint8Array(raw), 'AES-GCM', false, [
      'encrypt',
      'decrypt',
    ]);
  }
}
