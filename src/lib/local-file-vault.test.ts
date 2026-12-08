import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeSha256Hex,
  createInMemoryVaultAdapter,
  decryptBytesAesGcm,
  deleteLocalFile,
  encryptBytesAesGcm,
  generateVaultAesKey,
  listLocalFiles,
  readDecryptedLocalFile,
  saveEncryptedLocalFile,
} from './local-file-vault.ts';

test('AES-GCM-256 encrypts with unique 12-byte IVs and decrypts back to exact bytes', async () => {
  const key = await generateVaultAesKey(false);
  assert.equal(key.extractable, false);

  const plaintext = new TextEncoder().encode('%PDF-1.7 EduScroll Confidential Lecture Notes 2026');
  const enc1 = await encryptBytesAesGcm(plaintext, key);
  const enc2 = await encryptBytesAesGcm(plaintext, key);

  assert.equal(enc1.iv.byteLength, 12);
  assert.equal(enc2.iv.byteLength, 12);
  // Random IVs must differ even for identical plaintext
  assert.notDeepEqual(Array.from(enc1.iv), Array.from(enc2.iv));
  // Ciphertext must not contain plaintext bytes directly
  assert.notEqual(
    new TextDecoder().decode(enc1.ciphertext),
    new TextDecoder().decode(plaintext),
  );
  assert.notDeepEqual(Array.from(enc1.ciphertext), Array.from(enc2.ciphertext));

  const dec1 = await decryptBytesAesGcm(enc1.ciphertext, enc1.iv, key);
  const dec2 = await decryptBytesAesGcm(enc2.ciphertext, enc2.iv, key);
  assert.deepEqual(Array.from(dec1), Array.from(plaintext));
  assert.deepEqual(Array.from(dec2), Array.from(plaintext));

  // Decryption with a different AES-GCM-256 key MUST fail
  const wrongKey = await generateVaultAesKey(false);
  await assert.rejects(() => decryptBytesAesGcm(enc1.ciphertext, enc1.iv, wrongKey));
});

test('local encrypted file vault supports save, list, decrypt, user isolation, and delete', async () => {
  const adapter = createInMemoryVaultAdapter();
  const pdfBytes = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<< /Title (Algorithms) >>\nendobj\n');
  const expectedHash = await computeSha256Hex(pdfBytes);

  const savedMeta = await saveEncryptedLocalFile({
    uid: 'user_alice',
    file: pdfBytes,
    fileName: 'Algorithms_Ch1.pdf',
    mimeType: 'application/pdf',
    adapter,
  });

  assert.equal(savedMeta.docId, expectedHash);
  assert.equal(savedMeta.localVaultKeyId, `user_alice::${expectedHash}`);
  assert.equal(savedMeta.sourceFormat, 'pdf');
  assert.equal(savedMeta.fileSizeBytes, pdfBytes.byteLength);

  // Verify stored record is encrypted (ciphertext != plaintext)
  const rawStored = await adapter.getEncryptedRecord(savedMeta.localVaultKeyId);
  assert.ok(rawStored);
  assert.equal(rawStored.iv.byteLength, 12);
  assert.notDeepEqual(Array.from(rawStored.ciphertext), Array.from(pdfBytes));

  // Alice can list and decrypt her file
  const aliceFiles = await listLocalFiles('user_alice', adapter);
  assert.equal(aliceFiles.length, 1);
  assert.equal(aliceFiles[0].fileName, 'Algorithms_Ch1.pdf');

  const decrypted = await readDecryptedLocalFile('user_alice', expectedHash, adapter);
  assert.ok(decrypted);
  assert.deepEqual(Array.from(decrypted.bytes), Array.from(pdfBytes));

  // Another user (Bob) cannot list or read Alice's vault record
  const bobFiles = await listLocalFiles('user_bob', adapter);
  assert.equal(bobFiles.length, 0);
  const bobRead = await readDecryptedLocalFile('user_bob', expectedHash, adapter);
  assert.equal(bobRead, null);

  // Deleting removes the encrypted record completely
  await deleteLocalFile('user_alice', expectedHash, adapter);
  assert.equal((await listLocalFiles('user_alice', adapter)).length, 0);
  assert.equal(await readDecryptedLocalFile('user_alice', expectedHash, adapter), null);
});
