// Landing Page Leads email notifications: the settings API and its RBAC, the
// new-lead email and its content rules, reliability (failures never lose a
// lead, no duplicate sends) and the test email — through the real app and an
// in-memory MongoDB. Mail goes through the CMS's real email configuration
// (emailConfig.resolveSending with an encrypted, saved Microsoft 365 setup);
// only the network call, microsoftGraph.sendMime, is replaced by a recorder.
//
//   npm test

const os = require('os');
const fs = require('fs');
const path = require('path');

const PRIVATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-lead-notify-'));

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://placeholder';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-for-lead-notify';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-for-lead-notify';
process.env.CORS_ORIGIN = 'http://localhost:5173';
process.env.AWS_S3_BUCKET_NAME = '';
process.env.LANDING_LEADS_S3_BUCKET = '';
process.env.PRIVATE_UPLOADS_DIR = PRIVATE_DIR;
process.env.SETTINGS_ENCRYPTION_KEY = 'test-settings-encryption-key-0123456789abcdef';
process.env.LANDING_LEAD_RATE_LIMIT_MAX = '1000';
process.env.EMAIL_TEST_RATE_LIMIT_MAX = '1000';
process.env.ADMIN_PANEL_URL = 'https://cms.example.test';
process.env.LANDING_LEAD_NOTIFICATION_MAX_ATTEMPTS = '3';

const { test, before, after, beforeEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');

const app = require('../app');
const Admin = require('../src/models/Admin');
const Role = require('../src/models/Role');
const EmailSetting = require('../src/models/EmailSetting');
const LandingPageLead = require('../src/models/LandingPageLead');
const LandingLeadNotification = require('../src/models/LandingLeadNotification');
const roleService = require('../src/services/role.service');
const { generateAccessToken } = require('../src/utils/token');
const { encrypt } = require('../src/utils/secretBox');
const logger = require('../src/utils/logger');
const graph = require('../src/services/email/microsoftGraph');
const notifications = require('../src/services/email/landingLeadNotification.service');
const { buildLandingLeadEmail, adminLeadUrl } = require('../src/services/email/landingLeadEmail');

const logLines = [];
for (const level of ['info', 'warn', 'error', 'debug']) {
    logger[level] = (...args) => { logLines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); };
}

// ── The mail recorder ────────────────────────────────────────────────────────

const sent = [];
let nextSend = null; // null: accept; otherwise a function that throws
const realSendMime = graph.sendMime;
graph.sendMime = async (credentials, message) => {
    sent.push({ credentials, ...message });
    if (nextSend) { const f = nextSend; nextSend = null; f(); }
};

// The headers and the decoded text and HTML of a MIME message built by buildMime.
const decodeMime = (mime) => {
    const [head] = mime.split('\r\n\r\n');
    const parts = [...mime.matchAll(/Content-Type: (text\/\w+); charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]*?)\r\n--/g)]
        .map((m) => ({ type: m[1], body: Buffer.from(m[2].replace(/\r\n/g, ''), 'base64').toString('utf8') }));
    const subjectRaw = (head.match(/^Subject: (.*)$/m) || [])[1] || '';
    const subject = subjectRaw.startsWith('=?UTF-8?B?') ? Buffer.from(subjectRaw.slice(10, -2), 'base64').toString('utf8') : subjectRaw;
    return {
        head,
        to: (head.match(/^To: (.*)$/m) || [])[1] || '',
        subject,
        text: parts.find((p) => p.type === 'text/plain')?.body || '',
        html: parts.find((p) => p.type === 'text/html')?.body || '',
        partCount: (mime.match(/^Content-Type: /gm) || []).length
    };
};

// ── Fixtures ─────────────────────────────────────────────────────────────────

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
    // What a stale copy of the form might still send; never stored or emailed.
    aadhaarNumber: '234567890124',
    panNumber: 'ABCPE1234F',
    registrationNumber: 'UDYAM-UP-12-0054321',
    ...over
});

