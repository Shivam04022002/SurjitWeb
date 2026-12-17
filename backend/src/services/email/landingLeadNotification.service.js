const EmailSetting = require('../../models/EmailSetting');
const LandingPageLead = require('../../models/LandingPageLead');
const LandingLeadNotification = require('../../models/LandingLeadNotification');
const env = require('../../config/env');
const logger = require('../../utils/logger');
const { AppError } = require('../../middleware/errorHandler');
const HTTP_STATUS = require('../../constants/httpStatus');
const graph = require('./microsoftGraph');
const emailConfig = require('./emailConfig.service');
const rules = require('./emailRules');
const { buildMime } = require('./loanApplicationEmail');
const { buildLandingLeadEmail, buildLandingLeadTestEmail, SUMMARY_FIELDS } = require('./landingLeadEmail');

// "New Landing Page Lead" staff emails and their settings.
//
// Mail goes out through the CMS's one email configuration (Microsoft 365 via
// Microsoft Graph, set up on the API page) — emailConfig.resolveSending and
// microsoftGraph.sendMime, exactly as the loan-application emails. There is no
// transport of its own.
//
// The delivery follows loanNotification.service, kept separate so the two
// workflows cannot affect each other:
//
//   1. The lead is saved. Nothing here runs before that succeeds.
//   2. A delivery record is inserted. Its unique index on the lead is the
//      duplicate guard: queueing twice inserts nothing and sends nothing. (A
//      repeated submission never gets this far: the controller answers it
//      from the lead its submissionKey already created.)
//   3. The record is claimed atomically before every send, so a retry and the
//      sweep can never send the same record at once.
//   4. The email goes out after the applicant's response; whatever happens to
//      it is recorded on the delivery record, never on the lead.
//
// Retries are bounded and only for failures where Microsoft certainly did not
// accept the message. A send whose outcome is unknown is not retried.
//
// Logs carry the lead's reference and an outcome code only — never applicant
// details, recipient addresses or Microsoft's own error text.

const MAX_RECIPIENTS = 10;
const RETRYABLE = new Set(['THROTTLED', 'MICROSOFT_UNAVAILABLE', 'NETWORK', 'TIMEOUT']);
const BACKOFF_MS = [60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000];
const LOCK_MS = 2 * 60 * 1000;
const SWEEP_BATCH = 25;
const MAX_EVENTS = 20;

const maxAttempts = () => Math.max(1, env.LANDING_LEAD_NOTIFICATION_MAX_ATTEMPTS || 1);
const backoffFor = (attempt, retryAfterSeconds) => Math.max(
    retryAfterSeconds ? retryAfterSeconds * 1000 : 0,
    BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length) - 1]
);

const loadSettings = () => EmailSetting.findOne({ key: EmailSetting.SINGLETON_KEY });
const recipientsOf = (doc) => [...new Set((doc?.landingLeadRecipients || []).map(rules.normaliseEmail).filter(Boolean))];

// ── Settings ─────────────────────────────────────────────────────────────────

// Whether the CMS can send mail at all. A yes/no only: nothing about the
// provider, sender or credentials leaves the server from here.
const sendingConfigured = async () => {
    try {
        await emailConfig.resolveSending();
        return true;
    } catch {
        return false;
    }
};

const publicSettings = async () => {
    const doc = await loadSettings();
    return {
        enabled: !!doc?.notifyNewLandingLead,
        recipients: recipientsOf(doc),
        maxRecipients: MAX_RECIPIENTS,
        sendingConfigured: await sendingConfigured(),
        lastTest: doc?.landingLeadLastTest?.at ? doc.landingLeadLastTest : null,
        updatedAt: doc?.updatedAt || null
    };
};

const validationError = (field, message) => new AppError('Validation failed', HTTP_STATUS.BAD_REQUEST, [{ field, message }]);

// Saves the recipients and the on/off switch only; every other email setting
// is left exactly as it is. The validator has already checked the input; the
// rules are applied again here so no caller can skip them.
const saveSettings = async (input, userId) => {
    const recipients = (Array.isArray(input?.recipients) ? input.recipients : []).map(rules.normaliseEmail);
    const enabled = input?.enabled === true;
    if (recipients.length > MAX_RECIPIENTS) throw validationError('recipients', `Add at most ${MAX_RECIPIENTS} recipients`);
    const bad = recipients.find((r) => !rules.isEmail(r));
    if (bad !== undefined) throw validationError('recipients', 'Every recipient must be a valid email address');
    if (new Set(recipients).size !== recipients.length) throw validationError('recipients', 'Each recipient can be listed only once');
    if (enabled && !recipients.length) throw validationError('recipients', 'Add at least one recipient before turning notifications on');

    await EmailSetting.findOneAndUpdate(
        { key: EmailSetting.SINGLETON_KEY },
        {
            $set: { landingLeadRecipients: recipients, notifyNewLandingLead: enabled, updatedBy: userId || null },
            $setOnInsert: { key: EmailSetting.SINGLETON_KEY }
        },
        { upsert: true, runValidators: true }
    );
    logger.info('Landing lead notification settings updated', { by: String(userId || ''), enabled, recipients: recipients.length });
    return publicSettings();
};

