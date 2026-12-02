function jsonOut_(obj){return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);}
function doGet(){return jsonOut_({ok:true,service:KH.NAME,message:'API is running. The UI is hosted on GitHub Pages.'});}
function doPost(e){
  try{
    const raw=e&&e.postData&&e.postData.contents?e.postData.contents:'';
    const req=JSON.parse(raw||'{}');
    const data=apiDispatch(req.fn,req.args);
    return jsonOut_({ok:true,data:data});
  }catch(err){
    return jsonOut_({ok:false,error:String(err&&err.message?err.message:err)});
  }
}
function apiLogin(email,password){return login(email,password);}
function apiLogout(token){return logout(token);}
function apiChangePassword(token,oldPass,newPass){return changeOwnPassword(token,oldPass,newPass);}
function apiPublicHome(){
 const content=rows_(KH.SHEETS.CONTENT).filter(c=>c.status==='ACTIVE'&&c.visibility===KH.PUBLIC).slice(-8).reverse().map(publicContent_);
 return {name:KH.NAME,subtitle:KH.SUBTITLE,content,stats:{articles:content.length}};
}
function publicContent_(c){return {contentId:c.contentId,title:c.title,category:c.category,summary:c.summary,body:c.body||'',visibility:c.visibility||KH.PRIVATE,createdAt:c.createdAt,fileId:(rows_(KH.SHEETS.FILES).find(f=>f.contentId===c.contentId)||{}).fileId||''};}
function toClientSafeValue_(value) {
  if (value === undefined) return null;
  if (value === null) return null;
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return '';
    return Utilities.formatDate(value, Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm:ss");
  }
  if (Array.isArray(value)) return value.map(toClientSafeValue_);
  if (typeof value === 'number' && !isFinite(value)) return null;
  if (value && typeof value === 'object') {
    const out = {};
    Object.keys(value).forEach(key => {
      if (typeof value[key] !== 'function') out[key] = toClientSafeValue_(value[key]);
    });
    return out;
  }
  return value;
}

