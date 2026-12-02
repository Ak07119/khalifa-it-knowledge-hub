function db_(){ const id=PropertiesService.getScriptProperties().getProperty('KH_DB_ID'); if(!id) throw new Error('Project is not initialized. Run setupProject().'); return SpreadsheetApp.openById(id); }
function headers_(){ return {
Users:['userId','email','displayName','role','passwordSalt','passwordHash','active','mustChangePassword','createdAt','lastLogin','jobTitle','department','aboutMe','photoUrl','language','photoDriveId'],
Settings:['key','value','updatedAt'],
KnowledgeContent:['contentId','title','category','summary','body','visibility','driveFileId','fileName','mimeType','createdBy','createdAt','updatedAt','status'],
ComputerInventory:['serialNumber','computerName','ipAddress','currentUser','currentUserDisplayName','adPath','macAddress','ram','model','manufacturer','os','osName','osRelease','osArchitecture','adLastLogon','online','lastScan','firstSeen','lastUpdated','sourceReport'],
DiskInventory:['diskKey','serialNumber','computerName','physicalType','model','diskSerial','sizeGB','smartStatus','healthStatus','healthPercent','temperature','driveLetter','lastScan','sourceReport','active'],
SoftwareInventory:['softwareKey','serialNumber','computerName','name','version','scanDate','lastSeen','presentInLatest','sourceReport'],
BitLockerData:['recordId','serialNumber','computerName','currentUser','displayName','keyProtectorId','recoveryPassword','scanDate','sourceReport','lastUpdated'],
ImportHistory:['importId','messageId','attachmentName','reportFamily','ruleId','status','rowsRead','rowsMerged','exceptions','processedAt','driveFileId'],
PDQRules:['ruleId','name','enabled','sender','subjectMode','subjectPattern','attachmentRegex','reportFamily','headerRow','serialColumn','columnMapJson','groupHeaderMode','notes','createdAt','updatedAt'],
ProcessedEmails:['messageId','attachmentKey','status','processedAt','ruleId','attachmentName'],
AuditLog:['auditId','timestamp','actorEmail','action','entityType','entityId','details'],
ImportExceptions:['exceptionId','messageId','attachmentName','reportFamily','computerName','serialNumber','reason','createdAt','resolved'],
StoredFiles:['fileId','contentId','driveFileId','fileName','mimeType','visibility','uploadedBy','createdAt'],
DriveSpace:['recordId','serialNumber','computerName','driveLetter','totalGB','freeGB','freePercent','scanDate','sourceReport'],
WindowsDetails:['recordId','serialNumber','computerName','osName','release','architecture','installedKeyText','scanDate','sourceReport'],
ComputerNameHistory:['historyId','serialNumber','oldName','newName','changedAt','sourceReport'],
AggregateReports:['recordId','reportFamily','itemName','itemVersion','publisher','computerCount','sourceReport','importedAt']
}; }
function setupProject(){
 const props=PropertiesService.getScriptProperties();
 if(props.getProperty('KH_DB_ID')) throw new Error('Already initialized. Setup is intentionally non-destructive and will not recreate database.');
 const ss=SpreadsheetApp.create(KH.NAME+' Database');
 Object.entries(headers_()).forEach(([name,heads])=>{const sh=ss.insertSheet(name); sh.getRange(1,1,1,heads.length).setValues([heads]); sh.setFrozenRows(1); sh.getRange(1,1,1,heads.length).setFontWeight('bold');});
 const first=ss.getSheets()[0]; if(first.getName()==='Sheet1') ss.deleteSheet(first);
 const root=DriveApp.createFolder(KH.NAME+' Private Storage');
 const archive=root.createFolder('PDQ Email Archive');
 const content=root.createFolder('Knowledge Content');
 const propsMap={KH_DB_ID:ss.getId(),KH_ROOT_FOLDER_ID:root.getId(),KH_ARCHIVE_FOLDER_ID:archive.getId(),KH_CONTENT_FOLDER_ID:content.getId(),KH_INITIALIZED_AT:new Date().toISOString()};
 Object.entries(propsMap).forEach(([k,v])=>props.setProperty(k,v));
 setSetting_('sessionIdleMinutes',KH.SESSION_IDLE_MINUTES);
 setSetting_('gmailScanMinutes',KH.GMAIL_SCAN_MINUTES);
 setSetting_('gmailSender',KH.DEFAULT_SENDER);
 setSetting_('ownerMailbox',KH.OWNER_MAILBOX);
 setSetting_('defaultVisibility',KH.PRIVATE);
 audit_('SYSTEM','SETUP','Project','initialized',{spreadsheetId:ss.getId()});
 Logger.log('Database: '+ss.getUrl());
 Logger.log('Private Drive folder: https://drive.google.com/drive/folders/'+root.getId());
}
function setSetting_(key,value){ const sh=db_().getSheetByName(KH.SHEETS.SETTINGS); const rows=sh.getDataRange().getValues(); const i=rows.findIndex((r,n)=>n>0&&r[0]===key); const row=[key,String(value),new Date()]; if(i>0) sh.getRange(i+1,1,1,3).setValues([row]); else sh.appendRow(row); }
function getSetting_(key,def){ const sh=db_().getSheetByName(KH.SHEETS.SETTINGS); const rows=sh.getDataRange().getValues(); for(let i=1;i<rows.length;i++) if(rows[i][0]===key) return rows[i][1]; return def; }
function rows_(sheetName){const v=db_().getSheetByName(sheetName).getDataRange().getValues(); if(v.length<2)return []; const h=v[0]; return v.slice(1).filter(r=>r.some(x=>x!==''&&x!==null)).map(r=>Object.fromEntries(h.map((k,i)=>[k,r[i]])));}
function appendObject_(sheetName,obj){const sh=db_().getSheetByName(sheetName); const h=sh.getRange(1,1,1,sh.getLastColumn()).getValues()[0]; sh.appendRow(h.map(k=>obj[k]===undefined?'':obj[k]));}
function upsertBy_(sheetName,keyField,obj){const sh=db_().getSheetByName(sheetName), v=sh.getDataRange().getValues(), h=v[0], ix=h.indexOf(keyField); if(ix<0)throw new Error('Key column missing'); const row=h.map(k=>obj[k]===undefined?'':obj[k]); for(let i=1;i<v.length;i++){if(String(v[i][ix])===String(obj[keyField])){sh.getRange(i+1,1,1,h.length).setValues([row]);return;}} sh.appendRow(row);}
function audit_(actor,action,type,id,details){try{appendObject_(KH.SHEETS.AUDIT,{auditId:Utilities.getUuid(),timestamp:new Date(),actorEmail:actor||'SYSTEM',action,entityType:type,entityId:id,details:JSON.stringify(details||{})});}catch(e){console.error(e);}}
function getDbInfo_(){return {spreadsheetId:PropertiesService.getScriptProperties().getProperty('KH_DB_ID')};}

/** Non-destructive schema guard used by authentication bootstrap.
 * It never creates, clears, or recreates the production database.
 */
function ensureSchema_(){
  const ss=db_();
  const required=headers_();
  const missing=[];
  Object.keys(required).forEach(name=>{
    const sh=ss.getSheetByName(name);
    if(!sh){missing.push(name);return;}
    const width=Math.max(1,sh.getLastColumn());
    const actual=sh.getRange(1,1,1,width).getValues()[0].map(String);
    const absent=required[name].filter(h=>actual.indexOf(h)<0);
    if(absent.length)missing.push(name+' (missing columns: '+absent.join(', ')+')');
  });
  if(missing.length)throw new Error('Database schema check failed; no changes were made. Missing: '+missing.join('; '));
  return true;
}
