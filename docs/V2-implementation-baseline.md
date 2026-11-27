# V2 Implementation Baseline

## Confirmed product decisions
- Product name: **Khalifa IT Knowledge Hub**.
- Subtitle: **Information Technology Knowledge & Solutions Portal**.
- Dark navy / neon cyan visual direction; bilingual Arabic and English; RTL/LTR.
- All content private at launch. Public publishing remains disabled until explicit administrator approval.
- Google Apps Script is the application runtime; Google Sheets/Drive are the data and file stores.
- GitHub private repository is source control only, not the production database or file repository.

## Knowledge Share
- Support direct PDF uploads and email-source uploads.
- Preserve source email, attachments, metadata, and generated PDF as linked assets.
- Stage incoming mail in Pending Review; unmatched mail goes to Unclassified Inbox.
- Suggest categories only; never auto-publish or silently finalize classification.
- Deduplicate by Gmail Message ID and attachment hash.
- Make intake rules configurable in the Admin UI.
- Quarantine unsupported or risky file types; never execute uploaded files.

## Computer Inventory
- Valid Serial Number is the sole identity/matching key.
- Ignore blank, missing, invalid, and literal INVALID serial numbers entirely.
- Never fall back to hostname matching.
- Flag duplicate serial rows for review.
- Preserve raw reports, import logs, source column names, timestamps, old values, and user/hostname history.
- Missing fields in later reports must not erase populated values.
- New imports update/add records; never delete devices.
- Devices absent from a report remain in the database and are marked not seen in that import.
- Provide configurable column mapping and a preview before commit.

## Security and operations
- Server-side role enforcement for every API.
- Roles: ADMIN, CONTRIBUTOR, VIEWER, with explicit permissions.
- Audit log records actor, timestamp, action, and before/after values where appropriate.
- Separate backups for source code, Sheets database, and Drive files.
- Staging environment and migration validation before production.
- Code restore must never overwrite production data.
- All schema changes must be additive and migration-safe.
- Never run legacy setupPortal() on an initialized project.

## Current known baseline gaps (from supplied V1.0.0 archive)
- No computer inventory module.
- No Gmail polling/intake engine or configurable intake rules.
- No attachments catalog/relationship model.
- No Pending Review or Unclassified Inbox workflow.
- No admin settings/rules UI, audit log, staging, or backup workflow.
- Existing authentication uses salted SHA-256 rather than a password-specific KDF.
- CacheService-backed sessions can expire on cache eviction.
- Email parser is intentionally basic; MSG is archived but not parsed to a complete PDF.
- PDF download behavior needs review to ensure authenticated access without exposing Drive files.

## Release acceptance criteria
A release is not production-ready until:
1. Syntax and automated tests pass.
2. Existing database IDs and stored files remain unchanged.
3. Migration is tested against a copy of the database.
4. Every API checks session and role server-side.
5. All content defaults to PRIVATE.
6. Inventory tests prove invalid serials are ignored and hostname matching is never used.
7. Import tests prove no data loss, no deletions, and historical values are retained.
8. Email tests cover duplicate messages, attachments, unmatched rules, and review workflow.
9. Backup and restore are tested independently for code, database, and Drive files.
