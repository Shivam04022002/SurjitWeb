// The public landing-page submission is rate limited per IP. A separate file
// (its own process) so the limit can be set low without affecting other suites.
//
//   npm test

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://placeholder';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-for-landing-rate';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-for-landing-rate';
process.env.CORS_ORIGIN = 'http://localhost:5173';
process.env.LANDING_LEAD_RATE_LIMIT_MAX = '2';
process.env.SETTINGS_ENCRYPTION_KEY = 'test-settings-encryption-key-0123456789abcdef';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const app = require('../app');
const logger = require('../src/utils/logger');

for (const level of ['info', 'warn', 'error', 'debug']) logger[level] = () => {};

let server;
let baseUrl;

before(async () => {
    server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => server?.close());

test('the third submission from one IP within the window is refused with 429', async () => {
    // Empty submissions: each fails validation (400) but still counts, which is
    // the point — probing the endpoint spends the budget too.
    const statuses = [];
    for (let i = 0; i < 3; i += 1) {
        const res = await fetch(`${baseUrl}/api/landing-leads`, { method: 'POST', body: new FormData() });
        statuses.push(res.status);
    }
    assert.deepEqual(statuses, [400, 400, 429]);
});
