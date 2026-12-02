/**
 * Manual PDQ report importer (non-MASTER families).
 * Uses the existing ImportJobs sheet and existing database sheets.
 * Does not create/rebuild the database or change the original HTML UI.
 */
function ensureImportJobsSchema_(){
  const sh=ensureImportJobsSheet_();
  const required=['reportFamily','currentGroupName','appIndexLastRow'];
  const last=Math.max(1,sh.getLastColumn());
  const heads=sh.getRange(1,1,1,last).getValues()[0].map(String);
  required.forEach(k=>{if(heads.indexOf(k)<0){sh.getRange(1,sh.getLastColumn()+1).setValue(k);}});
  return sh;
}
function normalizedReportHeader_(v){
  return String(v==null?'':v).trim().replace(/^PowerShell\s*\([^)]*\)\s*/i,'').replace(/\s+/g,' ').toLowerCase();
}
function buildReportColumnMap_(map){
  const out={};
  Object.keys(map||{}).forEach(src=>out[normalizedReportHeader_(src)]=map[src]);
  return out;
}
function mappedReportRow_(heads,row,map){
  const out={};
  heads.forEach((h,i)=>{
    const dst=map[normalizedReportHeader_(h)];
    if(dst)out[dst]=row[i];
  });
  return out;
}
function reportValue_(v){return v===null||v===undefined?'':v;}
function reportDate_(v){if(v instanceof Date)return v;if(v===''||v==null)return new Date();const d=new Date(v);return isNaN(d.getTime())?new Date():d;}
function upsertReportRecord_(sheetName,matchFields,obj){
  const sh=db_().getSheetByName(sheetName), values=sh.getDataRange().getValues(), heads=values[0];
  for(let i=1;i<values.length;i++){
    let same=true;
    for(const k of matchFields){const ix=heads.indexOf(k);if(ix<0||String(values[i][ix]||'')!==String(obj[k]||'')){same=false;break;}}
    if(same){sh.getRange(i+1,1,1,heads.length).setValues([heads.map(h=>obj[h]!==undefined?obj[h]:values[i][heads.indexOf(h)])]);return 'updated';}
  }
  appendObject_(sheetName,obj);return 'added';
}
function mergeDiskTracked_(row,source){
  const serial=normSerial_(row.serialNumber);if(!serial)return 'exception';
  const diskSerial=String(row.diskSerial||'').trim();
  const key=serial+'|'+(diskSerial||[row.model,row.physicalType].join('|'));
  const existed=rows_(KH.SHEETS.DISKS).some(x=>x.diskKey===key);
  return mergeDisk_(row,source)?(existed?'updated':'added'):'exception';
}
function startOtherReportImportJob_(user,b64,fileName,family,headerRow,columnMapJson){
  const allowed=['APPLICATIONS_GROUPED','BITLOCKER','DISK','DISK_HEALTH','WINDOWS_KEY','DRIVE_SPACE'];
  if(allowed.indexOf(family)<0)throw new Error('Unsupported report family: '+family);
  const map=JSON.parse(columnMapJson||'{}');
  const ext=ext_(fileName);if(!['csv','xls','xlsx'].includes(ext))throw new Error('Unsupported report file type.');
  const bytes=Utilities.base64Decode(b64);if(bytes.length>10*1024*1024)throw new Error('Import file exceeds 10 MB.');
  const mime=ext==='csv'?'text/csv':(ext==='xlsx'?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'application/vnd.ms-excel');
  const blob=Utilities.newBlob(bytes,mime,fileName);
  const archive=DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('KH_ARCHIVE_FOLDER_ID'));
  const archived=archive.createFile(blob).setName('Manual_'+new Date().toISOString().replace(/[:.]/g,'-')+'_'+fileName);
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
  const hr=family==='APPLICATIONS_GROUPED'?0:Math.max(1,Number(headerRow||1));
  const total=Math.max(0,source.getLastRow()-hr);
  ensureImportJobsSchema_();
  const job={jobId:Utilities.getUuid(),sourceSheetId,sourceName:fileName,headerRow:hr,columnMapJson:JSON.stringify(map),nextSourceRow:hr+1,totalDataRows:total,added:0,updated:0,exceptions:0,status:'RUNNING',ownerEmail:user.email,driveFileId:archived.getId(),createdAt:new Date(),updatedAt:new Date(),reportFamily:family,currentGroupName:''};
  writeImportJob_(job);audit_(user.email,'PDQ_IMPORT_STARTED','ImportJob',job.jobId,{fileName,family,totalRows:total});
  return jobSummary_(job);
}