function apiBootstrap(token) {
  const u = validateSession_(token);
  if (!u) throw new Error('Session user could not be loaded. Please sign in again.');

  const content = rows_(KH.SHEETS.CONTENT).filter(c => c.status === 'ACTIVE');
  const history = rows_(KH.SHEETS.HISTORY);
  const rules = rows_(KH.SHEETS.RULES);
  const users = rows_(KH.SHEETS.USERS);
  const apps = rows_(KH.SHEETS.APPS);
  const disks = rows_(KH.SHEETS.DISKS);
  const deviceSheet = db_().getSheetByName(KH.SHEETS.DEVICES);
  if (!deviceSheet) throw new Error('ComputerInventory sheet was not found.');
  const deviceCount = Math.max(0, deviceSheet.getLastRow() - 1);

  const result = {
    profile: profileSafe_(u),
    stats: {
      devices: deviceCount,
      content: content.length,
      public: content.filter(x => x.visibility === KH.PUBLIC).length,
      private: content.filter(x => x.visibility === KH.PRIVATE).length,
      users: users.length,
      imports: history.length,
      apps: apps.length,
      disks: disks.length
    },
    recentImports: history.slice(-6).reverse(),
    recentContent: content.slice(-6).reverse().map(publicContent_),
    system: {
      gmailRules: rules.filter(x => String(x.enabled) === 'true').length,
      sessionMinutes: 15,
      scanMinutes: 60
    }
  };
  return toClientSafeValue_(result);
}
function profileSafe_(u){return {email:u.email,displayName:u.displayName,role:u.role,mustChangePassword:String(u.mustChangePassword)==='true',jobTitle:u.jobTitle||'IT Support Senior Supervisor',department:u.department||'Xceed Contact Center',aboutMe:u.aboutMe||'',photoUrl:u.photoUrl||'',language:u.language||'en',hasPhoto:!!u.photoDriveId};}
function apiPublicListContent(){return rows_(KH.SHEETS.CONTENT).filter(c=>c.status==='ACTIVE'&&c.visibility===KH.PUBLIC).map(publicContent_);}
function apiListContent(token){const u=validateSession_(token);if(String(u.mustChangePassword)==='true')throw new Error('Change your temporary password first.');return rows_(KH.SHEETS.CONTENT).filter(c=>c.status==='ACTIVE').map(publicContent_);}
function apiCreateContent(token,data){const u=requireRole_(token,['ADMIN','CONTRIBUTOR']);if(!data||!String(data.title||'').trim())throw new Error('Title is required.');const vis=data.visibility==='PUBLIC'&&u.role==='ADMIN'?KH.PUBLIC:KH.PRIVATE;const folder=DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('KH_CONTENT_FOLDER_ID'));let fileId='';if(data.fileBase64){const bytes=Utilities.base64Decode(data.fileBase64);if(bytes.length>5*1024*1024)throw new Error('Attachment exceeds 5 MB.');const blob=Utilities.newBlob(bytes,data.mimeType||'application/octet-stream',data.fileName||'attachment');fileId=folder.createFile(blob).getId();}const id=Utilities.getUuid();appendObject_(KH.SHEETS.CONTENT,{contentId:id,title:String(data.title).slice(0,180),category:data.category||'General',summary:data.summary||'',body:data.body||'',visibility:vis,driveFileId:fileId,fileName:data.fileName||'',mimeType:data.mimeType||'',createdBy:u.email,createdAt:new Date(),updatedAt:new Date(),status:'ACTIVE'});if(fileId)appendObject_(KH.SHEETS.FILES,{fileId:Utilities.getUuid(),contentId:id,driveFileId:fileId,fileName:data.fileName,mimeType:data.mimeType,visibility:vis,uploadedBy:u.email,createdAt:new Date()});audit_(u.email,'CONTENT_CREATE','KnowledgeContent',id,{visibility:vis});return {contentId:id,visibility:vis};}
function apiUpdateContent(token,id,data){const u=requireRole_(token,['ADMIN','CONTRIBUTOR']);const c=rows_(KH.SHEETS.CONTENT).find(x=>x.contentId===id);if(!c)throw new Error('Content not found');if(u.role!=='ADMIN'&&c.createdBy!==u.email)throw new Error('You can edit only your own content.');c.title=data.title||c.title;c.category=data.category||c.category;c.summary=data.summary||'';c.body=data.body||'';if(u.role==='ADMIN'&&(data.visibility==='PUBLIC'||data.visibility==='PRIVATE'))c.visibility=data.visibility;c.updatedAt=new Date();upsertBy_(KH.SHEETS.CONTENT,'contentId',c);rows_(KH.SHEETS.FILES).filter(f=>f.contentId===id).forEach(f=>{f.visibility=c.visibility;upsertBy_(KH.SHEETS.FILES,'fileId',f)});audit_(u.email,'CONTENT_UPDATE','KnowledgeContent',id,{});return true;}
function apiDeleteContent(token,id){const u=requireRole_(token,['ADMIN','CONTRIBUTOR']);const c=rows_(KH.SHEETS.CONTENT).find(x=>x.contentId===id);if(!c)throw new Error('Content not found');if(u.role!=='ADMIN'&&c.createdBy!==u.email)throw new Error('You can delete only your own content.');c.status='DELETED';c.updatedAt=new Date();upsertBy_(KH.SHEETS.CONTENT,'contentId',c);audit_(u.email,'CONTENT_DELETE','KnowledgeContent',id,{});return true;}
function apiSetContentVisibility(token,id,visibility){const u=requireRole_(token,['ADMIN']);const c=rows_(KH.SHEETS.CONTENT).find(x=>x.contentId===id);if(!c)throw new Error('Content not found');if(visibility!==KH.PUBLIC&&visibility!==KH.PRIVATE)throw new Error('Invalid visibility');c.visibility=visibility;c.updatedAt=new Date();upsertBy_(KH.SHEETS.CONTENT,'contentId',c);rows_(KH.SHEETS.FILES).filter(f=>f.contentId===id).forEach(f=>{f.visibility=visibility;upsertBy_(KH.SHEETS.FILES,'fileId',f)});audit_(u.email,'VISIBILITY_CHANGE','KnowledgeContent',id,{visibility});return true;}
function apiGetFile(token,id){let u=null;if(token)u=validateSession_(token);const f=rows_(KH.SHEETS.FILES).find(x=>x.fileId===id);if(!f)throw new Error('File not found');const c=rows_(KH.SHEETS.CONTENT).find(x=>x.contentId===f.contentId&&x.status==='ACTIVE');if(!c)throw new Error('Content unavailable');if(c.visibility!==KH.PUBLIC&&!u)throw new Error('Authentication required');if(c.visibility!==KH.PUBLIC&&String(u.mustChangePassword)==='true')throw new Error('Change your temporary password first');if(c.visibility!==KH.PUBLIC)audit_(u.email,'PRIVATE_FILE_VIEW','File',id,{contentId:c.contentId});const blob=DriveApp.getFileById(f.driveFileId).getBlob();return {name:f.fileName,mimeType:f.mimeType,base64:Utilities.base64Encode(blob.getBytes())};}
function apiListDevices(token,q){requireRole_(token,['ADMIN','CONTRIBUTOR','VIEWER']);q=String(q||'').toLowerCase();return rows_(KH.SHEETS.DEVICES).filter(d=>!q||[d.serialNumber,d.computerName,d.model,d.currentUser,d.ipAddress].join(' ').toLowerCase().includes(q)).slice(0,250);}
function apiGetDevice(token,serial){const u=requireRole_(token,['ADMIN','CONTRIBUTOR','VIEWER']);const d=rows_(KH.SHEETS.DEVICES).find(x=>x.serialNumber===serial);if(!d)throw new Error('Device not found');const disks=rows_(KH.SHEETS.DISKS).filter(x=>x.serialNumber===serial),apps=rows_(KH.SHEETS.APPS).filter(x=>x.serialNumber===serial),bit=u.role==='ADMIN'?rows_(KH.SHEETS.BITLOCKER).filter(x=>x.serialNumber===serial):[],drive=rows_(KH.SHEETS.DRIVE).filter(x=>x.serialNumber===serial),win=rows_(KH.SHEETS.WINDOWS).filter(x=>x.serialNumber===serial);audit_(u.email,'DEVICE_PROFILE_VIEW','Computer',serial,{});if(bit.length)audit_(u.email,'BITLOCKER_DATA_VIEW','Computer',serial,{records:bit.length});return {device:d,disks,apps,bitlocker:bit,bitlockerRestricted:u.role!=='ADMIN',driveSpace:drive,windows:win};}
function apiAdminUsers(token){requireRole_(token,['ADMIN']);return rows_(KH.SHEETS.USERS).map(u=>({email:u.email,displayName:u.displayName,role:u.role,active:String(u.active)==='true',lastLogin:u.lastLogin,mustChangePassword:String(u.mustChangePassword)==='true'}));}
function apiAdminAddUser(token,email,name,role,password){return adminAddUser(token,email,name,role,password);}
function apiAdminSetUserActive(token,email,active){return adminSetUserActive(token,email,active);}
function apiAdminRules(token){requireRole_(token,['ADMIN']);return rows_(KH.SHEETS.RULES);}
function apiAdminHistory(token){requireRole_(token,['ADMIN']);return rows_(KH.SHEETS.HISTORY).slice(-200).reverse();}
function apiAdminAudit(token){requireRole_(token,['ADMIN']);return rows_(KH.SHEETS.AUDIT).slice(-200).reverse();}
function apiAddRule(token,r){const u=requireRole_(token,['ADMIN']);if(!r.name||!r.subjectPattern||!r.attachmentRegex)throw new Error('Rule name, subject and attachment pattern are required.');const id=Utilities.getUuid();appendObject_(KH.SHEETS.RULES,{ruleId:id,name:r.name,enabled:r.enabled!==false,sender:r.sender||getSetting_('gmailSender',KH.DEFAULT_SENDER),subjectMode:r.subjectMode||'CONTAINS',subjectPattern:r.subjectPattern,attachmentRegex:r.attachmentRegex,reportFamily:r.reportFamily||'ARCHIVE_ONLY',headerRow:Number(r.headerRow||1),serialColumn:r.serialColumn||'Serial',columnMapJson:r.columnMapJson||'{}',groupHeaderMode:r.groupHeaderMode||'',notes:r.notes||'',createdAt:new Date(),updatedAt:new Date()});audit_(u.email,'PDQ_RULE_CREATE','PDQRule',id,{});return id;}
function apiToggleRule(token,id,enabled){const u=requireRole_(token,['ADMIN']);const r=rows_(KH.SHEETS.RULES).find(x=>x.ruleId===id);if(!r)throw new Error('Rule not found');r.enabled=!!enabled;r.updatedAt=new Date();upsertBy_(KH.SHEETS.RULES,'ruleId',r);audit_(u.email,'PDQ_RULE_TOGGLE','PDQRule',id,{enabled});return true;}
function apiUpdateRule(token,id,r){
 const u=requireRole_(token,['ADMIN']);
 if(!r||!String(r.name||'').trim()||!String(r.subjectPattern||'').trim()||!String(r.attachmentRegex||'').trim())throw new Error('Rule name, subject and attachment pattern are required.');
 try{new RegExp(r.attachmentRegex,'i');}catch(e){throw new Error('Invalid attachment filename regular expression.');}
 const current=rows_(KH.SHEETS.RULES).find(x=>String(x.ruleId)===String(id));if(!current)throw new Error('Rule not found.');
 const allowed=['ARCHIVE_ONLY','MASTER','APPLICATIONS_GROUPED','BITLOCKER','DISK','DISK_HEALTH','WINDOWS_KEY','DRIVE_SPACE'];if(!allowed.includes(r.reportFamily))throw new Error('Invalid report family.');
 current.name=String(r.name).trim().slice(0,120);current.sender=String(r.sender||'').trim();current.subjectMode=r.subjectMode==='EXACT'?'EXACT':'CONTAINS';current.subjectPattern=String(r.subjectPattern).trim();current.attachmentRegex=String(r.attachmentRegex).trim();current.reportFamily=r.reportFamily;current.headerRow=Math.max(1,Number(r.headerRow)||1);current.columnMapJson=String(r.columnMapJson||'{}');JSON.parse(current.columnMapJson);current.updatedAt=new Date();
 upsertBy_(KH.SHEETS.RULES,'ruleId',current);audit_(u.email,'PDQ_RULE_UPDATE','PDQRule',id,{reportFamily:current.reportFamily});return true;
}
function apiDeleteRule(token,id){
 const u=requireRole_(token,['ADMIN']),sh=db_().getSheetByName(KH.SHEETS.RULES);if(!sh)throw new Error('Rules sheet not found.');
 const values=sh.getDataRange().getValues();if(!values.length)return false;const ix=values[0].indexOf('ruleId');if(ix<0)throw new Error('Rules sheet is missing ruleId column.');
 for(let i=values.length-1;i>=1;i--)if(String(values[i][ix])===String(id)){const ni=values[0].indexOf('name'),ruleName=ni>=0?values[i][ni]:'';sh.deleteRow(i+1);audit_(u.email,'PDQ_RULE_DELETE','PDQRule',id,{name:ruleName});return true;}
 throw new Error('Rule not found.');
}
function apiRunEmailScan(token){const u=requireRole_(token,['ADMIN']);const result=scanPdqMailbox({manual:true});audit_(u.email,'PDQ_EMAIL_SCAN_MANUAL','GmailMailbox','RunNow',result||{});return result||{scannedThreads:0,matchedAttachments:0,processed:0,skipped:0,errors:0};}

