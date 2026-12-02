function hashPassword_(password, salt) {
  let b = salt + '|' + password;
  for (let i = 0; i < 12000; i++) {
    const d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, b, Utilities.Charset.UTF_8);
    b = Utilities.base64Encode(d);
  }
  return b;
}

function createFirstAdmin(email, password) {
  if (!PropertiesService.getScriptProperties().getProperty('KH_DB_ID')) {
    throw new Error('Run setupProject() first.');
  }
  ensureSchema_();
  if (rows_(KH.SHEETS.USERS).length) {
    throw new Error('Bootstrap admin already exists. Use Admin > Users.');
  }
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !/@/.test(cleanEmail) || !password || String(password).length < 14) {
    throw new Error('Use a valid email and password of at least 14 characters.');
  }
  const salt = Utilities.getUuid() + Utilities.getUuid();
  appendObject_(KH.SHEETS.USERS, {
    userId: Utilities.getUuid(),
    email: cleanEmail,
    displayName: 'Ahmed Khalifa',
    role: 'ADMIN',
    passwordSalt: salt,
    passwordHash: hashPassword_(String(password), salt),
    active: true,
    mustChangePassword: true,
    createdAt: new Date(),
    lastLogin: '',
    language: 'en',
    theme: 'dark'
  });
  audit_(cleanEmail, 'BOOTSTRAP_ADMIN', 'User', cleanEmail, {});
}

function login(email, password) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const u = rows_(KH.SHEETS.USERS).find(
    x => String(x.email || '').toLowerCase() === cleanEmail && String(x.active) === 'true'
  );
  if (!u || hashPassword_(String(password || ''), u.passwordSalt) !== u.passwordHash) {
    audit_(cleanEmail, 'LOGIN_FAILED', 'User', cleanEmail, {});
    throw new Error('Invalid username or password.');
  }
  const idleMinutes = Math.max(1, Number(getSetting_('sessionIdleMinutes', KH.SESSION_IDLE_MINUTES)) || KH.SESSION_IDLE_MINUTES);
  const sid = Utilities.getUuid();
  const now = Date.now();
  const token = signSession_({ sid, email: u.email, iat: now });
  CacheService.getScriptCache().put(
    'sess_' + sid,
    JSON.stringify({ email: u.email, role: u.role, last: now }),
    idleMinutes * 60
  );
  upsertBy_(KH.SHEETS.USERS, 'userId', { ...u, lastLogin: new Date() });
  audit_(u.email, 'LOGIN', 'Session', sid, {});
  return {
    token,
    profile: {
      email: u.email,
      displayName: u.displayName,
      role: u.role,
      language: u.language || getSetting_('defaultLanguage', 'en'),
      theme: u.theme || getSetting_('defaultTheme', 'dark'),
      mustChangePassword: String(u.mustChangePassword) === 'true'
    },
    idleMinutes
  };
}

function signSession_(payload) {
  const props = PropertiesService.getScriptProperties();
  const secret = props.getProperty('KH_SESSION_SECRET') || (() => {
    const s = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty('KH_SESSION_SECRET', s);
    return s;
  })();
  const p = Utilities.base64EncodeWebSafe(JSON.stringify(payload));
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(p, secret));
  return p + '.' + sig;
}

function verifyAndParseToken_(token) {
  if (!token) return null;
  const parts = String(token).split('.');
  if (parts.length !== 2) return null;
  const secret = PropertiesService.getScriptProperties().getProperty('KH_SESSION_SECRET');
  if (!secret) return null;
  const expected = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(parts[0], secret));
  if (expected !== parts[1]) return null;
  return JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
}

function validateSession_(token) {
  if (!token) throw new Error('Session expired. Please sign in again.');
  const parts = String(token).split('.');
  if (parts.length !== 2) throw new Error('Invalid session.');
  const secret = PropertiesService.getScriptProperties().getProperty('KH_SESSION_SECRET');
  if (!secret) throw new Error('Session configuration missing.');
  const expected = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(parts[0], secret));
  if (expected !== parts[1]) throw new Error('Invalid session signature.');

  const p = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
  const cache = CacheService.getScriptCache();
  const key = 'sess_' + p.sid;
  const raw = cache.get(key);
  if (!raw) throw new Error('Session expired. Please sign in again.');

  const s = JSON.parse(raw);
  const idle = Math.max(1, Number(getSetting_('sessionIdleMinutes', KH.SESSION_IDLE_MINUTES)) || KH.SESSION_IDLE_MINUTES) * 60000;
  if (Date.now() - Number(s.last || 0) > idle) {
    cache.remove(key);
    throw new Error('Session expired. Please sign in again.');
  }
  s.last = Date.now();
  cache.put(key, JSON.stringify(s), Math.ceil(idle / 1000));

  const user = rows_(KH.SHEETS.USERS).find(
    x => String(x.email || '').toLowerCase() === String(p.email || '').toLowerCase() && String(x.active) === 'true'
  );
  if (!user) throw new Error('Account disabled.');
  return user;
}

