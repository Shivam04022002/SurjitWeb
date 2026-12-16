// Campaign landing page: field rules for the two-step lead form.
//
// A copy of backend/src/services/landingLeads/leadRules.js, kept so applicants
// see mistakes before they submit. The server re-validates everything and is
// the authority; if the two ever disagree, the server's answer is shown.

export const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const TENURE_OPTIONS = Array.from({ length: 11 }, (_, i) => i + 2); // 2..12 months
export const LOAN_AMOUNT_MAX = 10000000;

export const EMI_FREQUENCIES = [
    { value: 'daily', label: 'Daily' },
    { value: 'weekly', label: 'Weekly' },
    { value: 'bi_weekly', label: 'Bi-Weekly' },
];

// Fields on each step, in screen order (used to focus the first error).
export const STEP1_FIELDS = ['applicantName', 'mobile', 'aadhaarDoc', 'panDoc', 'city', 'pinCode', 'loanAmount', 'tenureMonths', 'emiFrequency'];
export const STEP2_FIELDS = ['shopName', 'shopImage', 'registrationDoc', 'consent'];

export const FILE_KINDS = {
    jpeg: { label: 'JPG', extensions: ['.jpg', '.jpeg'], mimes: ['image/jpeg', 'image/pjpeg'] },
    png: { label: 'PNG', extensions: ['.png'], mimes: ['image/png'] },
    pdf: { label: 'PDF', extensions: ['.pdf'], mimes: ['application/pdf'] },
};

export const DOCUMENT_KINDS = ['jpeg', 'png', 'pdf'];
export const IMAGE_KINDS = ['jpeg', 'png'];

export const acceptFor = (kinds) => kinds.flatMap((k) => [...FILE_KINDS[k].extensions, ...FILE_KINDS[k].mimes]).join(',');
const kindsLabel = (kinds) => (kinds.includes('pdf') ? 'JPG, PNG or PDF' : 'JPG or PNG');

// ── Normalisers ──────────────────────────────────────────────────────────────

const text = (v) => (v === undefined || v === null ? '' : String(v));
export const cleanText = (v) => text(v).replace(/\s+/g, ' ').trim();

export const normalizeMobile = (v) => {
    let d = text(v).replace(/[\s\-().]/g, '');
    if (d.startsWith('+91')) d = d.slice(3);
    else if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
    else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    return d;
};
export const digitsOnly = (v, max) => text(v).replace(/\D/g, '').slice(0, max);

// 150000 -> "1,50,000" (Indian grouping).
export const formatRupees = (n) => (Number.isFinite(n) && n > 0 ? n.toLocaleString('en-IN') : '');

// ── Validators ───────────────────────────────────────────────────────────────

export const isValidMobile = (v) => /^[6-9]\d{9}$/.test(v);
export const isValidPin = (v) => /^[1-9]\d{5}$/.test(v);
const NAME_RE = /^\p{L}[\p{L}\p{M} .'-]*$/u;

// ── Files ────────────────────────────────────────────────────────────────────

// What the first bytes say a file is: 'jpeg' | 'png' | 'pdf' | null.
export const kindFromBytes = (bytes) => {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
    if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x)) return 'png';
    if (b.length >= 5 && String.fromCharCode(...b.slice(0, 5)) === '%PDF-') return 'pdf';
    return null;
};

const extOf = (name) => {
    const m = /\.[^.]+$/.exec(text(name).toLowerCase());
    return m ? m[0] : '';
};

// Checks a chosen file's name, type and size (synchronously). Pass `bytes`
// (its first few bytes) to also check the content. Returns an error message
// or '' when the file is acceptable.
export const fileError = (file, kinds, label, bytes) => {
    if (!file) return `${label} is required`;
    const ext = extOf(file.name);
    const mime = text(file.type).toLowerCase();
    const kind = kinds.find((k) => FILE_KINDS[k].extensions.includes(ext) && FILE_KINDS[k].mimes.includes(mime));
    if (!kind) return `${label} must be a ${kindsLabel(kinds)} file`;
    if (!file.size) return `${label} is empty — please choose another file`;
    if (file.size > MAX_FILE_BYTES) return `${label} must be 5 MB or smaller (this file is ${formatBytes(file.size)})`;
    if (bytes) {
        const actual = kindFromBytes(bytes);
        if (actual !== kind) return `${label} does not look like a valid ${FILE_KINDS[kind].label} file`;
    }
    return '';
};

export const formatBytes = (n) => {
    if (!Number.isFinite(n) || n <= 0) return '0 KB';
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
};

// ── Steps ────────────────────────────────────────────────────────────────────

