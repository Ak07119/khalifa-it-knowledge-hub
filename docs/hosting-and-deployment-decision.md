# Hosting and deployment decision

## Confirmed
- Hosting owner: user's personal Gmail account.
- Runtime: Google Apps Script Web App.
- Database: Google Sheets owned by the same account.
- File storage: private Google Drive folders owned by the same account.
- Mail intake: Gmail label/rule-based intake configured later from the portal and Gmail.
- Source control: private GitHub repository only; never store production records, attachments, credentials, session tokens, or exported reports in GitHub.

## Deployment strategy
- Continue the existing Apps Script project and existing Web App deployment.
- Preserve the current deployment URL where possible by creating a new version of the existing deployment.
- Do not create a second production Apps Script project.
- Do not run the legacy setupPortal() function again.
- Do not reset, clear, or recreate the existing spreadsheet or Drive storage.
- Before schema changes, back up the existing spreadsheet and Drive folder; apply additive migrations only.
- Use synthetic test records until authentication, authorization, import, file access, and restore tests pass.

## Operational safeguards
- Drive files and folders remain private; never use public link sharing for portal assets.
- Each server-side endpoint validates the session and role.
- Admin-only operations include user/rule/settings changes and inventory import commits.
- All new knowledge records default to PRIVATE.
- Gmail intake stages messages for human review; it never publishes automatically.
- Personal Gmail and Apps Script quotas are monitored; large reports and attachments must be processed in bounded batches.
- Production deployment is not considered complete until tested with the actual owner account and a non-admin test account.
