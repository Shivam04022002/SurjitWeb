# Landing Page Leads — deployment notes

Feature: campaign landing page `/campaign/loan-application` (two-step lead form),
public API `POST /api/landing-leads`, admin API `/api/admin/landing-leads/*`, and
the **Landing Page Leads** page in the CMS.

New leads carry no Aadhaar, PAN or Udyam/GST numbers: only the four documents. Older
leads that stored numbers keep them (encrypted Aadhaar/PAN, masked for `view`).

## 1. Before deploying

1. **`SETTINGS_ENCRYPTION_KEY` must be set in production `backend/.env`** (32+ chars).
   - Without it, submissions are refused with HTTP 503 — nothing is stored in the clear.
   - If it is already set (it encrypts integration secrets today), keep the same value.
   - **It must never change afterwards**: every document (and historical Aadhaar/PAN numbers) are
     encrypted under keys derived from it. Changing it makes existing leads unreadable.
   - Back it up somewhere safe (password manager / secrets store), separately from DB backups.
2. **Choose document storage** (identity documents never go to the public website bucket):
   - **Option A — private disk (default):** documents are stored encrypted under
     `PRIVATE_UPLOADS_DIR` (default `backend/private-uploads/`). Recommended: set
     `PRIVATE_UPLOADS_DIR=/home/ubuntu/surjit-private-uploads` (outside the git checkout and
     outside every nginx root), owned by the PM2 user, mode `700`. Add it to server backups.
   - **Option B — private S3 bucket:** create a *new* bucket with Block Public Access ON,
     no bucket policy granting public read, default encryption on; grant the server's IAM
     user `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject` on it only; set
     `LANDING_LEADS_S3_BUCKET=<bucket>`. Do **not** reuse `AWS_S3_BUCKET_NAME` (public-read).
3. Optional tuning: `LANDING_LEAD_RATE_LIMIT_MAX` (default 10 per IP per hour),
   `LANDING_LEAD_RATE_LIMIT_WINDOW_MS` (default 3600000).
4. Legal/compliance review of: storing Aadhaar numbers and copies (Aadhaar Act / UIDAI
   rules apply to who may store them and how), the consent wording on the form
   (`CONSENT_VERSION = landing-loan-v1`), retention period, and the Privacy Policy text.

## 2. Deploy (same server, same process — no new services)

```bash
# On the EC2 host, after the change is merged to main:
cd /home/ubuntu/SurjitWeb
./deploy.sh                       # backend: pull, restart PM2, health check

# Frontend (website) — the landing page is a route of the same build
cd frontend && npm ci && npm run build
# publish frontend/dist/ to the website's nginx root (as for any frontend release)

# Admin CMS
cd ../admin && npm ci && npm run build
# publish admin/dist/ to the CMS nginx root
```

**Nginx: no change required.** The existing SPA fallback already serves
`https://surjitfinance.com/campaign/loan-application`, and `/api/landing-leads`
is reached on the existing `cms-api.surjitfinance.com` host.

Check nginx `client_max_body_size` on **cms-api**: a submission carries up to 4 × 5 MB
files, so it must be **at least `25m`** (nginx's default is 1 MB, which would reject
uploads with HTTP 413). Verify before deploying:

```bash
sudo nginx -T | grep -n client_max_body_size
```

## 3. After deploying — verification

1. `https://surjitfinance.com/campaign/loan-application` loads (logo, step 1, no site menu).
2. Submit one test application with dummy documents; note the application ID.
3. As Super Admin, open CMS → **Landing Page Leads**: the lead is listed, details open,
   documents preview, status/remarks save. Then mark the test lead as such in remarks.
4. On the server, confirm the files are under the private storage location and are
   encrypted (`head -c 5 <file>` shows `SFLD1`), and that
   `https://cms-api.surjitfinance.com/uploads/...` does not serve them.
5. Grant access: by default only **Super Admin** has this page. Grant `view` or `edit`
   to other roles on **Roles & Permissions** deliberately:
   - `view`: leads and shop photo (historical numbers masked).
   - `edit`: also identity documents, historical Aadhaar/PAN reveal (logged),
     status, remarks, CSV export.

## 4. Rollback

The feature is additive: new collection (`landingpageleads`), new routes, new page.
To roll back, revert the commit and redeploy as usual. Existing leads and encrypted
files remain in place untouched; nothing else depends on them.
