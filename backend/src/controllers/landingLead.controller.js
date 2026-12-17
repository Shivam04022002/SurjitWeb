const crypto = require('crypto');
const { Readable } = require('stream');
const mongoose = require('mongoose');
const LandingPageLead = require('../models/LandingPageLead');
const { sendSuccess, sendError } = require('../utils/response');
const { AppError } = require('../middleware/errorHandler');
const HTTP_STATUS = require('../constants/httpStatus');
const asyncHandler = require('../utils/asyncHandler');
const logger = require('../utils/logger');
const zoned = require('../utils/zonedDate');
const { holds } = require('../middleware/permission');
const { editPermission } = require('../constants/permissions');
const { sendOpenedFile, sanitizeFilename } = require('../services/storage/privateFiles');
const rules = require('../services/landingLeads/leadRules');
const leadCrypto = require('../services/landingLeads/leadCrypto');
const storage = require('../services/landingLeads/leadStorage');
const { DOCUMENT_TYPES, BY_TYPE, KINDS, validateFiles } = require('../services/landingLeads/leadDocuments');
const leadNotifications = require('../services/email/landingLeadNotification.service');

const PAGE = 'landingLeads';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Fields the admin list returns. No identity numbers (not even masked), no
// documents, no remarks: a list is glanced at, shared on screens, exported.
const LIST_FIELDS = 'leadId applicantName mobile city loanAmount tenureMonths emiFrequency status createdAt';

// ── Helpers ──────────────────────────────────────────────────────────────────

// SFL-YYMMDD-XXXXXX: date in IST, then 6 characters of Crockford base32
// (no I, L, O, U — nothing to misread over the phone).
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const newLeadId = () => {
    const day = zoned.today().replace(/-/g, '').slice(2);
    const bytes = crypto.randomBytes(6);
    const suffix = Array.from(bytes, (b) => ALPHABET[b % 32]).join('');
    return `SFL-${day}-${suffix}`;
};

const short = (v, max) => rules.cleanText(v).slice(0, max);

// Campaign attribution from the form. Only a path for the page, and only the
// host of the referrer — never a full URL that could carry personal data.
const sourceOf = (body = {}) => {
    let page = short(body.sourcePage, 200);
    if (!page.startsWith('/')) page = '';
    let referrerHost = '';
    try { if (body.referrer) referrerHost = new URL(String(body.referrer)).hostname.slice(0, 200); } catch { /* not a URL */ }
    return {
        page,
        utmSource: short(body.utmSource, 100),
        utmMedium: short(body.utmMedium, 100),
        utmCampaign: short(body.utmCampaign, 150),
        utmTerm: short(body.utmTerm, 100),
        utmContent: short(body.utmContent, 100),
        referrerHost
    };
};

const isDuplicateKeyOn = (err, field) => err?.code === 11000 && (err.keyPattern?.[field] || String(err.message).includes(field));

const leadQueryFrom = (q = {}) => {
    const query = {};
    const errors = [];
    if (q.status) {
        if (!rules.LEAD_STATUSES.includes(q.status)) errors.push({ field: 'status', message: 'Unknown status' });
        else query.status = q.status;
    }
    const search = rules.cleanText(q.search).slice(0, 100);
    if (search) {
        const rx = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        const or = [{ applicantName: rx }, { leadId: rx }];
        const digits = search.replace(/\D/g, '');
        if (digits.length >= 3) or.push({ mobile: new RegExp(digits) });
        query.$or = or;
    }
    const range = {};
    if (q.from) {
        if (!zoned.isValidDay(q.from)) errors.push({ field: 'from', message: 'From date must be YYYY-MM-DD' });
        else range.$gte = zoned.startOfDay(q.from);
    }
    if (q.to) {
        if (!zoned.isValidDay(q.to)) errors.push({ field: 'to', message: 'To date must be YYYY-MM-DD' });
        else range.$lt = zoned.startOfDay(zoned.addDays(q.to, 1));
    }
    if (range.$gte && range.$lt && range.$gte >= range.$lt) errors.push({ field: 'to', message: 'To date must be on or after From date' });
    if (Object.keys(range).length) query.createdAt = range;
    return { query, errors };
};

