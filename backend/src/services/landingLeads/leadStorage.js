const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const env = require('../../config/env');
const s3Client = require('../../config/s3');

// Private storage for landing-page lead documents.
//
// Every file is encrypted by leadCrypto BEFORE it reaches storage, and stored
// under a random name with no extension a server would act on. Two backends:
//
//   s3     LANDING_LEADS_S3_BUCKET (+ AWS keys): a dedicated private bucket.
//          Objects are also encrypted by S3 (SSE-S3). The public website
//          bucket (AWS_S3_BUCKET_NAME) is never used for these files.
//   local  PRIVATE_UPLOADS_DIR, default backend/private-uploads — outside
//          src/uploads, which app.js serves publicly, and outside any nginx
//          root. Nothing serves this folder.
//
// A record stores { storage, key }. A key is trusted only when it matches the
// exact shape this module generates, so a crafted record can never point the
// server at another file, folder or bucket.

const PREFIX = 'landing-leads';
const KEY_RE = /^landing-leads\/\d{4}\/\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.enc$/;

const localRoot = () => path.resolve(env.PRIVATE_UPLOADS_DIR || path.join(__dirname, '..', '..', '..', 'private-uploads'));

const mode = () => (env.LANDING_LEADS_S3_BUCKET && env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY ? 's3' : 'local');

const isValidKey = (key) => typeof key === 'string' && KEY_RE.test(key);

const localPathOf = (key) => {
    const root = localRoot();
    const file = path.resolve(root, ...key.split('/'));
    // Belt and braces: KEY_RE already excludes traversal.
    if (!file.startsWith(root + path.sep)) throw new Error('Refusing a path outside private storage');
    return file;
};

const newKey = () => {
    const now = new Date();
    const yyyy = String(now.getUTCFullYear());
    const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
    return `${PREFIX}/${yyyy}/${mm}/${crypto.randomUUID()}.enc`;
};

// Stores an already-encrypted buffer. Returns { storage, key }.
const put = async (encrypted) => {
    const key = newKey();
    if (mode() === 's3') {
        await s3Client.send(new PutObjectCommand({
            Bucket: env.LANDING_LEADS_S3_BUCKET,
            Key: key,
            Body: encrypted,
            ContentType: 'application/octet-stream',
            ServerSideEncryption: 'AES256'
        }));
        return { storage: 's3', key };
    }
    const file = localPathOf(key);
    await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    // `wx`: never overwrite — a UUID collision fails loudly instead.
    await fs.promises.writeFile(file, encrypted, { flag: 'wx', mode: 0o600 });
    return { storage: 'local', key };
};

// The encrypted bytes of a stored file, or null when it is missing or the
// reference is not one of ours.
const get = async (ref) => {
    if (!ref || !isValidKey(ref.key)) return null;
    if (ref.storage === 's3') {
        if (!env.LANDING_LEADS_S3_BUCKET) return null;
        try {
            const object = await s3Client.send(new GetObjectCommand({ Bucket: env.LANDING_LEADS_S3_BUCKET, Key: ref.key }));
            return Buffer.from(await object.Body.transformToByteArray());
        } catch (err) {
            if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) return null;
            throw err;
        }
    }
    if (ref.storage !== 'local') return null;
    try {
        return await fs.promises.readFile(localPathOf(ref.key));
    } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
    }
};

// Best-effort removal, used to clean up after a submission that failed after
// some files were already stored — so no orphaned identity documents remain.
const remove = async (ref) => {
    if (!ref || !isValidKey(ref.key)) return;
    try {
        if (ref.storage === 's3') {
            await s3Client.send(new DeleteObjectCommand({ Bucket: env.LANDING_LEADS_S3_BUCKET, Key: ref.key }));
        } else if (ref.storage === 'local') {
            await fs.promises.unlink(localPathOf(ref.key));
        }
    } catch { /* already gone, or storage unreachable: nothing more to do */ }
};

module.exports = { mode, put, get, remove, isValidKey, localRoot, KEY_RE };