// Each returns { field: message } for the fields that are wrong.
export const validateStep1 = (v, files = {}) => {
    const e = {};
    const name = cleanText(v.applicantName);
    if (!name) e.applicantName = 'Please enter your name';
    else if (name.length < 2 || name.length > 100) e.applicantName = 'Name must be 2 to 100 characters';
    else if (!NAME_RE.test(name)) e.applicantName = 'Name may contain only letters, spaces and . \' -';

    const mobile = normalizeMobile(v.mobile);
    if (!mobile) e.mobile = 'Please enter your mobile number';
    else if (!isValidMobile(mobile)) e.mobile = 'Enter a valid 10-digit mobile number starting with 6, 7, 8 or 9';

    const city = cleanText(v.city);
    if (!city) e.city = 'Please enter your city';
    else if (city.length < 2 || city.length > 60 || !NAME_RE.test(city)) e.city = 'Enter a valid city name';

    if (!v.pinCode) e.pinCode = 'Please enter your PIN code';
    else if (!isValidPin(v.pinCode)) e.pinCode = 'Enter a valid 6-digit PIN code';

    const amountRaw = text(v.loanAmount).replace(/[,\s₹]/g, '');
    const amount = Number(amountRaw);
    if (!amountRaw) e.loanAmount = 'Please enter the loan amount you need';
    else if (!/^\d+$/.test(amountRaw) && !/^-?\d+(\.\d+)?$/.test(amountRaw)) e.loanAmount = 'Loan amount must be a number';
    else if (amount <= 0) e.loanAmount = 'Loan amount must be more than ₹0';
    else if (!Number.isInteger(amount)) e.loanAmount = 'Enter the amount in whole rupees';
    else if (amount > LOAN_AMOUNT_MAX) e.loanAmount = 'Loan amount cannot exceed ₹1,00,00,000';

    const tenure = Number(v.tenureMonths);
    if (!v.tenureMonths) e.tenureMonths = 'Please choose a tenure';
    else if (!TENURE_OPTIONS.includes(tenure)) e.tenureMonths = 'Tenure must be between 2 and 12 months';

    if (!v.emiFrequency) e.emiFrequency = 'Please choose how often you would like to pay';
    else if (!EMI_FREQUENCIES.some((f) => f.value === v.emiFrequency)) e.emiFrequency = 'Choose Daily, Weekly or Bi-Weekly';

    const a = fileError(files.aadhaarDoc, DOCUMENT_KINDS, 'Aadhaar card');
    if (a) e.aadhaarDoc = files.aadhaarDoc ? a : 'Please upload your Aadhaar card';
    const p = fileError(files.panDoc, DOCUMENT_KINDS, 'PAN card');
    if (p) e.panDoc = files.panDoc ? p : 'Please upload your PAN card';
    return e;
};

export const validateStep2 = (v, files = {}) => {
    const e = {};
    const shop = cleanText(v.shopName);
    if (!shop) e.shopName = 'Please enter your shop name';
    else if (shop.length < 2 || shop.length > 120) e.shopName = 'Shop name must be 2 to 120 characters';

    const s = fileError(files.shopImage, IMAGE_KINDS, 'Shop image');
    if (s) e.shopImage = files.shopImage ? s : 'Please upload a photo of your shop';

    const r = fileError(files.registrationDoc, DOCUMENT_KINDS, 'Udyam/GST document');
    if (r) e.registrationDoc = files.registrationDoc ? r : 'Please upload your Udyam or GST certificate';

    if (!v.consent) e.consent = 'Please accept the consent to submit your application';
    return e;
};

export const FILE_FIELDS = ['aadhaarDoc', 'panDoc', 'shopImage', 'registrationDoc'];

// When a chosen file is rejected (wrong type, too large, bad content) the
// field stays empty and shows why. Re-validating on Continue/Submit would
// otherwise replace that reason with the generic "please upload" message — or,
// for the other step's uploads, drop it — so an existing file error is kept
// for as long as the same field is still empty, whichever step is validated.
// Choosing a valid file, or removing the file, clears the field's error
// (see setFile), after which the generic message applies normally.
// Callers decide whether to block using their own step's fields only.
export const keepFileErrors = (next, prev = {}, files = {}) => {
    const out = { ...next };
    for (const f of FILE_FIELDS) {
        if (!files[f] && prev[f]) out[f] = prev[f];
    }
    return out;
};

// Whether any of `fields` has an error.
export const hasErrorsIn = (errors, fields) => fields.some((f) => errors[f]);

// The form's values, normalised, as the API expects them.
export const toSubmission = (v) => ({
    applicantName: cleanText(v.applicantName),
    mobile: normalizeMobile(v.mobile),
    city: cleanText(v.city),
    pinCode: v.pinCode,
    loanAmount: text(v.loanAmount).replace(/[,\s₹]/g, ''),
    tenureMonths: String(v.tenureMonths),
    emiFrequency: v.emiFrequency,
    shopName: cleanText(v.shopName),
    consent: v.consent ? 'true' : 'false',
});

// Server field errors -> { field: message }, and which step holds the first.
export const fieldErrorsFrom = (errors = []) => {
    const out = {};
    for (const err of errors) if (err?.field && !out[err.field]) out[err.field] = err.message;
    const step = STEP1_FIELDS.some((f) => out[f]) ? 1 : 2;
    return { errors: out, step };
};

// UTM parameters from the landing URL, for campaign attribution.
export const utmFrom = (search) => {
    const q = new URLSearchParams(search || '');
    const pick = (k) => (q.get(k) || '').slice(0, 100);
    return {
        utmSource: pick('utm_source'),
        utmMedium: pick('utm_medium'),
        utmCampaign: pick('utm_campaign'),
        utmTerm: pick('utm_term'),
        utmContent: pick('utm_content'),
    };
};

// One idempotency key per application, kept across retries.
export const newSubmissionKey = () => {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    const b = new Uint8Array(16);
    globalThis.crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
