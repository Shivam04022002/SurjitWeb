// Campaign landing-page leads: the field rules, in one place.
//
// The public form (frontend/src/pages/campaign/leadRules.js) carries a copy of
// these rules so applicants see errors before submitting, but this file is the
// authority — every submission is re-validated here, and nothing the browser
// says about validity is trusted.

const LEAD_STATUSES = ['new', 'contacted', 'interested', 'not_interested', 'converted'];

const STATUS_LABELS = {
    new: 'New',
    contacted: 'Contacted',
    interested: 'Interested',
    not_interested: 'Not Interested',
    converted: 'Converted'
};

const EMI_FREQUENCIES = ['daily', 'weekly', 'bi_weekly'];

const EMI_FREQUENCY_LABELS = {
    daily: 'Daily',
    weekly: 'Weekly',
    bi_weekly: 'Bi-Weekly'
};

const TENURE_MIN_MONTHS = 2;
const TENURE_MAX_MONTHS = 12;

// A sanity ceiling, not a credit policy: it stops a typo (or a crafted
// request) from storing an absurd figure. ₹1 crore.
const LOAN_AMOUNT_MAX = 10000000;

// Bumped whenever the consent wording shown on the form changes, so each lead
// records which text the applicant agreed to.
const CONSENT_VERSION = 'landing-loan-v1';

// ── Normalisers ──────────────────────────────────────────────────────────────

const text = (v) => (v === undefined || v === null ? '' : String(v));

// Collapses whitespace and removes control / bidi-override characters.
const cleanText = (v) => text(v)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F‪-‮⁦-⁩]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// "+91 98765-43210", "098765 43210", "919876543210" -> "9876543210".
const normalizeMobile = (v) => {
    let digits = text(v).replace(/[\s\-().]/g, '');
    if (digits.startsWith('+91')) digits = digits.slice(3);
    else if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
    else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
    return digits;
};

const normalizePin = (v) => text(v).replace(/\s/g, '');

// ── Validators ───────────────────────────────────────────────────────────────

// Indian mobile numbers: 10 digits starting 6-9.
const isValidMobile = (v) => /^[6-9]\d{9}$/.test(v);

// Six digits, not starting 0.
const isValidPin = (v) => /^[1-9]\d{5}$/.test(v);

