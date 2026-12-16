const express = require('express');
const controller = require('../controllers/landingLead.controller');
const { landingLeadLimiter } = require('../middleware/rateLimiters');
const { uploadMiddleware } = require('../services/landingLeads/leadDocuments');

// PUBLIC — mounted at /api/landing-leads.
//
// One route only: submit. There is deliberately no listing, lookup or
// document route here; everything that reads leads lives under
// /api/admin/landing-leads behind authentication and RBAC.

const router = express.Router();

router.post('/', landingLeadLimiter, uploadMiddleware, controller.submitLead);

module.exports = router;
