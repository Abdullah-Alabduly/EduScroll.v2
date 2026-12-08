import {
  type FirestoreSourceFormat,
  inferSourceFormat,
  sanitizeFirestoreId,
} from '../shared/firestore-sanitizer.ts';

/**
 * Local-Only Device-Encrypted File Vault (`IndexedDB` + Web Crypto `AES-GCM-256`).
 *
 * Security Invariants:
 * 1. Raw uploaded study files (.pdf, .docx, .txt, .md) remain strictly on the user's device.
 * 2. Every file buffer is encrypted with a fresh random 12-byte IV using AES-GCM (256-bit).
 * 3. The device encryption key is a non-extractable `CryptoKey` (`extractable: false`) stored
 *    directly in IndexedDB (`device_keys`), so JavaScript cannot export the raw key bytes.
 * 4. Records are scoped by `uid::docId` (`contentHash` SHA-256) so Firestore stores ONLY the
 *    `localVaultKeyId` pointer + post-AI structured analysis—never raw file bytes.
 */

export const LOCAL_VAULT_DB_NAME = 'eduscroll_local_vault_v1';
export const LOCAL_VAULT_DB_VERSION = 1;
export const DEVICE_KEYS_STORE = 'device_keys';
export const ENCRYPTED_FILES_STORE = 'encrypted_files';
const DEVICE_MASTER_KEY_ID = 'eduscroll_device_aes_gcm_256_v1';

export interface EncryptedVaultRecord {
  vaultKeyId: string; // `${uid}::${docId}`
  uid: string;
  docId: string;
  fileName: string;
  mimeType: string;
  sourceFormat: FirestoreSourceFormat;
  fileSizeBytes: number;
  iv: Uint8Array;
  ciphertext: Uint8Array;
  createdAt: string;
  updatedAt: string;
}

export interface LocalVaultFileMetadata {
  localVaultKeyId: string;
  uid: string;
  docId: string;
  fileName: string;
  mimeType: string;
  sourceFormat: FirestoreSourceFormat;
  fileSizeBytes: number;
  createdAt: string;
  updatedAt: string;
}

export interface DecryptedLocalFile extends LocalVaultFileMetadata {
  bytes: Uint8Array;
  blob?: Blob;
}

export interface VaultStorageAdapter {
  getDeviceKey(keyId: string): Promise<CryptoKey | null>;
  putDeviceKey(keyId: string, key: CryptoKey): Promise<void>;
  getEncryptedRecord(vaultKeyId: string): Promise<EncryptedVaultRecord | null>;
  putEncryptedRecord(record: EncryptedVaultRecord): Promise<void>;
  listEncryptedRecordsByUid(uid: string): Promise<EncryptedVaultRecord[]>;
  deleteEncryptedRecord(vaultKeyId: string): Promise<void>;
}

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('WEB_CRYPTO_UNAVAILABLE: Web Crypto API (SubtleCrypto) is required for AES-GCM encryption.');
  }
  return subtle;
}

/**
 * Generates a 256-bit AES-GCM CryptoKey.
 * Defaults to `extractable: false` for browser IndexedDB storage.
 */
export async function generateVaultAesKey(extractable = false): Promise<CryptoKey> {
  const subtle = getSubtleCrypto();
  return subtle.generateKey(
    {
      name: 'AES-GCM',
      length: 256,
    },
    extractable,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Encrypts plaintext bytes using AES-GCM-256 with a cryptographically random 12-byte IV.
 */
export async function encryptBytesAesGcm(
  plaintext: Uint8Array,
  key: CryptoKey,
): Promise<{ iv: Uint8Array; ciphertext: Uint8Array }> {
  const subtle = getSubtleCrypto();
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const plainCopy = new Uint8Array(plaintext.byteLength);
  plainCopy.set(plaintext);
  const encryptedBuf = await subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
    },
    key,
    plainCopy,
  );
  return {
    iv,
    ciphertext: new Uint8Array(encryptedBuf),
  };
}

/**
 * Decrypts AES-GCM-256 ciphertext using its 12-byte IV and device CryptoKey.
 */
export async function decryptBytesAesGcm(
  ciphertext: Uint8Array,
  iv: Uint8Array,
  key: CryptoKey,
): Promise<Uint8Array> {
  const subtle = getSubtleCrypto();
  const ivCopy = new Uint8Array(iv.byteLength);
  ivCopy.set(iv);
  const cipherCopy = new Uint8Array(ciphertext.byteLength);
  cipherCopy.set(ciphertext);
  const decryptedBuf = await subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: ivCopy,
    },
    key,
    cipherCopy,
  );
  return new Uint8Array(decryptedBuf);
}

