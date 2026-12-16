const path = require('path');
const multer = require('multer');
const { originalNameOf } = require('../storage/privateFiles');
const HTTP_STATUS = require('../../constants/httpStatus');
const { sendError } = require('../../utils/response');

// The four documents a landing-page lead carries, and how each is checked.
//
// `sensitive` documents identify a person (Aadhaar, PAN) or carry their
// registration details; opening them needs the Landing Page Leads EDIT
// permission. The shop photo is viewable with VIEW.

const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB per file

const KINDS = {
    jpeg: { contentType: 'image/jpeg', ext: 'jpg', extensions: ['.jpg', '.jpeg'], mimes: ['image/jpeg', 'image/pjpeg'] },
    png: { contentType: 'image/png', ext: 'png', extensions: ['.png'], mimes: ['image/png'] },
    pdf: { contentType: 'application/pdf', ext: 'pdf', extensions: ['.pdf'], mimes: ['application/pdf'] }
};

const DOCUMENT_TYPES = [
    { type: 'aadhaar', field: 'aadhaarDoc', label: 'Aadhaar Card', kinds: ['jpeg', 'png', 'pdf'], sensitive: true },
    { type: 'pan', field: 'panDoc', label: 'PAN Card', kinds: ['jpeg', 'png', 'pdf'], sensitive: true },
    { type: 'shopImage', field: 'shopImage', label: 'Shop Image', kinds: ['jpeg', 'png'], sensitive: false },
    { type: 'registration', field: 'registrationDoc', label: 'Udyam / GST Document', kinds: ['jpeg', 'png', 'pdf'], sensitive: true }
];

const BY_FIELD = new Map(DOCUMENT_TYPES.map((d) => [d.field, d]));
const BY_TYPE = new Map(DOCUMENT_TYPES.map((d) => [d.type, d]));

const allowedLabel = (def) => (def.kinds.includes('pdf') ? 'JPG, PNG or PDF' : 'JPG or PNG');

// What the bytes actually are, from their signature — never from the name or
// the type the browser claimed.
const sniffKind = (buffer) => {
    if (!Buffer.isBuffer(buffer) || buffer.length < 8) return null;
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
    if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
    if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
    return null;
};

// First gate, while the upload streams in: the name and claimed type must
// both be an allowed kind for this field. The content itself is checked
// after upload by validateFiles().
const fileFilter = (req, file, cb) => {
    const def = BY_FIELD.get(file.fieldname);
    if (!def) return cb(Object.assign(new Error('Unexpected upload field'), { code: 'LEAD_UNEXPECTED_FIELD', field: file.fieldname }));
    const ext = path.extname(String(file.originalname || '')).toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();
    const ok = def.kinds.some((k) => KINDS[k].extensions.includes(ext) && KINDS[k].mimes.includes(mime));
    if (!ok) return cb(Object.assign(new Error('File type not allowed'), { code: 'LEAD_FILE_TYPE', field: file.fieldname }));
    return cb(null, true);
};

// Files stay in memory (bounded: 4 files x 5 MB) until the whole submission
// has been validated. Nothing touches storage for a rejected submission.
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_FILE_BYTES, files: DOCUMENT_TYPES.length, fields: 40, fieldSize: 8 * 1024, parts: 50 },
    fileFilter
}).fields(DOCUMENT_TYPES.map((d) => ({ name: d.field, maxCount: 1 })));

const labelOfField = (field) => BY_FIELD.get(field)?.label || 'File';

// Multer, with its failures reported as field errors the form can show.
const uploadMiddleware = (req, res, next) => upload(req, res, (err) => {
    if (!err) return next();
    const field = err.field || 'files';
    const def = BY_FIELD.get(field);
    if (err.code === 'LIMIT_FILE_SIZE') {
        return sendError(res, 'Validation failed', [{ field, message: `${labelOfField(field)} must be 5 MB or smaller` }], HTTP_STATUS.BAD_REQUEST);
    }
    if (err.code === 'LEAD_FILE_TYPE') {
        return sendError(res, 'Validation failed', [{ field, message: `${labelOfField(field)} must be ${def ? allowedLabel(def) : 'an allowed type'}` }], HTTP_STATUS.BAD_REQUEST);
    }
    if (err.code === 'LEAD_UNEXPECTED_FIELD' || err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') {
        return sendError(res, 'Validation failed', [{ field: 'files', message: 'Unexpected file in the submission' }], HTTP_STATUS.BAD_REQUEST);
    }
    if (err.code && String(err.code).startsWith('LIMIT_')) {
        return sendError(res, 'The submission is too large or malformed', [], HTTP_STATUS.BAD_REQUEST);
    }
    return next(err);
});

// Second gate, after upload: every document present, and each one's actual
// content matches an allowed kind for its field. Returns { files, errors }
// where files maps type -> { buffer, kind, originalName, size }.
const validateFiles = (reqFiles = {}) => {
    const files = {};
    const errors = [];
    for (const def of DOCUMENT_TYPES) {
        const file = reqFiles[def.field]?.[0];
        if (!file || !file.buffer || !file.size) {
            errors.push({ field: def.field, message: `${def.label} is required` });
            continue;
        }
        const kind = sniffKind(file.buffer);
        if (!kind || !def.kinds.includes(kind)) {
            errors.push({ field: def.field, message: `${def.label} is not a valid ${allowedLabel(def)} file` });
            continue;
        }
        // The extension must agree with the content (a PNG named .pdf is refused).
        const ext = path.extname(String(file.originalname || '')).toLowerCase();
        if (!KINDS[kind].extensions.includes(ext)) {
            errors.push({ field: def.field, message: `${def.label} file name does not match its content` });
            continue;
        }
        files[def.type] = { buffer: file.buffer, kind, originalName: originalNameOf(file), size: file.size };
    }
    return { files, errors };
};

module.exports = {
    MAX_FILE_BYTES,
    KINDS,
    DOCUMENT_TYPES,
    BY_TYPE,
    BY_FIELD,
    sniffKind,
    uploadMiddleware,
    validateFiles
};
