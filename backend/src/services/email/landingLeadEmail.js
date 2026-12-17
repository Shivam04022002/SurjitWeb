const env = require('../../config/env');
const { escapeHtml, formatSubmitted } = require('./loanApplicationEmail');
const { EMI_FREQUENCY_LABELS } = require('../landingLeads/leadRules');

// The "New Landing Page Lead" staff email and the landing-lead test email, in
// HTML with a plain-text alternative. The MIME message is built by
// loanApplicationEmail.buildMime, the same as every other CMS email.
//
// Only the application summary. Deliberately never included:
//   - Aadhaar, PAN or Udyam/GST registration numbers (new leads have none;
//     historical ones are not read: the lead is loaded with SUMMARY_FIELDS);
//   - any document, attachment, file name, storage key or document URL;
//   - any token, credential or session data.
// The one link is to the lead in the CMS, built from ADMIN_PANEL_URL and the
// lead's database id only — behind sign-in and the Landing Page Leads
// permission.

const BASE_SUBJECT = 'New Landing Page Lead';
const TEST_SUBJECT = '[TEST] Surjit Finance – Landing Page Lead notifications';
const TEMPLATE_VERSION = 'landing-lead/v1';
const BRAND = '#1a237e';

// The fields the email is built from; nothing else is read from the lead.
const SUMMARY_FIELDS = '_id leadId applicantName mobile city pinCode loanAmount tenureMonths emiFrequency shopName createdAt';