const validFiles = () => ({
    aadhaarDoc: { data: PDF, name: 'aadhaar-card.pdf', type: 'application/pdf' },
    panDoc: { data: JPEG, name: 'pan-card.jpg', type: 'image/jpeg' },
    shopImage: { data: PNG, name: 'shop-front.png', type: 'image/png' },
    registrationDoc: { data: PDF, name: 'udyam-certificate.pdf', type: 'application/pdf' }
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
    const text = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: parsed, text };
};

const submit = async (fields = validFields()) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) form.append(k, String(v));
    for (const [k, f] of Object.entries(validFiles())) form.append(k, new Blob([f.data], { type: f.type }), f.name);
    return api('POST', '/landing-leads', { form });
};

const SETTINGS = '/admin/landing-leads/notification-settings';
const save = (body, token = tokens.manager) => api('PUT', SETTINGS, { token, body });

// The CMS's existing email configuration: Microsoft 365 through Graph, with
// the client secret encrypted as the API page saves it, plus loan-application
// recipients that these settings must never touch.
const PROVIDER = {
    provider: 'microsoft365',
    authMethod: 'graph',
    senderName: 'Surjit Finance',
    senderEmail: 'no-reply@surjitfinance.example',
    tenantId: '11111111-2222-3333-4444-555555555555',
    clientId: '66666666-7777-8888-9999-000000000000',
    primaryRecipient: 'loans@surjitfinance.example',
    additionalRecipients: ['branch@surjitfinance.example'],
    notifyNewLoanApplication: true
};

before(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    await Promise.all([LandingPageLead.init(), LandingLeadNotification.init(), EmailSetting.init()]);
    await roleService.ensureSystemRoles();
    await Role.create({ key: 'leads_viewer', name: 'Leads Viewer', permissions: ['landingLeads.view'] });
    await Role.create({ key: 'leads_manager', name: 'Leads Manager', permissions: ['landingLeads.view', 'landingLeads.edit'] });
    await Role.create({ key: 'api_admin', name: 'API Admin', permissions: ['integrations.view', 'integrations.edit', 'loanApplications.view', 'loanApplications.edit'] });
    const people = { super: 'super_admin', editor: 'editor', viewer: 'leads_viewer', manager: 'leads_manager', apiAdmin: 'api_admin' };
    for (const [k, role] of Object.entries(people)) {
        const a = await Admin.create({ name: `Notify ${k}`, email: `notify-${k}@test.local`, password: 'Password@123', role, isActive: true });
        tokens[k] = generateAccessToken({ id: a._id, role });
    }
    await EmailSetting.create({ ...PROVIDER, encryptedClientSecret: encrypt('client-secret-value-for-tests-0123456789'), clientSecretHint: '6789' });
    server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    graph.sendMime = realSendMime;
    server?.close();
    await mongoose.disconnect();
    await mongo?.stop();
    fs.rmSync(PRIVATE_DIR, { recursive: true, force: true });
});

beforeEach(async () => {
    await notifications.whenIdle();
    sent.length = 0;
    nextSend = null;
});

// ── Settings ─────────────────────────────────────────────────────────────────

