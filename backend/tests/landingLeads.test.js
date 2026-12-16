// Campaign landing-page leads: public two-step submission, private encrypted
// document storage, and the admin lead-management API with RBAC — through the
// real app and an in-memory MongoDB, with fake applicants and generated test
// files only. Private storage is a temporary directory, removed afterwards.
//
//   npm test

const os = require('os');
const fs = require('fs');
const path = require('path');

const PRIVATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-landing-leads-'));

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://placeholder';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-for-landing-leads';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-for-landing-leads';
process.env.CORS_ORIGIN = 'http://localhost:5173';
process.env.AWS_S3_BUCKET_NAME = '';
process.env.LANDING_LEADS_S3_BUCKET = '';
process.env.PRIVATE_UPLOADS_DIR = PRIVATE_DIR;
process.env.SETTINGS_ENCRYPTION_KEY = 'test-settings-encryption-key-0123456789abcdef';
process.env.LANDING_LEAD_RATE_LIMIT_MAX = '1000';

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');

const app = require('../app');
const env = require('../src/config/env');
const Admin = require('../src/models/Admin');
const Role = require('../src/models/Role');
const LandingPageLead = require('../src/models/LandingPageLead');
const roleService = require('../src/services/role.service');
const { generateAccessToken } = require('../src/utils/token');
const logger = require('../src/utils/logger');
const rules = require('../src/services/landingLeads/leadRules');
const leadCrypto = require('../src/services/landingLeads/leadCrypto');
const { _test: ctl } = require('../src/controllers/landingLead.controller');

const logLines = [];
for (const level of ['info', 'warn', 'error', 'debug']) {
    logger[level] = (...args) => { logLines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); };
}

// ── Fixtures ─────────────────────────────────────────────────────────────────

// Aadhaar and PAN numbers are no longer collected. These test values stand in
// for numbers on leads submitted before that change, and for numbers a stale
// copy of the form might still send.
// Generates a valid Aadhaar-format number (Verhoeff check digit) from 11 digits.
const VD = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const VP = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
const VINV = [0,4,3,2,1,5,6,7,8,9];
const withCheckDigit = (eleven) => {
    let c = 0;
    eleven.split('').reverse().forEach((d, i) => { c = VD[c][VP[(i + 1) % 8][Number(d)]]; });
    return eleven + VINV[c];
};
const AADHAAR = withCheckDigit('23456789012');
const PAN = 'ABCPE1234F';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF fake jpeg body for tests'), Buffer.from([0xff, 0xd9])]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake png body for tests')]);
const PDF = Buffer.from('%PDF-1.4\n% fake test document\n%%EOF\n');

const validFields = (over = {}) => ({
    applicantName: 'Ramesh Kumar',
    mobile: '9876543210',
    city: 'Lucknow',
    pinCode: '226001',
    loanAmount: '150000',
    tenureMonths: '6',
    emiFrequency: 'weekly',
    shopName: 'Kumar General Store',
    consent: 'true',
    submissionKey: crypto.randomUUID(),
    utmSource: 'facebook',
    utmCampaign: 'diwali-2026',
    sourcePage: '/campaign/loan-application',
    referrer: 'https://m.facebook.com/some/path?x=1',
    ...over
});

const validFiles = (over = {}) => ({
    aadhaarDoc: { data: PDF, name: 'aadhaar.pdf', type: 'application/pdf' },
    panDoc: { data: JPEG, name: 'pan.jpg', type: 'image/jpeg' },
    shopImage: { data: PNG, name: 'shop.png', type: 'image/png' },
    registrationDoc: { data: PDF, name: 'udyam.pdf', type: 'application/pdf' },
    ...over
});

let mongo;
let server;
let baseUrl;
const tokens = {};

const api = async (method, url, { token, body, form } = {}) => {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload;
    if (form) payload = form;
    else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(`${baseUrl}/api${url}`, { method, headers, body: payload });
    const buf = Buffer.from(await res.arrayBuffer());
    let parsed = null;
    try { parsed = JSON.parse(buf.toString('utf8')); } catch { /* not JSON */ }
    return { status: res.status, body: parsed, buf, text: buf.toString('utf8'), headers: res.headers };
};

const submit = async ({ fields = validFields(), files = validFiles() } = {}) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) form.append(k, String(v));
    for (const [k, f] of Object.entries(files)) if (f) form.append(k, new Blob([f.data], { type: f.type }), f.name);
    return api('POST', '/landing-leads', { form });
};

const storedFiles = () => {
    const out = [];
    const walk = (d) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(p); } };
    walk(PRIVATE_DIR);
    return out;
};