// Letters in any script (Devanagari names included), spaces and . ' -
const PERSON_NAME_RE = /^\p{L}[\p{L}\p{M} .'-]*$/u;

// ── Masking ──────────────────────────────────────────────────────────────────

const maskAadhaar = (last4) => (last4 ? `XXXX XXXX ${last4}` : '');
// ABCDE1234F -> XXXXXX234F
const maskPan = (pan) => (pan && pan.length === 10 ? `XXXXXX${pan.slice(6)}` : '');
// A GSTIN embeds the holder's PAN (characters 3-12), so registration numbers
// are masked for roles that may not see PAN. Keeps the UDYAM- prefix, the
// hyphens and the last four characters: UDYAM-XX-XX-XXX2345, XXXXXXXXXXX1Z5.
const maskRegistration = (value) => {
    const v = String(value || '');
    if (!v) return '';
    const prefix = v.startsWith('UDYAM-') ? 'UDYAM-' : '';
    const body = v.slice(prefix.length);
    const keep = body.slice(-4);
    return prefix + body.slice(0, -4).replace(/[A-Z0-9]/g, 'X') + keep;
};

// ── Submission validation ────────────────────────────────────────────────────

// Validates the text fields of one submission. Returns { data, errors } where
// `data` holds normalised values and `errors` is [{ field, message }] in the
// shape the rest of the API uses. Messages never echo the submitted value.
const validateLeadFields = (body = {}) => {
    const errors = [];
    const add = (field, message) => errors.push({ field, message });
    const data = {};

    const applicantName = cleanText(body.applicantName);
    if (!applicantName) add('applicantName', 'Name is required');
    else if (applicantName.length < 2 || applicantName.length > 100) add('applicantName', 'Name must be 2 to 100 characters');
    else if (!PERSON_NAME_RE.test(applicantName)) add('applicantName', 'Name may contain only letters, spaces and . \' -');
    data.applicantName = applicantName;

    const mobile = normalizeMobile(body.mobile);
    if (!mobile) add('mobile', 'Mobile number is required');
    else if (!isValidMobile(mobile)) add('mobile', 'Enter a valid 10-digit Indian mobile number');
    data.mobile = mobile;

    // Aadhaar and PAN numbers are no longer collected: identity rests on the
    // uploaded Aadhaar and PAN card documents. Numbers sent by an old copy of
    // the form are ignored, never validated or stored.

    const city = cleanText(body.city);
    if (!city) add('city', 'City is required');
    else if (city.length < 2 || city.length > 60) add('city', 'City must be 2 to 60 characters');
    else if (!PERSON_NAME_RE.test(city)) add('city', 'City may contain only letters, spaces and . \' -');
    data.city = city;

    const pinCode = normalizePin(body.pinCode);
    if (!pinCode) add('pinCode', 'PIN code is required');
    else if (!isValidPin(pinCode)) add('pinCode', 'Enter a valid 6-digit PIN code');
    data.pinCode = pinCode;

    const amountRaw = text(body.loanAmount).replace(/[,\s₹]/g, '');
    const loanAmount = Number(amountRaw);
    if (!amountRaw) add('loanAmount', 'Loan amount is required');
    else if (!/^\d+(\.\d+)?$/.test(amountRaw) || !Number.isFinite(loanAmount)) add('loanAmount', 'Loan amount must be a number');
    else if (loanAmount <= 0) add('loanAmount', 'Loan amount must be greater than zero');
    else if (!Number.isInteger(loanAmount)) add('loanAmount', 'Loan amount must be in whole rupees');
    else if (loanAmount > LOAN_AMOUNT_MAX) add('loanAmount', 'Loan amount cannot exceed ₹1,00,00,000');
    data.loanAmount = loanAmount;

    const tenureRaw = text(body.tenureMonths).trim();
    const tenure = Number(tenureRaw);
    if (!tenureRaw) add('tenureMonths', 'Tenure is required');
    else if (!/^\d+$/.test(tenureRaw) || tenure < TENURE_MIN_MONTHS || tenure > TENURE_MAX_MONTHS) {
        add('tenureMonths', `Tenure must be between ${TENURE_MIN_MONTHS} and ${TENURE_MAX_MONTHS} months`);
    }
    data.tenureMonths = tenure;

    const emiFrequency = text(body.emiFrequency).trim();
    if (!emiFrequency) add('emiFrequency', 'Preferred EMI frequency is required');
    else if (!EMI_FREQUENCIES.includes(emiFrequency)) add('emiFrequency', 'Choose Daily, Weekly or Bi-Weekly');
    data.emiFrequency = emiFrequency;

    const shopName = cleanText(body.shopName);
    if (!shopName) add('shopName', 'Shop name is required');
    else if (shopName.length < 2 || shopName.length > 120) add('shopName', 'Shop name must be 2 to 120 characters');
    data.shopName = shopName;

    // The Udyam/GST registration number is no longer collected: the Udyam or
    // GST certificate upload stands for it. A number sent by an old copy of
    // the form is ignored, never validated or stored.

    const consent = text(body.consent).trim().toLowerCase();
    if (!['true', '1', 'yes', 'on'].includes(consent)) add('consent', 'Please accept the consent to continue');

    return { data, errors };
};

module.exports = {
    LEAD_STATUSES,
    STATUS_LABELS,
    EMI_FREQUENCIES,
    EMI_FREQUENCY_LABELS,
    TENURE_MIN_MONTHS,
    TENURE_MAX_MONTHS,
    LOAN_AMOUNT_MAX,
    CONSENT_VERSION,
    cleanText,
    normalizeMobile,
    normalizePin,
    isValidMobile,
    isValidPin,
    maskAadhaar,
    maskPan,
    maskRegistration,
    validateLeadFields
};