describe('notification settings', () => {
    test('start off with no recipients, and report only whether sending is set up', async () => {
        const res = await api('GET', SETTINGS, { token: tokens.manager });
        assert.equal(res.status, 200);
        const s = res.body.data.settings;
        assert.equal(s.enabled, false);
        assert.deepEqual(s.recipients, []);
        assert.equal(s.sendingConfigured, true);
        assert.equal(s.maxRecipients, 10);
        // Nothing about the provider or its credentials.
        for (const secretish of ['tenantId', 'clientId', 'senderEmail', 'clientSecret', 'encryptedClientSecret', 'primaryRecipient']) {
            assert.ok(!res.text.includes(secretish), secretish);
        }
        assert.ok(!res.text.includes(PROVIDER.tenantId) && !res.text.includes(PROVIDER.senderEmail));
    });

    test('recipients can be added, edited and removed; addresses are normalised', async () => {
        let res = await save({ enabled: false, recipients: [' Ops@SurjitFinance.example ', 'sales@surjitfinance.example'] });
        assert.equal(res.status, 200, res.text);
        assert.deepEqual(res.body.data.settings.recipients, ['ops@surjitfinance.example', 'sales@surjitfinance.example']);

        res = await save({ enabled: false, recipients: ['ops@surjitfinance.example', 'leads@surjitfinance.example'] });
        assert.deepEqual(res.body.data.settings.recipients, ['ops@surjitfinance.example', 'leads@surjitfinance.example']);

        res = await save({ enabled: false, recipients: ['leads@surjitfinance.example'] });
        assert.deepEqual(res.body.data.settings.recipients, ['leads@surjitfinance.example']);

        res = await save({ enabled: false, recipients: [] });
        assert.deepEqual(res.body.data.settings.recipients, []);
        const stored = await EmailSetting.findOne({ key: 'default' }).lean();
        assert.deepEqual(stored.landingLeadRecipients, []);
    });

    test('invalid input is refused and nothing is saved', async () => {
        await save({ enabled: false, recipients: ['keep@surjitfinance.example'] });
        const cases = [
            [{ enabled: false, recipients: ['not-an-email'] }, 'valid email'],
            [{ enabled: false, recipients: ['a@b'] }, 'valid email'],
            [{ enabled: false, recipients: ['two words@x.example'] }, 'valid email'],
            [{ enabled: false, recipients: ['a@x.example', 'A@X.example'] }, 'only once'],
            [{ enabled: false, recipients: Array.from({ length: 11 }, (_, i) => `r${i}@x.example`) }, 'at most 10'],
            [{ enabled: true, recipients: [] }, 'at least one recipient'],
            [{ enabled: 'yes', recipients: [] }, 'true or false'],
            [{ recipients: ['a@x.example'] }, 'on or off'],
            [{ enabled: false, recipients: 'a@x.example' }, 'list']
        ];
        for (const [body, expected] of cases) {
            const res = await save(body);
            assert.equal(res.status, 400, JSON.stringify(body));
            assert.ok(JSON.stringify(res.body.errors).toLowerCase().includes(expected.toLowerCase()), `${JSON.stringify(body)} → ${JSON.stringify(res.body.errors)}`);
            // Messages never echo the submitted value.
            assert.ok(!res.text.includes('not-an-email') && !res.text.includes('two words'));
        }
        const stored = await EmailSetting.findOne({ key: 'default' }).lean();
        assert.deepEqual(stored.landingLeadRecipients, ['keep@surjitfinance.example']);
    });

    test('enable and disable', async () => {
        let res = await save({ enabled: true, recipients: ['ops@surjitfinance.example'] });
        assert.equal(res.body.data.settings.enabled, true);
        res = await save({ enabled: false, recipients: ['ops@surjitfinance.example'] });
        assert.equal(res.body.data.settings.enabled, false);
    });

    test('saving leaves the email provider and the loan-application recipients untouched', async () => {
        const before = await EmailSetting.findOne({ key: 'default' }).select('+encryptedClientSecret').lean();
        await save({ enabled: true, recipients: ['ops@surjitfinance.example'] });
        const after = await EmailSetting.findOne({ key: 'default' }).select('+encryptedClientSecret').lean();
        for (const k of [...Object.keys(PROVIDER), 'encryptedClientSecret', 'clientSecretHint', 'recipientProducts', 'lastTest']) {
            assert.deepEqual(after[k], before[k], k);
        }
        await save({ enabled: false, recipients: [] });
    });

    test('only Landing Page Leads EDIT may read or change the settings or send a test', async () => {
        const body = { enabled: true, recipients: ['intruder@evil.example'] };
        // No session.
        for (const [m, u] of [['GET', SETTINGS], ['PUT', SETTINGS], ['POST', `${SETTINGS}/test`]]) {
            assert.equal((await api(m, u, { body: m === 'PUT' ? body : undefined })).status, 401, `${m} ${u}`);
        }
        // Signed in without Landing Page Leads EDIT: view-only, the system
        // Editor role (which holds every other page), and an API Settings +
        // Loan Applications admin.
        for (const who of ['viewer', 'editor', 'apiAdmin']) {
            assert.equal((await api('GET', SETTINGS, { token: tokens[who] })).status, 403, `GET ${who}`);
            assert.equal((await save(body, tokens[who])).status, 403, `PUT ${who}`);
            assert.equal((await api('POST', `${SETTINGS}/test`, { token: tokens[who] })).status, 403, `test ${who}`);
        }
        const stored = await EmailSetting.findOne({ key: 'default' }).lean();
        assert.ok(!stored.landingLeadRecipients.includes('intruder@evil.example'));
        assert.equal(sent.length, 0);
        // Super Admin and a role granted EDIT.
        assert.equal((await api('GET', SETTINGS, { token: tokens.super })).status, 200);
        assert.equal((await api('GET', SETTINGS, { token: tokens.manager })).status, 200);
    });

    test('the settings path is not mistaken for a lead id, and nothing is public', async () => {
        const res = await api('GET', '/landing-leads/notification-settings');
        assert.equal(res.status, 404);
        assert.equal((await api('PUT', '/landing-leads/notification-settings', { body: { enabled: true, recipients: ['x@y.example'] } })).status, 404);
    });
});

