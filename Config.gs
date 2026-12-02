const KH = Object.freeze({
  NAME: 'Khalifa IT Knowledge Hub',
  SUBTITLE: 'Information Technology Knowledge & Solutions Portal',
  SESSION_IDLE_MINUTES: 15,
  GMAIL_SCAN_MINUTES: 60,
  DEFAULT_SENDER: 'ahmed.khalifa@xceedcc.com',
  OWNER_MAILBOX: 'ah.khalifa7119@gmail.com',
  SHEETS: {
    USERS:'Users', SETTINGS:'Settings', CONTENT:'KnowledgeContent',
    DEVICES:'ComputerInventory', DISKS:'DiskInventory',
    APPS:'SoftwareInventory', BITLOCKER:'BitLockerData',
    HISTORY:'ImportHistory', RULES:'PDQRules', EMAILS:'ProcessedEmails',
    AUDIT:'AuditLog', PENDING:'ImportExceptions', FILES:'StoredFiles',
    DRIVE:'DriveSpace', WINDOWS:'WindowsDetails', NAMEHISTORY:'ComputerNameHistory'
  },
  PRIVATE: 'PRIVATE',
  PUBLIC: 'PUBLIC',
  IMPORTABLE: ['csv','xls','xlsx'],
  ARCHIVE_ONLY: ['pdf','png','jpg','jpeg','rtf','mht','mhtml','xps','html','htm','txt','doc','docx','ppt','pptx','zip','7z','log','xml','json']
});