before(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    await LandingPageLead.init();
    await roleService.ensureSystemRoles();
    await Role.create({ key: 'leads_viewer', name: 'Leads Viewer', permissions: ['landingLeads.view'] });
    await Role.create({ key: 'leads_manager', name: 'Leads Manager', permissions: ['landingLeads.view', 'landingLeads.edit'] });
    await Role.create({ key: 'loans_only', name: 'Loans Only', permissions: ['loanApplications.view', 'loanApplications.edit'] });
    const people = { super: 'super_admin', editor: 'editor', cm: 'content_manager', viewer: 'leads_viewer', manager: 'leads_manager', loans: 'loans_only' };
    for (const [k, role] of Object.entries(people)) {
        const a = await Admin.create({ name: `Lead ${k}`, email: `lead-${k}@test.local`, password: 'Password@123', role, isActive: true });
        tokens[k] = generateAccessToken({ id: a._id, role });
    }
    server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    server?.close();
    await mongoose.disconnect();
    await mongo?.stop();
    fs.rmSync(PRIVATE_DIR, { recursive: true, force: true });
});

// ── Field rules ──────────────────────────────────────────────────────────────

describe('lead field rules', () => {
    test('mobile numbers are normalised and validated as Indian mobiles', () => {
        for (const v of ['9876543210', '+91 98765 43210', '919876543210', '09876543210', '98765-43210']) {
            assert.equal(rules.normalizeMobile(v), '9876543210', v);
        }
        for (const v of ['5876543210', '987654321', '98765432100', 'abcdefghij']) {
            assert.equal(rules.isValidMobile(rules.normalizeMobile(v)), false, v);
        }
    });

    test('Aadhaar and PAN numbers are neither required nor validated nor kept', () => {
        const { data, errors } = rules.validateLeadFields(validFields());
        assert.deepEqual(errors, []);
        const stale = rules.validateLeadFields(validFields({ aadhaarNumber: '1234', panNumber: 'ZZZ' }));
        assert.deepEqual(stale.errors, []);
        for (const d of [data, stale.data]) {
            assert.ok(!('aadhaarNumber' in d) && !('panNumber' in d));
        }
    });

    test('the Udyam/GST registration number is neither required nor validated nor kept', () => {
        for (const registrationNumber of [undefined, 'NOPE', 'UDYAM-UP-12-0012345', '09ABCPE1234F1Z5']) {
            const { data, errors } = rules.validateLeadFields(validFields({ registrationNumber }));
            assert.deepEqual(errors, [], String(registrationNumber));
            assert.ok(!('registrationNumber' in data) && !('registrationType' in data));
        }
        assert.equal(rules.registrationTypeOf, undefined);
    });

    test('PIN formats', () => {
        assert.equal(rules.isValidPin('226001'), true);
        for (const v of ['026001', '22600', '2260011', '22600a']) assert.equal(rules.isValidPin(v), false, v);
    });

    test('loan amount rejects zero, negative, decimals, text and absurd values', () => {
        for (const [v, ok] of [['150000', true], ['1,50,000', true], ['0', false], ['-5000', false], ['1500.50', false], ['abc', false], ['100000001', false], ['', false]]) {
            const { errors } = rules.validateLeadFields(validFields({ loanAmount: v }));
            assert.equal(!errors.some((e) => e.field === 'loanAmount'), ok, v);
        }
    });

    test('tenure is 2-12 months; EMI frequency is daily/weekly/bi_weekly; consent is required', () => {
        for (const [v, ok] of [['2', true], ['12', true], ['1', false], ['13', false], ['6.5', false], ['', false]]) {
            assert.equal(!rules.validateLeadFields(validFields({ tenureMonths: v })).errors.some((e) => e.field === 'tenureMonths'), ok, v);
        }
        for (const [v, ok] of [['daily', true], ['weekly', true], ['bi_weekly', true], ['monthly', false], ['', false]]) {
            assert.equal(!rules.validateLeadFields(validFields({ emiFrequency: v })).errors.some((e) => e.field === 'emiFrequency'), ok, v);
        }
        assert.ok(rules.validateLeadFields(validFields({ consent: undefined })).errors.some((e) => e.field === 'consent'));
    });

    test('names accept Indian scripts and reject digits and symbols', () => {
        assert.deepEqual(rules.validateLeadFields(validFields({ applicantName: 'रमेश कुमार' })).errors, []);
        assert.ok(rules.validateLeadFields(validFields({ applicantName: 'R4mesh <b>' })).errors.some((e) => e.field === 'applicantName'));
    });

    test('masking shows only the last characters', () => {
        assert.equal(rules.maskAadhaar('9012'), 'XXXX XXXX 9012');
        assert.equal(rules.maskPan('ABCPE1234F'), 'XXXXXX234F');
    });

    test('validation messages never echo the submitted values', () => {
        const { errors } = rules.validateLeadFields(validFields({ mobile: '55555', pinCode: '0ZZQ99' }));
        assert.equal(errors.length, 2);
        const text = JSON.stringify(errors);
        assert.ok(!text.includes('55555') && !text.includes('0ZZQ99'));
    });

    test('lead IDs are SFL-YYMMDD-XXXXXX and unambiguous', () => {
        for (let i = 0; i < 50; i += 1) assert.match(ctl.newLeadId(), /^SFL-\d{6}-[0-9A-HJKMNP-TV-Z]{6}$/);
    });

    test('CSV cells neutralise spreadsheet formulas', () => {
        assert.equal(ctl.csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
        assert.equal(ctl.csvCell('+91'), '"\'+91"');
        assert.equal(ctl.csvCell('Plain'), '"Plain"');
    });

    test('only the referrer host and a path are kept as source', () => {
        const s = ctl.sourceOf({ referrer: 'https://m.facebook.com/a/b?fbclid=secret', sourcePage: 'https://evil.example/x', utmSource: 'fb' });
        assert.equal(s.referrerHost, 'm.facebook.com');
        assert.equal(s.page, '');
        assert.equal(s.utmSource, 'fb');
    });
});

// ── Public submission ────────────────────────────────────────────────────────

describe('POST /api/landing-leads', () => {
    test('a valid two-step submission is stored and returns only the lead ID', async () => {
        const fields = validFields();
        const res = await submit({ fields });
        assert.equal(res.status, 201, res.text);
        assert.match(res.body.data.leadId, /^SFL-\d{6}-[0-9A-Z]{6}$/);
        assert.deepEqual(Object.keys(res.body.data), ['leadId']);

        const raw = await mongoose.connection.db.collection('landingpageleads').findOne({ leadId: res.body.data.leadId });
        assert.ok(raw);
        assert.equal(raw.applicantName, 'Ramesh Kumar');
        assert.equal(raw.mobile, '9876543210');
        assert.equal(raw.loanAmount, 150000);
        assert.equal(raw.tenureMonths, 6);
        assert.equal(raw.emiFrequency, 'weekly');
        assert.equal(raw.status, 'new');
        assert.equal(raw.consent.accepted, true);
        assert.equal(raw.consent.version, rules.CONSENT_VERSION);
        assert.equal(raw.source.utmCampaign, 'diwali-2026');
        assert.equal(raw.source.referrerHost, 'm.facebook.com');
        // No Aadhaar or PAN number is collected, so none is stored, not even
        // a placeholder; nothing in the record is a URL and no document
        // content is embedded.
        for (const f of ['aadhaarEncrypted', 'aadhaarLast4', 'aadhaarNumber', 'panEncrypted', 'panMasked', 'panNumber', 'registrationNumber', 'registrationType']) {
            assert.ok(!(f in raw), `${f} was stored`);
        }
        const dump = JSON.stringify(raw);
        assert.ok(!/https?:\/\//.test(dump), 'a URL was stored');
        assert.ok(!dump.includes(PDF.toString('base64')) && !dump.includes('fake test document'));

        // Each document is on private disk, encrypted, under an opaque name.
        for (const type of ['aadhaar', 'pan', 'shopImage', 'registration']) {
            const doc = raw.documents[type];
            assert.equal(doc.storage, 'local');
            assert.match(doc.key, /^landing-leads\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.enc$/);
            const onDisk = fs.readFileSync(path.join(PRIVATE_DIR, ...doc.key.split('/')));
            assert.ok(onDisk.subarray(0, 5).equals(Buffer.from('SFLD1')));
            assert.ok(!onDisk.includes(Buffer.from('fake')), `${type} is not encrypted on disk`);
        }
        assert.ok(!storedFiles().some((f) => f.includes(path.join('src', 'uploads'))));

        // Logs name the lead but never the numbers.
        const logs = logLines.join('\n');
        assert.ok(logs.includes(res.body.data.leadId));
    });

    test('Aadhaar, PAN and registration numbers sent by a stale copy of the form are ignored, not stored', async () => {
        const res = await submit({ fields: validFields({ aadhaarNumber: AADHAAR, panNumber: PAN, registrationNumber: '09ABCPE1234F1Z5' }) });
        assert.equal(res.status, 201, res.text);
        const raw = await mongoose.connection.db.collection('landingpageleads').findOne({ leadId: res.body.data.leadId });
        for (const f of ['aadhaarEncrypted', 'aadhaarLast4', 'aadhaarNumber', 'panEncrypted', 'panMasked', 'panNumber', 'registrationNumber', 'registrationType']) {
            assert.ok(!(f in raw), `${f} was stored`);
        }
        const dump = JSON.stringify(raw);
        assert.ok(!dump.includes(AADHAAR) && !dump.includes(PAN) && !dump.includes('09ABCPE1234F1Z5'));
        // A submission with an invalid number from an old form is not refused.
        const junk = await submit({ fields: validFields({ registrationNumber: 'NOPE' }) });
        assert.equal(junk.status, 201, junk.text);
        assert.ok(!logLines.join('\n').includes(AADHAAR));
    });

    test('Aadhaar card, PAN card and Udyam/GST certificate uploads remain mandatory', async () => {
        for (const missing of ['aadhaarDoc', 'panDoc', 'registrationDoc']) {
            const res = await submit({ files: validFiles({ [missing]: null }) });
            assert.equal(res.status, 400, missing);
            assert.deepEqual(res.body.errors.map((e) => e.field), [missing]);
        }
    });

    test('an empty submission reports every required field and document', async () => {
        const res = await submit({ fields: {}, files: {} });
        assert.equal(res.status, 400);
        const fields = new Set(res.body.errors.map((e) => e.field));
        assert.ok(!fields.has('aadhaarNumber') && !fields.has('panNumber') && !fields.has('registrationNumber'));
        for (const f of ['applicantName', 'mobile', 'city', 'pinCode', 'loanAmount', 'tenureMonths',
            'emiFrequency', 'shopName', 'consent', 'submissionKey', 'aadhaarDoc', 'panDoc', 'shopImage', 'registrationDoc']) {
            assert.ok(fields.has(f), `missing error for ${f}`);
        }
    });

    test('invalid formats are rejected field by field and nothing is stored', async () => {
        const before = await LandingPageLead.countDocuments();
        const filesBefore = storedFiles().length;
        const res = await submit({ fields: validFields({ mobile: '12345', pinCode: '0123', loanAmount: '0', tenureMonths: '24', emiFrequency: 'monthly' }) });
        assert.equal(res.status, 400);
        const fields = res.body.errors.map((e) => e.field).sort();
        assert.deepEqual(fields, ['emiFrequency', 'loanAmount', 'mobile', 'pinCode', 'tenureMonths']);
        assert.equal(await LandingPageLead.countDocuments(), before);
        assert.equal(storedFiles().length, filesBefore);
    });

    test('disallowed file types are refused with a clear message', async () => {
        for (const [field, file] of [
            ['aadhaarDoc', { data: Buffer.from('GIF89a....'), name: 'a.gif', type: 'image/gif' }],
            ['panDoc', { data: Buffer.from('MZ fake exe'), name: 'pan.exe', type: 'application/octet-stream' }],
            ['shopImage', { data: PDF, name: 'shop.pdf', type: 'application/pdf' }]
        ]) {
            const res = await submit({ files: validFiles({ [field]: file }) });
            assert.equal(res.status, 400, field);
            assert.equal(res.body.errors[0].field, field);
            assert.match(res.body.errors[0].message, /must be (JPG, PNG or PDF|JPG or PNG)/);
        }
    });

    test('a file whose content is not what its name claims is refused', async () => {
        const renamed = await submit({ files: validFiles({ aadhaarDoc: { data: Buffer.from('just text, not a pdf'), name: 'aadhaar.pdf', type: 'application/pdf' } }) });
        assert.equal(renamed.status, 400);
        assert.match(renamed.body.errors.find((e) => e.field === 'aadhaarDoc').message, /not a valid/);

        const mismatch = await submit({ files: validFiles({ panDoc: { data: PNG, name: 'pan.pdf', type: 'application/pdf' } }) });
        assert.equal(mismatch.status, 400);
        assert.match(mismatch.body.errors.find((e) => e.field === 'panDoc').message, /does not match its content/);
    });

    test('files over 5 MB are refused', async () => {
        const big = Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]);
        const res = await submit({ files: validFiles({ registrationDoc: { data: big, name: 'big.pdf', type: 'application/pdf' } }) });
        assert.equal(res.status, 400);
        assert.equal(res.body.errors[0].field, 'registrationDoc');
        assert.match(res.body.errors[0].message, /5 MB/);
    });

    test('the honeypot field rejects bots without storing anything', async () => {
        const before = await LandingPageLead.countDocuments();
        const res = await submit({ fields: validFields({ website: 'http://spam.example' }) });
        assert.equal(res.status, 400);
        assert.equal(await LandingPageLead.countDocuments(), before);
    });

    test('a retried submission returns the same lead instead of a duplicate', async () => {
        const fields = validFields();
        const first = await submit({ fields });
        assert.equal(first.status, 201);
        const filesAfterFirst = storedFiles().length;
        const again = await submit({ fields });
        assert.equal(again.status, 200);
        assert.equal(again.body.data.leadId, first.body.data.leadId);
        assert.equal(again.body.data.duplicate, true);
        assert.equal(await LandingPageLead.countDocuments({ leadId: first.body.data.leadId }), 1);
        assert.equal(storedFiles().length, filesAfterFirst, 'a retry stored extra files');
    });

    test('two simultaneous clicks create one lead and leave no orphaned files', async () => {
        const fields = validFields();
        const filesBefore = storedFiles().length;
        const results = await Promise.all([submit({ fields }), submit({ fields })]);
        assert.deepEqual(results.map((r) => r.status).sort(), [200, 201]);
        assert.equal(results[0].body.data.leadId, results[1].body.data.leadId);
        assert.equal(await LandingPageLead.countDocuments({ leadId: results[0].body.data.leadId }), 1);
        assert.equal(storedFiles().length, filesBefore + 4);
    });

    test('if saving fails, stored documents are removed and the client may retry', async () => {
        const filesBefore = storedFiles().length;
        const original = LandingPageLead.create;
        LandingPageLead.create = async () => { throw new Error('simulated database outage'); };
        const fields = validFields();
        try {
            const res = await submit({ fields });
            assert.equal(res.status, 500);
            assert.match(res.body.message, /could not save your application/i);
        } finally {
            LandingPageLead.create = original;
        }
        assert.equal(storedFiles().length, filesBefore, 'orphaned documents left behind');
        const retry = await submit({ fields });
        assert.equal(retry.status, 201);
    });

    test('without SETTINGS_ENCRYPTION_KEY submissions are refused, not stored in the clear', async () => {
        const saved = env.SETTINGS_ENCRYPTION_KEY;
        env.SETTINGS_ENCRYPTION_KEY = '';
        try {
            const res = await submit();
            assert.equal(res.status, 503);
        } finally {
            env.SETTINGS_ENCRYPTION_KEY = saved;
        }
    });

    test('there is no public way to read leads back', async () => {
        const { body } = await submit();
        const lead = await LandingPageLead.findOne({ leadId: body.data.leadId });
        for (const url of ['/landing-leads', `/landing-leads/${lead._id}`, `/landing-leads/${body.data.leadId}`, `/landing-leads/${lead._id}/documents/aadhaar`]) {
            const res = await api('GET', url);
            assert.equal(res.status, 404, url);
        }
    });
});