// The lead in the CMS, or null when ADMIN_PANEL_URL is unset or not http(s).
const adminLeadUrl = (id, base = env.ADMIN_PANEL_URL) => {
    if (!base) return null;
    let url;
    try {
        url = new URL(base);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    url.search = '';
    url.hash = '';
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/landing-leads`;
    const leadId = String(id ?? '');
    if (/^[a-f0-9]{24}$/i.test(leadId)) url.searchParams.set('lead', leadId);
    return url.toString();
};

const money = (n) => (typeof n === 'number' && Number.isFinite(n) ? `₹${n.toLocaleString('en-IN')}` : '—');
const tenure = (m) => (m ? `${m} month${m === 1 ? '' : 's'}` : '—');
const text = (v) => (v === undefined || v === null || v === '' ? '—' : String(v));

// A subject is a header: one line, printable, bounded.
// eslint-disable-next-line no-control-regex
const oneLine = (s) => s.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

const summaryRows = (lead) => [
    { label: 'Application ID', value: text(lead.leadId) },
    { label: 'Applicant name', value: text(lead.applicantName) },
    { label: 'Mobile number', value: text(lead.mobile) },
    { label: 'City', value: text(lead.city) },
    { label: 'PIN code', value: text(lead.pinCode) },
    { label: 'Loan amount', value: money(lead.loanAmount) },
    { label: 'Tenure', value: tenure(lead.tenureMonths) },
    { label: 'EMI frequency', value: EMI_FREQUENCY_LABELS[lead.emiFrequency] || text(lead.emiFrequency) },
    { label: 'Shop name', value: text(lead.shopName) },
    { label: 'Submitted', value: lead.createdAt ? formatSubmitted(lead.createdAt) : '—' }
];

const cell = 'padding:8px 12px;border-bottom:1px solid #eeeeee;vertical-align:top;font-size:14px;line-height:20px';

const rowsHtml = (rows) => rows.map((r) => (
    `<tr><td width="38%" style="${cell};color:#5f6368">${escapeHtml(r.label)}</td>`
    + `<td style="${cell};color:#202124;word-break:break-word">${escapeHtml(r.value)}</td></tr>`
)).join('');

const layout = ({ title, heading, intro, body, footer }) => [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="x-apple-disable-message-reformatting">',
    `<title>${escapeHtml(title)}</title></head>`,
    '<body style="margin:0;padding:0;background:#f5f5f5;font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif;-webkit-text-size-adjust:100%">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f5"><tr><td align="center" style="padding:24px 8px">',
    '<!--[if mso]><table role="presentation" width="640" cellpadding="0" cellspacing="0"><tr><td><![endif]-->',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;background:#ffffff;border:1px solid #e0e0e0">',
    `<tr><td style="background:${BRAND};color:#ffffff;padding:16px 24px;font-size:18px;font-weight:700">Surjit Finance</td></tr>`,
    '<tr><td style="padding:24px 24px 0">',
    `<h1 style="margin:0 0 6px;font-size:20px;line-height:26px;color:#202124">${escapeHtml(heading)}</h1>`,
    intro,
    '</td></tr>',
    body,
    `<tr><td style="padding:20px 24px;color:#80868b;font-size:12px;line-height:18px">${footer}</td></tr>`,
    '</table>',
    '<!--[if mso]></td></tr></table><![endif]-->',
    '</td></tr></table></body></html>'
].join('');

const FOOTER_TEXT = 'Documents are not attached to this email. Aadhaar, PAN, shop and Udyam/GST documents can be opened only in the CMS, by staff with Landing Page Leads access. This is an automatic message from the Surjit Finance CMS.';

// The email for one saved lead (loaded with SUMMARY_FIELDS).
const buildLandingLeadEmail = ({ lead, adminUrl } = {}) => {
    const url = adminUrl === undefined ? adminLeadUrl(lead._id) : adminUrl;
    const rows = summaryRows(lead);
    const subject = oneLine(`${BASE_SUBJECT} – ${lead.leadId}`);

    const plain = [
        'A new loan application has been submitted on the Surjit Finance campaign landing page.',
        '',
        url ? `Open the application in the CMS (sign-in required):\n${url}` : `Open Landing Page Leads in the CMS and search for ${lead.leadId}.`,
        '',
        'APPLICATION SUMMARY',
        ...rows.map((r) => `${r.label}: ${r.value}`),
        '',
        FOOTER_TEXT
    ].join('\n');

    const button = url
        ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:16px 0 0"><tr><td style="background:${BRAND};border-radius:4px">`
          + `<a href="${escapeHtml(url)}" style="display:inline-block;padding:11px 20px;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px">Open Application in Admin CMS</a></td></tr></table>`
          + '<p style="margin:8px 0 0;color:#5f6368;font-size:12px">Sign-in required. The application opens only for staff with Landing Page Leads access.</p>'
        : `<p style="margin:16px 0 0;color:#5f6368;font-size:13px">Open Landing Page Leads in the CMS and search for <strong>${escapeHtml(lead.leadId)}</strong>.</p>`;

    const html = layout({
        title: subject,
        heading: BASE_SUBJECT,
        intro: `<p style="margin:0;color:#3c4043;font-size:14px;line-height:20px">Application <strong>${escapeHtml(lead.leadId)}</strong> · Campaign landing page</p>${button}`,
        body: `<tr><td style="padding:20px 24px 0"><h2 style="margin:0 0 8px;font-size:16px;line-height:22px;color:${BRAND}">Application summary</h2>`
            + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #eeeeee">${rowsHtml(rows)}</table></td></tr>`,
        footer: escapeHtml(FOOTER_TEXT)
    });

    return { subject, text: plain, html, templateVersion: TEMPLATE_VERSION };
};

// The fixed test message: no applicant data and nothing from the request.
const buildLandingLeadTestEmail = ({ actorName, sentAt = new Date() } = {}) => {
    const when = formatSubmitted(sentAt);
    const who = actorName || 'a CMS administrator';
    const lines = [
        'This is a TEST email from the Landing Page Leads notification settings in the Surjit Finance CMS.',
        'No loan application was created or submitted.',
        '',
        `Requested by: ${who}`,
        `Time: ${when}`,
        '',
        'When notifications are enabled, this address receives a short summary of each new application from the campaign landing page, with a link to open it in the CMS. Documents are never attached.'
    ];
    const html = layout({
        title: TEST_SUBJECT,
        heading: 'Test email – Landing Page Lead notifications',
        intro: '<p style="margin:0;color:#b3261e;font-size:14px;line-height:20px;font-weight:600">This is a test. No loan application was created or submitted.</p>',
        body: `<tr><td style="padding:16px 24px 0;color:#3c4043;font-size:14px;line-height:20px">`
            + `<p style="margin:0 0 8px">Requested by: ${escapeHtml(who)}<br>Time: ${escapeHtml(when)}</p>`
            + `<p style="margin:0">${escapeHtml(lines[6])}</p></td></tr>`,
        footer: 'This is an automatic message from the Surjit Finance CMS. No action is needed.'
    });
    return { subject: TEST_SUBJECT, text: lines.join('\n'), html };
};

module.exports = {
    BASE_SUBJECT,
    TEST_SUBJECT,
    TEMPLATE_VERSION,
    SUMMARY_FIELDS,
    adminLeadUrl,
    buildLandingLeadEmail,
    buildLandingLeadTestEmail
};
