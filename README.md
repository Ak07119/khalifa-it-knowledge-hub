# Khalifa IT Knowledge Hub

Private bilingual IT knowledge and operations portal built on Google Apps Script.

**Status:** V2 implementation in progress. The supplied ZIP is retained as a legacy V1.0.0 reference only; it is not the V2 application.

## Non-negotiable safeguards
- All content is private by default.
- Authorization is enforced server-side on every operation.
- Never run the legacy `setupPortal()` against an existing installation.
- No destructive database reset or replacement.
- Computer records are matched by valid Serial Number only.
- Missing/invalid serials (including `INVALID`) are excluded from inventory imports.
- Imports are additive and historical; absent devices are not deleted.
- GitHub stores source code and documentation, not production user data, credentials, or uploaded knowledge files.

## Planned modules
1. Authentication, roles, sessions, audit logging.
2. Knowledge library, PDF uploads, email-to-PDF, source and attachment preservation.
3. Gmail intake queue, unclassified queue, configurable rules, admin review.
4. Computer inventory, report mapping, preview, serial-based merge, device history.
5. Admin settings, categories, users, rules, retention and operational controls.
6. Staging, migration checks, backup and recovery procedures.

## Deployment warning
The current V1 source uses a custom salted SHA-256 password hash and CacheService sessions. It must be security-reviewed and replaced/hardened before production use. Do not deploy this legacy code as a production-ready V2.