function continueOtherReportImportJob_(jobId){
  const lock=LockService.getScriptLock();if(!lock.tryLock(5000))throw new Error('Another import batch is running. Please wait and retry.');
  try{
    const found=findImportJob_(jobId);if(!found)throw new Error('Import job not found.');
    const job=found.data;if(job.status!=='RUNNING')return jobSummary_(job);
    const family=String(job.reportFamily||'');if(!family)throw new Error('Import job is missing reportFamily.');
    const src=SpreadsheetApp.openById(job.sourceSheetId).getSheets()[0];
    const start=Number(job.nextSourceRow), totalLast=Number(job.headerRow)+Number(job.totalDataRows);
    if(start>totalLast){finishOtherReportImportJob_(job);writeImportJob_(job);return jobSummary_(job);}
    // Grouped application reports are much larger than the other families.
    // Process 1,000 rows per invocation with indexed lookups and bulk writes.
    const batchSize=family==='APPLICATIONS_GROUPED'?1000:400;
    const count=Math.min(batchSize,totalLast-start+1), width=src.getLastColumn();
    const values=src.getRange(start,1,count,width).getValues();
    const heads=Number(job.headerRow)>0?src.getRange(Number(job.headerRow),1,1,width).getValues()[0].map(x=>String(x||'').trim()):[];
    const map=buildReportColumnMap_(JSON.parse(job.columnMapJson||'{}'));

    if(family==='APPLICATIONS_GROUPED'){
      if(job.appIndexLastRow===''||job.appIndexLastRow===undefined||job.appIndexLastRow===null){job.appIndexLastRow=db_().getSheetByName(KH.SHEETS.APPS).getLastRow();}
      const result=mergeGroupedApplicationsBatch_(values,start,String(job.currentGroupName||''),job.sourceName,Number(job.appIndexLastRow));
      job.currentGroupName=result.currentGroupName;
      job.appIndexLastRow=result.appIndexLastRow;
      job.added=Number(job.added)+result.added;
      job.updated=Number(job.updated)+result.updated;
      job.exceptions=Number(job.exceptions)+result.exceptions;
      job.nextSourceRow=start+count;
      job.updatedAt=new Date();
      if(job.nextSourceRow>totalLast)finishOtherReportImportJob_(job);
      writeImportJob_(job);
      return jobSummary_(job);
    }

    let added=0,updated=0,exceptions=0;
    values.forEach((row,offset)=>{
      if(!row.some(v=>v!==''&&v!==null&&v!==undefined))return;
      const v=mappedReportRow_(heads,row,map), serial=normSerial_(v.serialNumber);
      if(family==='BITLOCKER'){
        if(!serial){exceptions++;addException_('MANUAL',job.sourceName,family,v.computerName,'','Missing/invalid Serial Number');return;}
        if(!v.keyProtectorId){exceptions++;addException_('MANUAL',job.sourceName,family,v.computerName,serial,'Missing KeyProtectorId');return;}
        const rec={recordId:Utilities.getUuid(),serialNumber:serial,computerName:reportValue_(v.computerName),currentUser:reportValue_(v.currentUser),displayName:reportValue_(v.displayName),keyProtectorId:reportValue_(v.keyProtectorId),recoveryPassword:reportValue_(v.recoveryPassword),scanDate:reportDate_(v.scanDate),sourceReport:job.sourceName,lastUpdated:new Date()};
        const result=upsertReportRecord_(KH.SHEETS.BITLOCKER,['serialNumber','keyProtectorId'],rec);if(result==='added')added++;else updated++;
      }else if(family==='DISK'){
        if(!serial){exceptions++;addException_('MANUAL',job.sourceName,family,v.computerName,'','Missing/invalid Serial Number');return;}
        const result=mergeDiskTracked_({serialNumber:serial,computerName:v.computerName,physicalType:v.physicalType,model:v.model,diskSerial:v.diskSerial,sizeGB:v.sizeGB,smartStatus:v.smartStatus,lastScan:v.lastScan},job.sourceName);if(result==='added')added++;else if(result==='updated')updated++;else exceptions++;
      }else if(family==='DISK_HEALTH'){
        if(!serial){exceptions++;addException_('MANUAL',job.sourceName,family,v.computerName,'','Missing/invalid Serial Number');return;}
        const health=String(v.health||''),pct=(health.match(/(\d+(?:\.\d+)?)\s*%/)||[])[1]||'',status=health.replace(/\s*\d+(?:\.\d+)?\s*%/,'').trim();
        const temp=String(v.temperature||'').match(/-?\d+(?:\.\d+)?/);const diskSerial=reportValue_(v.diskSerial);
        const existing=rows_(KH.SHEETS.DISKS).find(x=>x.serialNumber===serial&&String(x.diskSerial||'').trim()===String(diskSerial).trim());
        const result=mergeDiskTracked_({serialNumber:serial,computerName:v.computerName,model:v.model,diskSerial,physicalType:existing?existing.physicalType:'',healthStatus:status,healthPercent:pct,temperature:temp?temp[0]:'',driveLetter:v.driveLetter,lastScan:v.lastScan},job.sourceName);if(result==='added')added++;else if(result==='updated')updated++;else exceptions++;
      }else if(family==='WINDOWS_KEY'){
        if(!serial){exceptions++;addException_('MANUAL',job.sourceName,family,v.computerName,'','Missing/invalid Serial Number');return;}
        const rec={recordId:Utilities.getUuid(),serialNumber:serial,computerName:reportValue_(v.computerName),osName:reportValue_(v.osName),release:reportValue_(v.release),architecture:reportValue_(v.architecture),installedKeyText:reportValue_(v.installedKeyText),scanDate:reportDate_(v.scanDate),sourceReport:job.sourceName};
        const result=upsertReportRecord_(KH.SHEETS.WINDOWS,['serialNumber','scanDate'],rec);if(result==='added')added++;else updated++;
      }else if(family==='DRIVE_SPACE'){
        let resolvedSerial=serial;
        if(!resolvedSerial){const device=uniqueDeviceByName_(v.computerName);if(!device){exceptions++;addException_('MANUAL',job.sourceName,family,v.computerName,'','No unique Master match by Computer Name');return;}resolvedSerial=device.serialNumber;}
        const rec={recordId:Utilities.getUuid(),serialNumber:resolvedSerial,computerName:reportValue_(v.computerName),driveLetter:reportValue_(v.driveLetter),totalGB:reportValue_(v.totalGB),freeGB:reportValue_(v.freeGB),freePercent:reportValue_(v.freePercent),scanDate:reportDate_(v.scanDate),sourceReport:job.sourceName};
        const result=upsertReportRecord_(KH.SHEETS.DRIVE,['serialNumber','driveLetter','scanDate'],rec);if(result==='added')added++;else updated++;
      }
    });
    job.added=Number(job.added)+added;job.updated=Number(job.updated)+updated;job.exceptions=Number(job.exceptions)+exceptions;job.nextSourceRow=start+count;job.updatedAt=new Date();
    if(job.nextSourceRow>totalLast)finishOtherReportImportJob_(job);
    writeImportJob_(job);return jobSummary_(job);
  }finally{lock.releaseLock();}
}

