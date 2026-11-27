/** Server-side authorization helpers. Every public API must call requireRole_(). */
function currentActor_(token) {
  if (!token) throw new Error('Authentication required.');
  const raw = CacheService.getScriptCache().get('kh_session_' + token);
  if (!raw) throw new Error('Session expired. Sign in again.');
  const session = JSON.parse(raw);
  const user = findUser_(session.username);
  if (!user || String(user.active).toUpperCase() !== 'TRUE' || user.role !== session.role) {
    throw new Error('Account inactive or permissions changed. Sign in again.');
  }
  return {username:user.username, role:user.role};
}
function requireRole_(token, allowedRoles) {
  const actor = currentActor_(token);
  if (allowedRoles && !allowedRoles.includes(actor.role)) throw new Error('Insufficient permissions.');
  return actor;
}
function audit_(actor, action, entityType, entityId, beforeValue, afterValue, source) {
  const sh = portalSheet_(KH.SHEETS.AUDIT, KH_HEADERS.AuditLog);
  sh.appendRow([Utilities.getUuid(),new Date(),actor || 'SYSTEM',action,entityType || '',entityId || '',
    beforeValue == null ? '' : JSON.stringify(beforeValue),
    afterValue == null ? '' : JSON.stringify(afterValue),source || 'portal']);
}
function portalSheet_(name, headers) {
  const ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('DATABASE_ID'));
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    if (headers && headers.length) { sh.getRange(1,1,1,headers.length).setValues([headers]); sh.setFrozenRows(1); }
  }
  return sh;
}
/** Additive migration only. Does not clear, rename, or recreate existing sheets/data. */
function migrateV2Additive() {
  const actor = 'SYSTEM-MIGRATION';
  Object.keys(KH_HEADERS).forEach(name => portalSheet_(name, KH_HEADERS[name]));
  const props = PropertiesService.getScriptProperties();
  props.setProperty('KH_SCHEMA_VERSION','2');
  audit_(actor,'SCHEMA_MIGRATION','Portal','v2',null,{schemaVersion:2},'migration');
  return {schemaVersion:2,createdOrVerified:Object.keys(KH_HEADERS)};
}
