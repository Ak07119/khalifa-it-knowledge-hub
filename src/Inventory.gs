/**
 * Computer inventory import core.
 * Serial Number is the ONLY identity key. Hostname is descriptive only.
 * Import is additive; it never deletes a device or clears a field because a report omits it.
 */
function normalizeSerial_(value) {
  const s = String(value == null ? '' : value).trim().toUpperCase().replace(/\s+/g,'');
  if (!s || KH.INVENTORY_INVALID_SERIALS.includes(s)) return '';
  return s;
}
function normalizeHeader_(value) {
  return String(value || '').replace(/^\s*PowerShell\s*[:_-]?\s*/i,'').trim().toLowerCase().replace(/[^a-z0-9]/g,'');
}
function mapInventoryColumns_(headers, mapping) {
  const normalized = headers.map(normalizeHeader_);
  const result = {};
  Object.keys(mapping || {}).forEach(field => {
    const wanted = normalizeHeader_(mapping[field]);
    const index = normalized.indexOf(wanted);
    if (index >= 0) result[field] = index;
  });
  return result;
}
function previewInventoryImport(rows, headers, mapping, fileName) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('Import contains no data rows.');
  const columns = mapInventoryColumns_(headers,mapping);
  if (columns.serialNumber == null) throw new Error('Serial Number column mapping is required.');
  const seen = {};
  const preview = {fileName:fileName || 'inventory-import',totalRows:rows.length,accepted:[],ignored:[],duplicates:[],columnMap:columns};
  rows.forEach((row,i) => {
    const serial = normalizeSerial_(row[columns.serialNumber]);
    const raw = {};
    headers.forEach((h,j) => raw[String(h)] = row[j] == null ? '' : row[j]);
    if (!serial) { preview.ignored.push({rowNumber:i+2,reason:'Missing or invalid Serial Number',raw:raw}); return; }
    if (seen[serial]) { preview.duplicates.push({rowNumber:i+2,serialNumber:serial,firstRow:seen[serial],raw:raw}); return; }
    seen[serial]=i+2;
    preview.accepted.push({rowNumber:i+2,serialNumber:serial,values:inventoryValuesFromRow_(row,columns),raw:raw});
  });
  return preview;
}
function inventoryValuesFromRow_(row, columns) {
  const fields=['hostname','manufacturer','model','osName','osVersion','username'];
  const out={};
  fields.forEach(f=>{ if (columns[f] != null) { const v=String(row[columns[f]] == null ? '' : row[columns[f]]).trim(); if (v) out[f]=v; } });
  return out;
}
function commitInventoryImport(token, preview) {
  const actor=requireRole_(token,['ADMIN']);
  if (!preview || !Array.isArray(preview.accepted)) throw new Error('Invalid import preview.');
  const importId=Utilities.getUuid(), sh=portalSheet_(KH.SHEETS.INVENTORY,KH_HEADERS.ComputerInventory);
  const history=portalSheet_(KH.SHEETS.INVENTORY_HISTORY,KH_HEADERS.InventoryHistory);
  const existing=inventoryIndex_(sh), now=new Date();
  let updated=0, inserted=0;
  preview.accepted.forEach(item=>{
    const serial=normalizeSerial_(item.serialNumber);
    if (!serial) return; // defense in depth
    let row=existing[serial], before=null;
    if (!row) {
      sh.appendRow([serial,'','','','','','',now,importId,now,now,'ACTIVE']);
      row=sh.getLastRow(); existing[serial]=row; inserted++;
    } else { before=sh.getRange(row,1,1,KH_HEADERS.ComputerInventory.length).getValues()[0]; updated++; }
    const fieldCols={hostname:2,manufacturer:3,model:4,osName:5,osVersion:6,username:7};
    Object.keys(fieldCols).forEach(field=>{
      const value=item.values && item.values[field];
      if (value == null || value === '') return; // missing never overwrites
      const col=fieldCols[field], old=sh.getRange(row,col).getValue();
      if (String(old) !== String(value)) {
        history.appendRow([Utilities.getUuid(),serial,field,String(old || ''),String(value),now,preview.fileName,importId,field]);
        sh.getRange(row,col).setValue(value);
      }
    });
    sh.getRange(row,8,1,5).setValues([[now,importId,before ? before[9] : now,now,'ACTIVE']]);
  });
  const imports=portalSheet_(KH.SHEETS.IMPORTS,KH_HEADERS.InventoryImports);
  imports.appendRow([importId,preview.fileName,actor.username,now,preview.totalRows,preview.accepted.length,preview.ignored.length,preview.duplicates.length,'COMPLETED',JSON.stringify({inserted:inserted,updated:updated})]);
  const rowsLog=portalSheet_(KH.SHEETS.IMPORT_ROWS,KH_HEADERS.InventoryImportRows);
  (preview.ignored || []).forEach(x=>rowsLog.appendRow([importId,x.rowNumber,'','IGNORED',x.reason,JSON.stringify(x.raw)]));
  (preview.duplicates || []).forEach(x=>rowsLog.appendRow([importId,x.rowNumber,x.serialNumber,'DUPLICATE_REVIEW','Duplicate serial in same report',JSON.stringify(x.raw)]));
  audit_(actor.username,'INVENTORY_IMPORT','Import',importId,null,{inserted:inserted,updated:updated,ignored:preview.ignored.length,duplicates:preview.duplicates.length},'inventory');
  return {importId:importId,inserted:inserted,updated:updated,ignored:preview.ignored.length,duplicates:preview.duplicates.length};
}
function inventoryIndex_(sheet) {
  const v=sheet.getDataRange().getValues(), index={};
  for(let i=1;i<v.length;i++){ const serial=normalizeSerial_(v[i][0]); if(serial && !index[serial]) index[serial]=i+1; }
  return index;
}