const findLeadOr404 = async (id, select = '') => {
    if (!mongoose.Types.ObjectId.isValid(id)) throw new AppError('Lead not found', HTTP_STATUS.NOT_FOUND);
    const lead = await LandingPageLead.findById(id).select(select);
    if (!lead) throw new AppError('Lead not found', HTTP_STATUS.NOT_FOUND);
    return lead;
};

const canEditLeads = (user) => holds(user, editPermission(PAGE));

// ── Public ───────────────────────────────────────────────────────────────────

const submitLead = asyncHandler(async (req, res) => {
    if (!leadCrypto.isConfigured()) {
        logger.error('Landing page lead refused: SETTINGS_ENCRYPTION_KEY is not configured');
        throw new AppError('Applications are temporarily unavailable. Please try again later.', HTTP_STATUS.SERVICE_UNAVAILABLE);
    }

    const body = req.body || {};

    // Honeypot: a field people never see. Anything typed into it is a bot.
    if (rules.cleanText(body.website)) {
        logger.warn('Landing page lead rejected by honeypot');
        return sendError(res, 'Your application could not be accepted.', [], HTTP_STATUS.BAD_REQUEST);
    }

    const submissionKey = String(body.submissionKey || '').trim();
    const { data, errors } = rules.validateLeadFields(body);
    if (!UUID_RE.test(submissionKey)) errors.push({ field: 'submissionKey', message: 'Please reload the page and try again' });
    const { files, errors: fileErrors } = validateFiles(req.files);
    errors.push(...fileErrors);
    if (errors.length) return sendError(res, 'Validation failed', errors, HTTP_STATUS.BAD_REQUEST);

    // The same submission arriving again (a retry after a lost response, a
    // double click that slipped through) returns the lead already saved.
    const existing = await LandingPageLead.findOne({ submissionKey }).select('leadId');
    if (existing) {
        return sendSuccess(res, 'Your application has already been received.', { leadId: existing.leadId, duplicate: true }, HTTP_STATUS.OK);
    }

    // Encrypt and store each document. If anything later fails, every file
    // stored for this attempt is removed again.
    const stored = [];
    let lead = null;
    const documents = {};
    try {
        for (const def of DOCUMENT_TYPES) {
            const f = files[def.type];
            const ref = await storage.put(leadCrypto.encryptBuffer(f.buffer));
            stored.push(ref);
            documents[def.type] = {
                ...ref,
                originalName: f.originalName,
                contentType: KINDS[f.kind].contentType,
                ext: KINDS[f.kind].ext,
                size: f.size,
                sha256: leadCrypto.sha256(f.buffer)
            };
        }

        const record = {
            submissionKey,
            applicantName: data.applicantName,
            mobile: data.mobile,
            city: data.city,
            pinCode: data.pinCode,
            loanAmount: data.loanAmount,
            tenureMonths: data.tenureMonths,
            emiFrequency: data.emiFrequency,
            shopName: data.shopName,
            documents,
            status: 'new',
            statusHistory: [{ from: null, to: 'new', changedBy: null, changedAt: new Date() }],
            consent: { accepted: true, acceptedAt: new Date(), version: rules.CONSENT_VERSION },
            source: sourceOf(body)
        };

        for (let attempt = 0; attempt < 5 && !lead; attempt += 1) {
            try {
                lead = await LandingPageLead.create({ ...record, leadId: newLeadId() });
            } catch (err) {
                if (!isDuplicateKeyOn(err, 'leadId')) throw err;
            }
        }
        if (!lead) throw new Error('Could not allocate a unique lead ID');

        logger.info('Landing page lead received', { leadId: lead.leadId });
    } catch (err) {
        await Promise.all(stored.map((ref) => storage.remove(ref)));
        // Two copies of one submission raced; the other one won. Report it.
        if (isDuplicateKeyOn(err, 'submissionKey')) {
            const winner = await LandingPageLead.findOne({ submissionKey }).select('leadId');
            if (winner) return sendSuccess(res, 'Your application has already been received.', { leadId: winner.leadId, duplicate: true }, HTTP_STATUS.OK);
        }
        // Only the error's name: messages from a failed save can quote values.
        logger.error('Landing page lead could not be saved', { error: err?.name || 'Error' });
        throw new AppError('We could not save your application. Please try again.', HTTP_STATUS.INTERNAL_SERVER_ERROR);
    }
    // Only once the lead is saved, and outside the block above so nothing here
    // can remove its documents. Queues the staff email and returns: it never
    // throws, and the email is sent after this response, so a failed email can
    // never turn a saved submission into a failure.
    await leadNotifications.queueForLead(lead);
    return sendSuccess(res, 'Your application has been submitted successfully.', { leadId: lead.leadId }, HTTP_STATUS.CREATED);
});