// ── Test email ───────────────────────────────────────────────────────────────

describe('send test email', () => {
    test('needs saved recipients', async () => {
        await save({ enabled: false, recipients: [] });
        const res = await api('POST', `${SETTINGS}/test`, { token: tokens.manager });
        assert.equal(res.status, 400);
        assert.match(res.text, /at least one recipient/);
        assert.equal(sent.length, 0);
    });

    test('goes to every saved recipient through the existing Microsoft 365 configuration, clearly marked as a test, and creates no lead', async () => {
        await save({ enabled: false, recipients: ['ops@surjitfinance.example', 'sales@surjitfinance.example'] });
        const leadsBefore = await LandingPageLead.countDocuments();
        const recordsBefore = await LandingLeadNotification.countDocuments();

        const res = await api('POST', `${SETTINGS}/test`, { token: tokens.manager });
        assert.equal(res.status, 200, res.text);
        assert.equal(res.body.data.result.ok, true);
        assert.equal(res.body.data.result.code, 'SENT');
        assert.match(res.body.data.result.message, /accepted for delivery to 2 recipients/);
        assert.equal(sent.length, 1);
        // The saved configuration, decrypted server-side and handed to Graph.
        assert.equal(sent[0].sender, PROVIDER.senderEmail);
        assert.equal(sent[0].credentials.tenantId, PROVIDER.tenantId);
        assert.equal(sent[0].credentials.clientSecret, 'client-secret-value-for-tests-0123456789');
        const m = decodeMime(sent[0].mime);
        assert.equal(m.to, 'ops@surjitfinance.example, sales@surjitfinance.example');
        assert.match(m.subject, /^\[TEST\]/);
        assert.match(m.text, /This is a TEST email/);
        assert.match(m.text, /No loan application was created/);
        assert.match(m.html, /This is a test/);
        assert.equal(m.partCount, 3, 'multipart/alternative with text and HTML only, no attachment');

        assert.equal(await LandingPageLead.countDocuments(), leadsBefore);
        assert.equal(await LandingLeadNotification.countDocuments(), recordsBefore);
        const stored = await EmailSetting.findOne({ key: 'default' }).lean();
        assert.equal(stored.landingLeadLastTest.ok, true);
        assert.equal(stored.lastTest?.at ?? null, null, 'the Email Settings page test result is left alone');
        assert.equal(res.body.data.settings.lastTest.ok, true);
    });

    test('a failed send is reported as a failure, not an error', async () => {
        nextSend = () => { throw new graph.MicrosoftError('MAILBOX_NOT_FOUND', 'Microsoft could not find the sender mailbox.'); };
        const res = await api('POST', `${SETTINGS}/test`, { token: tokens.manager });
        assert.equal(res.status, 200);
        assert.equal(res.body.data.result.ok, false);
        assert.equal(res.body.data.result.code, 'MAILBOX_NOT_FOUND');
        assert.equal(res.body.message, 'Test email failed');
        assert.equal((await EmailSetting.findOne({ key: 'default' }).lean()).landingLeadLastTest.ok, false);
    });

    test('when email sending is not set up, the page is told so without details', async () => {
        await EmailSetting.updateOne({ key: 'default' }, { $set: { tenantId: '' } });
        try {
            const get = await api('GET', SETTINGS, { token: tokens.manager });
            assert.equal(get.body.data.settings.sendingConfigured, false);
            const res = await api('POST', `${SETTINGS}/test`, { token: tokens.manager });
            assert.equal(res.body.data.result.ok, false);
            assert.equal(res.body.data.result.code, 'NOT_CONFIGURED');
            assert.match(res.body.data.result.message, /not set up yet/);
            assert.equal(sent.length, 0);
        } finally {
            await EmailSetting.updateOne({ key: 'default' }, { $set: { tenantId: PROVIDER.tenantId } });
        }
    });
});

