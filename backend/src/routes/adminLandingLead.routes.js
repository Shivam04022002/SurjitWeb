const express = require('express');
const controller = require('../controllers/landingLead.controller');
const auth = require('../middleware/auth');
const { canView, canEdit } = require('../middleware/permission');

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

router.get('/summary', view, controller.getSummary);
router.get('/export', edit, controller.exportCsv);
router.get('/', view, controller.listLeads);
router.get('/:id', view, controller.getLead);
router.get('/:id/identity', edit, controller.revealIdentity);
router.get('/:id/documents/:type', view, controller.openDocument);
router.patch('/:id/status', edit, controller.updateStatus);
router.patch('/:id/remarks', edit, controller.updateRemarks);

module.exports = router;