function apiSaveProfile(token,data){const u=validateSession_(token);const live=rows_(KH.SHEETS.USERS).find(x=>x.userId===u.userId);['displayName','jobTitle','department','aboutMe','photoUrl','language'].forEach(k=>{if(data[k]!==undefined)live[k]=String(data[k]).slice(0,k==='aboutMe'?3000:500)});upsertBy_(KH.SHEETS.USERS,'userId',live);audit_(u.email,'PROFILE_UPDATE','User',u.userId,{});return profileSafe_(live);}
function apiSaveBranding(token,data){const u=requireRole_(token,['ADMIN']);['portalTitle','portalSubtitle','logoData','themeAccent'].forEach(k=>{if(data[k]!==undefined)setSetting_(k,data[k]);});audit_(u.email,'BRANDING_UPDATE','Settings','branding',{});return true;}
function apiGetSettings(token){requireRole_(token,['ADMIN']);return {portalTitle:getSetting_('portalTitle',KH.NAME+' V2.0'),portalSubtitle:getSetting_('portalSubtitle',KH.SUBTITLE),themeAccent:getSetting_('themeAccent','#00d9ff'),gmailSender:getSetting_('gmailSender',KH.DEFAULT_SENDER),sessionIdleMinutes:15,gmailScanMinutes:60};}
function apiAdminStats(token){return apiBootstrap(token).stats;}

