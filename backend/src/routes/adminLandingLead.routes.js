const express = require('express');
const controller = require('../controllers/landingLead.controller');
const auth = require('../middleware/auth');
const { canView, canEdit } = require('../middleware/permission');
const validate = require('../middleware/validate');
const { emailTestLimiter } = require('../middleware/rateLimiters');
const notificationController = require('../controllers/landingLeadNotification.controller');
const { saveLandingLeadNotificationValidation } = require('../validators/landingLeadNotification.validator');

// ADMIN — mounted at /api/admin/landing-leads. Every route signs in first and
// then checks the Landing Page Leads permission (see constants/permissions):
//
//   view   summary, list, detail (identity numbers masked), shop photo
//   edit   + full Aadhaar/PAN, identity documents, status, remarks, CSV
//
// The document route re-checks EDIT itself for the sensitive document types.

const router = express.Router();

const view = [auth, canView('landingLeads')];
const edit = [auth, canEdit('landingLeads')];

// Email notifications for new leads: recipients, on/off and a test email.
// EDIT only, including reading (the staff addresses are not needed to review
// leads). Registered before '/:id' so the path is never read as a lead id.
// The test email is real mail, so it shares the email test rate limit.
router.get('/notification-settings', edit, notificationController.getSettings);
router.put('/notification-settings', edit, saveLandingLeadNotificationValidation, validate, notificationController.saveSettings);
router.post('/notification-settings/test', edit, emailTestLimiter, notificationController.sendTestEmail);

router.get('/summary', view, controller.getSummary);
router.get('/export', edit, controller.exportCsv);
router.get('/', view, controller.listLeads);
router.get('/:id', view, controller.getLead);
router.get('/:id/identity', edit, controller.revealIdentity);
router.get('/:id/documents/:type', view, controller.openDocument);
router.patch('/:id/status', edit, controller.updateStatus);
router.patch('/:id/remarks', edit, controller.updateRemarks);

module.exports = router;
