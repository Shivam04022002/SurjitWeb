const requiredAlways = [
    'MONGODB_URI',
    'JWT_ACCESS_SECRET',
    'JWT_REFRESH_SECRET',
    'CORS_ORIGIN'
];

const env = {
    NODE_ENV: process.env.NODE_ENV || 'development',
    PORT: parseInt(process.env.PORT || '5000', 10),

    MONGODB_URI: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/surjitfinance_cms',

    JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET || 'default_access_secret',
    JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET || 'default_refresh_secret',
    JWT_ACCESS_EXPIRATION: process.env.JWT_ACCESS_EXPIRATION || '15m',
    JWT_REFRESH_EXPIRATION: process.env.JWT_REFRESH_EXPIRATION || '7d',

    CORS_ORIGIN: process.env.CORS_ORIGIN || 'http://localhost:5173',

    AWS_REGION: process.env.AWS_REGION || 'ap-south-1',
    AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID || '',
    AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY || '',
    AWS_S3_BUCKET_NAME: process.env.AWS_S3_BUCKET_NAME || '',
    AWS_S3_BASE_URL: process.env.AWS_S3_BASE_URL || '',

    BCRYPT_SALT_ROUNDS: parseInt(process.env.BCRYPT_SALT_ROUNDS || '12', 10),

    // General API rate limit (per IP)
    API_RATE_LIMIT_WINDOW_MS: parseInt(process.env.API_RATE_LIMIT_WINDOW_MS || '900000', 10), // 15 min
    API_RATE_LIMIT_MAX: parseInt(process.env.API_RATE_LIMIT_MAX || '1000', 10),

    // Public review submission. Deliberately far tighter than the general API
    // limiter: this is an unauthenticated write that also accepts a file.
    ANALYTICS_RATE_LIMIT_WINDOW_MS: parseInt(process.env.ANALYTICS_RATE_LIMIT_WINDOW_MS || '900000', 10), // 15 min
    ANALYTICS_RATE_LIMIT_MAX: parseInt(process.env.ANALYTICS_RATE_LIMIT_MAX || '300', 10),
    // Calendar days in the analytics dashboard are this zone's days.
    ANALYTICS_TIMEZONE: process.env.ANALYTICS_TIMEZONE || 'Asia/Kolkata',
    LOAN_RATE_LIMIT_WINDOW_MS: parseInt(process.env.LOAN_RATE_LIMIT_WINDOW_MS || '3600000', 10), // 1 hour
    LOAN_RATE_LIMIT_MAX: parseInt(process.env.LOAN_RATE_LIMIT_MAX || '10', 10),
    LOAN_STATUS_RATE_LIMIT_WINDOW_MS: parseInt(process.env.LOAN_STATUS_RATE_LIMIT_WINDOW_MS || '900000', 10), // 15 min
    LOAN_STATUS_RATE_LIMIT_MAX: parseInt(process.env.LOAN_STATUS_RATE_LIMIT_MAX || '30', 10),
    // Campaign landing-page leads: an unauthenticated write carrying four
    // identity/business documents, so it is capped per IP like loan applications.
    LANDING_LEAD_RATE_LIMIT_WINDOW_MS: parseInt(process.env.LANDING_LEAD_RATE_LIMIT_WINDOW_MS || '3600000', 10), // 1 hour
    LANDING_LEAD_RATE_LIMIT_MAX: parseInt(process.env.LANDING_LEAD_RATE_LIMIT_MAX || '10', 10),
    REVIEW_RATE_LIMIT_WINDOW_MS: parseInt(process.env.REVIEW_RATE_LIMIT_WINDOW_MS || '3600000', 10), // 1 hour
    REVIEW_RATE_LIMIT_MAX: parseInt(process.env.REVIEW_RATE_LIMIT_MAX || '5', 10),

    // Login rate limit (per IP + email, failed attempts only)
    AUTH_RATE_LIMIT_WINDOW_MS: parseInt(process.env.AUTH_RATE_LIMIT_WINDOW_MS || '900000', 10), // 15 min
    AUTH_RATE_LIMIT_MAX: parseInt(process.env.AUTH_RATE_LIMIT_MAX || '10', 10),

    // Gemini blog generation. The API key is normally entered in the CMS (API
    // page) and stored encrypted; GEMINI_API_KEY, when set, takes precedence
    // and the CMS then shows it as managed by the server environment.
    GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
    GEMINI_TEXT_MODEL: process.env.GEMINI_TEXT_MODEL || 'gemini-3.6-flash',
    // Featured images (paid: needs Gemini API billing). Nano Banana 2.
    GEMINI_IMAGE_MODEL: process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-image',
    // Kept under nginx's default 60s proxy timeout so a slow model surfaces as
    // a clear error rather than a gateway timeout.
    GEMINI_TIMEOUT_MS: parseInt(process.env.GEMINI_TIMEOUT_MS || '55000', 10),
    // Base delay for retrying a transient Gemini failure (500/503): about this
    // long before the first retry and twice that before the second. Retries
    // share the GEMINI_TIMEOUT_MS budget.
    GEMINI_RETRY_BASE_MS: parseInt(process.env.GEMINI_RETRY_BASE_MS || '1000', 10),
    // Free text models to fall back to, in order, when the API-page model is
    // out of quota (429) or overloaded (500/503 after retries). Comma
    // separated. Empty means no fallback. Never includes image/media models.
    // A list saved on the API page takes precedence; this applies only while
    // none is saved there.
    GEMINI_FALLBACK_TEXT_MODELS: process.env.GEMINI_FALLBACK_TEXT_MODELS || '',
    // How long a model is skipped after a quota error when Google gives no
    // retry delay, and after an overload that retries could not fix.
    GEMINI_QUOTA_COOLDOWN_MS: parseInt(process.env.GEMINI_QUOTA_COOLDOWN_MS || '60000', 10),
    GEMINI_OVERLOAD_COOLDOWN_MS: parseInt(process.env.GEMINI_OVERLOAD_COOLDOWN_MS || '30000', 10),

    // Free featured images from Pexels (https://www.pexels.com/api/). The key
    // is normally saved on the API page (stored encrypted); this is used only
    // while none is saved there. With neither, admins upload images themselves.
    PEXELS_API_KEY: process.env.PEXELS_API_KEY || '',
    GEMINI_RATE_LIMIT_WINDOW_MS: parseInt(process.env.GEMINI_RATE_LIMIT_WINDOW_MS || '3600000', 10), // 1 hour
    GEMINI_RATE_LIMIT_MAX: parseInt(process.env.GEMINI_RATE_LIMIT_MAX || '40', 10),
    // Email Settings: Test Connection and Send Test Email, per admin. Each one
    // reaches Microsoft, and a test email is real mail, so the cap is low.
    EMAIL_TEST_RATE_LIMIT_WINDOW_MS: parseInt(process.env.EMAIL_TEST_RATE_LIMIT_WINDOW_MS || '3600000', 10), // 1 hour
    EMAIL_TEST_RATE_LIMIT_MAX: parseInt(process.env.EMAIL_TEST_RATE_LIMIT_MAX || '20', 10),
    // New-loan-application emails. ADMIN_PANEL_URL is the CMS address
    // (e.g. https://cms.surjitfinance.com); when set, each email links to the
    // Loan Applications page there. Unset, the email carries no link — the
    // server has no other reliable way to know where the CMS is served.
    ADMIN_PANEL_URL: process.env.ADMIN_PANEL_URL || '',
    // Sends per application, counting the first. Only temporary Microsoft
    // failures are retried.
    LOAN_NOTIFICATION_MAX_ATTEMPTS: parseInt(process.env.LOAN_NOTIFICATION_MAX_ATTEMPTS || '3', 10),
    // The same, for new landing-page lead emails.
    LANDING_LEAD_NOTIFICATION_MAX_ATTEMPTS: parseInt(process.env.LANDING_LEAD_NOTIFICATION_MAX_ATTEMPTS || '3', 10),
    // Website analytics location: a local city database in MMDB format
    // (production: DB-IP City Lite; a MaxMind GeoLite2 City file also works).
    // Unset (or a missing file) simply means visits are recorded without a
    // location. No visitor IP is ever stored or sent anywhere.
    GEOIP_CITY_DB_PATH: process.env.GEOIP_CITY_DB_PATH || '',

    // LinkedIn company-page publishing (Share to LinkedIn on the Blogs page).
    //
    // The app credentials, page ID, API version and role check are normally
    // entered on the CMS API Settings page and stored there (the secret
    // encrypted). Each of these variables, when set, takes precedence and the
    // CMS shows that field as managed by the server environment — so a value
    // configured here is never silently overridden from the browser. Empty
    // means "use the CMS setting, or the default" (see
    // services/linkedin/linkedinConfig.service.js).
    LINKEDIN_CLIENT_ID: process.env.LINKEDIN_CLIENT_ID || '',
    LINKEDIN_CLIENT_SECRET: process.env.LINKEDIN_CLIENT_SECRET || '',
    // The numeric ID of the Surjit Finance Company Page (the digits in
    // urn:li:organization:{id}). Posts can only ever be authored as this page.
    LINKEDIN_ORGANIZATION_ID: process.env.LINKEDIN_ORGANIZATION_ID || '',
    // LinkedIn-Version header, YYYYMM (default in the config service).
    LINKEDIN_API_VERSION: process.env.LINKEDIN_API_VERSION || '',
    // Space-separated OAuth scopes; when set, replaces the CMS's role-check
    // switch. w_organization_social is always required.
    LINKEDIN_SCOPES: process.env.LINKEDIN_SCOPES || '',
    // Deployment setting, environment only: this API's own callback address,
    // registered exactly on the LinkedIn app. Never editable from the CMS, so
    // the browser can never choose where LinkedIn sends an authorization code.
    LINKEDIN_REDIRECT_URI: process.env.LINKEDIN_REDIRECT_URI || '',
    LINKEDIN_TIMEOUT_MS: parseInt(process.env.LINKEDIN_TIMEOUT_MS || '20000', 10),
    // After uploading the featured image LinkedIn processes it; the post is
    // created only once it is AVAILABLE. Polls this often, this many times.
    LINKEDIN_IMAGE_POLL_MS: parseInt(process.env.LINKEDIN_IMAGE_POLL_MS || '2000', 10),
    LINKEDIN_IMAGE_POLL_ATTEMPTS: parseInt(process.env.LINKEDIN_IMAGE_POLL_ATTEMPTS || '15', 10),
    LINKEDIN_PUBLISH_RATE_LIMIT_WINDOW_MS: parseInt(process.env.LINKEDIN_PUBLISH_RATE_LIMIT_WINDOW_MS || '3600000', 10), // 1 hour
    LINKEDIN_PUBLISH_RATE_LIMIT_MAX: parseInt(process.env.LINKEDIN_PUBLISH_RATE_LIMIT_MAX || '20', 10),
    // The public website, e.g. https://surjitfinance.com. A blog's canonical
    // address is {PUBLIC_SITE_URL}/blogs/{slug}; sharing is refused while unset.
    PUBLIC_SITE_URL: process.env.PUBLIC_SITE_URL || '',

    // Encrypts integration secrets at rest. Falls back to a key derived from
    // JWT_ACCESS_SECRET, so rotating that secret without setting this one
    // means stored integration keys must be re-entered.
    SETTINGS_ENCRYPTION_KEY: process.env.SETTINGS_ENCRYPTION_KEY || '',

    // Landing-page lead documents (Aadhaar, PAN, shop photo, Udyam/GST) are
    // encrypted by the server and kept in PRIVATE storage only — never in the
    // public uploads bucket or the statically served src/uploads folder.
    //   LANDING_LEADS_S3_BUCKET  a dedicated private bucket (Block Public Access
    //                            on); used when set together with AWS keys.
    //   PRIVATE_UPLOADS_DIR      otherwise, a server directory that nothing
    //                            serves (default: backend/private-uploads).
    LANDING_LEADS_S3_BUCKET: process.env.LANDING_LEADS_S3_BUCKET || '',
    PRIVATE_UPLOADS_DIR: process.env.PRIVATE_UPLOADS_DIR || '',

    SUPER_ADMIN_EMAIL:process.env.SUPER_ADMIN_EMAIL || 'admin@surjitfinance.com',
    SUPER_ADMIN_PASSWORD: process.env.SUPER_ADMIN_PASSWORD || 'Admin@123'
};

const validateEnv = () => {
    const missing = requiredAlways.filter((key) => !env[key] || env[key].trim() === '');
    if (missing.length > 0) {
        throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
    }

    if (env.NODE_ENV === 'production') {
        const weakSecrets = [];
        if (env.JWT_ACCESS_SECRET === 'default_access_secret') weakSecrets.push('JWT_ACCESS_SECRET');
        if (env.JWT_REFRESH_SECRET === 'default_refresh_secret') weakSecrets.push('JWT_REFRESH_SECRET');
        if (weakSecrets.length > 0) {
            throw new Error(`Production requires strong JWT secrets. Update: ${weakSecrets.join(', ')}`);
        }
    }
};

validateEnv();

module.exports = env;