// ── Admin API ────────────────────────────────────────────────────────────────

describe('/api/admin/landing-leads', () => {
    let leadA;
    let leadB;

    before(async () => {
        await LandingPageLead.deleteMany({});
        const a = await submit({ fields: validFields({ applicantName: 'Sunita Devi', mobile: '9123456780', city: 'Kanpur', emiFrequency: 'daily' }) });
        const b = await submit({ fields: validFields({ applicantName: 'Mohan Lal', mobile: '9988776655', city: 'Agra', shopName: '=cmd|calc' }) });
        // Lead A stands for a lead submitted before Aadhaar/PAN and Udyam/GST
        // numbers were dropped: it gets the numbers exactly as the old form's
        // submission stored them (identity numbers encrypted, the registration
        // number in the clear). Lead B is a current lead, without them.
        await mongoose.connection.db.collection('landingpageleads').updateOne({ leadId: a.body.data.leadId }, { $set: {
            aadhaarEncrypted: leadCrypto.encryptText(AADHAAR),
            aadhaarLast4: AADHAAR.slice(-4),
            panEncrypted: leadCrypto.encryptText(PAN),
            panMasked: rules.maskPan(PAN),
            registrationNumber: '09ABCPE1234F1Z5',
            registrationType: 'gst'
        } });
        leadA = await LandingPageLead.findOne({ leadId: a.body.data.leadId });
        leadB = await LandingPageLead.findOne({ leadId: b.body.data.leadId });
    });

    test('every admin route requires sign-in', async () => {
        for (const [m, url] of [['GET', '/admin/landing-leads'], ['GET', '/admin/landing-leads/summary'], ['GET', '/admin/landing-leads/export'],
            ['GET', `/admin/landing-leads/${leadA._id}`], ['GET', `/admin/landing-leads/${leadA._id}/identity`],
            ['GET', `/admin/landing-leads/${leadA._id}/documents/shopImage`], ['PATCH', `/admin/landing-leads/${leadA._id}/status`],
            ['PATCH', `/admin/landing-leads/${leadA._id}/remarks`]]) {
            const res = await api(m, url, { body: m === 'PATCH' ? {} : undefined });
            assert.equal(res.status, 401, `${m} ${url}`);
        }
    });

    test('roles without the Landing Page Leads permission are refused (Editor, Content Manager by default)', async () => {
        for (const who of ['editor', 'cm', 'loans']) {
            assert.equal((await api('GET', '/admin/landing-leads', { token: tokens[who] })).status, 403, who);
            assert.equal((await api('GET', `/admin/landing-leads/${leadA._id}`, { token: tokens[who] })).status, 403, who);
        }
    });

    test('the list never carries identity numbers or documents', async () => {
        const res = await api('GET', '/admin/landing-leads', { token: tokens.viewer });
        assert.equal(res.status, 200);
        assert.equal(res.body.data.total, 2);
        const row = res.body.data.leads.find((l) => l.leadId === leadA.leadId);
        assert.deepEqual(Object.keys(row).sort(), ['_id', 'applicantName', 'city', 'createdAt', 'emiFrequency', 'leadId', 'loanAmount', 'mobile', 'status', 'tenureMonths'].sort());
        assert.ok(!res.text.includes(AADHAAR) && !res.text.includes(PAN) && !res.text.includes('aadhaar'));
    });

    test('summary counts leads by status', async () => {
        const res = await api('GET', '/admin/landing-leads/summary', { token: tokens.viewer });
        assert.equal(res.status, 200);
        assert.equal(res.body.data.summary.total, 2);
        assert.equal(res.body.data.summary.new, 2);
        assert.equal(res.body.data.summary.converted, 0);
    });

    test('filters: search by name, mobile and application ID; status; dates', async () => {
        const q = async (qs) => (await api('GET', `/admin/landing-leads?${qs}`, { token: tokens.viewer })).body.data.leads.map((l) => l.leadId);
        assert.deepEqual(await q('search=sunita'), [leadA.leadId]);
        assert.deepEqual(await q('search=99887'), [leadB.leadId]);
        assert.deepEqual(await q(`search=${leadA.leadId.toLowerCase()}`), [leadA.leadId]);
        assert.deepEqual(await q('status=converted'), []);
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
        assert.equal((await q(`from=${today}&to=${today}`)).length, 2);
        assert.deepEqual(await q('from=2020-01-01&to=2020-01-31'), []);
        const bad = await api('GET', '/admin/landing-leads?from=2026-02-31', { token: tokens.viewer });
        assert.equal(bad.status, 400);
        const badStatus = await api('GET', '/admin/landing-leads?status=bogus', { token: tokens.viewer });
        assert.equal(badStatus.status, 400);
    });

    test('a current lead has no identity numbers to show or reveal, but its identity documents still open for EDIT', async () => {
        const view = await api('GET', `/admin/landing-leads/${leadB._id}`, { token: tokens.manager });
        assert.equal(view.status, 200);
        const { lead, documents, access } = view.body.data;
        for (const f of ['aadhaarMasked', 'aadhaarLast4', 'panMasked', 'aadhaarEncrypted', 'panEncrypted', 'registrationNumber', 'registrationType']) assert.ok(!(f in lead), f);
        const viewerLead = (await api('GET', `/admin/landing-leads/${leadB._id}`, { token: tokens.viewer })).body.data.lead;
        assert.ok(!('registrationNumber' in viewerLead) && !('registrationType' in viewerLead));
        assert.equal(access.canEdit, true);
        assert.equal(access.canRevealIdentity, false);
        assert.equal(access.canOpenSensitiveDocuments, true);
        assert.deepEqual(documents.map((d) => [d.type, d.status]), [['aadhaar', 'recorded'], ['pan', 'recorded'], ['shopImage', 'recorded'], ['registration', 'recorded']]);

        const reveal = await api('GET', `/admin/landing-leads/${leadB._id}/identity`, { token: tokens.manager });
        assert.equal(reveal.status, 404);
        assert.equal((await api('GET', `/admin/landing-leads/${leadB._id}/identity`, { token: tokens.viewer })).status, 403);

        const aadhaar = await api('GET', `/admin/landing-leads/${leadB._id}/documents/aadhaar`, { token: tokens.manager });
        assert.equal(aadhaar.status, 200);
        assert.ok(aadhaar.buf.equals(PDF));
        const pan = await api('GET', `/admin/landing-leads/${leadB._id}/documents/pan`, { token: tokens.manager });
        assert.equal(pan.status, 200);
        assert.ok(pan.buf.equals(JPEG));
        const certificate = await api('GET', `/admin/landing-leads/${leadB._id}/documents/registration`, { token: tokens.manager });
        assert.equal(certificate.status, 200);
        assert.ok(certificate.buf.equals(PDF));
        assert.equal(certificate.headers.get('content-type'), 'application/pdf');
        for (const type of ['aadhaar', 'pan', 'registration']) {
            assert.equal((await api('GET', `/admin/landing-leads/${leadB._id}/documents/${type}`, { token: tokens.viewer })).status, 403, type);
        }

        // Saving a current lead (no identity numbers) still validates.
        const saved = await LandingPageLead.findById(leadB._id);
        saved.remarks = 'checked';
        await saved.save();
        await LandingPageLead.updateOne({ _id: leadB._id }, { $set: { remarks: '' } });
    });

    test('detail of a historical lead masks identity numbers and never exposes storage references', async () => {
        const res = await api('GET', `/admin/landing-leads/${leadA._id}`, { token: tokens.viewer });
        assert.equal(res.status, 200);
        const { lead, documents, access } = res.body.data;
        assert.equal(lead.aadhaarMasked, `XXXX XXXX ${AADHAAR.slice(-4)}`);
        assert.equal(lead.panMasked, 'XXXXXX234F');
        // A GSTIN embeds the PAN, so a VIEW-only role sees it masked...
        assert.equal(lead.registrationNumber, 'XXXXXXXXXXXF1Z5');
        assert.equal(lead.registrationType, 'gst');
        assert.equal(access.canRevealIdentity, false);
        // ...while an EDIT role sees it in full.
        const full = await api('GET', `/admin/landing-leads/${leadA._id}`, { token: tokens.manager });
        assert.equal(full.body.data.lead.registrationNumber, '09ABCPE1234F1Z5');
        assert.equal(full.body.data.access.canRevealIdentity, true);
        assert.equal(rules.maskRegistration('UDYAM-UP-12-0012345'), 'UDYAM-XX-XX-XXX2345');
        assert.deepEqual(documents.map((d) => d.type), ['aadhaar', 'pan', 'shopImage', 'registration']);
        assert.ok(!res.text.includes(AADHAAR) && !res.text.includes(PAN));
        assert.ok(!res.text.includes('landing-leads/') && !res.text.includes('"key"') && !res.text.includes('Encrypted'));
        assert.equal(res.headers.get('cache-control'), 'no-store, private');
    });

    test('a VIEW-only role may see the shop photo but not identity numbers or identity documents', async () => {
        assert.equal((await api('GET', `/admin/landing-leads/${leadA._id}/identity`, { token: tokens.viewer })).status, 403);
        for (const type of ['aadhaar', 'pan', 'registration']) {
            assert.equal((await api('GET', `/admin/landing-leads/${leadA._id}/documents/${type}`, { token: tokens.viewer })).status, 403, type);
        }
        const shop = await api('GET', `/admin/landing-leads/${leadA._id}/documents/shopImage`, { token: tokens.viewer });
        assert.equal(shop.status, 200);
        assert.ok(shop.buf.equals(PNG));
        assert.equal(shop.headers.get('content-type'), 'image/png');
        assert.equal(shop.headers.get('cache-control'), 'no-store, private');
        assert.equal(shop.headers.get('x-content-type-options'), 'nosniff');
    });

    test('an EDIT role may reveal a historical lead\'s identity numbers and open identity documents, each access logged without the numbers', async () => {
        const reveal = await api('GET', `/admin/landing-leads/${leadA._id}/identity`, { token: tokens.manager });
        assert.equal(reveal.status, 200);
        assert.equal(reveal.body.data.aadhaarNumber.replace(/\s/g, ''), AADHAAR);
        assert.equal(reveal.body.data.panNumber, PAN);

        const aadhaar = await api('GET', `/admin/landing-leads/${leadA._id}/documents/aadhaar`, { token: tokens.manager });
        assert.equal(aadhaar.status, 200);
        assert.ok(aadhaar.buf.equals(PDF), 'decrypted document differs from the upload');
        assert.equal(aadhaar.headers.get('content-type'), 'application/pdf');
        assert.match(aadhaar.headers.get('content-disposition'), /^inline; filename="aadhaar\.pdf"/);
        const download = await api('GET', `/admin/landing-leads/${leadA._id}/documents/pan?download=1`, { token: tokens.super });
        assert.ok(download.buf.equals(JPEG));
        assert.match(download.headers.get('content-disposition'), /^attachment;/);

        const logs = logLines.join('\n');
        assert.ok(logs.includes('Landing lead identity revealed') && logs.includes('Landing lead document opened'));
        assert.ok(!logs.includes(AADHAAR) && !logs.includes(PAN));
    });

    test('unknown documents, bad IDs and tampered storage references are not served', async () => {
        assert.equal((await api('GET', `/admin/landing-leads/${leadA._id}/documents/passport`, { token: tokens.super })).status, 404);
        assert.equal((await api('GET', '/admin/landing-leads/not-an-id', { token: tokens.super })).status, 404);
        assert.equal((await api('GET', `/admin/landing-leads/${new mongoose.Types.ObjectId()}`, { token: tokens.super })).status, 404);
        await mongoose.connection.db.collection('landingpageleads').updateOne({ _id: leadB._id }, { $set: { 'documents.shopImage.key': '../../../etc/passwd' } });
        assert.equal((await api('GET', `/admin/landing-leads/${leadB._id}/documents/shopImage`, { token: tokens.super })).status, 404);
    });

    test('status changes are EDIT-only, validated and recorded in history', async () => {
        assert.equal((await api('PATCH', `/admin/landing-leads/${leadA._id}/status`, { token: tokens.viewer, body: { status: 'contacted' } })).status, 403);
        assert.equal((await api('PATCH', `/admin/landing-leads/${leadA._id}/status`, { token: tokens.manager, body: { status: 'approved' } })).status, 400);
        const res = await api('PATCH', `/admin/landing-leads/${leadA._id}/status`, { token: tokens.manager, body: { status: 'contacted', applicantName: 'Hacked' } });
        assert.equal(res.status, 200);
        assert.equal(res.body.data.lead.status, 'contacted');
        const saved = await LandingPageLead.findById(leadA._id);
        assert.equal(saved.applicantName, 'Sunita Devi');
        assert.deepEqual(saved.statusHistory.map((h) => h.to), ['new', 'contacted']);
        const summary = await api('GET', '/admin/landing-leads/summary', { token: tokens.viewer });
        assert.equal(summary.body.data.summary.contacted, 1);
        assert.equal(summary.body.data.summary.new, 1);
    });

    test('remarks are EDIT-only, length-limited and keep line breaks', async () => {
        assert.equal((await api('PATCH', `/admin/landing-leads/${leadA._id}/remarks`, { token: tokens.viewer, body: { remarks: 'x' } })).status, 403);
        assert.equal((await api('PATCH', `/admin/landing-leads/${leadA._id}/remarks`, { token: tokens.manager, body: { remarks: 'x'.repeat(2001) } })).status, 400);
        assert.equal((await api('PATCH', `/admin/landing-leads/${leadA._id}/remarks`, { token: tokens.manager, body: { remarks: 123 } })).status, 400);
        const res = await api('PATCH', `/admin/landing-leads/${leadA._id}/remarks`, { token: tokens.manager, body: { remarks: 'Called at 11am.\nVisit shop Monday.' } });
        assert.equal(res.status, 200);
        const saved = await LandingPageLead.findById(leadA._id);
        assert.equal(saved.remarks, 'Called at 11am.\nVisit shop Monday.');
        assert.ok(saved.remarksUpdatedBy);
    });

    test('CSV export is EDIT-only and excludes identity numbers, registration numbers and documents', async () => {
        assert.equal((await api('GET', '/admin/landing-leads/export', { token: tokens.viewer })).status, 403);
        const res = await api('GET', '/admin/landing-leads/export', { token: tokens.manager });
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type'), /^text\/csv/);
        assert.match(res.headers.get('content-disposition'), /landing-leads-\d{4}-\d{2}-\d{2}\.csv/);
        const csv = res.text;
        assert.ok(csv.includes(leadA.leadId) && csv.includes(leadB.leadId));
        assert.ok(!csv.includes(AADHAAR) && !csv.includes(PAN) && !csv.includes('09ABCPE1234F1Z5') && !csv.includes('UDYAM-UP'));
        assert.ok(!/aadhaar|\.pdf|\.enc|landing-leads\//i.test(csv.split('\r\n').slice(1).join('\n')));
        assert.ok(csv.includes('"\'=cmd|calc"'), 'formula not neutralised');
        // Registration type: GST for the historical lead, blank for the current one.
        const rowOf = (leadId) => csv.split('\r\n').find((l) => l.startsWith(`"${leadId}"`)).split('","');
        const typeCol = csv.split('\r\n')[0].split(',').indexOf('"Registration Type"');
        assert.ok(typeCol > 0);
        assert.equal(rowOf(leadA.leadId)[typeCol], 'GST');
        assert.equal(rowOf(leadB.leadId)[typeCol], '');
        const filtered = await api('GET', '/admin/landing-leads/export?status=contacted', { token: tokens.manager });
        assert.equal(filtered.text.trim().split('\r\n').length, 2);
    });

    test('the Roles page catalogue offers Landing Page Leads', async () => {
        const { PAGES } = require('../src/constants/permissions');
        assert.ok(PAGES.some((p) => p.key === 'landingLeads' && p.path === '/landing-leads'));
    });
});