// ── Admin ────────────────────────────────────────────────────────────────────

const getSummary = asyncHandler(async (req, res) => {
    const rows = await LandingPageLead.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]);
    const summary = { total: 0 };
    for (const s of rules.LEAD_STATUSES) summary[s] = 0;
    for (const r of rows) {
        if (summary[r._id] !== undefined) summary[r._id] = r.count;
        summary.total += r.count;
    }
    return sendSuccess(res, 'Lead summary fetched successfully', { summary });
});

const listLeads = asyncHandler(async (req, res) => {
    const { query, errors } = leadQueryFrom(req.query);
    if (errors.length) return sendError(res, 'Validation failed', errors, HTTP_STATUS.BAD_REQUEST);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);

    const [leads, total] = await Promise.all([
        LandingPageLead.find(query).select(LIST_FIELDS).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
        LandingPageLead.countDocuments(query)
    ]);

    return sendSuccess(res, 'Leads fetched successfully', {
        leads, total, page, limit, totalPages: Math.ceil(total / limit) || 1
    });
});

// What the CMS may know about a document: never its storage reference.
const documentViewsOf = (lead) => DOCUMENT_TYPES.map((def) => {
    const doc = lead.documents?.[def.type];
    if (!doc) return { type: def.type, label: def.label, sensitive: def.sensitive, status: 'not_provided' };
    return {
        type: def.type,
        label: def.label,
        sensitive: def.sensitive,
        fileName: sanitizeFilename(doc.originalName) || `${def.type}.${doc.ext}`,
        fileType: String(doc.ext || '').toUpperCase(),
        contentType: doc.contentType,
        size: doc.size,
        status: storage.isValidKey(doc.key) ? 'recorded' : 'unrecognised'
    };
});

const getLead = asyncHandler(async (req, res) => {
    const lead = await findLeadOr404(req.params.id, '+documents');
    const mayEdit = await canEditLeads(req.user);
    const body = lead.toObject();
    delete body.documents;
    delete body.__v;
    // Only leads submitted before Aadhaar/PAN numbers were dropped have them.
    const hasIdentityNumbers = Boolean(lead.aadhaarLast4 || lead.panMasked);
    if (hasIdentityNumbers) body.aadhaarMasked = rules.maskAadhaar(lead.aadhaarLast4);
    delete body.aadhaarLast4;
    // A GSTIN contains the holder's PAN, so VIEW-only roles see it masked too.
    // Only older leads have a registration number (see the model).
    if (!mayEdit && body.registrationNumber) body.registrationNumber = rules.maskRegistration(lead.registrationNumber);
    res.set('Cache-Control', 'no-store, private');
    return sendSuccess(res, 'Lead fetched successfully', {
        lead: body,
        documents: documentViewsOf(lead),
        access: { canEdit: mayEdit, canRevealIdentity: mayEdit && hasIdentityNumbers, canOpenSensitiveDocuments: mayEdit }
    });
});

