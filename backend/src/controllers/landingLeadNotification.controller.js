const notifications = require('../services/email/landingLeadNotification.service');
const { sendSuccess } = require('../utils/response');
const asyncHandler = require('../utils/asyncHandler');

// Landing Page Leads → Email Notifications. Every route needs Landing Page
// Leads EDIT (see adminLandingLead.routes). Responses carry the recipients,
// the on/off switch, whether email sending is set up (yes/no) and the last
// test result — never the provider, sender credentials or any secret.

const getSettings = asyncHandler(async (req, res) => {
    const settings = await notifications.publicSettings();
    return sendSuccess(res, 'Notification settings fetched', { settings });
});

const saveSettings = asyncHandler(async (req, res) => {
    const settings = await notifications.saveSettings(
        { enabled: req.body.enabled, recipients: req.body.recipients },
        req.user._id
    );
    return sendSuccess(res, 'Notification settings saved', { settings });
});

// A failed send is a result, not an error: the page reads result.ok.
const sendTestEmail = asyncHandler(async (req, res) => {
    const result = await notifications.sendTestEmail(req.user);
    const settings = await notifications.publicSettings();
    return sendSuccess(res, result.ok ? 'Test email sent' : 'Test email failed', { result, settings });
});

module.exports = { getSettings, saveSettings, sendTestEmail };