// Errors that reach the page: a MicrosoftError's message is written by this
// application and names no credential; anything else is reported generically.
const failureOf = (err) => {
    if (err instanceof graph.MicrosoftError) return { code: err.code, message: err.message };
    logger.error('Landing lead test email failed unexpectedly', { name: err?.name });
    return { code: 'UNEXPECTED', message: 'The test email could not be sent. Try again, and check the server log if it keeps failing.' };
};

// Sends the fixed test message to the SAVED recipients — never to an address
// from the request — whether or not notifications are switched on. Creates no
// lead and no delivery record. A failed send is a result, not an error.
const sendTestEmail = async (actor) => {
    const doc = await loadSettings();
    const to = recipientsOf(doc);
    if (!to.length) throw validationError('recipients', 'Add and save at least one recipient before sending a test email');

    const sentAt = new Date();
    let result;
    try {
        const sending = await emailConfig.resolveSending();
        const email = buildLandingLeadTestEmail({ actorName: actor?.name, sentAt });
        const mime = buildMime({
            from: { address: sending.doc.senderEmail, name: sending.doc.senderName },
            to,
            subject: email.subject,
            text: email.text,
            html: email.html
        });
        await graph.sendMime(sending.credentials, { sender: sending.doc.senderEmail, mime });
        result = {
            ok: true,
            code: 'SENT',
            message: `The test email was accepted for delivery to ${to.length} recipient${to.length === 1 ? '' : 's'}. Check those inboxes (and junk folders).`
        };
    } catch (err) {
        result = { ok: false, ...failureOf(err) };
        if (result.code === 'NOT_CONFIGURED') {
            result.message = 'Email sending is not set up yet. An administrator with API Settings access must configure Microsoft 365 email on the API page first.';
        }
    }
    result.testedAt = sentAt;
    result.recipientCount = to.length;

    await EmailSetting.updateOne(
        { key: EmailSetting.SINGLETON_KEY },
        { $set: { landingLeadLastTest: { at: sentAt, ok: result.ok, code: result.code, message: result.message.slice(0, 500) } } }
    );
    if (result.ok) logger.info('Landing lead test email sent', { by: String(actor?._id || ''), recipients: to.length });
    else logger.warn('Landing lead test email failed', { code: result.code });
    return result;
};

// ── Delivery ─────────────────────────────────────────────────────────────────

const inFlight = new Set();
const track = (promise) => {
    inFlight.add(promise);
    promise.finally(() => inFlight.delete(promise)).catch(() => {});
    return promise;
};
const whenIdle = async () => { while (inFlight.size) await Promise.allSettled([...inFlight]); };

const finish = (record, $set) => LandingLeadNotification.updateOne(
    { _id: record._id, status: 'sending' },
    {
        $set: { lockedUntil: null, ...$set },
        $push: { events: { $each: [{ at: new Date(), attempt: record.attempts, status: $set.status, code: $set.outcomeCode || '' }], $slice: -MAX_EVENTS } }
    }
);

// One claimed attempt. Settings as saved when it runs; the lead as saved,
// summary fields only.
const attempt = async (record) => {
    const settings = await loadSettings();
    if (!settings?.notifyNewLandingLead) return { status: 'skipped', outcomeCode: 'DISABLED' };
    const to = recipientsOf(settings);
    if (!to.length) return { status: 'skipped', outcomeCode: 'NO_RECIPIENTS' };

    let sending;
    try {
        sending = await emailConfig.resolveSending();
    } catch (err) {
        if (err instanceof graph.MicrosoftError && err.code === 'NOT_CONFIGURED') return { status: 'skipped', outcomeCode: 'NOT_CONFIGURED' };
        throw err;
    }

    const lead = await LandingPageLead.findById(record.lead).select(SUMMARY_FIELDS).lean();
    if (!lead) return { status: 'skipped', outcomeCode: 'LEAD_NOT_FOUND' };

    const email = buildLandingLeadEmail({ lead });
    const mime = buildMime({
        from: { address: sending.doc.senderEmail, name: sending.doc.senderName },
        to,
        subject: email.subject,
        text: email.text,
        html: email.html
    });
    const built = { templateVersion: email.templateVersion };

    try {
        await graph.sendMime(sending.credentials, { sender: sending.doc.senderEmail, mime });
        return { status: 'sent', outcomeCode: 'SENT', sentAt: new Date(), recipientCount: to.length, ...built };
    } catch (err) {
        if (!(err instanceof graph.MicrosoftError)) throw err;
        const retry = RETRYABLE.has(err.code) && record.attempts < maxAttempts();
        return retry
            ? { status: 'retrying', outcomeCode: err.code, nextAttemptAt: new Date(Date.now() + backoffFor(record.attempts, err.retryAfter)), ...built }
            : { status: 'failed', outcomeCode: err.code, ...built };
    }
};

