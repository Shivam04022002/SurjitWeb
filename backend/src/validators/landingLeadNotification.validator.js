const { body } = require('express-validator');
const rules = require('../services/email/emailRules');
const { MAX_RECIPIENTS } = require('../services/email/landingLeadNotification.service');

// Landing Page Leads email notification settings. Messages never echo a
// submitted value. The service applies the same rules again when saving.
const saveLandingLeadNotificationValidation = [
    body('enabled')
        .exists().withMessage('Choose whether notifications are on or off').bail()
        .isBoolean({ strict: true }).withMessage('enabled must be true or false'),
    body('recipients')
        .exists().withMessage('Recipients are required').bail()
        .isArray({ max: MAX_RECIPIENTS }).withMessage(`Recipients must be a list of at most ${MAX_RECIPIENTS} addresses`).bail()
        .custom((list, { req }) => {
            const seen = new Set();
            for (const r of list) {
                if (!rules.isEmail(r)) throw new Error('Every recipient must be a valid email address');
                const n = rules.normaliseEmail(r);
                if (seen.has(n)) throw new Error('Each recipient can be listed only once');
                seen.add(n);
            }
            if (req.body.enabled === true && !list.length) throw new Error('Add at least one recipient before turning notifications on');
            return true;
        })
];

module.exports = { saveLandingLeadNotificationValidation };