/**
 * Computes lowercase hex SHA-256 hash using Web Crypto API (works in browsers & Node 20+).
 */
export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = getSubtleCrypto();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await subtle.digest('SHA-256', copy);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function buildLocalVaultKeyId(uid: string, docId: string): string {
  const safeUid = sanitizeFirestoreId(uid, 'local');
  const safeDocId = sanitizeFirestoreId(docId, 'doc');
  return `${safeUid}::${safeDocId}`;
}

function openVaultIndexedDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('INDEXEDDB_UNAVAILABLE'));
      return;
    }
    const request = indexedDB.open(LOCAL_VAULT_DB_NAME, LOCAL_VAULT_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DEVICE_KEYS_STORE)) {
        db.createObjectStore(DEVICE_KEYS_STORE);
      }
      if (!db.objectStoreNames.contains(ENCRYPTED_FILES_STORE)) {
        const filesStore = db.createObjectStore(ENCRYPTED_FILES_STORE, { keyPath: 'vaultKeyId' });
        filesStore.createIndex('by_uid', 'uid', { unique: false });
        filesStore.createIndex('by_updatedAt', 'updatedAt', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('INDEXEDDB_OPEN_FAILED'));
  });
}

function createIndexedDbVaultAdapter(): VaultStorageAdapter {
  let dbPromise: Promise<IDBDatabase> | null = null;
  const getDb = () => {
    if (!dbPromise) {
      dbPromise = openVaultIndexedDb();
    }
    return dbPromise;
  };

  return {
    async getDeviceKey(keyId: string): Promise<CryptoKey | null> {
      const db = await getDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(DEVICE_KEYS_STORE, 'readonly');
        const req = tx.objectStore(DEVICE_KEYS_STORE).get(keyId);
        req.onsuccess = () => resolve((req.result as CryptoKey | undefined) ?? null);
        req.onerror = () => reject(req.error ?? new Error('IDB_GET_KEY_FAILED'));
      });
    },

    async putDeviceKey(keyId: string, key: CryptoKey): Promise<void> {
      const db = await getDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(DEVICE_KEYS_STORE, 'readwrite');
        tx.objectStore(DEVICE_KEYS_STORE).put(key, keyId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IDB_PUT_KEY_FAILED'));
      });
    },

    async getEncryptedRecord(vaultKeyId: string): Promise<EncryptedVaultRecord | null> {
      const db = await getDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(ENCRYPTED_FILES_STORE, 'readonly');
        const req = tx.objectStore(ENCRYPTED_FILES_STORE).get(vaultKeyId);
        req.onsuccess = () => resolve((req.result as EncryptedVaultRecord | undefined) ?? null);
        req.onerror = () => reject(req.error ?? new Error('IDB_GET_RECORD_FAILED'));
      });
    },

    async putEncryptedRecord(record: EncryptedVaultRecord): Promise<void> {
      const db = await getDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(ENCRYPTED_FILES_STORE, 'readwrite');
        tx.objectStore(ENCRYPTED_FILES_STORE).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IDB_PUT_RECORD_FAILED'));
      });
    },

    async listEncryptedRecordsByUid(uid: string): Promise<EncryptedVaultRecord[]> {
      const db = await getDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(ENCRYPTED_FILES_STORE, 'readonly');
        const index = tx.objectStore(ENCRYPTED_FILES_STORE).index('by_uid');
        const req = index.getAll(uid);
        req.onsuccess = () => resolve((req.result as EncryptedVaultRecord[] | undefined) ?? []);
        req.onerror = () => reject(req.error ?? new Error('IDB_LIST_RECORDS_FAILED'));
      });
    },

    async deleteEncryptedRecord(vaultKeyId: string): Promise<void> {
      const db = await getDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(ENCRYPTED_FILES_STORE, 'readwrite');
        tx.objectStore(ENCRYPTED_FILES_STORE).delete(vaultKeyId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IDB_DELETE_RECORD_FAILED'));
      });
    },
  };
}

/**
 * In-memory adapter for unit tests or restricted runtimes without IndexedDB.
 */
export function createInMemoryVaultAdapter(): VaultStorageAdapter {
  const keys = new Map<string, CryptoKey>();
  const records = new Map<string, EncryptedVaultRecord>();
  return {
    async getDeviceKey(keyId) {
      return keys.get(keyId) ?? null;
    },
    async putDeviceKey(keyId, key) {
      keys.set(keyId, key);
    },
    async getEncryptedRecord(vaultKeyId) {
      return records.get(vaultKeyId) ?? null;
    },
    async putEncryptedRecord(record) {
      records.set(record.vaultKeyId, record);
    },
    async listEncryptedRecordsByUid(uid) {
      return Array.from(records.values()).filter((r) => r.uid === uid);
    },
    async deleteEncryptedRecord(vaultKeyId) {
      records.delete(vaultKeyId);
    },
  };
}

