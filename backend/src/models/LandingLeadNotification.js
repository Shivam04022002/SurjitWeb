const mongoose = require('mongoose');

// The delivery record for the "New Landing Page Lead" staff email: one per
// lead, created right after the lead is saved. Mirrors
// LoanApplicationNotification, kept separate so neither workflow can affect
// the other.
//
// The unique index on `lead` is the duplicate guard: a second attempt to queue
// the email for the same lead inserts nothing and sends nothing, and every
// send first claims the record atomically.
//
// Holds no applicant data and no recipient addresses: the lead reference, the
// outcome, a code naming why (never Microsoft's own text), how many staff
// addresses it went to, and a capped attempt history.
const STATUSES = ['pending', 'sending', 'retrying', 'sent', 'failed', 'skipped'];

const eventSchema = new mongoose.Schema({
    at: { type: Date, required: true },
    attempt: { type: Number, default: null },
    status: { type: String, enum: STATUSES, required: true },
    code: { type: String, default: '', maxlength: 60 }
}, { _id: false });

const landingLeadNotificationSchema = new mongoose.Schema({
    lead: { type: mongoose.Schema.Types.ObjectId, ref: 'LandingPageLead', required: true },
    leadId: { type: String, required: true, trim: true },
    status: { type: String, enum: STATUSES, default: 'pending' },
    attempts: { type: Number, default: 0, min: 0 },
    nextAttemptAt: { type: Date, default: Date.now },
    lockedUntil: { type: Date, default: null },
    lastAttemptAt: { type: Date, default: null },
    sentAt: { type: Date, default: null },
    recipientCount: { type: Number, default: 0, min: 0 },
    templateVersion: { type: String, default: '', maxlength: 40 },
    events: { type: [eventSchema], default: undefined },
    // SENT, DISABLED, NO_RECIPIENTS, NOT_CONFIGURED, LEAD_NOT_FOUND,
    // UNEXPECTED, SEND_UNCONFIRMED, or the Microsoft error code.
    outcomeCode: { type: String, default: '', maxlength: 60 }
}, {
    timestamps: true
});

landingLeadNotificationSchema.index({ lead: 1 }, { unique: true });
landingLeadNotificationSchema.index({ status: 1, nextAttemptAt: 1 });

module.exports = mongoose.model('LandingLeadNotification', landingLeadNotificationSchema);
module.exports.STATUSES = STATUSES;