// Full Aadhaar and PAN, for staff with EDIT, on leads submitted before the
// numbers were dropped from the form. Every reveal is logged with who and
// which lead — never the numbers.
const revealIdentity = asyncHandler(async (req, res) => {
    const lead = await findLeadOr404(req.params.id, '+aadhaarEncrypted +panEncrypted leadId');
    if (!lead.aadhaarEncrypted && !lead.panEncrypted) {
        throw new AppError('No Aadhaar or PAN number was recorded for this lead', HTTP_STATUS.NOT_FOUND);
    }
    const aadhaar = lead.aadhaarEncrypted ? leadCrypto.decryptText(lead.aadhaarEncrypted) : '';
    const pan = lead.panEncrypted ? leadCrypto.decryptText(lead.panEncrypted) : '';
    if ((lead.aadhaarEncrypted && !aadhaar) || (lead.panEncrypted && !pan)) {
        logger.error('Landing lead identity could not be decrypted', { leadId: lead.leadId });
        throw new AppError('These details could not be decrypted. The server encryption key may have changed.', HTTP_STATUS.INTERNAL_SERVER_ERROR);
    }
    logger.info('Landing lead identity revealed', { leadId: lead.leadId, by: String(req.user?._id || '') });
    res.set('Cache-Control', 'no-store, private');
    return sendSuccess(res, 'Identity details fetched', {
        aadhaarNumber: aadhaar.replace(/(\d{4})(?=\d)/g, '$1 '),
        panNumber: pan
    });
});

// Streams one document, decrypted by the server. The shop photo needs VIEW;
// Aadhaar, PAN and registration documents need EDIT.
const openDocument = asyncHandler(async (req, res) => {
    const def = BY_TYPE.get(req.params.type);
    if (!def) throw new AppError('Document not found', HTTP_STATUS.NOT_FOUND);
    if (def.sensitive && !(await canEditLeads(req.user))) {
        return sendError(res, 'You do not have permission to open this document', [], HTTP_STATUS.FORBIDDEN);
    }
    const lead = await findLeadOr404(req.params.id, '+documents leadId');
    const doc = lead.documents?.[def.type];
    if (!doc) throw new AppError('Document not found', HTTP_STATUS.NOT_FOUND);

    const encrypted = await storage.get(doc);
    if (!encrypted) throw new AppError('The document file is missing from storage', HTTP_STATUS.NOT_FOUND);
    const plain = leadCrypto.decryptBuffer(encrypted);
    if (!plain || leadCrypto.sha256(plain) !== doc.sha256) {
        logger.error('Landing lead document failed decryption or integrity check', { leadId: lead.leadId, type: def.type });
        throw new AppError('The document could not be decrypted', HTTP_STATUS.INTERNAL_SERVER_ERROR);
    }

    logger.info('Landing lead document opened', { leadId: lead.leadId, type: def.type, by: String(req.user?._id || '') });
    return sendOpenedFile(res, {
        stream: Readable.from(plain),
        length: plain.length,
        contentType: doc.contentType,
        inline: req.query.download !== '1',
        fileName: sanitizeFilename(doc.originalName) || `${def.type}.${doc.ext}`
    });
});

const updateStatus = asyncHandler(async (req, res) => {
    const status = String(req.body?.status || '');
    if (!rules.LEAD_STATUSES.includes(status)) {
        return sendError(res, 'Validation failed', [{ field: 'status', message: 'Choose a valid status' }], HTTP_STATUS.BAD_REQUEST);
    }
    const lead = await findLeadOr404(req.params.id);
    const previous = lead.status;
    if (previous !== status) {
        lead.status = status;
        lead.statusHistory.push({ from: previous, to: status, changedBy: req.user?._id || null, changedAt: new Date() });
        await lead.save();
    }
    return sendSuccess(res, 'Lead status updated successfully', {
        lead: { _id: lead._id, leadId: lead.leadId, status: lead.status, previousStatus: previous, statusHistory: lead.statusHistory, updatedAt: lead.updatedAt }
    });
});

