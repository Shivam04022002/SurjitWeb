require('dotenv').config();
const app = require('./app');
const connectDB = require('./src/config/db');
const logger = require('./src/utils/logger');
const { seedSuperAdmin } = require('./src/utils/seed');
const { ensureSystemRoles } = require('./src/services/role.service');
const geminiPlanScheduler = require('./src/jobs/geminiPlanScheduler');
const loanNotificationScheduler = require('./src/jobs/loanNotificationScheduler');
const landingLeadNotificationScheduler = require('./src/jobs/landingLeadNotificationScheduler');

const PORT = process.env.PORT || 5000;

const startServer = async () => {
    try {
        await connectDB();
        await seedSuperAdmin();
        // Creates the roles the CMS ships with if they are missing and repairs
        // Super Admin's reach. It never deletes, renames or overwrites a role
        // an administrator has adjusted, so it is safe on every boot.
        await ensureSystemRoles();

        app.listen(PORT, () => {
            logger.info(`Server running on port ${PORT} in ${process.env.NODE_ENV} mode`);
        });

        // Generates the blogs a monthly plan has scheduled for today. Started
        // with the server rather than as a separate process, because PM2 runs
        // this application as a single instance; the row claim would keep it
        // correct even if that changed.
        geminiPlanScheduler.start();

        // Retries for new-loan-application emails, and any queued just before
        // a restart. The first send of each happens at submission.
        loanNotificationScheduler.start();

        // The same for new landing-page lead emails.
        landingLeadNotificationScheduler.start();
    } catch (error) {
        logger.error('Failed to start server:', error);
        process.exit(1);
    }
};

startServer();