// ── New-lead email ───────────────────────────────────────────────────────────

const recordFor = async (leadId) => LandingLeadNotification.findOne({ leadId }).lean();

describe('new lead email', () => {
    test('when on, every recipient gets one email with the summary and a CMS link only', async () => {
        await save({ enabled: true, recipients: ['ops@surjitfinance.example', 'sales@surjitfinance.example', 'branch@surjitfinance.example'] });
        const res = await submit();
        assert.equal(res.status, 201, res.text);
        const { leadId } = res.body.data;
        await notifications.whenIdle();

        assert.equal(sent.length, 1);
        const m = decodeMime(sent[0].mime);
        assert.equal(m.to, 'ops@surjitfinance.example, sales@surjitfinance.example, branch@surjitfinance.example');
        assert.equal(m.subject, `New Landing Page Lead – ${leadId}`);
        const lead = await LandingPageLead.findOne({ leadId }).lean();
        for (const body of [m.text, m.html]) {
            for (const expected of [leadId, 'Ramesh Kumar', '9876543210', 'Lucknow', '226001', '₹1,50,000', '6 months', 'Weekly', 'Kumar General Store']) {
                assert.ok(body.includes(expected), `${expected} missing`);
            }
            assert.ok(body.includes(`https://cms.example.test/landing-leads?lead=${lead._id}`), 'CMS link');
            assert.match(body, /Submitted/);
            // Never identity or registration numbers, documents, file names,
            // storage keys or document URLs.
            for (const forbidden of ['234567890124', '9012', 'ABCPE1234F', 'UDYAM-UP', '0054321', 'aadhaar-card', 'pan-card', 'shop-front', 'udyam-certificate', '.pdf', '.jpg', '.png', '.enc', 'private-uploads', 'landing-leads/20', '/documents/', 'cms-api', 'amazonaws']) {
                assert.ok(!body.includes(forbidden), `${forbidden} must not appear`);
            }
        }
        assert.equal(m.partCount, 3, 'no attachments');
        assert.ok(!/Content-Disposition/i.test(sent[0].mime));

        const record = await recordFor(leadId);
        assert.equal(record.status, 'sent');
        assert.equal(record.outcomeCode, 'SENT');
        assert.equal(record.recipientCount, 3);
        assert.equal(record.templateVersion, 'landing-lead/v1');
        assert.ok(!('recipients' in record), 'no addresses stored on the delivery record');
    });

    test('when off, the lead is saved and nothing is sent', async () => {
        await save({ enabled: false, recipients: ['ops@surjitfinance.example'] });
        const res = await submit();
        assert.equal(res.status, 201);
        await notifications.whenIdle();
        assert.equal(sent.length, 0);
        const record = await recordFor(res.body.data.leadId);
        assert.equal(record.status, 'skipped');
        assert.equal(record.outcomeCode, 'DISABLED');
    });

    test('when email sending is not set up, the lead is saved and the email is skipped', async () => {
        await save({ enabled: true, recipients: ['ops@surjitfinance.example'] });
        await EmailSetting.updateOne({ key: 'default' }, { $set: { senderEmail: '' } });
        try {
            const res = await submit();
            assert.equal(res.status, 201);
            await notifications.whenIdle();
            assert.equal(sent.length, 0);
            assert.equal((await recordFor(res.body.data.leadId)).outcomeCode, 'NOT_CONFIGURED');
        } finally {
            await EmailSetting.updateOne({ key: 'default' }, { $set: { senderEmail: PROVIDER.senderEmail } });
        }
    });

    test('a rejected send never loses the lead, and is not retried', async () => {
        await save({ enabled: true, recipients: ['ops@surjitfinance.example'] });
        nextSend = () => { throw new graph.MicrosoftError('SEND_REJECTED', 'Microsoft refused the message.'); };
        const res = await submit();
        assert.equal(res.status, 201);
        await notifications.whenIdle();
        const lead = await LandingPageLead.findOne({ leadId: res.body.data.leadId }).select('+documents').lean();
        assert.ok(lead, 'the lead is saved');
        assert.equal(Object.keys(lead.documents).length, 4, 'its documents are kept');
        const record = await recordFor(res.body.data.leadId);
        assert.equal(record.status, 'failed');
        assert.equal(record.outcomeCode, 'SEND_REJECTED');
        assert.equal(record.attempts, 1);
    });

    test('a temporary failure is retried, and the retry sends once', async () => {
        await save({ enabled: true, recipients: ['ops@surjitfinance.example'] });
        nextSend = () => { throw new graph.MicrosoftError('THROTTLED', 'Too many requests.', { retryAfter: 30 }); };
        const res = await submit();
        assert.equal(res.status, 201);
        await notifications.whenIdle();
        let record = await recordFor(res.body.data.leadId);
        assert.equal(record.status, 'retrying');
        assert.ok(record.nextAttemptAt > new Date(Date.now() + 25 * 1000), 'waits at least as long as Microsoft asked');

        // Not due yet: the sweep leaves it alone.
        await notifications.sweep();
        assert.equal(sent.length, 1);
        await LandingLeadNotification.updateOne({ _id: record._id }, { $set: { nextAttemptAt: new Date(Date.now() - 1000) } });
        await notifications.sweep();
        await notifications.sweep();
        record = await recordFor(res.body.data.leadId);
        assert.equal(record.status, 'sent');
        assert.equal(record.attempts, 2);
        assert.equal(sent.length, 2);
    });

    test('an unexpected error never fails the submission', async () => {
        await save({ enabled: true, recipients: ['ops@surjitfinance.example'] });
        nextSend = () => { throw new TypeError('boom'); };
        const res = await submit();
        assert.equal(res.status, 201);
        await notifications.whenIdle();
        const record = await recordFor(res.body.data.leadId);
        assert.equal(record.status, 'retrying');
        assert.equal(record.outcomeCode, 'UNEXPECTED');
    });

    test('a failure to queue never fails the submission', async () => {
        await save({ enabled: true, recipients: ['ops@surjitfinance.example'] });
        const realCreate = LandingLeadNotification.create;
        LandingLeadNotification.create = async () => { throw new Error('database unavailable'); };
        try {
            const res = await submit();
            assert.equal(res.status, 201);
            assert.ok(await LandingPageLead.exists({ leadId: res.body.data.leadId }));
        } finally {
            LandingLeadNotification.create = realCreate;
        }
    });

    test('a repeated submission sends no second email', async () => {
        await save({ enabled: true, recipients: ['ops@surjitfinance.example'] });
        const fields = validFields();
        const first = await submit(fields);
        const second = await submit(fields);
        assert.equal(first.status, 201);
        assert.equal(second.status, 200);
        assert.equal(second.body.data.duplicate, true);
        assert.equal(second.body.data.leadId, first.body.data.leadId);
        await notifications.whenIdle();
        assert.equal(sent.length, 1);
        assert.equal(await LandingLeadNotification.countDocuments({ leadId: first.body.data.leadId }), 1);
    });

    test('queueing the same lead twice inserts one record and sends once', async () => {
        await save({ enabled: true, recipients: ['ops@surjitfinance.example'] });
        const res = await submit();
        await notifications.whenIdle();
        const lead = await LandingPageLead.findOne({ leadId: res.body.data.leadId });
        assert.equal(await notifications.queueForLead(lead), null);
        await notifications.whenIdle();
        assert.equal(sent.length, 1);
        assert.equal(await LandingLeadNotification.countDocuments({ lead: lead._id }), 1);
    });

    test('a send interrupted mid-way is closed as unconfirmed, never sent again', async () => {
        const lead = await LandingPageLead.findOne().lean();
        const rec = await LandingLeadNotification.findOne({ lead: lead._id });
        await LandingLeadNotification.updateOne({ _id: rec._id }, { $set: { status: 'sending', lockedUntil: new Date(Date.now() - 1000) } });
        const out = await notifications.sweep();
        assert.ok(out.interrupted >= 1);
        assert.equal((await LandingLeadNotification.findById(rec._id).lean()).outcomeCode, 'SEND_UNCONFIRMED');
        assert.equal(sent.length, 0);
    });

    test('logs carry the reference and outcome only — no applicant details or addresses', async () => {
        const joined = logLines.join('\n');
        assert.match(joined, /Landing lead email sent/);
        assert.match(joined, /Landing lead email failed/);
        for (const forbidden of ['Ramesh Kumar', '9876543210', 'Kumar General Store', '226001', 'ops@surjitfinance.example', 'sales@surjitfinance.example', 'client-secret-value', 'Microsoft refused the message']) {
            assert.ok(!joined.includes(forbidden), `${forbidden} must not be logged`);
        }
    });
});