const defaultAdapter: VaultStorageAdapter = createIndexedDbVaultAdapter();

async function getOrCreateDeviceKey(adapter: VaultStorageAdapter): Promise<CryptoKey> {
  const existing = await adapter.getDeviceKey(DEVICE_MASTER_KEY_ID);
  if (existing) return existing;
  const created = await generateVaultAesKey(false); // Non-extractable device key
  await adapter.putDeviceKey(DEVICE_MASTER_KEY_ID, created);
  return created;
}

function toMetadata(record: EncryptedVaultRecord): LocalVaultFileMetadata {
  return {
    localVaultKeyId: record.vaultKeyId,
    uid: record.uid,
    docId: record.docId,
    fileName: record.fileName,
    mimeType: record.mimeType,
    sourceFormat: record.sourceFormat,
    fileSizeBytes: record.fileSizeBytes,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export async function saveEncryptedLocalFile(params: {
  uid: string;
  file: Blob | Uint8Array | ArrayBuffer;
  fileName: string;
  mimeType?: string;
  docId?: string;
  sourceFormat?: FirestoreSourceFormat;
  adapter?: VaultStorageAdapter;
}): Promise<LocalVaultFileMetadata> {
  const adapter = params.adapter ?? defaultAdapter;
  const safeUid = sanitizeFirestoreId(params.uid, 'local');

  let rawBytes: Uint8Array;
  if (params.file instanceof Uint8Array) {
    rawBytes = params.file;
  } else if (params.file instanceof ArrayBuffer) {
    rawBytes = new Uint8Array(params.file);
  } else {
    const buf = await params.file.arrayBuffer();
    rawBytes = new Uint8Array(buf);
  }

  const docId = sanitizeFirestoreId(params.docId ?? (await computeSha256Hex(rawBytes)), 'doc');
  const vaultKeyId = buildLocalVaultKeyId(safeUid, docId);
  const key = await getOrCreateDeviceKey(adapter);
  const { iv, ciphertext } = await encryptBytesAesGcm(rawBytes, key);
  const now = new Date().toISOString();

  const existing = await adapter.getEncryptedRecord(vaultKeyId);
  const record: EncryptedVaultRecord = {
    vaultKeyId,
    uid: safeUid,
    docId,
    fileName: params.fileName.trim().slice(0, 200) || 'study-document.pdf',
    mimeType: params.mimeType || 'application/pdf',
    sourceFormat: params.sourceFormat ?? inferSourceFormat(params.fileName),
    fileSizeBytes: rawBytes.byteLength,
    iv,
    ciphertext,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  await adapter.putEncryptedRecord(record);
  return toMetadata(record);
}

export async function readDecryptedLocalFile(
  uid: string,
  docId: string,
  adapter: VaultStorageAdapter = defaultAdapter,
): Promise<DecryptedLocalFile | null> {
  const safeUid = sanitizeFirestoreId(uid, 'local');
  const safeDocId = sanitizeFirestoreId(docId, 'doc');
  const vaultKeyId = buildLocalVaultKeyId(safeUid, safeDocId);
  const record = await adapter.getEncryptedRecord(vaultKeyId);
  if (!record || record.uid !== safeUid) {
    return null;
  }

  const key = await adapter.getDeviceKey(DEVICE_MASTER_KEY_ID);
  if (!key) {
    throw new Error('LOCAL_VAULT_KEY_MISSING');
  }

  const bytes = await decryptBytesAesGcm(record.ciphertext, record.iv, key);
  const result: DecryptedLocalFile = {
    ...toMetadata(record),
    bytes,
  };
  if (typeof Blob !== 'undefined') {
    const blobBytes = new Uint8Array(bytes.byteLength);
    blobBytes.set(bytes);
    result.blob = new Blob([blobBytes], { type: record.mimeType });
  }
  return result;
}

export async function listLocalFiles(
  uid: string,
  adapter: VaultStorageAdapter = defaultAdapter,
): Promise<LocalVaultFileMetadata[]> {
  const safeUid = sanitizeFirestoreId(uid, 'local');
  const records = await adapter.listEncryptedRecordsByUid(safeUid);
  return records
    .map(toMetadata)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export async function deleteLocalFile(
  uid: string,
  docId: string,
  adapter: VaultStorageAdapter = defaultAdapter,
): Promise<void> {
  const safeUid = sanitizeFirestoreId(uid, 'local');
  const safeDocId = sanitizeFirestoreId(docId, 'doc');
  const vaultKeyId = buildLocalVaultKeyId(safeUid, safeDocId);
  await adapter.deleteEncryptedRecord(vaultKeyId);
}
