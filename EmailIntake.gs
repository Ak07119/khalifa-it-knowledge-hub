function installHourlyGmailTrigger(){
 ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()==='scanPdqMailbox').forEach(t=>ScriptApp.deleteTrigger(t));
 ScriptApp.newTrigger('scanPdqMailbox').timeBased().everyHours(1).create();
 audit_('SYSTEM','TRIGGER_INSTALL','GmailTrigger','scanPdqMailbox',{intervalMinutes:60});
}
function scanPdqMailbox(options){
 const rules=rows_(KH.SHEETS.RULES).filter(r=>String(r.enabled)==='true');
 if(!rules.length)return {scannedThreads:0,matchedAttachments:0,processed:0,skipped:0,errors:0,message:'No enabled email rules.'};
 const processed=new Set(rows_(KH.SHEETS.EMAILS).map(x=>String(x.messageId)+'|'+String(x.attachmentKey)));
 const threads=GmailApp.search('newer_than:45d has:attachment',0,100);
 const summary={scannedThreads:threads.length,matchedAttachments:0,processed:0,skipped:0,errors:0};
 const archiveId=PropertiesService.getScriptProperties().getProperty('KH_ARCHIVE_FOLDER_ID');if(!archiveId)throw new Error('Private archive folder is not configured.');
 const folder=DriveApp.getFolderById(archiveId);
 threads.forEach(thread=>thread.getMessages().forEach(msg=>{
  const msgId=msg.getId(),subject=msg.getSubject(),from=msg.getFrom();
  msg.getAttachments({includeInlineImages:false}).forEach(att=>{
   const key=Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,att.getBytes()));
   if(processed.has(msgId+'|'+key)){summary.skipped++;return;}
   const rule=rules.find(r=>ruleMatches_(r,from,subject,att.getName()));if(!rule){summary.skipped++;return;}
   summary.matchedAttachments++;
   try{
    const saved=folder.createFile(att.copyBlob()).setName(Utilities.formatDate(msg.getDate(),Session.getScriptTimeZone(),'yyyyMMdd_HHmmss')+'_'+att.getName());
    let status='ARCHIVED_ONLY',read=0,merged=0,exceptions=0;
    if(rule.reportFamily!=='ARCHIVE_ONLY'&&KH.IMPORTABLE.includes(ext_(att.getName()))){
     const data=readAttachmentRows_(att,att.getName(),saved.getId());read=data.length;
     const result=processReportRows_(rule,data,msgId,att.getName());merged=result.merged;exceptions=result.exceptions;status=exceptions?'IMPORTED_WITH_EXCEPTIONS':'IMPORTED';
    }
    appendObject_(KH.SHEETS.EMAILS,{messageId:msgId,attachmentKey:key,status,processedAt:new Date(),ruleId:rule.ruleId,attachmentName:att.getName()});
    appendObject_(KH.SHEETS.HISTORY,{importId:Utilities.getUuid(),messageId:msgId,attachmentName:att.getName(),reportFamily:rule.reportFamily,ruleId:rule.ruleId,status,rowsRead:read,rowsMerged:merged,exceptions,processedAt:new Date(),driveFileId:saved.getId()});
    audit_('SYSTEM','PDQ_ATTACHMENT_PROCESSED','Attachment',att.getName(),{status,ruleId:rule.ruleId,merged,exceptions});summary.processed++;processed.add(msgId+'|'+key);
   }catch(e){
    summary.errors++;processed.add(msgId+'|'+key);
    appendObject_(KH.SHEETS.PENDING,{exceptionId:Utilities.getUuid(),messageId:msgId,attachmentName:att.getName(),reportFamily:rule.reportFamily,computerName:'',serialNumber:'',reason:String(e),createdAt:new Date(),resolved:false});
    appendObject_(KH.SHEETS.EMAILS,{messageId:msgId,attachmentKey:key,status:'ERROR',processedAt:new Date(),ruleId:rule.ruleId,attachmentName:att.getName()});
    appendObject_(KH.SHEETS.HISTORY,{importId:Utilities.getUuid(),messageId:msgId,attachmentName:att.getName(),reportFamily:rule.reportFamily,ruleId:rule.ruleId,status:'ERROR',rowsRead:0,rowsMerged:0,exceptions:1,processedAt:new Date(),driveFileId:''});
   }
  });
 }));
 return summary;
}
function ruleMatches_(r,from,subject,name){if(r.sender&&String(from).toLowerCase().indexOf(String(r.sender).toLowerCase())<0)return false;const s=String(subject||'');if(r.subjectMode==='EXACT'?s!==r.subjectPattern:s.toLowerCase().indexOf(String(r.subjectPattern).toLowerCase())<0)return false;try{return new RegExp(r.attachmentRegex,'i').test(name);}catch(e){return false;}}
function ext_(n){return String(n).split('.').pop().toLowerCase();}
function readAttachmentRows_(blob,name,driveFileId){
 const ext=ext_(name); if(ext==='csv'){const rows=Utilities.parseCsv(blob.getDataAsString());return rows;}
 if(!['xls','xlsx'].includes(ext))return [];
 const resource={name:'KH_TEMP_'+Utilities.getUuid(),mimeType:'application/vnd.google-apps.spreadsheet'};
 const converted=Drive.Files.create(resource,blob,{fields:'id'});
 try{const ss=SpreadsheetApp.openById(converted.id);const sh=ss.getSheets()[0];return sh.getDataRange().getValues();}
 finally{Drive.Files.update({trashed:true},converted.id);}
}
function processReportRows_(rule,grid,msgId,name){
 if(!grid||grid.length<2)return {merged:0,exceptions:0};
 const headerRow=Math.max(1,Number(rule.headerRow||1))-1, heads=(grid[headerRow]||[]).map(x=>String(x||'').trim());
 const map=JSON.parse(rule.columnMapJson||'{}');let merged=0,exceptions=0;
 const objects=grid.slice(headerRow+1).filter(row=>row.some(cell=>cell!==''&&cell!==null&&cell!==undefined)).map(row=>Object.fromEntries(heads.map((h,i)=>[h,row[i]])));
 if(rule.reportFamily==='APPLICATIONS_GROUPED')return processGroupedApps_(objects,grid,rule,msgId,name);
 objects.forEach(o=>{
   const v={};Object.entries(map).forEach(([src,dst])=>v[dst]=o[src]);
   const source=name;
   if(rule.reportFamily==='MASTER'){
     const r=mergeMaster_({serialNumber:v.serialNumber,computerName:v.computerName,ipAddress:v.ipAddress,currentUser:v.currentUser,currentUserDisplayName:v.currentUserDisplayName,adPath:v.adPath,macAddress:v.macAddress,ram:v.ram,model:v.model,manufacturer:v.manufacturer,os:v.os,osRelease:v.osRelease,online:v.online,lastScan:v.lastScan},source);if(r.merged)merged++;else exceptions++;
   } else if(rule.reportFamily==='BITLOCKER'){
     const serial=normSerial_(v.serialNumber);if(!serial){exceptions++;return;}appendObject_(KH.SHEETS.BITLOCKER,{recordId:Utilities.getUuid(),serialNumber:serial,computerName:v.computerName||'',currentUser:v.currentUser||'',displayName:v.displayName||'',keyProtectorId:v.keyProtectorId||'',recoveryPassword:v.recoveryPassword||'',scanDate:v.scanDate||new Date(),sourceReport:source,lastUpdated:new Date()});merged++;
   } else if(rule.reportFamily==='DISK'){if(mergeDisk_({serialNumber:v.serialNumber,computerName:v.computerName,physicalType:v.physicalType,model:v.model,diskSerial:v.diskSerial,sizeGB:v.sizeGB,smartStatus:v.smartStatus,lastScan:v.lastScan},source))merged++;else exceptions++;
   } else if(rule.reportFamily==='DISK_HEALTH'){const serial=normSerial_(v.serialNumber);if(!serial){exceptions++;return;}let hp=v.health||'',pct=(String(hp).match(/(\d+(?:\.\d+)?)\s*%/)||[])[1]||'';let status=String(hp).replace(/\s*\d+(?:\.\d+)?\s*%/,'').trim();const inferred=pct?'SSD':'HDD';const existing=rows_(KH.SHEETS.DISKS).find(x=>x.serialNumber===serial&&String(x.diskSerial||'').trim()===String(v.diskSerial||'').trim());if(existing&&existing.physicalType&&String(existing.physicalType).toUpperCase()!==inferred){exceptions++;addException_(msgId,name,rule.reportFamily,v.computerName,serial,'Disk type conflict: explicit disk report says '+existing.physicalType+' but CrystalDiskInfo heuristic suggests '+inferred);return;}if(mergeDisk_({serialNumber:serial,computerName:v.computerName,model:v.model,diskSerial:v.diskSerial,physicalType:existing&&existing.physicalType?existing.physicalType:inferred,healthStatus:status,healthPercent:pct,temperature:v.temperature,driveLetter:v.driveLetter,lastScan:v.lastScan},source))merged++;else exceptions++;
   } else if(rule.reportFamily==='WINDOWS_KEY'){const serial=normSerial_(v.serialNumber);if(!serial){exceptions++;return;}appendObject_(KH.SHEETS.WINDOWS,{recordId:Utilities.getUuid(),serialNumber:serial,computerName:v.computerName,osName:v.osName,release:v.release,architecture:v.architecture,installedKeyText:v.installedKeyText,scanDate:v.scanDate||new Date(),sourceReport:source});merged++;
   } else if(rule.reportFamily==='DRIVE_SPACE'){const serial=normSerial_(v.serialNumber);if(!serial){const d=uniqueDeviceByName_(v.computerName);if(!d){exceptions++;addException_(msgId,name,rule.reportFamily,v.computerName,'','No unique serial match by Computer Name');return;}v.serialNumber=d.serialNumber;}appendObject_(KH.SHEETS.DRIVE,{recordId:Utilities.getUuid(),serialNumber:v.serialNumber,computerName:v.computerName,driveLetter:v.driveLetter,totalGB:v.totalGB,freeGB:v.freeGB,freePercent:v.freePercent,scanDate:v.scanDate||new Date(),sourceReport:source});merged++;
   }
 });
 return {merged,exceptions};
}
function processGroupedApps_(objects,grid,rule,msgId,name){
 let currentName='',merged=0,exceptions=0,seen={};const map=JSON.parse(rule.columnMapJson||'{}');
 grid.forEach(row=>{
   const first=String(row[0]||'').trim();
   if(first&&row.slice(1).every(x=>x===''||x===null)){currentName=first;return;}
   if(first.toLowerCase()==='name')return;
   if(!currentName||!first)return;
   const device=uniqueDeviceByName_(currentName);if(!device){exceptions++;addException_(msgId,name,'APPLICATIONS_GROUPED',currentName,'','No unique master device match for grouped application report');return;}
   const version=row[1]||'', scan=row[2]||new Date();const ok=mergeApplication_(device.serialNumber,first,version,scan,name);if(ok){merged++;if(!seen[device.serialNumber])seen[device.serialNumber]=[];seen[device.serialNumber].push(device.serialNumber+'|'+first.toLowerCase()+'|'+String(version).toLowerCase());}
 });
 Object.entries(seen).forEach(([serial,keys])=>markAppsSnapshot_(serial,keys));
 return {merged,exceptions};
}
function addException_(msg,name,family,computer,serial,reason){appendObject_(KH.SHEETS.PENDING,{exceptionId:Utilities.getUuid(),messageId:msg,attachmentName:name,reportFamily:family,computerName:computer||'',serialNumber:serial||'',reason,createdAt:new Date(),resolved:false});}