// ── Template ─────────────────────────────────────────────────────────────────

describe('lead email template', () => {
    const lead = {
        _id: new mongoose.Types.ObjectId(),
        leadId: 'SFL-261217-ABC123',
        applicantName: '<script>alert(1)</script> & Sons',
        mobile: '9876543210',
        city: 'Kanpur',
        pinCode: '208001',
        loanAmount: 75000,
        tenureMonths: 1,
        emiFrequency: 'bi_weekly',
        shopName: 'Shop "One"',
        createdAt: new Date('2026-12-17T06:30:00Z')
    };

    test('escapes applicant text in the HTML', () => {
        const { html, text } = buildLandingLeadEmail({ lead });
        assert.ok(!html.includes('<script>'));
        assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; Sons'));
        assert.ok(html.includes('Shop &quot;One&quot;'));
        assert.ok(text.includes('Bi-Weekly') && text.includes('1 month') && text.includes('₹75,000'));
        assert.match(text, /17 Dec 2026/);
    });

    test('the CMS link uses ADMIN_PANEL_URL and the database id only', () => {
        assert.equal(adminLeadUrl('0123456789abcdef01234567', 'https://cms.surjitfinance.com/'), 'https://cms.surjitfinance.com/landing-leads?lead=0123456789abcdef01234567');
        assert.equal(adminLeadUrl('not-an-id', 'https://cms.surjitfinance.com'), 'https://cms.surjitfinance.com/landing-leads');
        assert.equal(adminLeadUrl('0123456789abcdef01234567', ''), null);
        assert.equal(adminLeadUrl('0123456789abcdef01234567', 'javascript:alert(1)'), null);
        const { text, html } = buildLandingLeadEmail({ lead, adminUrl: null });
        assert.match(text, /search for SFL-261217-ABC123/);
        assert.ok(!html.includes('href='));
    });
});
