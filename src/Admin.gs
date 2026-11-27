function adminGetSettings(token) {
  requireRole_(token,['ADMIN']);
  const sh=portalSheet_(KH.SHEETS.SETTINGS,KH_HEADERS.Settings), v=sh.getDataRange().getValues(), out={};
  for(let i=1;i<v.length;i++) if(v[i][0]) out[String(v[i][0])]=v[i][1];
  return out;
}
function adminSetSetting(token,key,value) {
  const actor=requireRole_(token,['ADMIN']);
  key=String(key || '').trim();
  if(!/^[A-Z0-9_.-]{2,80}$/.test(key)) throw new Error('Invalid setting key.');
  const sh=portalSheet_(KH.SHEETS.SETTINGS,KH_HEADERS.Settings), v=sh.getDataRange().getValues();
  let row=0, old='';
  for(let i=1;i<v.length;i++) if(String(v[i][0])===key){row=i+1;old=v[i][1];break;}
  const record=[key,String(value == null ? '' : value),new Date(),actor.username];
  if(row) sh.getRange(row,1,1,4).setValues([record]); else sh.appendRow(record);
  audit_(actor.username,'SETTING_UPDATE','Setting',key,{value:old},{value:record[1]},'admin');
  return {key:key,value:record[1]};
}
function adminListIntakeRules(token) {
  requireRole_(token,['ADMIN']);
  const v=portalSheet_(KH.SHEETS.RULES,KH_HEADERS.IntakeRules).getDataRange().getValues();
  return v.slice(1).filter(r=>r[0]).map(r=>({ruleId:r[0],name:r[1],enabled:r[2],priority:r[3],senderPattern:r[4],subjectPattern:r[5],keywordPattern:r[6],attachmentPattern:r[7],suggestedCategory:r[8],destination:r[9],defaultVisibility:'PRIVATE'}));
}