/**
 * High-throughput, resumable APPLICATIONS_GROUPED merge.
 * - Reads the device inventory once per batch, not once per application.
 * - Resolves only unique computer-name matches.
 * - Searches existing SoftwareInventory keys in grouped regex queries.
 * - Appends new applications in one bulk write.
 * - Uses deterministic softwareKey values so a timed-out/retried batch is idempotent.
 */
function mergeGroupedApplicationsBatch_(values,sourceStart,previousGroup,sourceName,existingIndexLastRow){
  const ss=db_(),deviceSheet=ss.getSheetByName(KH.SHEETS.DEVICES),appSheet=ss.getSheetByName(KH.SHEETS.APPS);
  if(!deviceSheet||!appSheet)throw new Error('ComputerInventory or SoftwareInventory sheet is missing.');
  const deviceData=deviceSheet.getDataRange().getValues(),deviceHeads=deviceData[0].map(String),dix={};
  deviceHeads.forEach((h,i)=>dix[h]=i);
  if(dix.computerName===undefined||dix.serialNumber===undefined)throw new Error('ComputerInventory must contain computerName and serialNumber columns.');
  const devicesByName=new Map();
  for(let i=1;i<deviceData.length;i++){
    const name=String(deviceData[i][dix.computerName]||'').trim().toLowerCase(),serial=normSerial_(deviceData[i][dix.serialNumber]);
    if(!name||!serial)continue;
    if(!devicesByName.has(name))devicesByName.set(name,[]);
    devicesByName.get(name).push({serialNumber:serial,computerName:deviceData[i][dix.computerName]});
  }

  const appLast=appSheet.getLastRow(),appWidth=appSheet.getLastColumn();
  if(appLast<1||appWidth<1)throw new Error('SoftwareInventory sheet has no header row.');
  const appHeads=appSheet.getRange(1,1,1,appWidth).getValues()[0].map(String),aix={};
  appHeads.forEach((h,i)=>aix[h]=i);
  if(aix.softwareKey===undefined)throw new Error('SoftwareInventory softwareKey column is missing.');

  let currentGroup=String(previousGroup||''),added=0,updated=0,exceptions=0;
  const pending=[],seenInBatch=new Set(),candidateKeys=[];
  const now=new Date();
  values.forEach((row,offset)=>{
    if(!row.some(v=>v!==''&&v!==null&&v!==undefined))return;
    const first=String(row[0]||'').trim();
    if(normalizedReportHeader_(first)==='name')return;
    if(first&&row.slice(1).every(v=>v===''||v===null||v===undefined)){currentGroup=first;return;}
    if(!first)return;
    if(!currentGroup){pending.push({computerName:'',serialNumber:'',reason:'Grouped application row has no preceding computer-name group header at source row '+(sourceStart+offset)});exceptions++;return;}
    const matches=devicesByName.get(currentGroup.toLowerCase())||[];
    if(matches.length!==1){pending.push({computerName:currentGroup,serialNumber:'',reason:matches.length?'Ambiguous Master match for grouped application row '+(sourceStart+offset):'No unique Master match for grouped application row '+(sourceStart+offset)});exceptions++;return;}
    const serial=matches[0].serialNumber,name=first,version=String(row[1]||'').trim();
    if(!name){exceptions++;return;}
    const key=serial+'|'+name.toLowerCase()+'|'+version.toLowerCase();
    if(seenInBatch.has(key)){updated++;return;}
    seenInBatch.add(key);
    candidateKeys.push(key);
    const scanRaw=row[2],scan=scanRaw instanceof Date?scanRaw:(scanRaw?new Date(scanRaw):now);
    if(scan instanceof Date&&isNaN(scan.getTime())){}
    // Keep row payload for appending if this key does not already exist.
    candidateKeys[candidateKeys.length-1]={key,serial,computerName:currentGroup,name,version,scanDate:(scan instanceof Date&&!isNaN(scan.getTime()))?scan:now};
  });

  const foundRows=new Map();
  const keys=candidateKeys.map(x=>x.key);
  const keyCol=aix.softwareKey+1;
  const lastDataRow=Math.min(Number(existingIndexLastRow)||1,appSheet.getLastRow());
  if(lastDataRow>=2&&keys.length){
    // Keep regex expressions comfortably bounded for Sheets TextFinder.
    for(let p=0;p<keys.length;p+=80){
      const chunk=keys.slice(p,p+80).map(x=>String(x));
      const pattern='^(?:'+chunk.map(k=>k.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')+')$';
      const ranges=appSheet.getRange(2,keyCol,lastDataRow-1,1).createTextFinder(pattern).useRegularExpression(true).matchEntireCell(true).findAll();
      ranges.forEach(r=>{const key=String(r.getValue());if(!foundRows.has(key))foundRows.set(key,r.getRow());});
    }
  }

  const toAppend=[],existingRowNums=[];
  candidateKeys.forEach(x=>{
    if(foundRows.has(x.key)){updated++;existingRowNums.push(foundRows.get(x.key));return;}
    const obj={softwareKey:x.key,serialNumber:x.serial,computerName:x.computerName,name:x.name,version:x.version,scanDate:x.scanDate,lastSeen:now,presentInLatest:true,sourceReport:sourceName};
    toAppend.push(appHeads.map(h=>obj[h]===undefined?'':obj[h]));
  });

  // Refresh metadata for already-existing application records in column batches.
  if(existingRowNums.length){
    const uniqueRows=Array.from(new Set(existingRowNums));
    ['lastSeen','presentInLatest','sourceReport'].forEach(field=>{
      const col=aix[field];if(col===undefined)return;
      const colLetter=reportColumnLetter_(col+1);
      for(let p=0;p<uniqueRows.length;p+=200){
        const a1=uniqueRows.slice(p,p+200).map(r=>colLetter+r);
        appSheet.getRangeList(a1).setValue(field==='lastSeen'?now:(field==='presentInLatest'?true:sourceName));
      }
    });
  }
  if(toAppend.length){
    const firstRow=appSheet.getLastRow()+1;
    appSheet.getRange(firstRow,1,toAppend.length,appWidth).setValues(toAppend);
    added=toAppend.length;
  }
  if(pending.length)appendImportExceptionsBatch_(pending,sourceName);
  return {currentGroupName:currentGroup,added,updated,exceptions,appIndexLastRow:appSheet.getLastRow()};
}
function reportColumnLetter_(col){
  let s='';while(col>0){const r=(col-1)%26;s=String.fromCharCode(65+r)+s;col=Math.floor((col-1)/26);}return s;
}
function appendImportExceptionsBatch_(items,sourceName){
  const sh=db_().getSheetByName(KH.SHEETS.PENDING);if(!sh||!items.length)return;
  const width=sh.getLastColumn(),heads=sh.getRange(1,1,1,width).getValues()[0].map(String),now=new Date();
  const rows=items.map(x=>{const o={exceptionId:Utilities.getUuid(),messageId:'MANUAL',attachmentName:sourceName,reportFamily:'APPLICATIONS_GROUPED',computerName:x.computerName||'',serialNumber:x.serialNumber||'',reason:x.reason,createdAt:now,resolved:false};return heads.map(h=>o[h]===undefined?'':o[h]);});
  sh.getRange(sh.getLastRow()+1,1,rows.length,width).setValues(rows);
}

function finishOtherReportImportJob_(job){
  if(job.historyWritten)return;job.status='COMPLETED';job.historyWritten=true;job.updatedAt=new Date();
  appendObject_(KH.SHEETS.HISTORY,{importId:job.jobId,messageId:'MANUAL',attachmentName:job.sourceName,reportFamily:job.reportFamily,ruleId:'MANUAL_BATCH',status:job.exceptions?'IMPORTED_WITH_EXCEPTIONS':'IMPORTED',rowsRead:job.totalDataRows,rowsMerged:Number(job.added)+Number(job.updated),exceptions:job.exceptions,processedAt:new Date(),driveFileId:job.driveFileId});
  audit_(job.ownerEmail,'PDQ_IMPORT_COMPLETED','ImportJob',job.jobId,{family:job.reportFamily,added:job.added,updated:job.updated,exceptions:job.exceptions});
  try{DriveApp.getFileById(job.sourceSheetId).setTrashed(true);}catch(e){}
}