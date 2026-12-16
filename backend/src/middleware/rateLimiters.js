const rateLimit = require('express-rate-limit');
const env = require('../config/env');

// Stable key from client IP + (optional) login email. Combining the two means a
// single shared public IP does NOT lock everyone out — each admin account is
// tracked independently, while a single account is still protected from
// brute-force across IPs of the same origin.
const loginKey = (req) => {
    const email = req.body && req.body.email ? String(req.body.email).toLowerCase().trim() : '';
    const ip = req.ip || (req.connection && req.connection.remoteAddress) || 'unknown';
    return `${ip}|${email}`;
};

// ── General API safety net (per IP) ──────────────────────────────────────────
const apiLimiter = rateLimit({
    windowMs: env.API_RATE_LIMIT_WINDOW_MS,
    max: env.API_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        success: false,
        message: 'Too many requests from this IP, please try again later.',
        errors: []
    }
});

// ── Login brute-force protection (per IP + email, failures only) ─────────────
const loginLimiter = rateLimit({
    windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
    max: env.AUTH_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    // Only FAILED logins consume the budget; a 2xx login is not counted.
    skipSuccessfulRequests: true,
    keyGenerator: loginKey,
    // We intentionally build our own IP+email key; disable the IPv6 fallback check.
    validate: { keyGeneratorIpFallback: false },
    message: {
        success: false,
        message: 'Too many failed login attempts for this account. Please try again in a few minutes.',
        errors: []
    }
});

// ── Public review submission (per IP) ────────────────────────────────────────
// The general API limiter allows 1000 requests per 15 minutes, which is right
// for browsing but far too loose for an unauthenticated write that also takes
// a file. A handful per hour is well above what a real customer needs and well
// below what makes spamming worthwhile.
const reviewSubmissionLimiter = rateLimit({
    windowMs: env.REVIEW_RATE_LIMIT_WINDOW_MS,
    max: env.REVIEW_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        success: false,
        message: 'You have submitted several reviews recently. Please try again later.',
        errors: []
    }
});

// Clear a user's failed-attempt counter after a successful login.
// ── Public loan application (per IP) ─────────────────────────────────────────
// An unauthenticated write that accepts four file uploads and stores PAN and
// Aadhaar. Generous enough that a genuine applicant who resubmits after a
// validation error is never blocked, tight enough that bulk submission is not
// worth attempting.
const loanApplicationLimiter = rateLimit({
    windowMs: env.LOAN_RATE_LIMIT_WINDOW_MS,
    max: env.LOAN_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        success: false,
        message: 'You have submitted several applications recently. Please try again later.',
        errors: []
    }
});

// ── Public campaign landing-page lead (per IP) ───────────────────────────────
// Same reasoning as loan applications: an unauthenticated write with four
// document uploads. Its own budget, so campaign traffic
// and the main loan form never exhaust each other.
const landingLeadLimiter = rateLimit({
    windowMs: env.LANDING_LEAD_RATE_LIMIT_WINDOW_MS,
    max: env.LANDING_LEAD_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        success: false,
        message: 'You have submitted several applications recently. Please try again later.',
        errors: []
    }
});

// Status lookups are cheap but enumerable, so they get their own, looser cap.
const loanStatusLimiter = rateLimit({
    windowMs: env.LOAN_STATUS_RATE_LIMIT_WINDOW_MS,
    max: env.LOAN_STATUS_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        success: false,
        message: 'Too many status checks. Please try again later.',
        errors: []
    }
});

// ── Public analytics beacon (per IP) ─────────────────────────────────────────
// One request per page view, so the ceiling has to accommodate a genuine
// visitor browsing quickly, while still capping what a single source can write.
const analyticsTrackLimiter = rateLimit({
    windowMs: env.ANALYTICS_RATE_LIMIT_WINDOW_MS,
    max: env.ANALYTICS_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    // A blocked beacon must never surface to a visitor as a broken page.
    message: { success: false, message: 'Too many requests.', errors: [] }
});

// ── Gemini generation (per admin account) ────────────────────────────────────
// Each call spends paid Gemini quota. Keyed on the signed-in admin rather than
// the IP, so one account cannot run up the bill and a shared office IP does
// not throttle everyone. Mounted after `auth`, so req.user is always set.
const geminiLimiter = rateLimit({
    windowMs: env.GEMINI_RATE_LIMIT_WINDOW_MS,
    max: env.GEMINI_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => `admin:${req.user ? req.user._id : req.ip}`,
    message: {
        success: false,
        message: 'Gemini request limit reached for this hour. Please try again later.',
        errors: []
    }
});

// ── Email Settings tests (per admin account) ────────────────────────────────
// Test Connection and Send Test Email both call Microsoft, and a test email is
// a real message from the organization's mailbox. Keyed on the signed-in
// admin, like the Gemini limiter; mounted after `auth`.
const emailTestLimiter = rateLimit({
    windowMs: env.EMAIL_TEST_RATE_LIMIT_WINDOW_MS,
    max: env.EMAIL_TEST_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => `admin:${req.user ? req.user._id : req.ip}`,
    message: {
        success: false,
        message: 'Email test limit reached for this hour. Please try again later.',
        errors: []
    }
});

// ── LinkedIn (per admin account) ─────────────────────────────────────────────
// Publishing posts publicly as the company page, and starting a LinkedIn
// sign-in. Keyed on the signed-in admin; mounted after `auth`.
const linkedinPublishLimiter = rateLimit({
    windowMs: env.LINKEDIN_PUBLISH_RATE_LIMIT_WINDOW_MS,
    max: env.LINKEDIN_PUBLISH_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => `admin:${req.user ? req.user._id : req.ip}`,
    message: {
        success: false,
        message: 'LinkedIn request limit reached for this hour. Please try again later.',
        errors: []
    }
});

const resetLoginLimiter = (req) => {
    try {
        loginLimiter.resetKey(loginKey(req));
    } catch (_) {
        /* no-op: store may not support resetKey */
    }
};

module.exports = {
    apiLimiter,
    loginLimiter,
    reviewSubmissionLimiter,
    analyticsTrackLimiter,
    geminiLimiter,
    emailTestLimiter,
    linkedinPublishLimiter,
    loanApplicationLimiter,
    landingLeadLimiter,
    loanStatusLimiter,
    resetLoginLimiter,
    loginKey
};