const processRecord = async (recordId) => {
    const now = new Date();
    const record = await LandingLeadNotification.findOneAndUpdate(
        { _id: recordId, status: { $in: ['pending', 'retrying'] }, nextAttemptAt: { $lte: now } },
        { $set: { status: 'sending', lockedUntil: new Date(now.getTime() + LOCK_MS), lastAttemptAt: now }, $inc: { attempts: 1 } },
        { new: true }
    );
    if (!record) return null;

    let outcome;
    try {
        outcome = await attempt(record);
    } catch (err) {
        // The database, or a bug — not a Microsoft answer, so nothing was sent.
        logger.error('Landing lead email attempt failed unexpectedly', { leadId: record.leadId, name: err?.name });
        outcome = record.attempts < maxAttempts()
            ? { status: 'retrying', outcomeCode: 'UNEXPECTED', nextAttemptAt: new Date(Date.now() + backoffFor(record.attempts)) }
            : { status: 'failed', outcomeCode: 'UNEXPECTED' };
    }

    await finish(record, outcome);
    const meta = { leadId: record.leadId, attempt: record.attempts, code: outcome.outcomeCode };
    if (outcome.status === 'sent') logger.info('Landing lead email sent', { ...meta, recipients: outcome.recipientCount });
    else if (outcome.status === 'skipped') logger.info('Landing lead email skipped', meta);
    else logger.warn(outcome.status === 'retrying' ? 'Landing lead email will be retried' : 'Landing lead email failed', meta);
    return { ...record.toObject(), ...outcome };
};

// Called once the lead is saved. Never throws: the applicant's submission has
// already succeeded. The send runs after the response.
const queueForLead = async (lead) => {
    let record;
    try {
        record = await LandingLeadNotification.create({ lead: lead._id, leadId: lead.leadId });
    } catch (err) {
        if (err?.code === 11000) return null; // already queued: the duplicate guard
        logger.error('Could not queue the landing lead email', { leadId: lead?.leadId, name: err?.name });
        return null;
    }
    track(new Promise((resolve) => setImmediate(resolve))
        .then(() => processRecord(record._id))
        .catch((err) => logger.error('Landing lead email run failed', { leadId: lead.leadId, name: err?.name })));
    return record;
};

// The safety net, run on a timer: retries that have come due, records whose
// immediate send never ran, and sends claimed but never finished (closed as
// SEND_UNCONFIRMED rather than retried — the message may have gone out).
const sweep = async () => {
    const now = new Date();
    const stale = await LandingLeadNotification.updateMany(
        { status: 'sending', lockedUntil: { $lt: now } },
        {
            $set: { status: 'failed', outcomeCode: 'SEND_UNCONFIRMED', lockedUntil: null },
            $push: { events: { $each: [{ at: now, attempt: null, status: 'failed', code: 'SEND_UNCONFIRMED' }], $slice: -MAX_EVENTS } }
        }
    );
    if (stale.modifiedCount) logger.warn('Landing lead emails interrupted mid-send were not retried', { count: stale.modifiedCount });

    const due = await LandingLeadNotification.find({ status: { $in: ['pending', 'retrying'] }, nextAttemptAt: { $lte: now } })
        .sort({ nextAttemptAt: 1 })
        .limit(SWEEP_BATCH)
        .select('_id');
    let processed = 0;
    for (const { _id } of due) {
        if (await track(processRecord(_id))) processed += 1;
    }
    return { processed, interrupted: stale.modifiedCount };
};

module.exports = {
    MAX_RECIPIENTS,
    publicSettings,
    saveSettings,
    sendTestEmail,
    queueForLead,
    processRecord,
    sweep,
    whenIdle,
    maxAttempts,
    LOCK_MS
};