function apiUploadProfilePhoto(token,b64,mime,name){const u=validateSession_(token);if(!/^image\/(png|jpeg|webp)$/.test(mime))throw new Error('Only PNG, JPEG or WebP images are allowed.');const bytes=Utilities.base64Decode(b64);if(bytes.length>2*1024*1024)throw new Error('Image exceeds 2 MB.');const folder=DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('KH_ROOT_FOLDER_ID'));const f=folder.createFile(Utilities.newBlob(bytes,mime,name||'profile-photo'));const live=rows_(KH.SHEETS.USERS).find(x=>x.userId===u.userId);if(live.photoDriveId){try{DriveApp.getFileById(live.photoDriveId).setTrashed(true)}catch(e){}}live.photoDriveId=f.getId();live.photoUrl='';upsertBy_(KH.SHEETS.USERS,'userId',live);audit_(u.email,'PROFILE_PHOTO_UPLOAD','User',u.userId,{});return profileSafe_(live);}
function apiGetProfilePhoto(token){const u=validateSession_(token);if(!u.photoDriveId)return null;const b=DriveApp.getFileById(u.photoDriveId).getBlob();return {mimeType:b.getContentType(),base64:Utilities.base64Encode(b.getBytes())};}

function apiPreviewManualImport(token,b64,fileName,headerRow){requireRole_(token,['ADMIN']);const ext=String(fileName).split('.').pop().toLowerCase();if(!['csv','xls','xlsx'].includes(ext))throw new Error('Only CSV, XLS and XLSX are supported for tabular import.');const bytes=Utilities.base64Decode(b64);if(bytes.length>10*1024*1024)throw new Error('Import file exceeds 10 MB. Split large reports before importing.');const blob=Utilities.newBlob(bytes,ext==='csv'?'text/csv':'application/octet-stream',fileName);const grid=readAttachmentRows_(blob,fileName,'');const idx=Math.max(1,Number(headerRow||1))-1;return {totalRows:Math.max(0,grid.length-idx-1),headers:(grid[idx]||[]).map(String),sample:grid.slice(idx+1,idx+6)};}
function apiRunManualImport(token,b64,fileName,family,headerRow,columnMapJson){
  const u=requireRole_(token,['ADMIN']);
  if(family==='MASTER')return startMasterImportJob_(u,b64,fileName,headerRow,columnMapJson);
  return startOtherReportImportJob_(u,b64,fileName,family,headerRow,columnMapJson);
}
function apiContinueManualImport(token,jobId){
  requireRole_(token,['ADMIN']);
  const found=findImportJob_(jobId);if(!found)throw new Error('Import job not found.');
  return found.data.reportFamily&&found.data.reportFamily!=='MASTER'?continueOtherReportImportJob_(jobId):continueMasterImportJob_(jobId);
}
function apiGetActiveManualImport(token){
  const u=requireRole_(token,['ADMIN']);
  const sh=ensureImportJobsSheet_(),v=sh.getDataRange().getValues(),h=v[0].map(String);
  for(let i=v.length-1;i>=1;i--){const j=Object.fromEntries(h.map((k,n)=>[k,v[i][n]]));if(j.ownerEmail===u.email&&j.status==='RUNNING')return jobSummary_(j);}
  return null;
}

