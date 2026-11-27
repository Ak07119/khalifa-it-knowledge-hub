/** V2 configuration. Runtime settings are stored in Script Properties / Settings sheet. */
const KH = Object.freeze({
  NAME: 'Khalifa IT Knowledge Hub',
  VERSION: '2.0.0-dev',
  ROLES: ['ADMIN','CONTRIBUTOR','VIEWER'],
  DEFAULT_VISIBILITY: 'PRIVATE',
  INVENTORY_INVALID_SERIALS: ['INVALID','UNKNOWN','N/A','NA','NONE','NULL','0'],
  SHEETS: {
    USERS:'Users', DOCUMENTS:'Documents', SETTINGS:'Settings', AUDIT:'AuditLog',
    INVENTORY:'ComputerInventory', INVENTORY_HISTORY:'InventoryHistory',
    IMPORTS:'InventoryImports', IMPORT_ROWS:'InventoryImportRows',
    INTAKE:'KnowledgeInbox', UNCLASSIFIED:'UnclassifiedInbox',
    RULES:'IntakeRules', ASSETS:'KnowledgeAssets', CATEGORIES:'Categories'
  }
});
const KH_HEADERS = {
  Settings:['key','value','updatedAt','updatedBy'],
  AuditLog:['id','timestamp','actor','action','entityType','entityId','beforeJson','afterJson','source'],
  ComputerInventory:['serialNumber','hostname','manufacturer','model','osName','osVersion','username','lastSeenAt','lastImportId','createdAt','updatedAt','status'],
  InventoryHistory:['id','serialNumber','fieldName','oldValue','newValue','changedAt','sourceReport','importId','sourceColumn'],
  InventoryImports:['importId','fileName','uploadedBy','uploadedAt','rowCount','acceptedRows','ignoredRows','duplicateRows','status','summaryJson'],
  InventoryImportRows:['importId','rowNumber','serialNumber','decision','reason','rawJson'],
  KnowledgeInbox:['messageId','receivedAt','sender','subject','bodyText','bodyHtml','attachmentIdsJson','suggestedCategory','status','reviewedBy','reviewedAt'],
  UnclassifiedInbox:['messageId','receivedAt','sender','subject','reason','rawJson','status'],
  IntakeRules:['ruleId','name','enabled','priority','senderPattern','subjectPattern','keywordPattern','attachmentPattern','suggestedCategory','destination','defaultVisibility','createdAt','updatedAt'],
  KnowledgeAssets:['assetId','knowledgeId','assetType','fileId','fileName','mimeType','hash','createdAt'],
  Categories:['categoryId','nameEn','nameAr','enabled','sortOrder']
};
