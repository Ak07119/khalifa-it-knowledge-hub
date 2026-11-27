/** Gmail intake primitives. Trigger installation and Gmail polling are separate deployment steps. */
function evaluateIntakeRules_(message, rules) {
  const active=(rules || []).filter(r=>String(r.enabled).toUpperCase()==='TRUE')
    .sort((a,b)=>Number(a.priority || 100)-Number(b.priority || 100));
  for (const r of active) {
    const senderOk=!r.senderPattern || new RegExp(r.senderPattern,'i').test(message.from || '');
    const subjectOk=!r.subjectPattern || new RegExp(r.subjectPattern,'i').test(message.subject || '');
    const bodyOk=!r.keywordPattern || new RegExp(r.keywordPattern,'i').test((message.subject || '')+' '+(message.bodyText || ''));
    const attachmentOk=!r.attachmentPattern || (message.attachmentNames || []).some(n=>new RegExp(r.attachmentPattern,'i').test(n));
    if(senderOk && subjectOk && bodyOk && attachmentOk) return {matched:true,ruleId:r.ruleId,category:r.suggestedCategory || '',destination:r.destination || 'KnowledgeInbox',visibility:'PRIVATE'};
  }
  return {matched:false,ruleId:'',category:'',destination:'UnclassifiedInbox',visibility:'PRIVATE'};
}
function saveIntakeRule(token, rule) {
  const actor=requireRole_(token,['ADMIN']);
  const sh=portalSheet_(KH.SHEETS.RULES,KH_HEADERS.IntakeRules);
  if(!rule || !rule.name) throw new Error('Rule name is required.');
  const id=rule.ruleId || Utilities.getUuid(), values=sh.getDataRange().getValues();
  const record=[id,String(rule.name),rule.enabled===false?false:true,Number(rule.priority || 100),
    String(rule.senderPattern || ''),String(rule.subjectPattern || ''),String(rule.keywordPattern || ''),
    String(rule.attachmentPattern || ''),String(rule.suggestedCategory || ''),'KnowledgeInbox','PRIVATE',new Date(),new Date()];
  let target=0;
  for(let i=1;i<values.length;i++) if(String(values[i][0])===id){target=i+1;break;}
  if(target) sh.getRange(target,1,1,record.length).setValues([record]); else sh.appendRow(record);
  audit_(actor.username,'INTAKE_RULE_SAVE','IntakeRule',id,null,{name:record[1],enabled:record[2]},'admin');
  return {ruleId:id,saved:true};
}
/** Called by an Apps Script time trigger after Gmail scope approval. Never publishes content. */
function pollKnowledgeInbox() {
  const props=PropertiesService.getScriptProperties();
  const labelName=props.getProperty('KH_GMAIL_LABEL') || 'KH-Knowledge-Inbox';
  const label=GmailApp.getUserLabelByName(labelName);
  if(!label) return {processed:0,reason:'Create Gmail label '+labelName+' and configure KH_GMAIL_LABEL.'};
  const threads=label.getThreads(0,50), inbox=portalSheet_(KH.SHEETS.INTAKE,KH_HEADERS.KnowledgeInbox);
  const seen={}; const data=inbox.getDataRange().getValues();
  for(let i=1;i<data.length;i++) seen[String(data[i][0])]=true;
  let processed=0;
  threads.forEach(thread=>thread.getMessages().forEach(msg=>{
    const id=msg.getId(); if(seen[id]) return;
    const attachments=msg.getAttachments({includeInlineImages:false,includeAttachments:true});
    const record=[id,msg.getDate(),msg.getFrom(),msg.getSubject(),msg.getPlainBody(),msg.getBody(),
      JSON.stringify(attachments.map(a=>({name:a.getName(),contentType:a.getContentType(),size:a.getBytes().length}))),
      '', 'PENDING_REVIEW','',''];
    inbox.appendRow(record); processed++;
  }));
  return {processed:processed,threads:threads.length};
}