const updateRemarks = asyncHandler(async (req, res) => {
    const raw = req.body?.remarks;
    if (raw !== undefined && raw !== null && typeof raw !== 'string') {
        return sendError(res, 'Validation failed', [{ field: 'remarks', message: 'Remarks must be text' }], HTTP_STATUS.BAD_REQUEST);
    }
    // Line breaks are kept; other control characters are not.
    // eslint-disable-next-line no-control-regex
    const remarks = String(raw || '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F‪-‮⁦-⁩]/g, '').trim();
    if (remarks.length > 2000) {
        return sendError(res, 'Validation failed', [{ field: 'remarks', message: 'Remarks cannot exceed 2000 characters' }], HTTP_STATUS.BAD_REQUEST);
    }
    const lead = await findLeadOr404(req.params.id);
    lead.remarks = remarks;
    lead.remarksUpdatedAt = new Date();
    lead.remarksUpdatedBy = req.user?._id || null;
    await lead.save();
    return sendSuccess(res, 'Remarks saved', {
        lead: { _id: lead._id, leadId: lead.leadId, remarks: lead.remarks, remarksUpdatedAt: lead.remarksUpdatedAt, updatedAt: lead.updatedAt }
    });
});

// CSV, for EDIT holders. Deliberately excludes Aadhaar, PAN, registration
// numbers and anything about documents. Cells that a spreadsheet would treat
// as formulas are neutralised.
const EXPORT_LIMIT = 10000;
const csvCell = (value) => {
    let s = value === undefined || value === null ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
};
const istTimestamp = (d) => new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
}).format(d);

const exportCsv = asyncHandler(async (req, res) => {
    const { query, errors } = leadQueryFrom(req.query);
    if (errors.length) return sendError(res, 'Validation failed', errors, HTTP_STATUS.BAD_REQUEST);
    const leads = await LandingPageLead.find(query)
        .select('leadId applicantName mobile city pinCode loanAmount tenureMonths emiFrequency shopName registrationType status remarks createdAt source')
        .sort({ createdAt: -1 })
        .limit(EXPORT_LIMIT)
        .lean();

    const header = ['Application ID', 'Applicant Name', 'Mobile', 'City', 'PIN Code', 'Loan Amount (INR)', 'Tenure (months)',
        'EMI Frequency', 'Shop Name', 'Registration Type', 'Status', 'Remarks', 'Submitted (IST)', 'UTM Source', 'UTM Campaign'];
    const lines = leads.map((l) => [
        l.leadId, l.applicantName, l.mobile, l.city, l.pinCode, l.loanAmount, l.tenureMonths,
        rules.EMI_FREQUENCY_LABELS[l.emiFrequency] || l.emiFrequency,
        // Blank for leads submitted after the registration number was dropped.
        l.shopName, { gst: 'GST', udyam: 'Udyam' }[l.registrationType] || '',
        rules.STATUS_LABELS[l.status] || l.status, l.remarks,
        istTimestamp(new Date(l.createdAt)), l.source?.utmSource, l.source?.utmCampaign
    ].map(csvCell).join(','));

    logger.info('Landing leads exported', { count: leads.length, by: String(req.user?._id || '') });
    res.set({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="landing-leads-${zoned.today()}.csv"`,
        'Cache-Control': 'no-store, private'
    });
    // BOM so Excel reads names in any script correctly.
    return res.status(HTTP_STATUS.OK).send(`﻿${[header.map(csvCell).join(','), ...lines].join('\r\n')}`);
});

module.exports = {
    submitLead,
    getSummary,
    listLeads,
    getLead,
    revealIdentity,
    openDocument,
    updateStatus,
    updateRemarks,
    exportCsv,
    _test: { newLeadId, leadQueryFrom, csvCell, sourceOf }
};