function apiSaveLogo(token,b64,mime,name){const u=requireRole_(token,['ADMIN']);if(!/^image\/(png|jpeg|webp)$/.test(mime))throw new Error('Use PNG, JPEG or WebP.');const bytes=Utilities.base64Decode(b64);if(bytes.length>2*1024*1024)throw new Error('Logo must be 2 MB or smaller.');const folder=DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('KH_ROOT_FOLDER_ID'));const f=folder.createFile(Utilities.newBlob(bytes,mime,name||'portal-logo'));const old=getSetting_('portalLogoFileId','');if(old){try{DriveApp.getFileById(old).setTrashed(true)}catch(e){}}setSetting_('portalLogoFileId',f.getId());audit_(u.email,'LOGO_UPDATE','Settings','portalLogo',{});return true;}
function apiGetLogo(){const id=getSetting_('portalLogoFileId','');if(!id)return null;const b=DriveApp.getFileById(id).getBlob();return {mimeType:b.getContentType(),base64:Utilities.base64Encode(b.getBytes())};}

function apiGetBitLocker(token,serial){const u=requireRole_(token,['ADMIN']);const rows=rows_(KH.SHEETS.BITLOCKER).filter(x=>x.serialNumber===serial);audit_(u.email,'BITLOCKER_DATA_VIEW','Computer',serial,{records:rows.length});return rows;}


