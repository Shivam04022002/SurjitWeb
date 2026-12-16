const crypto = require('crypto');
const env = require('../../config/env');

// Encryption at rest for landing-page leads: the Aadhaar and PAN numbers, and
// every uploaded document. AES-256-GCM, so a tampered or wrong-key ciphertext
// fails to decrypt rather than yielding garbage.
//
// Keys are derived with HKDF from SETTINGS_ENCRYPTION_KEY, one per purpose
// (numbers, documents), so neither is the configured secret itself and the
// two never share a key with the integration-secrets box (utils/secretBox).
//
// Unlike secretBox there is deliberately NO fallback to JWT_ACCESS_SECRET:
// rotating the token-signing secret must never make identity documents
// unreadable. Without SETTINGS_ENCRYPTION_KEY, leads are refused (503).
//
// THE KEY MUST NOT CHANGE once leads exist — data encrypted under the old key
// cannot be read under a new one.

const ALGORITHM = 'aes-256-gcm';
const INFO_IDENTITY = 'surjit-cms/landing-lead-identity/v1';
const INFO_DOCUMENTS = 'surjit-cms/landing-lead-documents/v1';
// Prefix of every encrypted document: format tag, then 12-byte IV, 16-byte tag.
const FILE_MAGIC = Buffer.from('SFLD1');

const isConfigured = () => !!(env.SETTINGS_ENCRYPTION_KEY && env.SETTINGS_ENCRYPTION_KEY.length >= 32);

const keyFor = (info) => {
    if (!isConfigured()) throw new Error('SETTINGS_ENCRYPTION_KEY is not configured (32+ characters required)');
    return Buffer.from(crypto.hkdfSync('sha256', env.SETTINGS_ENCRYPTION_KEY, Buffer.alloc(0), info, 32));
};

// A short value (an identity number) -> { iv, tag, data } in base64.
const encryptText = (plaintext) => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(ALGORITHM, keyFor(INFO_IDENTITY), iv);
    const data = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
};

// null when the value cannot be decrypted (missing, tampered, or wrong key).
const decryptText = (box) => {
    if (!box || !box.iv || !box.tag || !box.data) return null;
    try {
        const decipher = crypto.createDecipheriv(ALGORITHM, keyFor(INFO_IDENTITY), Buffer.from(box.iv, 'base64'));
        decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
        return Buffer.concat([decipher.update(Buffer.from(box.data, 'base64')), decipher.final()]).toString('utf8');
    } catch {
        return null;
    }
};

// A document's bytes -> one self-describing encrypted buffer.
const encryptBuffer = (buffer) => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(ALGORITHM, keyFor(INFO_DOCUMENTS), iv);
    const body = Buffer.concat([cipher.update(buffer), cipher.final()]);
    return Buffer.concat([FILE_MAGIC, iv, cipher.getAuthTag(), body]);
};

// null when the buffer is not ours or fails authentication.
const decryptBuffer = (buffer) => {
    if (!Buffer.isBuffer(buffer) || buffer.length < FILE_MAGIC.length + 28) return null;
    if (!buffer.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC)) return null;
    const at = FILE_MAGIC.length;
    try {
        const decipher = crypto.createDecipheriv(ALGORITHM, keyFor(INFO_DOCUMENTS), buffer.subarray(at, at + 12));
        decipher.setAuthTag(buffer.subarray(at + 12, at + 28));
        return Buffer.concat([decipher.update(buffer.subarray(at + 28)), decipher.final()]);
    } catch {
        return null;
    }
};

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

module.exports = { isConfigured, encryptText, decryptText, encryptBuffer, decryptBuffer, sha256 };