/* Resumable MASTER import jobs. Each invocation handles a bounded batch. */
function ensureImportJobsSheet_(){
  const ss=db_(); let sh=ss.getSheetByName('ImportJobs');
  const heads=['jobId','sourceSheetId','sourceName','headerRow','columnMapJson','nextSourceRow','totalDataRows','added','updated','exceptions','status','ownerEmail','driveFileId','createdAt','updatedAt'];
  if(!sh){sh=ss.insertSheet('ImportJobs');sh.getRange(1,1,1,heads.length).setValues([heads]);sh.setFrozenRows(1);sh.getRange(1,1,1,heads.length).setFontWeight('bold');}
  return sh;
}
function importJobObject_(row){const sh=ensureImportJobsSheet_(),h=sh.getRange(1,1,1,sh.getLastColumn()).getValues()[0];return Object.fromEntries(h.map((k,i)=>[k,row[i]]));}
function findImportJob_(jobId){const sh=ensureImportJobsSheet_(),v=sh.getDataRange().getValues();for(let i=1;i<v.length;i++)if(String(v[i][0])===String(jobId))return {sheet:sh,row:i+1,data:importJobObject_(v[i])};return null;}
function writeImportJob_(job){const sh=ensureImportJobsSheet_(),h=sh.getRange(1,1,1,sh.getLastColumn()).getValues()[0],r=h.map(k=>job[k]===undefined?'':job[k]);const found=findImportJob_(job.jobId);if(found)sh.getRange(found.row,1,1,h.length).setValues([r]);else sh.appendRow(r);}
function getActiveMasterImportJob_(email){const sh=ensureImportJobsSheet_(),v=sh.getDataRange().getValues();for(let i=v.length-1;i>=1;i--){const j=importJobObject_(v[i]);if(j.ownerEmail===email&&j.status==='RUNNING')return {jobId:j.jobId,sourceName:j.sourceName,nextSourceRow:Number(j.nextSourceRow),totalDataRows:Number(j.totalDataRows),added:Number(j.added),updated:Number(j.updated),exceptions:Number(j.exceptions),status:j.status};}return null;}
function startMasterImportJob_(user,b64,fileName,headerRow,columnMapJson){
  const map=JSON.parse(columnMapJson||'{}');
  if(!map['Computer Serial Number']||map['Computer Serial Number']!=='serialNumber')throw new Error('Master mapping must map Computer Serial Number to serialNumber.');
  const ext=ext_(fileName);if(!['csv','xls','xlsx'].includes(ext))throw new Error('Unsupported report file type.');
  const bytes=Utilities.base64Decode(b64);const mime=ext==='csv'?'text/csv':(ext==='xlsx'?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'application/vnd.ms-excel');
  const blob=Utilities.newBlob(bytes,mime,fileName);
  const folder=DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('KH_ARCHIVE_FOLDER_ID'));
  const archived=folder.createFile(blob).setName('Manual_'+new Date().toISOString().replace(/[:.]/g,'-')+'_'+fileName);
  let sourceSheetId='';
  if(ext==='csv'){
    const grid=Utilities.parseCsv(blob.getDataAsString());
    const temp=SpreadsheetApp.create('KH_IMPORT_SOURCE_'+Utilities.getUuid());const sh=temp.getSheets()[0];
    if(grid.length&&grid[0].length)sh.getRange(1,1,grid.length,grid[0].length).setValues(grid);
    sourceSheetId=temp.getId();
  }else{
    const converted=Drive.Files.create({name:'KH_IMPORT_SOURCE_'+Utilities.getUuid(),mimeType:'application/vnd.google-apps.spreadsheet'},blob,{fields:'id'});
    sourceSheetId=converted.id;
  }
  const source=SpreadsheetApp.openById(sourceSheetId).getSheets()[0];
  const hr=Math.max(1,Number(headerRow||1));
  const total=Math.max(0,source.getLastRow()-hr);
  const job={jobId:Utilities.getUuid(),sourceSheetId,sourceName:fileName,headerRow:hr,columnMapJson:JSON.stringify(map),nextSourceRow:hr+1,totalDataRows:total,added:0,updated:0,exceptions:0,status:'RUNNING',ownerEmail:user.email,driveFileId:archived.getId(),createdAt:new Date(),updatedAt:new Date()};
  writeImportJob_(job);audit_(user.email,'MASTER_IMPORT_STARTED','ImportJob',job.jobId,{fileName,totalRows:total});
  return {jobId:job.jobId,sourceName:fileName,totalDataRows:total,added:0,updated:0,exceptions:0,status:'RUNNING'};
}
function continueMasterImportJob_(jobId){
  const lock=LockService.getScriptLock();if(!lock.tryLock(5000))throw new Error('Another import batch is running. Please wait and retry.');
  try{
    const found=findImportJob_(jobId);if(!found)throw new Error('Import job not found.');
    const job=found.data;if(job.status!=='RUNNING')return jobSummary_(job);
    const src=SpreadsheetApp.openById(job.sourceSheetId).getSheets()[0];
    const start=Number(job.nextSourceRow), totalLast=Number(job.headerRow)+Number(job.totalDataRows);
    if(start>totalLast){finishMasterImportJob_(job);return jobSummary_(job);}
    const count=Math.min(400,totalLast-start+1), width=src.getLastColumn();
    const values=src.getRange(start,1,count,width).getValues();
    const heads=src.getRange(Number(job.headerRow),1,1,width).getValues()[0].map(x=>String(x||'').trim());
    const map=JSON.parse(job.columnMapJson), dev=db_().getSheetByName(KH.SHEETS.DEVICES), dbValues=dev.getDataRange().getValues(), dbHeads=dbValues[0], ix={};dbHeads.forEach((h,i)=>ix[h]=i);
    const serialIx=ix.serialNumber;if(serialIx===undefined)throw new Error('ComputerInventory serialNumber column is missing.');
    const bySerial=new Map();for(let i=1;i<dbValues.length;i++){const s=normSerial_(dbValues[i][serialIx]);if(s&&!bySerial.has(s))bySerial.set(s,i);}
    const changedRows=new Map(), newRows=[], nameHistory=[];let added=0,updated=0,exceptions=0;
    values.forEach(row=>{
      if(!row.some(v=>v!==''&&v!==null&&v!==undefined))return;
      const obj={};Object.entries(map).forEach(([srcName,dst])=>{const j=heads.indexOf(srcName);if(j>=0)obj[dst]=row[j];});
      const serial=normSerial_(obj.serialNumber);if(!serial){exceptions++;return;}
      const existingIndex=bySerial.get(serial);const old=existingIndex!==undefined?(changedRows.get(existingIndex)||dbValues[existingIndex]):null;
      const now=new Date();const newName=obj.computerName|| (old?old[ix.computerName]:'') || '';
      if(old&&old[ix.computerName]&&newName&&old[ix.computerName]!==newName){nameHistory.push({historyId:Utilities.getUuid(),serialNumber:serial,oldName:old[ix.computerName],newName,changedAt:now,sourceReport:job.sourceName});}
      const merged={serialNumber:serial,computerName:newName,ipAddress:obj.ipAddress|| (old?old[ix.ipAddress]:'')||'',currentUser:obj.currentUser||(old?old[ix.currentUser]:'')||'',currentUserDisplayName:obj.currentUserDisplayName||(old?old[ix.currentUserDisplayName]:'')||'',adPath:obj.adPath||(old?old[ix.adPath]:'')||'',macAddress:obj.macAddress||(old?old[ix.macAddress]:'')||'',ram:obj.ram||(old?old[ix.ram]:'')||'',model:obj.model||(old?old[ix.model]:'')||'',manufacturer:obj.manufacturer||(old?old[ix.manufacturer]:'')||'',os:obj.os||(old?old[ix.os]:'')||'',osName:obj.osName||(old?old[ix.osName]:'')||'',osRelease:obj.osRelease||(old?old[ix.osRelease]:'')||'',osArchitecture:obj.osArchitecture||(old?old[ix.osArchitecture]:'')||'',adLastLogon:obj.adLastLogon||(old?old[ix.adLastLogon]:'')||'',online:obj.online!==''&&obj.online!==undefined?obj.online:(old?old[ix.online]:'')||'',lastScan:obj.lastScan||(old?old[ix.lastScan]:'')||'',firstSeen:(old?old[ix.firstSeen]:'')||now,lastUpdated:now,sourceReport:job.sourceName};
      const out=dbHeads.map(h=>merged[h]!==undefined?merged[h]:(old?old[ix[h]]:''));
      if(existingIndex!==undefined){if(existingIndex>=dbValues.length){newRows[existingIndex-dbValues.length]=out;}else{changedRows.set(existingIndex,out);}updated++;}else{const newIndex=dbValues.length+newRows.length;bySerial.set(serial,newIndex);newRows.push(out);added++;}
    });
    // Update the existing table in one bulk write, then append new devices in one bulk write.
    changedRows.forEach((r,i)=>dbValues[i]=r);
    if(changedRows.size)dev.getRange(2,1,dbValues.length-1,dbHeads.length).setValues(dbValues.slice(1));
    if(newRows.length)dev.getRange(dev.getLastRow()+1,1,newRows.length,dbHeads.length).setValues(newRows);
    nameHistory.forEach(o=>appendObject_(KH.SHEETS.NAMEHISTORY,o));
    job.added=Number(job.added)+added;job.updated=Number(job.updated)+updated;job.exceptions=Number(job.exceptions)+exceptions;job.nextSourceRow=start+count;job.updatedAt=new Date();
    if(job.nextSourceRow>totalLast){job.status='COMPLETED';finishMasterImportJob_(job);}
    writeImportJob_(job);return jobSummary_(job);
  }finally{lock.releaseLock();}
}
function finishMasterImportJob_(job){
  if(job.status==='COMPLETED'&&job.historyWritten)return;
  job.status='COMPLETED';job.historyWritten=true;job.updatedAt=new Date();
  appendObject_(KH.SHEETS.HISTORY,{importId:job.jobId,messageId:'MANUAL',attachmentName:job.sourceName,reportFamily:'MASTER',ruleId:'MANUAL_BATCH',status:job.exceptions?'IMPORTED_WITH_EXCEPTIONS':'IMPORTED',rowsRead:job.totalDataRows,rowsMerged:Number(job.added)+Number(job.updated),exceptions:job.exceptions,processedAt:new Date(),driveFileId:job.driveFileId});
  audit_(job.ownerEmail,'MASTER_IMPORT_COMPLETED','ImportJob',job.jobId,{added:job.added,updated:job.updated,exceptions:job.exceptions});
  try{DriveApp.getFileById(job.sourceSheetId).setTrashed(true);}catch(e){}
}
function jobSummary_(j){return {jobId:j.jobId,sourceName:j.sourceName,totalDataRows:Number(j.totalDataRows),nextSourceRow:Number(j.nextSourceRow),added:Number(j.added),updated:Number(j.updated),exceptions:Number(j.exceptions),status:j.status,processedRows:Math.min(Number(j.totalDataRows),Number(j.nextSourceRow)-Number(j.headerRow)-1)};}