/**
 * Central RPC gateway. All browser calls pass through this function so Date
 * values and nested sheet records are converted to browser-safe primitives.
 * Keep the allow-list explicit: only documented api* endpoints are callable.
 */
function apiDispatch(methodName, args) {
  const methods = {
    apiLogin: apiLogin,
    apiLogout: apiLogout,
    apiChangePassword: apiChangePassword,
    apiPublicHome: apiPublicHome,
    apiBootstrap: apiBootstrap,
    apiPublicListContent: apiPublicListContent,
    apiListContent: apiListContent,
    apiCreateContent: apiCreateContent,
    apiUpdateContent: apiUpdateContent,
    apiDeleteContent: apiDeleteContent,
    apiSetContentVisibility: apiSetContentVisibility,
    apiGetFile: apiGetFile,
    apiListDevices: apiListDevices,
    apiGetDevice: apiGetDevice,
    apiAdminUsers: apiAdminUsers,
    apiAdminAddUser: apiAdminAddUser,
    apiAdminSetUserActive: apiAdminSetUserActive,
    apiAdminRules: apiAdminRules,
    apiAdminHistory: apiAdminHistory,
    apiAdminAudit: apiAdminAudit,
    apiAddRule: apiAddRule,
    apiToggleRule: apiToggleRule,
    apiUpdateRule: apiUpdateRule,
    apiDeleteRule: apiDeleteRule,
    apiRunEmailScan: apiRunEmailScan,
    apiSaveProfile: apiSaveProfile,
    apiSaveBranding: apiSaveBranding,
    apiGetSettings: apiGetSettings,
    apiAdminStats: apiAdminStats,
    apiUploadProfilePhoto: apiUploadProfilePhoto,
    apiGetProfilePhoto: apiGetProfilePhoto,
    apiPreviewManualImport: apiPreviewManualImport,
    apiRunManualImport: apiRunManualImport,
    apiContinueManualImport: apiContinueManualImport,
    apiGetActiveManualImport: apiGetActiveManualImport,
    apiSaveLogo: apiSaveLogo,
    apiGetLogo: apiGetLogo,
    apiGetBitLocker: apiGetBitLocker
  };
  const name = String(methodName || '');
  const method = methods[name];
  if (typeof method !== 'function') {
    throw new Error('Unsupported API operation: ' + name);
  }
  const callArgs = Array.isArray(args) ? args : [];
  const result = method.apply(null, callArgs);
  return toClientSafeValue_(result);
}