function logout(token) {
  try {
    const p = verifyAndParseToken_(token);
    if (p && p.sid) {
      CacheService.getScriptCache().remove('sess_' + p.sid);
      audit_(p.email || 'SYSTEM', 'LOGOUT', 'Session', p.sid, {});
    }
  } catch (e) {
    console.error(e);
  }
  return true;
}

function changeOwnPassword(token, oldPass, newPass) {
  const u = validateSession_(token);
  if (!newPass || String(newPass).length < 14) {
    throw new Error('Password must be at least 14 characters.');
  }
  const live = rows_(KH.SHEETS.USERS).find(x => x.userId === u.userId);
  if (!live || hashPassword_(String(oldPass || ''), live.passwordSalt) !== live.passwordHash) {
    throw new Error('Current password is incorrect.');
  }
  const salt = Utilities.getUuid() + Utilities.getUuid();
  upsertBy_(KH.SHEETS.USERS, 'userId', {
    ...live,
    passwordSalt: salt,
    passwordHash: hashPassword_(String(newPass), salt),
    mustChangePassword: false
  });
  audit_(u.email, 'PASSWORD_CHANGE', 'User', u.userId, {});
  return true;
}

function requireRole_(token, roles) {
  const u = validateSession_(token);
  if (String(u.mustChangePassword) === 'true') {
    throw new Error('You must change your temporary password first.');
  }
  if (roles.indexOf(u.role) < 0) {
    throw new Error('Insufficient permissions.');
  }
  return u;
}

function adminAddUser(token, email, name, role, password) {
  const a = requireRole_(token, ['ADMIN']);
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !/@/.test(cleanEmail)) throw new Error('Valid email is required.');
  if (!['ADMIN', 'CONTRIBUTOR', 'VIEWER'].includes(role)) throw new Error('Invalid role');
  if (!password || String(password).length < 14) throw new Error('Password must be at least 14 characters.');
  if (rows_(KH.SHEETS.USERS).some(u => String(u.email || '').toLowerCase() === cleanEmail)) {
    throw new Error('User already exists.');
  }
  const salt = Utilities.getUuid() + Utilities.getUuid();
  appendObject_(KH.SHEETS.USERS, {
    userId: Utilities.getUuid(),
    email: cleanEmail,
    displayName: String(name || cleanEmail).trim(),
    role,
    passwordSalt: salt,
    passwordHash: hashPassword_(String(password), salt),
    active: true,
    mustChangePassword: true,
    createdAt: new Date(),
    lastLogin: '',
    language: getSetting_('defaultLanguage', 'en'),
    theme: getSetting_('defaultTheme', 'dark')
  });
  audit_(a.email, 'USER_CREATE', 'User', cleanEmail, { role });
  return true;
}

// Existing administrative helpers retained from the uploaded baseline.
function onOpen(){try{SpreadsheetApp.getUi().createMenu('Khalifa Hub').addItem('Install hourly Gmail trigger','installHourlyGmailTrigger').addToUi();}catch(e){}}
function adminListUsers(token){requireRole_(token,['ADMIN']);return rows_(KH.SHEETS.USERS).map(u=>({email:u.email,name:u.displayName,role:u.role,active:u.active,mustChangePassword:u.mustChangePassword,lastLogin:u.lastLogin}));}
function adminSetUserActive(token,email,active){const a=requireRole_(token,['ADMIN']);const u=rows_(KH.SHEETS.USERS).find(x=>x.email===email);if(!u)throw new Error('User not found');u.active=!!active;upsertBy_(KH.SHEETS.USERS,'userId',u);audit_(a.email,'USER_STATUS','User',email,{active});return true;}
function adminListRules(token){requireRole_(token,['ADMIN']);return rows_(KH.SHEETS.RULES);}
function adminImportHistory(token){requireRole_(token,['ADMIN']);return rows_(KH.SHEETS.HISTORY).slice(-100).reverse();}
function adminUpdateSetting(token,key,value){const a=requireRole_(token,['ADMIN']);const allowed=['gmailSender'];if(!allowed.includes(key))throw new Error('Setting is fixed by approved project decisions.');setSetting_(key,value);audit_(a.email,'SETTING_UPDATE','Setting',key,{value});return true;}
