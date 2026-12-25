window.khMergeDisks=function(list){/* one physical disk can arrive twice: PDQ disk report (NVMe hex id) + Health report (real serial). Same model+size and pdqDiskId = the hex id => show once, with the Health-report serial. */
  const hex=/^[0-9A-Fa-f]{4}_[0-9A-Fa-f]{4}_.*\.$/;const isHex=x=>hex.test(x.diskSerial||'');const skip=new Set();const out=[];
  list.forEach((a,i)=>{if(!isHex(a))return;const j=list.findIndex((b,k)=>k!==i&&!skip.has(k)&&!isHex(b)&&(b.pdqDiskId||'')===(a.diskSerial||'')&&(b.model||'')===(a.model||'')&&String(b.sizeGB||'')===String(a.sizeGB||''));
  if(j>=0){skip.add(i);const b=list[j];const m=Object.assign({},a);Object.keys(b).forEach(k=>{if(b[k]!==''&&b[k]!=null)m[k]=b[k]});m.smartStatus=a.smartStatus||b.smartStatus;m.physicalType=a.physicalType||b.physicalType;list[j]=m}});
  /* the CrystalDiskInfo (Health) report holds the real disk serials: when this device has it, a PDQ hex id left unpaired is not shown */
  const hasCrystal=list.some((x,i)=>!skip.has(i)&&!isHex(x)&&((x.healthPercent||'')!==''||(x.healthStatus||'')!==''));
  list.forEach((x,i)=>{if(skip.has(i))return;if(isHex(x)&&hasCrystal)return;out.push(isHex(x)?Object.assign({},x,{diskSerial:'',noRealSerial:true}):x)});
  return out};
/* Khalifa IT Knowledge Hub — browser API layer backed by Supabase.
 * Replaces the old Apps Script `apiDispatch`. The UI keeps calling
 * runApi('apiXxx', token, ...) and gets the same return shapes as before.
 * The `token` argument is ignored: the Supabase session is the credential,
 * and every permission is enforced server-side by Row Level Security. */
(function () {
  'use strict';

  const cfg = window.KH_CONFIG || {};
  const NAME = 'Khalifa IT Knowledge Hub';
  const SUBTITLE = 'Information Technology Knowledge & Solutions Portal';
  const DEFAULT_SENDER = 'ahmed.khalifa@xceedcc.com';
  const IDLE_MIN = Number(cfg.IDLE_MINUTES) || 15;
  const ALL = ['ADMIN', 'CONTRIBUTOR', 'VIEWER'];
  const INV = ALL.concat(['IT_TEAM', 'ODIGEO']); // inventory-only roles (read-only device data); ODIGEO is limited to Odigeo devices by the database
  const FAMILIES = ['ARCHIVE_ONLY', 'MASTER', 'APPLICATIONS_GROUPED', 'BITLOCKER', 'DISK', 'DISK_HEALTH', 'WINDOWS_KEY', 'DRIVE_SPACE', 'AD_STALE', 'APPLICATIONS', 'TPM_CERT', 'SHIFT_SCHEDULE'];

  const configured = cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY &&
    !/YOUR-PROJECT-REF|YOUR-ANON/.test(cfg.SUPABASE_URL + cfg.SUPABASE_ANON_KEY);
  if (!configured || !window.supabase) {
    window.runApi = async function () {
      throw new Error(configured ? 'Supabase library failed to load.' : 'Supabase is not configured. Edit config.js with your project URL and anon key.');
    };
    return;
  }

  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, storage: window.sessionStorage }
  });

  // ---------------------------------------------------------------- helpers
  const fail = (e, fallback) => { throw new Error((e && e.message) || fallback || 'Server request failed'); };
  async function q(builder) { const r = await builder; if (r.error) fail(r.error); return r.data; }
  async function fetchAll(build) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const rows = await q(build().range(from, from + 999));
      out.push(...rows);
      if (rows.length < 1000) break;
    }
    return out;
  }
  function blobToBase64(blob) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).split(',')[1] || '');
      r.onerror = () => rej(new Error('Could not read file.'));
      r.readAsDataURL(blob);
    });
  }
  function b64ToBytes(b64) {
    const bin = atob(b64 || '');
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16);
  }));
  const nowIso = () => new Date().toISOString();
  const ext = n => String(n || '').split('.').pop().toLowerCase();

  async function invokeFn(name, body) {
    const { data, error } = await sb.functions.invoke(name, { body });
    if (error) {
      let msg = error.message;
      try { if (error.context && error.context.json) { const j = await error.context.json(); if (j && j.error) msg = j.error; } } catch (e) { /* ignore */ }
      throw new Error(msg || 'Function call failed');
    }
    if (data && data.error) throw new Error(data.error);
    return data;
  }

  // ---------------------------------------------------------------- session / profile
  let cached = null;
  async function me(force) {
    if (cached && !force) return cached;
    const { data: { session } } = await sb.auth.getSession();
    if (!session) throw new Error('Session expired. Please sign in again.');
    const { data, error } = await sb.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
    if (error) fail(error);
    if (!data || !data.active) throw new Error('Account disabled.');
    cached = data;
    return data;
  }
  async function need(roles) {
    const u = await me();
    if (u.mustChangePassword) throw new Error('You must change your temporary password first.');
    if (roles.indexOf(u.role) < 0) throw new Error('Insufficient permissions.');
    return u;
  }
  function profileSafe(u) {
    return {
      email: u.email, displayName: u.displayName, role: u.role,
      mustChangePassword: !!u.mustChangePassword,
      jobTitle: u.jobTitle || 'IT Support Senior Supervisor',
      department: u.department || 'Xceed Contact Center',
      aboutMe: u.aboutMe || '', photoUrl: u.photoUrl || '',
      language: u.language || 'en', hasPhoto: !!u.photoPath
    };
  }
  async function audit(action, type, id, details) {
    try { await sb.rpc('kh_audit', { p_action: action, p_type: type, p_id: String(id || ''), p_details: details || {} }); } catch (e) { /* best effort */ }
  }

  // idle sign-out (client side, in addition to the Supabase token lifetime)
  let idleTimer = null, loggedIn = false, lastArm = 0;
  function armIdle() {
    clearTimeout(idleTimer);
    lastArm = Date.now();
    idleTimer = setTimeout(() => {
      if (!loggedIn) return;
      if (typeof window.toast === 'function') window.toast('Signed out after ' + IDLE_MIN + ' minutes of inactivity.');
      if (typeof window.logoutNow === 'function') window.logoutNow();
    }, IDLE_MIN * 60000);
  }
  ['click', 'keydown', 'touchstart', 'mousemove'].forEach(ev =>
    window.addEventListener(ev, () => { if (loggedIn && Date.now() - lastArm > 5000) armIdle(); }, { passive: true }));

  // ---------------------------------------------------------------- auth
  async function apiLogin(email, password) {
    let e = String(email || '').trim().toLowerCase();
    if (e && e.indexOf('@') < 0) e = e.replace(/\s+/g, '.') + '@xceedcc.com'; // username -> company email
    const { error } = await sb.auth.signInWithPassword({ email: e, password: String(password || '') });
    if (error) { try { await sb.rpc('kh_login_failed', { p_email: e }); } catch (x) { /* ignore */ } throw new Error('Invalid username or password.'); }
    cached = null;
    let u;
    try { u = await me(true); } catch (err) {
      await sb.auth.signOut();
      throw new Error(err.message === 'Account disabled.' ? 'Account disabled.' : 'Invalid username or password.');
    }
    try { await sb.rpc('kh_login_done'); } catch (x) { /* ignore */ }
    loggedIn = true; armIdle(); startPresence();
    return { token: 'supabase-session', profile: profileSafe(u), idleMinutes: IDLE_MIN };
  }
  // page reload: pick the existing tab session back up (sessionStorage), no new password needed
  async function apiResume() {
    try {
      const { data: { session } } = await sb.auth.getSession();
      if (!session) return null;
      const u = await me(true);
      if (u.mustChangePassword) return { token: 'supabase-session', profile: profileSafe(u), idleMinutes: IDLE_MIN };
      loggedIn = true; armIdle(); startPresence();
      return { token: 'supabase-session', profile: profileSafe(u), idleMinutes: IDLE_MIN };
    } catch (e) { return null; }
  }
  async function apiLogout() {
    try { await audit('LOGOUT', 'Session', '', {}); } catch (e) { /* ignore */ }
    loggedIn = false; stopPresence(); clearTimeout(idleTimer); cached = null;
    try { await sb.auth.signOut(); } catch (e) { /* ignore */ }
    return true;
  }
  async function apiChangePassword(token, oldPass, newPass) {
    const u = await me(true);
    if (!newPass || String(newPass).length < 14) throw new Error('Password must be at least 14 characters.');
    const { error: e1 } = await sb.auth.signInWithPassword({ email: u.email, password: String(oldPass || '') });
    if (e1) throw new Error('Current password is incorrect.');
    const { error: e2 } = await sb.auth.updateUser({ password: String(newPass) });
    if (e2) throw new Error(e2.message || 'Could not change password.');
    cached = null;
    await me(true);
    await audit('PASSWORD_CHANGE', 'User', u.id, {});
    return true;
  }

  // ---------------------------------------------------------------- settings / branding
  async function publicSettings() {
    const rows = await q(sb.from('settings').select('key,value').in('key', ['portalTitle', 'portalSubtitle', 'portalLogoPath', 'themeAccent']));
    return Object.fromEntries(rows.map(r => [r.key, r.value]));
  }
  async function allSettings() {
    const rows = await q(sb.from('settings').select('key,value'));
    return Object.fromEntries(rows.map(r => [r.key, r.value]));
  }
  async function setSetting(key, value) {
    await q(sb.from('settings').upsert({ key, value: String(value), updatedAt: nowIso() }));
  }
  async function apiGetLogo() {
    const s = await publicSettings();
    if (!s.portalLogoPath) return null;
    const url = sb.storage.from('branding').getPublicUrl(s.portalLogoPath).data.publicUrl;
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    return { mimeType: blob.type || 'image/png', base64: await blobToBase64(blob) };
  }
  async function apiSaveLogo(token, b64, mime, name) {
    await need(['ADMIN']);
    if (!/^image\/(png|jpeg|webp)$/.test(mime)) throw new Error('Use PNG, JPEG or WebP.');
    const bytes = b64ToBytes(b64);
    if (bytes.length > 2 * 1024 * 1024) throw new Error('Logo must be 2 MB or smaller.');
    const old = (await publicSettings()).portalLogoPath;
    const path = 'logo-' + Date.now();
    const up = await sb.storage.from('branding').upload(path, new Blob([bytes], { type: mime }), { contentType: mime, upsert: true });
    if (up.error) fail(up.error);
    await setSetting('portalLogoPath', path);
    if (old) { try { await sb.storage.from('branding').remove([old]); } catch (e) { /* ignore */ } }
    await audit('LOGO_UPDATE', 'Settings', 'portalLogo', {});
    return true;
  }
  async function apiSaveBranding(token, data) {
    await need(['ADMIN']);
    for (const k of ['portalTitle', 'portalSubtitle', 'logoData', 'themeAccent']) {
      if (data && data[k] !== undefined) await setSetting(k, data[k]);
    }
    await audit('BRANDING_UPDATE', 'Settings', 'branding', {});
    return true;
  }
  async function apiGetSettings() {
    await need(['ADMIN']);
    const s = await allSettings();
    return {
      portalTitle: s.portalTitle || NAME + ' V2.0',
      portalSubtitle: s.portalSubtitle || SUBTITLE,
      themeAccent: s.themeAccent || '#00d9ff',
      gmailSender: s.gmailSender || DEFAULT_SENDER,
      sessionIdleMinutes: IDLE_MIN,
      gmailScanMinutes: 60
    };
  }

  // ---------------------------------------------------------------- dashboard
  const ZERO_STATS = { devices: 0, content: 0, public: 0, private: 0, users: 0, imports: 0, apps: 0, disks: 0 };
  const CONTENT_SELECT = '*, stored_files(fileId)';
  function publicContent(c) {
    const f = (c.stored_files && c.stored_files[0]) || null;
    return {
      contentId: c.contentId, title: c.title, category: c.category, summary: c.summary,
      body: c.body || '', videoUrl: c.videoUrl || '', visibility: c.visibility || 'PRIVATE', createdAt: c.createdAt,
      fileId: f ? f.fileId : ''
    };
  }
  async function apiPublicHome() {
    const [rows, s] = await Promise.all([
      q(sb.from('knowledge_content').select(CONTENT_SELECT).eq('status', 'ACTIVE').eq('visibility', 'PUBLIC')
        .order('createdAt', { ascending: false }).limit(8)),
      publicSettings()
    ]);
    const content = rows.map(publicContent);
    return { name: s.portalTitle || NAME, subtitle: s.portalSubtitle || SUBTITLE, content, stats: { articles: content.length } };
  }
  async function apiPublicListContent() {
    const rows = await q(sb.from('knowledge_content').select(CONTENT_SELECT).eq('status', 'ACTIVE').eq('visibility', 'PUBLIC')
      .order('createdAt', { ascending: false }));
    return rows.map(publicContent);
  }
  async function apiBootstrap() {
    const u = await me(true);
    if (u.mustChangePassword) {
      return { profile: profileSafe(u), stats: ZERO_STATS, recentImports: [], recentContent: [],
        system: { gmailRules: 0, sessionMinutes: IDLE_MIN, scanMinutes: 60 } };
    }
    const [stats, recentImports, recentContent] = await Promise.all([
      q(sb.rpc('kh_stats')),
      q(sb.from('import_history').select('*').order('processedAt', { ascending: false }).limit(6)),
      q(sb.from('knowledge_content').select(CONTENT_SELECT).eq('status', 'ACTIVE').order('createdAt', { ascending: false }).limit(6))
    ]);
    return {
      profile: profileSafe(u),
      stats: { devices: stats.devices, content: stats.content, public: stats.public, private: stats.private,
        users: stats.users, imports: stats.imports, apps: stats.apps, disks: stats.disks },
      recentImports,
      recentContent: recentContent.map(publicContent),
      system: { gmailRules: stats.gmailRules || 0, sessionMinutes: IDLE_MIN, scanMinutes: 60 }
    };
  }
  async function apiAdminStats() { return (await apiBootstrap()).stats; }

  // ---------------------------------------------------------------- content + files
  async function apiListContent() {
    await need(ALL);
    const rows = await q(sb.from('knowledge_content').select(CONTENT_SELECT).eq('status', 'ACTIVE').order('createdAt', { ascending: false }));
    return rows.map(publicContent);
  }
  function cleanVideoUrl(v) {
    v = String(v || '').trim();
    if (!v) return '';
    if (!/^https:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com|drive\.google\.com|docs\.google\.com)\//i.test(v)) throw new Error('Video link must be a YouTube or Google Drive https link.');
    return v.slice(0, 500);
  }
  async function apiCreateContent(token, data) {
    const u = await need(['ADMIN', 'CONTRIBUTOR']);
    if (!data || !String(data.title || '').trim()) throw new Error('Title is required.');
    const vis = data.visibility === 'PUBLIC' && u.role === 'ADMIN' ? 'PUBLIC' : 'PRIVATE';
    let bytes = null;
    if (data.fileBase64) {
      bytes = b64ToBytes(data.fileBase64);
      if (bytes.length > 5 * 1024 * 1024) throw new Error('Attachment exceeds 5 MB.');
    }
    const id = uuid();
    await q(sb.from('knowledge_content').insert({
      contentId: id, title: String(data.title).slice(0, 180), category: data.category || 'General',
      summary: data.summary || '', body: data.body || '', videoUrl: cleanVideoUrl(data.videoUrl), visibility: vis,
      fileName: data.fileName || '', mimeType: data.mimeType || '', createdBy: u.email
    }));
    if (bytes) {
      const fileId = uuid();
      const mime = data.mimeType || 'application/octet-stream';
      const up = await sb.storage.from('content-files').upload(fileId, new Blob([bytes], { type: mime }), { contentType: mime });
      if (up.error) {
        await sb.from('knowledge_content').update({ status: 'DELETED' }).eq('contentId', id);
        fail(up.error, 'Attachment upload failed.');
      }
      await q(sb.from('stored_files').insert({
        fileId, contentId: id, storagePath: fileId, fileName: data.fileName || 'attachment', mimeType: mime, uploadedBy: u.email
      }));
    }
    await audit('CONTENT_CREATE', 'KnowledgeContent', id, { visibility: vis });
    return { contentId: id, visibility: vis };
  }
  async function apiUpdateContent(token, id, data) {
    const u = await need(['ADMIN', 'CONTRIBUTOR']);
    data = data || {};
    const patch = { summary: data.summary || '', body: data.body || '', videoUrl: cleanVideoUrl(data.videoUrl), updatedAt: nowIso() };
    if (data.title) patch.title = String(data.title).slice(0, 180);
    if (data.category) patch.category = data.category;
    if (u.role === 'ADMIN' && (data.visibility === 'PUBLIC' || data.visibility === 'PRIVATE')) patch.visibility = data.visibility;
    const rows = await q(sb.from('knowledge_content').update(patch).eq('contentId', id).eq('status', 'ACTIVE').select('contentId'));
    if (!rows.length) throw new Error('Content not found, or you can edit only your own content.');
    await audit('CONTENT_UPDATE', 'KnowledgeContent', id, {});
    return true;
  }
  async function apiDeleteContent(token, id) {
    await need(['ADMIN', 'CONTRIBUTOR']);
    const rows = await q(sb.from('knowledge_content').update({ status: 'DELETED', updatedAt: nowIso() }).eq('contentId', id).eq('status', 'ACTIVE').select('contentId'));
    if (!rows.length) throw new Error('Content not found, or you can delete only your own content.');
    await audit('CONTENT_DELETE', 'KnowledgeContent', id, {});
    return true;
  }
  async function apiSetContentVisibility(token, id, visibility) {
    await need(['ADMIN']);
    if (visibility !== 'PUBLIC' && visibility !== 'PRIVATE') throw new Error('Invalid visibility');
    const rows = await q(sb.from('knowledge_content').update({ visibility, updatedAt: nowIso() }).eq('contentId', id).select('contentId'));
    if (!rows.length) throw new Error('Content not found');
    await audit('VISIBILITY_CHANGE', 'KnowledgeContent', id, { visibility });
    return true;
  }
  async function apiGetFile(token, fileId) {
    const f = await q(sb.from('stored_files').select('*, knowledge_content(visibility,status)').eq('fileId', fileId).maybeSingle());
    if (!f || !f.knowledge_content || f.knowledge_content.status !== 'ACTIVE') throw new Error('File not found');
    const dl = await sb.storage.from('content-files').download(f.storagePath);
    if (dl.error) throw new Error(f.knowledge_content.visibility === 'PUBLIC' ? 'File unavailable' : 'Authentication required');
    if (f.knowledge_content.visibility !== 'PUBLIC') await audit('PRIVATE_FILE_VIEW', 'File', fileId, { contentId: f.contentId });
    return { name: f.fileName, mimeType: f.mimeType || dl.data.type, base64: await blobToBase64(dl.data) };
  }

  // ---------------------------------------------------------------- inventory
  async function apiDeviceFacets(token, account) {
    await need(INV);
    return q(sb.rpc('kh_device_facets', account ? { p_account: String(account).slice(0, 20) } : {}));
  }
  async function apiDeviceCounts(token, account) {
    await need(INV);
    return q(sb.rpc('kh_device_counts', account ? { p_account: String(account).slice(0, 20) } : {}));
  }
  async function apiAccountFreshness(token, account) {
    await need(INV);
    const rows = await q(sb.from('devices_v').select('lastUpdated,sourceReport').eq('account', String(account || 'ODIGEO').slice(0, 20)).order('lastUpdated', { ascending: false }).limit(1));
    return rows && rows[0] ? { lastUpdated: rows[0].lastUpdated, sourceReport: rows[0].sourceReport } : null;
  }
  async function apiSetDeviceStatus(token, serial, status) {
    await need(['ADMIN']);
    await q(sb.rpc('kh_admin_set_device_status', { p_serial: serial, p_status: status }));
    return true;
  }
  function deviceFilters(query, text, status, f) {
    if (status === 'ACTIVE' || status === 'MISSING' || status === 'RETIRED') query = query.eq('status', status);
    if (status === 'DUPCLIENT') query = query.gt('tpDupCount', 1);   // Odigeo: same real Travel Port Client ID on 2+ devices (defaults / empty excluded)
    if (status === 'USERMISMATCH') query = query.eq('userMismatch', true).eq('status', 'ACTIVE');   // WFH L-/D- device in the latest report whose last logged-on user is not the user in its name (IT xxadmin accounts excluded)
    if (status === 'TYPEMISMATCH') query = query.eq('typeMismatch', true).eq('status', 'ACTIVE');   // WFH device in the latest report named L- but a Desktop model, or D- but a Laptop model
    const terms = String(text || '').replace(/[,()*%\\"]/g, ' ').trim().split(/\s+/).filter(Boolean).slice(0, 6);
    for (const t of terms) query = query.or(['serialNumber', 'computerName', 'model', 'currentUser', 'currentUserDisplayName', 'ipAddress', 'manufacturer', 'travelPortClientId'].map(c => c + '.ilike.*' + t + '*').join(','));
    f = f || {};
    if (f.account) query = query.eq('account', String(f.account).slice(0, 20));
    if (f.account === 'ODIGEO' && f.kind === 'WFH') query = query.or('computerName.ilike.*-L,computerName.ilike.L-*,computerName.ilike.D-*').not('computerName', 'ilike', '*-TRN');
    else if (f.account === 'ODIGEO' && f.kind === 'WFS') query = query.ilike('computerName', '*-ODA').not('computerName', 'ilike', 'L-*').not('computerName', 'ilike', 'D-*');
    else if (f.account === 'ODIGEO' && f.kind === 'TRN') query = query.ilike('computerName', '*-TRN');
    else if (f.kind === 'WFH') query = query.or('computerName.ilike.L-*,computerName.ilike.D-*,computerName.ilike.*-L').not('computerName', 'ilike', 'MACA*');
    else if (f.kind === 'WFS') query = query.not('computerName', 'ilike', 'L-*').not('computerName', 'ilike', 'D-*').not('computerName', 'ilike', '*-L').not('computerName', 'ilike', 'MACA*');
    else if (f.kind === 'SRV') query = query.ilike('computerName', 'MACA*').neq('account', 'ODIGEO');
    if (f.hw === 'DESKTOP' || f.hw === 'LAPTOP') query = query.eq('hwType', f.hw);   // Desktop / Laptop (from the model)
    else if (f.hw === 'UNKNOWN') query = query.eq('hwType', '');
    if (f.ram === 'le4') query = query.lte('ramGB', 4);
    else if (f.ram === '8') query = query.gt('ramGB', 4).lte('ramGB', 8);
    else if (f.ram === '12') query = query.gt('ramGB', 8).lte('ramGB', 12);
    else if (f.ram === '16') query = query.gt('ramGB', 12).lte('ramGB', 16);
    else if (f.ram === 'ge24') query = query.gt('ramGB', 16);
    if (f.disk === 'SSD') query = query.eq('hasSsd', true);
    else if (f.disk === 'HDD') query = query.eq('hasHdd', true);
    else if (f.disk === 'none') query = query.eq('hasSsd', false).eq('hasHdd', false);
    if (f.health === 'attn') query = query.eq('diskAttention', true);
    else if (f.health === 'ok') query = query.eq('diskAttention', false);
    if (f.maker) query = query.eq('manufacturer', String(f.maker).slice(0, 80));
    if (f.model) query = query.eq('model', String(f.model).slice(0, 120));
    if (f.rel) query = query.eq('osRelease', String(f.rel).slice(0, 40));
    if (f.os === '11') query = query.ilike('osName', '*Windows 11*');
    else if (f.os === '10') query = query.ilike('osName', '*Windows 10*');
    else if (f.os === '10pro') query = query.ilike('osName', '*Windows 10 Pro');
    else if (f.os === '10ltsc') query = query.ilike('osName', '*Windows 10*LTSC*');
    else if (f.os === 'other') query = query.not('osName', 'ilike', '*Windows 10*').not('osName', 'ilike', '*Windows 11*');
    const ago = h => new Date(Date.now() - h * 3600e3).toISOString().slice(0, 19);
    if (f.scan === 'today') query = query.gte('lastScan', ago(24));
    else if (f.scan === 'week') query = query.gte('lastScan', ago(168));
    else if (f.scan === 'stale') query = query.lt('lastScan', ago(168)).neq('lastScan', '');
    else if (f.scan === 'none') query = query.eq('lastScan', '');
    if (f.bl === 'yes') query = query.eq('hasBitlocker', true);
    else if (f.bl === 'no') query = query.eq('hasBitlocker', false);
    if (f.tpm === 'ready') query = query.ilike('tpmState', 'ready');
    else if (f.tpm === 'notready') query = query.neq('tpmState', '').not('tpmState', 'ilike', 'ready');
    else if (f.tpm === 'unknown') query = query.eq('tpmState', '');
    if (f.cat === 'GROUP' || f.cat === 'NON_GROUP' || f.cat === 'HQ' || f.cat === 'IT' || f.cat === 'TRAINING' || f.cat === 'SERVERS') query = query.eq('devCategory', f.cat);
    else if (f.cat === 'none') query = query.eq('devCategory', '');
    if (f.account === 'ODIGEO') {
      const DEF = '("G1234567","G12345678","G123456789","g123456789")';
      if (f.tp === 'real') query = query.neq('travelPortClientId', '').neq('travelPortClientId', 'Not found').not('travelPortClientId', 'in', DEF);
      else if (f.tp === 'default') query = query.in('travelPortClientId', ['G1234567', 'G12345678', 'G123456789', 'g123456789']);
      else if (f.tp === 'none') query = query.or('travelPortClientId.eq.,travelPortClientId.eq."Not found"');
    }
    if (f.dept) query = query.eq('devCode', String(f.dept).slice(0, 10));
    if (f.vpn === 'yes') query = query.eq('vpnCert', 'YES');
    else if (f.vpn === 'no') query = query.eq('vpnCert', 'NO');
    else if (f.vpn === 'unknown') query = query.eq('vpnCert', '');
    return query;
  }
  let searchLogT = null, lastSearchLogged = '', filterLogT = null, lastFilterLogged = '';
  // admin-only "software" filter: the base query becomes a function returning the same columns as devices_v, so every other filter / sort / paging chains on top unchanged
  function devBase(u, filt, withCount) {
    const sw = filt && String(filt.sw || '').trim();
    if (sw && u && ['ADMIN', 'IT_TEAM', 'ODIGEO'].includes(u.role)) {
      const mode = ['INSTALLED', 'NOT_INSTALLED', 'OTHER_VERSION'].indexOf(filt.swMode) >= 0 ? filt.swMode : 'INSTALLED';
      return sb.rpc('kh_devices_by_software', { p_name: sw.slice(0, 120), p_mode: mode, p_version: String(filt.swVer || '').slice(0, 120) }, withCount ? { count: 'exact' } : undefined);
    }
    return sb.from('devices_v').select('*', withCount ? { count: 'exact' } : undefined);
  }
  // true when the search, tab or a filter other than Software/account/sort narrows the device list
  function swNarrowed(text, status, filt) {
    filt = filt || {};
    const keys = Object.keys(filt).filter(k => ['sw', 'swMode', 'swVer', 'account', 'sort'].indexOf(k) < 0 && filt[k] !== '' && filt[k] != null && filt[k] !== false && filt[k] !== 'ALL');
    return String(text || '').trim() !== '' || (!!status && status !== 'ALL') || keys.length > 0;
  }
  // serials of the devices in the current search, tab and filters (Software filter ignored), cached per filter set
  let swSerialCache = { key: '', serials: null, at: 0 };
  async function filteredSerials(u, text, status, filt) {
    const f = Object.assign({}, filt || {}, { sw: '', swMode: '', swVer: '', sort: '' });
    const key = JSON.stringify([String(text || '').trim(), status || 'ALL', f]);
    if (swSerialCache.key === key && swSerialCache.serials && Date.now() - swSerialCache.at < 5 * 60 * 1000) return swSerialCache.serials;
    const out = [];
    for (let from = 0; from < 20000; from += 1000) {
      const part = await q(deviceFilters(sb.from('devices_v').select('serialNumber').order('serialNumber').range(from, from + 999), text, status, f));
      out.push(...part.map(x => x.serialNumber));
      if (part.length < 1000) break;
    }
    swSerialCache = { key, serials: out, at: Date.now() };
    return out;
  }
  // suggestions with device counts inside the current search, tab and filters
  async function apiSoftwareSuggestFor(token, qtext, text, status, filt) {
    const u = await need(['ADMIN', 'IT_TEAM', 'ODIGEO']);
    const acct = filt && filt.account ? String(filt.account).slice(0, 20) : '';
    if (!swNarrowed(text, status, filt)) return q(sb.rpc('kh_software_suggest', { p_q: String(qtext || '').slice(0, 80), p_account: acct }));
    const serials = await filteredSerials(u, text, status, filt);
    if (!serials.length) return [];
    return q(sb.rpc('kh_software_suggest_in', { p_q: String(qtext || '').slice(0, 80), p_serials: serials }));
  }
  // Software filter summary inside the current search, tab and filters (global numbers when nothing else narrows the list)
  async function apiSoftwareSummaryFor(token, name, text, status, filt) {
    const u = await need(['ADMIN', 'IT_TEAM', 'ODIGEO']);
    name = String(name || '').slice(0, 120);
    filt = filt || {};
    const acct = filt.account ? String(filt.account).slice(0, 20) : '';
    if (!swNarrowed(text, status, filt)) { const g = await q(sb.rpc('kh_software_summary', { p_name: name, p_account: acct })); g.filtered = false; return g; }
    const noSw = Object.assign({}, filt, { sw: '', swMode: '', swVer: '' });
    const withSw = m => Object.assign({}, filt, { sw: name, swMode: m, swVer: '' });
    const count = async f => { const r = await deviceFilters(devBase(u, f, true).range(0, 0), text, status, f); if (r.error) fail(r.error); return Number(r.count) || 0; };
    const [all, installed, notInstalled] = await Promise.all([count(noSw), count(withSw('INSTALLED')), count(withSw('NOT_INSTALLED'))]);
    let versions = [];
    if (installed > 0 && installed <= 20000) {
      const serials = [], fi = withSw('INSTALLED');
      for (let from = 0; from < installed; from += 1000) {
        const part = await q(deviceFilters(devBase(u, fi, false).select('serialNumber').order('serialNumber').range(from, from + 999), text, status, fi));
        serials.push(...part.map(x => x.serialNumber));
        if (part.length < 1000) break;
      }
      const tally = {};
      for (let i = 0; i < serials.length; i += 2000) {
        (await q(sb.rpc('kh_software_version_counts', { p_name: name, p_serials: serials.slice(i, i + 2000) }))).forEach(x => { tally[x.version] = (tally[x.version] || 0) + Number(x.devices || 0); });
      }
      versions = Object.keys(tally).map(v => ({ v, c: tally[v] })).sort((a, b) => b.c - a.c || a.v.localeCompare(b.v)).slice(0, 30);
    }
    return { installed, notInstalled, total: installed + notInstalled, noReport: Math.max(0, all - installed - notInstalled), allDevices: all, versions, filtered: true };
  }
  async function apiSoftwareSuggest(token, text, account) { await need(['ADMIN', 'IT_TEAM', 'ODIGEO']); return q(sb.rpc('kh_software_suggest', { p_q: String(text || '').slice(0, 80), p_account: String(account || '').slice(0, 20) })); }
  async function apiSoftwareList(token, text, sort, offset, limit) { await need(['ADMIN']); return q(sb.rpc('kh_software_list', { p_q: String(text || '').slice(0, 80), p_sort: sort === 'NAME' ? 'NAME' : 'DEVICES', p_limit: Math.min(Number(limit) || 50, 200), p_offset: Math.max(Number(offset) || 0, 0) })); }
  async function apiSoftwareSummary(token, name, account) { await need(['ADMIN', 'IT_TEAM', 'ODIGEO']); return q(sb.rpc('kh_software_summary', { p_name: String(name || '').slice(0, 120), p_account: String(account || '').slice(0, 20) })); }
  async function apiSearchDevices(token, text, status, offset, limit, filt) {
    const uS = await need(INV);
    offset = Math.max(0, Number(offset) || 0); limit = Math.min(500, Math.max(1, Number(limit) || 100));
    const srt = filt && (filt.sort === 'new' || filt.sort === 'old') ? filt.sort : '';
    let base = devBase(uS, filt, true);
    if (status === 'DUPCLIENT') base = base.order('travelPortClientId');
    if (srt) base = base.order('lastScan', { ascending: srt === 'old', nullsFirst: false });
    const r = await deviceFilters(base.order('computerName').order('serialNumber').range(offset, offset + limit - 1), text, status, filt);
    if (r.error) fail(r.error);
    const qtxt = String(text || '').trim();
    // filter usage (status / account / kind / RAM / disk / OS / sort ...): one log entry per distinct combination, 2.5 s after the user stops changing it
    const fl = {};
    if (status && status !== 'ALL') fl.status = status;
    Object.keys(filt || {}).forEach(function (k) { const v = filt[k]; if (v !== '' && v != null && v !== false && v !== 'ALL') fl[k] = String(v).slice(0, 60); });
    const flSig = JSON.stringify(fl);
    if (offset === 0 && flSig !== '{}') {
      clearTimeout(filterLogT); const ftot = r.count || 0;
      filterLogT = setTimeout(function () { const sig = qtxt.toLowerCase() + '|' + flSig; if (sig !== lastFilterLogged) { lastFilterLogged = sig; audit('DEVICE_FILTER', 'Computer', 'list', { filters: fl, q: qtxt.slice(0, 80), total: ftot }); } }, 2500);
    } else if (offset === 0) { lastFilterLogged = ''; clearTimeout(filterLogT); }
    if (offset === 0 && qtxt.length >= 3) {
      clearTimeout(searchLogT); const tot = r.count || 0;
      searchLogT = setTimeout(function () { if (qtxt.toLowerCase() !== lastSearchLogged) { lastSearchLogged = qtxt.toLowerCase(); audit('DEVICE_SEARCH', 'Computer', 'list', { q: qtxt.slice(0, 80), status: status || 'ALL', total: tot }); } }, 2500);
    }
    return { rows: r.data || [], total: r.count || 0 };
  }
  /*FORM_TPL_BEGIN*/const CLIENT_FORM_TPL={"[Content_Types].xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/><Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/><Override PartName=\"/xl/theme/theme1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.theme+xml\"/><Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/><Override PartName=\"/xl/sharedStrings.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml\"/><Override PartName=\"/docProps/core.xml\" ContentType=\"application/vnd.openxmlformats-package.core-properties+xml\"/><Override PartName=\"/docProps/app.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.extended-properties+xml\"/></Types>", "_rels/.rels": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId3\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties\" Target=\"docProps/app.xml\"/><Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties\" Target=\"docProps/core.xml\"/><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>", "xl/workbook.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\" mc:Ignorable=\"x15 xr xr6 xr10 xr2\" xmlns:x15=\"http://schemas.microsoft.com/office/spreadsheetml/2010/11/main\" xmlns:xr=\"http://schemas.microsoft.com/office/spreadsheetml/2014/revision\" xmlns:xr6=\"http://schemas.microsoft.com/office/spreadsheetml/2016/revision6\" xmlns:xr10=\"http://schemas.microsoft.com/office/spreadsheetml/2016/revision10\" xmlns:xr2=\"http://schemas.microsoft.com/office/spreadsheetml/2015/revision2\"><fileVersion appName=\"xl\" lastEdited=\"7\" lowestEdited=\"7\" rupBuild=\"24334\"/><workbookPr defaultThemeVersion=\"166925\"/><mc:AlternateContent xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\"><mc:Choice Requires=\"x15\"><x15ac:absPath url=\"C:\\Users\\tm27588\\Downloads\\\" xmlns:x15ac=\"http://schemas.microsoft.com/office/spreadsheetml/2010/11/ac\"/></mc:Choice></mc:AlternateContent><xr:revisionPtr revIDLastSave=\"0\" documentId=\"13_ncr:1_{8E1E1C69-65DA-42BE-9BE1-F0E4C114D1CB}\" xr6:coauthVersionLast=\"47\" xr6:coauthVersionMax=\"47\" xr10:uidLastSave=\"{00000000-0000-0000-0000-000000000000}\"/><bookViews><workbookView xWindow=\"-120\" yWindow=\"-120\" windowWidth=\"29040\" windowHeight=\"15720\" xr2:uid=\"{CBF7315B-297F-4C51-8A65-7EFAC0B71CD9}\"/></bookViews><sheets><sheet name=\"Sheet1\" sheetId=\"1\" r:id=\"rId1\"/></sheets><calcPr calcId=\"191029\"/><extLst><ext uri=\"{140A7094-0E35-4892-8432-C4D2E57EDEB5}\" xmlns:x15=\"http://schemas.microsoft.com/office/spreadsheetml/2010/11/main\"><x15:workbookPr chartTrackingRefBase=\"1\"/></ext><ext uri=\"{B58B0392-4F1F-4190-BB64-5DF3571DCE5F}\" xmlns:xcalcf=\"http://schemas.microsoft.com/office/spreadsheetml/2018/calcfeatures\"><xcalcf:calcFeatures><xcalcf:feature name=\"microsoft.com:RD\"/><xcalcf:feature name=\"microsoft.com:Single\"/><xcalcf:feature name=\"microsoft.com:FV\"/><xcalcf:feature name=\"microsoft.com:CNMTM\"/><xcalcf:feature name=\"microsoft.com:LET_WF\"/></xcalcf:calcFeatures></ext><ext uri=\"{D14903EA-33C4-47F7-8F05-3474C54BE107}\" xmlns:xlwcv=\"http://schemas.microsoft.com/office/spreadsheetml/2024/workbookCompatibilityVersion\"><xlwcv:version setVersion=\"1\"/></ext></extLst></workbook>", "xl/_rels/workbook.xml.rels": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId3\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/><Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme\" Target=\"theme/theme1.xml\"/><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/><Relationship Id=\"rId4\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings\" Target=\"sharedStrings.xml\"/></Relationships>", "xl/worksheets/sheet1.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\" mc:Ignorable=\"x14ac xr xr2 xr3\" xmlns:x14ac=\"http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac\" xmlns:xr=\"http://schemas.microsoft.com/office/spreadsheetml/2014/revision\" xmlns:xr2=\"http://schemas.microsoft.com/office/spreadsheetml/2015/revision2\" xmlns:xr3=\"http://schemas.microsoft.com/office/spreadsheetml/2016/revision3\" xr:uid=\"{8AB7F918-D1F5-4E15-BC70-1F12520288B4}\"><dimension ref=\"A1:F__N__\"/><sheetViews><sheetView tabSelected=\"1\" workbookViewId=\"0\"><selection activeCell=\"A1\" sqref=\"A1\"/></sheetView></sheetViews><sheetFormatPr defaultColWidth=\"84\" defaultRowHeight=\"15\" x14ac:dyDescent=\"0.25\"/><cols><col min=\"1\" max=\"1\" width=\"16.28515625\" customWidth=\"1\"/><col min=\"2\" max=\"2\" width=\"10.5703125\" bestFit=\"1\" customWidth=\"1\"/><col min=\"3\" max=\"3\" width=\"33.140625\" bestFit=\"1\" customWidth=\"1\"/><col min=\"4\" max=\"4\" width=\"25\" bestFit=\"1\" customWidth=\"1\"/><col min=\"5\" max=\"5\" width=\"20.85546875\" bestFit=\"1\" customWidth=\"1\"/><col min=\"6\" max=\"6\" width=\"15.5703125\" bestFit=\"1\" customWidth=\"1\"/></cols><sheetData><row r=\"1\" spans=\"1:19\" ht=\"30\" x14ac:dyDescent=\"0.25\"><c r=\"A1\" s=\"3\" t=\"s\"><v>1</v></c><c r=\"B1\" s=\"3\" t=\"s\"><v>0</v></c><c r=\"C1\" s=\"3\" t=\"s\"><v>2</v></c><c r=\"D1\" s=\"3\" t=\"s\"><v>4</v></c><c r=\"E1\" s=\"3\" t=\"s\"><v>5</v></c><c r=\"F1\" s=\"3\" t=\"s\"><v>3</v></c><c r=\"G1\" s=\"4\"/><c r=\"H1\" s=\"4\"/><c r=\"I1\" s=\"4\"/><c r=\"J1\" s=\"4\"/><c r=\"K1\" s=\"4\"/><c r=\"L1\" s=\"4\"/><c r=\"M1\" s=\"2\"/><c r=\"N1\" s=\"2\"/><c r=\"O1\" s=\"2\"/><c r=\"P1\" s=\"2\"/><c r=\"Q1\" s=\"2\"/><c r=\"R1\" s=\"2\"/><c r=\"S1\" s=\"4\"/></row>", "xl/theme/theme1.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n<a:theme xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" name=\"Office Theme\"><a:themeElements><a:clrScheme name=\"Office\"><a:dk1><a:sysClr val=\"windowText\" lastClr=\"000000\"/></a:dk1><a:lt1><a:sysClr val=\"window\" lastClr=\"FFFFFF\"/></a:lt1><a:dk2><a:srgbClr val=\"44546A\"/></a:dk2><a:lt2><a:srgbClr val=\"E7E6E6\"/></a:lt2><a:accent1><a:srgbClr val=\"4472C4\"/></a:accent1><a:accent2><a:srgbClr val=\"ED7D31\"/></a:accent2><a:accent3><a:srgbClr val=\"A5A5A5\"/></a:accent3><a:accent4><a:srgbClr val=\"FFC000\"/></a:accent4><a:accent5><a:srgbClr val=\"5B9BD5\"/></a:accent5><a:accent6><a:srgbClr val=\"70AD47\"/></a:accent6><a:hlink><a:srgbClr val=\"0563C1\"/></a:hlink><a:folHlink><a:srgbClr val=\"954F72\"/></a:folHlink></a:clrScheme><a:fontScheme name=\"Office\"><a:majorFont><a:latin typeface=\"Calibri Light\" panose=\"020F0302020204030204\"/><a:ea typeface=\"\"/><a:cs typeface=\"\"/><a:font script=\"Jpan\" typeface=\"游ゴシック Light\"/><a:font script=\"Hang\" typeface=\"맑은 고딕\"/><a:font script=\"Hans\" typeface=\"等线 Light\"/><a:font script=\"Hant\" typeface=\"新細明體\"/><a:font script=\"Arab\" typeface=\"Times New Roman\"/><a:font script=\"Hebr\" typeface=\"Times New Roman\"/><a:font script=\"Thai\" typeface=\"Tahoma\"/><a:font script=\"Ethi\" typeface=\"Nyala\"/><a:font script=\"Beng\" typeface=\"Vrinda\"/><a:font script=\"Gujr\" typeface=\"Shruti\"/><a:font script=\"Khmr\" typeface=\"MoolBoran\"/><a:font script=\"Knda\" typeface=\"Tunga\"/><a:font script=\"Guru\" typeface=\"Raavi\"/><a:font script=\"Cans\" typeface=\"Euphemia\"/><a:font script=\"Cher\" typeface=\"Plantagenet Cherokee\"/><a:font script=\"Yiii\" typeface=\"Microsoft Yi Baiti\"/><a:font script=\"Tibt\" typeface=\"Microsoft Himalaya\"/><a:font script=\"Thaa\" typeface=\"MV Boli\"/><a:font script=\"Deva\" typeface=\"Mangal\"/><a:font script=\"Telu\" typeface=\"Gautami\"/><a:font script=\"Taml\" typeface=\"Latha\"/><a:font script=\"Syrc\" typeface=\"Estrangelo Edessa\"/><a:font script=\"Orya\" typeface=\"Kalinga\"/><a:font script=\"Mlym\" typeface=\"Kartika\"/><a:font script=\"Laoo\" typeface=\"DokChampa\"/><a:font script=\"Sinh\" typeface=\"Iskoola Pota\"/><a:font script=\"Mong\" typeface=\"Mongolian Baiti\"/><a:font script=\"Viet\" typeface=\"Times New Roman\"/><a:font script=\"Uigh\" typeface=\"Microsoft Uighur\"/><a:font script=\"Geor\" typeface=\"Sylfaen\"/><a:font script=\"Armn\" typeface=\"Arial\"/><a:font script=\"Bugi\" typeface=\"Leelawadee UI\"/><a:font script=\"Bopo\" typeface=\"Microsoft JhengHei\"/><a:font script=\"Java\" typeface=\"Javanese Text\"/><a:font script=\"Lisu\" typeface=\"Segoe UI\"/><a:font script=\"Mymr\" typeface=\"Myanmar Text\"/><a:font script=\"Nkoo\" typeface=\"Ebrima\"/><a:font script=\"Olck\" typeface=\"Nirmala UI\"/><a:font script=\"Osma\" typeface=\"Ebrima\"/><a:font script=\"Phag\" typeface=\"Phagspa\"/><a:font script=\"Syrn\" typeface=\"Estrangelo Edessa\"/><a:font script=\"Syrj\" typeface=\"Estrangelo Edessa\"/><a:font script=\"Syre\" typeface=\"Estrangelo Edessa\"/><a:font script=\"Sora\" typeface=\"Nirmala UI\"/><a:font script=\"Tale\" typeface=\"Microsoft Tai Le\"/><a:font script=\"Talu\" typeface=\"Microsoft New Tai Lue\"/><a:font script=\"Tfng\" typeface=\"Ebrima\"/></a:majorFont><a:minorFont><a:latin typeface=\"Calibri\" panose=\"020F0502020204030204\"/><a:ea typeface=\"\"/><a:cs typeface=\"\"/><a:font script=\"Jpan\" typeface=\"游ゴシック\"/><a:font script=\"Hang\" typeface=\"맑은 고딕\"/><a:font script=\"Hans\" typeface=\"等线\"/><a:font script=\"Hant\" typeface=\"新細明體\"/><a:font script=\"Arab\" typeface=\"Arial\"/><a:font script=\"Hebr\" typeface=\"Arial\"/><a:font script=\"Thai\" typeface=\"Tahoma\"/><a:font script=\"Ethi\" typeface=\"Nyala\"/><a:font script=\"Beng\" typeface=\"Vrinda\"/><a:font script=\"Gujr\" typeface=\"Shruti\"/><a:font script=\"Khmr\" typeface=\"DaunPenh\"/><a:font script=\"Knda\" typeface=\"Tunga\"/><a:font script=\"Guru\" typeface=\"Raavi\"/><a:font script=\"Cans\" typeface=\"Euphemia\"/><a:font script=\"Cher\" typeface=\"Plantagenet Cherokee\"/><a:font script=\"Yiii\" typeface=\"Microsoft Yi Baiti\"/><a:font script=\"Tibt\" typeface=\"Microsoft Himalaya\"/><a:font script=\"Thaa\" typeface=\"MV Boli\"/><a:font script=\"Deva\" typeface=\"Mangal\"/><a:font script=\"Telu\" typeface=\"Gautami\"/><a:font script=\"Taml\" typeface=\"Latha\"/><a:font script=\"Syrc\" typeface=\"Estrangelo Edessa\"/><a:font script=\"Orya\" typeface=\"Kalinga\"/><a:font script=\"Mlym\" typeface=\"Kartika\"/><a:font script=\"Laoo\" typeface=\"DokChampa\"/><a:font script=\"Sinh\" typeface=\"Iskoola Pota\"/><a:font script=\"Mong\" typeface=\"Mongolian Baiti\"/><a:font script=\"Viet\" typeface=\"Arial\"/><a:font script=\"Uigh\" typeface=\"Microsoft Uighur\"/><a:font script=\"Geor\" typeface=\"Sylfaen\"/><a:font script=\"Armn\" typeface=\"Arial\"/><a:font script=\"Bugi\" typeface=\"Leelawadee UI\"/><a:font script=\"Bopo\" typeface=\"Microsoft JhengHei\"/><a:font script=\"Java\" typeface=\"Javanese Text\"/><a:font script=\"Lisu\" typeface=\"Segoe UI\"/><a:font script=\"Mymr\" typeface=\"Myanmar Text\"/><a:font script=\"Nkoo\" typeface=\"Ebrima\"/><a:font script=\"Olck\" typeface=\"Nirmala UI\"/><a:font script=\"Osma\" typeface=\"Ebrima\"/><a:font script=\"Phag\" typeface=\"Phagspa\"/><a:font script=\"Syrn\" typeface=\"Estrangelo Edessa\"/><a:font script=\"Syrj\" typeface=\"Estrangelo Edessa\"/><a:font script=\"Syre\" typeface=\"Estrangelo Edessa\"/><a:font script=\"Sora\" typeface=\"Nirmala UI\"/><a:font script=\"Tale\" typeface=\"Microsoft Tai Le\"/><a:font script=\"Talu\" typeface=\"Microsoft New Tai Lue\"/><a:font script=\"Tfng\" typeface=\"Ebrima\"/></a:minorFont></a:fontScheme><a:fmtScheme name=\"Office\"><a:fillStyleLst><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill><a:gradFill rotWithShape=\"1\"><a:gsLst><a:gs pos=\"0\"><a:schemeClr val=\"phClr\"><a:lumMod val=\"110000\"/><a:satMod val=\"105000\"/><a:tint val=\"67000\"/></a:schemeClr></a:gs><a:gs pos=\"50000\"><a:schemeClr val=\"phClr\"><a:lumMod val=\"105000\"/><a:satMod val=\"103000\"/><a:tint val=\"73000\"/></a:schemeClr></a:gs><a:gs pos=\"100000\"><a:schemeClr val=\"phClr\"><a:lumMod val=\"105000\"/><a:satMod val=\"109000\"/><a:tint val=\"81000\"/></a:schemeClr></a:gs></a:gsLst><a:lin ang=\"5400000\" scaled=\"0\"/></a:gradFill><a:gradFill rotWithShape=\"1\"><a:gsLst><a:gs pos=\"0\"><a:schemeClr val=\"phClr\"><a:satMod val=\"103000\"/><a:lumMod val=\"102000\"/><a:tint val=\"94000\"/></a:schemeClr></a:gs><a:gs pos=\"50000\"><a:schemeClr val=\"phClr\"><a:satMod val=\"110000\"/><a:lumMod val=\"100000\"/><a:shade val=\"100000\"/></a:schemeClr></a:gs><a:gs pos=\"100000\"><a:schemeClr val=\"phClr\"><a:lumMod val=\"99000\"/><a:satMod val=\"120000\"/><a:shade val=\"78000\"/></a:schemeClr></a:gs></a:gsLst><a:lin ang=\"5400000\" scaled=\"0\"/></a:gradFill></a:fillStyleLst><a:lnStyleLst><a:ln w=\"6350\" cap=\"flat\" cmpd=\"sng\" algn=\"ctr\"><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill><a:prstDash val=\"solid\"/><a:miter lim=\"800000\"/></a:ln><a:ln w=\"12700\" cap=\"flat\" cmpd=\"sng\" algn=\"ctr\"><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill><a:prstDash val=\"solid\"/><a:miter lim=\"800000\"/></a:ln><a:ln w=\"19050\" cap=\"flat\" cmpd=\"sng\" algn=\"ctr\"><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill><a:prstDash val=\"solid\"/><a:miter lim=\"800000\"/></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst><a:outerShdw blurRad=\"57150\" dist=\"19050\" dir=\"5400000\" algn=\"ctr\" rotWithShape=\"0\"><a:srgbClr val=\"000000\"><a:alpha val=\"63000\"/></a:srgbClr></a:outerShdw></a:effectLst></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill><a:solidFill><a:schemeClr val=\"phClr\"><a:tint val=\"95000\"/><a:satMod val=\"170000\"/></a:schemeClr></a:solidFill><a:gradFill rotWithShape=\"1\"><a:gsLst><a:gs pos=\"0\"><a:schemeClr val=\"phClr\"><a:tint val=\"93000\"/><a:satMod val=\"150000\"/><a:shade val=\"98000\"/><a:lumMod val=\"102000\"/></a:schemeClr></a:gs><a:gs pos=\"50000\"><a:schemeClr val=\"phClr\"><a:tint val=\"98000\"/><a:satMod val=\"130000\"/><a:shade val=\"90000\"/><a:lumMod val=\"103000\"/></a:schemeClr></a:gs><a:gs pos=\"100000\"><a:schemeClr val=\"phClr\"><a:shade val=\"63000\"/><a:satMod val=\"120000\"/></a:schemeClr></a:gs></a:gsLst><a:lin ang=\"5400000\" scaled=\"0\"/></a:gradFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/><a:extLst><a:ext uri=\"{05A4C25C-085E-4340-85A3-A5531E510DB2}\"><thm15:themeFamily xmlns:thm15=\"http://schemas.microsoft.com/office/thememl/2012/main\" name=\"Office Theme\" id=\"{62F939B6-93AF-4DB8-9C6B-D6C7DFDC589F}\" vid=\"{4A3C46E8-61CC-4603-A589-7422A47A8E4A}\"/></a:ext></a:extLst></a:theme>", "xl/styles.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n<styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\" mc:Ignorable=\"x14ac x16r2 xr\" xmlns:x14ac=\"http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac\" xmlns:x16r2=\"http://schemas.microsoft.com/office/spreadsheetml/2015/02/main\" xmlns:xr=\"http://schemas.microsoft.com/office/spreadsheetml/2014/revision\"><fonts count=\"13\" x14ac:knownFonts=\"1\"><font><sz val=\"11\"/><color theme=\"1\"/><name val=\"Calibri\"/><family val=\"2\"/><scheme val=\"minor\"/></font><font><sz val=\"10\"/><color theme=\"1\"/><name val=\"Arial\"/><family val=\"2\"/></font><font><b/><sz val=\"11\"/><color theme=\"1\"/><name val=\"Calibri\"/><family val=\"2\"/></font><font><sz val=\"11\"/><color theme=\"1\"/><name val=\"Calibri\"/><family val=\"2\"/></font><font><sz val=\"11\"/><color rgb=\"FF0A53A8\"/><name val=\"Calibri\"/><family val=\"2\"/></font><font><sz val=\"11\"/><color rgb=\"FF000000\"/><name val=\"Calibri\"/><family val=\"2\"/></font><font><sz val=\"11\"/><color rgb=\"FFFFFFFF\"/><name val=\"Calibri\"/><family val=\"2\"/></font><font><sz val=\"11\"/><color rgb=\"FF1F1F1F\"/><name val=\"Calibri\"/><family val=\"2\"/></font><font><sz val=\"11\"/><color rgb=\"FF58595B\"/><name val=\"Calibri\"/><family val=\"2\"/></font><font><sz val=\"11\"/><color rgb=\"FF202124\"/><name val=\"Calibri\"/><family val=\"2\"/></font><font><sz val=\"11\"/><color rgb=\"FFD4EDBC\"/><name val=\"Calibri\"/><family val=\"2\"/></font><font><sz val=\"11\"/><color rgb=\"FFFF0000\"/><name val=\"Calibri\"/><family val=\"2\"/></font><font><sz val=\"11\"/><color rgb=\"FFE5CFF2\"/><name val=\"Calibri\"/><family val=\"2\"/></font></fonts><fills count=\"5\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill><fill><patternFill patternType=\"solid\"><fgColor rgb=\"FFEFEFEF\"/><bgColor indexed=\"64\"/></patternFill></fill><fill><patternFill patternType=\"solid\"><fgColor rgb=\"FFFFFFFF\"/><bgColor indexed=\"64\"/></patternFill></fill><fill><patternFill patternType=\"solid\"><fgColor rgb=\"FFFF0000\"/><bgColor indexed=\"64\"/></patternFill></fill></fills><borders count=\"1\"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs><cellXfs count=\"26\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/><xf numFmtId=\"0\" fontId=\"1\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyAlignment=\"1\"><alignment wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"1\" fillId=\"2\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment vertical=\"center\" wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"2\" fillId=\"2\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment horizontal=\"center\" vertical=\"center\" wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"1\" fillId=\"2\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"3\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"4\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"3\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment horizontal=\"center\" wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"1\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"3\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment vertical=\"center\" wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"5\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"3\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment horizontal=\"center\" vertical=\"center\" wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"1\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment vertical=\"center\" wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"6\" fillId=\"4\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"4\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment vertical=\"center\" wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"7\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment wrapText=\"1\"/></xf><xf numFmtId=\"14\" fontId=\"3\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyNumberFormat=\"1\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment horizontal=\"center\" wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"6\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment vertical=\"center\" wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"8\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment wrapText=\"1\"/></xf><xf numFmtId=\"14\" fontId=\"3\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyNumberFormat=\"1\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment horizontal=\"center\" vertical=\"center\" wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"9\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"10\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"11\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"12\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment wrapText=\"1\"/></xf><xf numFmtId=\"14\" fontId=\"3\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyNumberFormat=\"1\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment horizontal=\"right\" wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"10\" fillId=\"3\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment vertical=\"center\" wrapText=\"1\"/></xf></cellXfs><cellStyles count=\"1\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/></cellStyles><dxfs count=\"0\"/><tableStyles count=\"0\" defaultTableStyle=\"TableStyleMedium2\" defaultPivotStyle=\"PivotStyleLight16\"/><extLst><ext uri=\"{EB79DEF2-80B8-43e5-95BD-54CBDDF9020C}\" xmlns:x14=\"http://schemas.microsoft.com/office/spreadsheetml/2009/9/main\"><x14:slicerStyles defaultSlicerStyle=\"SlicerStyleLight1\"/></ext><ext uri=\"{9260A510-F301-46a8-8635-F512D64BE5F5}\" xmlns:x15=\"http://schemas.microsoft.com/office/spreadsheetml/2010/11/main\"><x15:timelineStyles defaultTimelineStyle=\"TimeSlicerStyleLight1\"/></ext></extLst></styleSheet>", "xl/sharedStrings.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n<sst xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" count=\"6\" uniqueCount=\"6\"><si><t>Status</t></si><si><t>ClientID (Prod only)</t></si><si><t>PC name where ClientID is installed</t></si><si><t>Installation date</t></si><si><t>Agent Name currently using PC</t></si><si><t>Agent ID</t></si></sst>", "docProps/core.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:dcterms=\"http://purl.org/dc/terms/\" xmlns:dcmitype=\"http://purl.org/dc/dcmitype/\" xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\"><dc:creator>Taha Hussien Hassan Mahmoud</dc:creator><cp:lastModifiedBy>Taha Hussien Hassan Mahmoud</cp:lastModifiedBy><dcterms:created xsi:type=\"dcterms:W3CDTF\">2026-12-08T13:14:18Z</dcterms:created><dcterms:modified xsi:type=\"dcterms:W3CDTF\">2026-12-08T17:28:13Z</dcterms:modified></cp:coreProperties>", "docProps/app.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties\" xmlns:vt=\"http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes\"><Application>Microsoft Excel</Application><DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop><HeadingPairs><vt:vector size=\"2\" baseType=\"variant\"><vt:variant><vt:lpstr>Worksheets</vt:lpstr></vt:variant><vt:variant><vt:i4>1</vt:i4></vt:variant></vt:vector></HeadingPairs><TitlesOfParts><vt:vector size=\"1\" baseType=\"lpstr\"><vt:lpstr>Sheet1</vt:lpstr></vt:vector></TitlesOfParts><Company></Company><LinksUpToDate>false</LinksUpToDate><SharedDoc>false</SharedDoc><HyperlinksChanged>false</HyperlinksChanged><AppVersion>16.0300</AppVersion></Properties>"};/*FORM_TPL_END*/
  const EXPORT_COLS = [['Computer Serial Number', 'serialNumber'], ['Computer Name', 'computerName'], ['Computer IP Address', 'ipAddress'], ['Computer Current User Name', 'currentUser'], ['Computer Current User Display Name', 'currentUserDisplayName'], ['Computer AD Path', 'adPath'], ['Computer MAC Address', 'macAddress'], ['Computer Model', 'model'], ['Computer Manufacturer', 'manufacturer'], ['Computer O/S', 'os'], ['Computer SP / Release', 'osRelease'], ['Computer Online', 'online'], ['Computer Successful Scan Date', 'lastScan'], ['Computer AD Last Logon', 'adLastLogon'], ['Computer O/S Name', 'osName'], ['Computer Memory', 'ram'], ['Disk Type', '_disk'], ['Computer TPM State', 'tpmState'], ['Computer TPM Version', 'tpmVersion'], ['Category', '_cat'], ['Account / Department Code', 'devCode'], ['Account / Department', 'devCategoryLabel'], ['VPN TPM Certificate', '_vpn'], ['VPN Certificate Expires', 'vpnCertExpires'], ['Device Type', '_kind'], ['Desktop/Laptop', '_hw'], ['Computer Chassis', 'chassis'], ['Status', 'status'], ['Last Seen In Report', 'lastSeenInReport'], ['First Seen', 'firstSeen']];
  // devices of the current list (search, tab, filters), up to 20k, with the computed export columns
  async function exportDeviceRows(u, text, status, filt) {
    const rows = [];
    for (let from = 0; from < 20000; from += 1000) {
      const part = await q(deviceFilters((status === 'DUPCLIENT' ? devBase(u, filt, false).order('travelPortClientId').order('lastScan', { ascending: false, nullsFirst: false }) : devBase(u, filt, false).order('lastScan', { ascending: false, nullsFirst: false })).order('computerName').order('serialNumber').range(from, from + 999), text, status, filt));
      rows.push(...part);
      if (part.length < 1000) break;
    }
    rows.forEach(d => { const n = String(d.computerName || ''); d._kind = d.account === 'ODIGEO' ? (/-TRN$/i.test(n) ? 'Training' : (/-L$/i.test(n) || /^[LD]-/i.test(n)) ? 'WFH' : /-ODA$/i.test(n) ? 'WFS' : '') : (/^MACA/i.test(n) ? 'Server' : /^[LD]-/i.test(n) || /-L$/i.test(n) ? 'WFH' : 'WFS'); });
    rows.forEach(d => { d._cat = ({ GROUP: 'Group', NON_GROUP: 'Non-Group', HQ: 'HQ', IT: 'IT', TRAINING: 'Training', SERVERS: 'Servers' })[d.devCategory] || ''; });
    rows.forEach(d => { d._hw = ({ DESKTOP: 'Desktop', LAPTOP: 'Laptop' })[d.hwType] || ''; });
    rows.forEach(d => { d._vpn = d.vpnCert === 'YES' ? 'Yes' : d.vpnCert === 'NO' ? 'No' : ''; });
    rows.forEach(d => { d._disk = d.hasSsd && d.hasHdd ? 'SSD+HDD' : d.hasSsd ? 'SSD' : d.hasHdd ? 'HDD' : ''; });
    return rows;
  }
  // the selected program's rows (name, version, scan date) on these devices; software RLS keeps each role on its own devices
  async function softwareRowsFor(swName, serials) {
    const out = [];
    for (let i = 0; i < serials.length; i += 1000) {
      const part = await q(sb.rpc('kh_software_rows', { p_name: String(swName || '').slice(0, 120), p_serials: serials.slice(i, i + 1000) }));
      out.push(...(part || []));
    }
    return out;
  }
  // build the file: CSV keeps the first sheet only
  async function buildExportFile(sheets, format) {
    if (format === 'csv') {
      const esc = v => /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
      const text2 = '﻿' + sheets[0].aoa.map(r => r.map(v => esc(v == null ? '' : String(v))).join(',')).join('\r\n');
      return { bytes: new TextEncoder().encode(text2), mime: 'text/csv' };
    }
    await loadXlsx();
    const wb = window.XLSX.utils.book_new();
    sheets.forEach(sh => {
      const ws = window.XLSX.utils.aoa_to_sheet(sh.aoa);
      ws['!cols'] = (sh.aoa[0] || []).map(h => ({ wch: Math.min(48, Math.max(12, String(h).length + 2)) }));
      window.XLSX.utils.book_append_sheet(wb, ws, sh.name);
    });
    return {
      bytes: new Uint8Array(window.XLSX.write(wb, { bookType: format === 'xls' ? 'biff8' : 'xlsx', type: 'array' })),
      mime: format === 'xls' ? 'application/vnd.ms-excel' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
  }
  function toBase64(bytes) { let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(bin); }
  const swInfo = filt => {
    const raw = String((filt && filt.sw) || '').trim(), exact = raw.startsWith('=');
    return { raw, exact, name: raw.replace(/^=/, ''), mode: ['INSTALLED', 'NOT_INSTALLED', 'OTHER_VERSION'].indexOf(filt && filt.swMode) >= 0 ? filt.swMode : 'INSTALLED', ver: String((filt && filt.swVer) || '') };
  };
  const stampNow = () => new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '_');

  async function apiExportDevices(token, text, status, format, filt) {
    const u = await need(INV);
    format = ['csv', 'xlsx', 'xls'].indexOf(format) >= 0 ? format : 'csv';
    const rows = await exportDeviceRows(u, text, status, filt);
    const odi = !!(filt && filt.account === 'ODIGEO');
    let cols = odi ? EXPORT_COLS.concat([['Travel Port Client ID', 'travelPortClientId']]) : EXPORT_COLS;
    const sw = swInfo(filt);
    if (sw.raw && ['ADMIN', 'IT_TEAM', 'ODIGEO'].includes(u.role)) {
      // software filter on: add the program and the version(s) each device has
      const vers = {};
      if (sw.mode !== 'NOT_INSTALLED' && rows.length) {
        (await softwareRowsFor(sw.raw, rows.map(d => d.serialNumber))).forEach(x => {
          (vers[x.serialNumber] = vers[x.serialNumber] || new Set()).add(sw.exact ? (x.version || '(no version)') : x.name + (x.version ? ' ' + x.version : ''));
        });
      }
      rows.forEach(d => { d._sw = sw.exact ? sw.name : 'Contains "' + sw.name + '"'; d._swVer = sw.mode === 'NOT_INSTALLED' ? 'Not installed' : [...(vers[d.serialNumber] || [])].sort().join(', '); });
      cols = cols.concat([['Software', '_sw'], ['Installed version', '_swVer']]);
    }
    if (status === 'TYPEMISMATCH') {
      // WFH wrong type: what the device really is and the name it should have
      cols = cols.concat([['Suggested name', 'suggestedName']]);
    }
    const aoa = [cols.map(c => c[0])].concat(rows.map(d => cols.map(c => d[c[1]] == null ? '' : String(d[c[1]]))));
    const name = (odi ? 'Odigeo_Account_Inventory_' : 'Computer_Inventory_') + stampNow() + '.' + format;
    const f = await buildExportFile([{ name: odi ? 'Odigeo' : 'Computers', aoa }], format);
    await audit('DEVICE_EXPORT', 'Computer', 'list', { format, rows: rows.length, search: String(text || '').slice(0, 80), status: status || 'ALL', account: odi ? 'ODIGEO' : undefined, software: sw.raw ? sw.name.slice(0, 80) : undefined });
    return { name, mimeType: f.mime, base64: toBase64(f.bytes), rows: rows.length };
  }

  // one row per device + version of the selected program, plus a versions summary sheet
  async function apiExportSoftwareList(token, text, status, format, filt) {
    const u = await need(['ADMIN', 'IT_TEAM', 'ODIGEO']);
    format = ['csv', 'xlsx', 'xls'].indexOf(format) >= 0 ? format : 'xlsx';
    const sw = swInfo(filt);
    if (!sw.raw) throw new Error('Choose a program in the Software filter first.');
    const devs = await exportDeviceRows(u, text, status, filt);
    const head = ['Computer Name', 'Computer Serial Number', 'User Display Name', 'User Name', 'Account', 'Device Type', 'Program', 'Version', 'Software Scan Date', 'Computer Last Scan'];
    const list = [], summary = {};
    const base = d => [d.computerName || '', d.serialNumber || '', d.currentUserDisplayName || '', d.currentUser || '', d.account || '', d._kind || ''];
    if (sw.mode === 'NOT_INSTALLED') {
      devs.forEach(d => list.push(base(d).concat([sw.name, 'Not installed', '', d.lastScan || ''])));
      summary[sw.name + '|Not installed'] = new Set(devs.map(d => d.serialNumber));
    } else {
      const byS = {}; devs.forEach(d => { byS[d.serialNumber] = d; });
      const sr = devs.length ? await softwareRowsFor(sw.raw, devs.map(d => d.serialNumber)) : [];
      sr.sort((a, b) => String((byS[a.serialNumber] || {}).computerName || '').localeCompare(String((byS[b.serialNumber] || {}).computerName || '')) || String(a.version).localeCompare(String(b.version)));
      sr.forEach(x => {
        const d = byS[x.serialNumber]; if (!d) return;
        list.push(base(d).concat([x.name, x.version || '(no version)', x.scanDate || '', d.lastScan || '']));
        const k = x.name + '|' + (x.version || '(no version)');
        (summary[k] = summary[k] || new Set()).add(x.serialNumber);
      });
    }
    const sumRows = Object.keys(summary).map(k => { const [p, v] = k.split('|'); return [p, v, summary[k].size]; })
      .sort((a, b) => b[2] - a[2] || String(a[1]).localeCompare(String(b[1])));
    const devCount = new Set(list.map(r => r[1])).size;
    const sheets = [
      { name: 'Software list', aoa: [head].concat(list) },
      { name: 'Versions', aoa: [['Program', 'Version', 'Devices']].concat(sumRows).concat([[], ['Total devices', '', devCount], ['Filter', sw.mode === 'NOT_INSTALLED' ? 'Not installed' : sw.mode === 'OTHER_VERSION' ? 'Installed, not version ' + (sw.ver || '(no version)') : 'Installed' + (sw.ver ? ', version ' + sw.ver : ''), '']]) },
    ];
    const f = await buildExportFile(sheets, format);
    const safe = sw.name.replace(/[^\w.-]+/g, '_').slice(0, 40) || 'Software';
    const name = 'Software_' + safe + '_' + stampNow() + '.' + format;
    await audit('DEVICE_EXPORT', 'Computer', 'software-list', { kind: 'SOFTWARE_LIST', format, rows: list.length, devices: devCount, software: sw.name.slice(0, 80), mode: sw.mode, search: String(text || '').slice(0, 80), status: status || 'ALL', account: filt && filt.account ? String(filt.account) : undefined });
    return { name, mimeType: f.mime, base64: toBase64(f.bytes), rows: list.length, devices: devCount };
  }

  // ---- Odigeo: fills the client's own Excel form (Odigeo_TVP_Client_IDs_View.xlsx), keeping its header, styles and widths
  const crcT = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = crcT[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function zipStore(files) {
    const enc = new TextEncoder(), parts = [], cen = []; let off = 0;
    const u16 = v => [v & 255, (v >> 8) & 255], u32 = v => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
    Object.keys(files).forEach(name => {
      const nb = enc.encode(name), db = enc.encode(files[name]), crc = crc32(db);
      const lh = Uint8Array.from([0x50, 0x4b, 3, 4, 20, 0, 0, 8, 0, 0, 0, 0, 33, 0, ...u32(crc), ...u32(db.length), ...u32(db.length), ...u16(nb.length), 0, 0]);
      parts.push(lh, nb, db);
      cen.push(Uint8Array.from([0x50, 0x4b, 1, 2, 20, 0, 20, 0, 0, 8, 0, 0, 0, 0, 33, 0, ...u32(crc), ...u32(db.length), ...u32(db.length), ...u16(nb.length), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...u32(off)]), nb);
      off += lh.length + nb.length + db.length;
    });
    const cl = cen.reduce((s, x) => s + x.length, 0), n = Object.keys(files).length;
    const end = Uint8Array.from([0x50, 0x4b, 5, 6, 0, 0, 0, 0, ...u16(n), ...u16(n), ...u32(cl), ...u32(off), 0, 0]);
    const all = parts.concat(cen, [end]), out = new Uint8Array(all.reduce((s, x) => s + x.length, 0)); let p = 0;
    all.forEach(x => { out.set(x, p); p += x.length; });
    return out;
  }
  async function apiExportClientForm(token, text, status, filt) {
    const u = await need(INV);
    if (['ADMIN', 'IT_TEAM', 'ODIGEO'].indexOf(u.role) < 0) fail('Not allowed.');
    const rows = [];
    for (let from = 0; from < 20000; from += 1000) {
      const f2 = Object.assign({}, filt || {}, { account: 'ODIGEO' });
      const part = await q(deviceFilters(devBase(u, f2, false).neq('travelPortClientId', '').neq('travelPortClientId', 'Not found').order('lastScan', { ascending: false, nullsFirst: false }).order('computerName').order('serialNumber').range(from, from + 999), text, status, f2));
      rows.push(...part);
      if (part.length < 1000) break;
    }
    const x = s => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const cell = (c, r, v) => v === '' ? '' : '<c r="' + c + r + '" t="inlineStr"><is><t>' + x(v) + '</t></is></c>';
    const clean = s => String(s == null ? '' : s).replace(/\s*\([^)]*\)\s*/g, ' ').trim(); // drops session tags like (locked) / (disconnected)
    let body = '';
    rows.forEach((d, i) => {
      const r = i + 2, date = String(d.lastScan || '').slice(0, 10);
      body += '<row r="' + r + '">' + cell('A', r, d.travelPortClientId) + cell('C', r, d.computerName) + cell('D', r, clean(d.currentUserDisplayName)) + cell('E', r, clean(d.currentUser)) + cell('F', r, date) + '</row>';
    });
    const files = Object.assign({}, CLIENT_FORM_TPL);
    files['xl/worksheets/sheet1.xml'] = files['xl/worksheets/sheet1.xml'].replace('__N__', String(rows.length + 1)) + body + '</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>';
    const bytes = zipStore(files);
    await audit('DEVICE_EXPORT', 'Computer', 'client-form', { format: 'xlsx', rows: rows.length, account: 'ODIGEO', form: 'Odigeo_TVP_Client_IDs_View', search: String(text || '').slice(0, 80), status: status || 'ALL' });
    let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return { name: 'Odigeo_TVP_Client_IDs_View.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', base64: btoa(bin), rows: rows.length };
  }
  // ---------------------------------------------------------------- AD cleanup (computers not logged on for 35+ days)
  function adFilters(query, text, status, f) {
    f = f || {};
    if (status === 'CLEARED') query = query.eq('status', 'CLEARED');
    else if (status !== 'ALL') query = query.eq('status', 'LISTED');
    if (f.kind === 'WFH' || f.kind === 'WFS') query = query.eq('kind', f.kind);
    if (f.ou) query = query.eq('ouGroup', String(f.ou).slice(0, 120));
    if (f.inv === 'yes') query = query.eq('inInventory', true);
    else if (f.inv === 'no') query = query.eq('inInventory', false);
    const s = String(text || '').replace(/[,()*%\\"]/g, ' ').trim();
    if (s) {
      const p = '*' + s + '*';
      query = query.or(['computerName', 'adPath'].map(c => c + '.ilike.' + p).join(','));
    }
    return query;
  }
  async function apiCreatorCard() {
    await need(INV.concat(['SHIFT']));
    const card = await q(sb.rpc('kh_creator_card'));
    if (!card) return null;
    let photo = null;
    if (card.photoPath) {
      const dl = await sb.storage.from('avatars').download(card.photoPath);
      if (!dl.error) photo = { mimeType: dl.data.type || 'image/png', base64: await blobToBase64(dl.data) };
    }
    return { displayName: card.displayName, jobTitle: card.jobTitle, department: card.department, aboutMe: card.aboutMe, email: card.email, photo };
  }
  async function apiItActivity(token, days, limit) {
    await need(['ADMIN']);
    return q(sb.rpc('kh_it_activity', { p_days: Number(days) || 7, p_limit: Number(limit) || 40 }));
  }
  async function apiRoleActivity(token, role, days, limit) {
    await need(['ADMIN']);
    return q(sb.rpc('kh_role_activity', { p_role: String(role), p_days: Number(days) || 7, p_limit: Number(limit) || 40 }));
  }
  async function apiUsage() {
    await need(['ADMIN']);
    return q(sb.rpc('kh_usage'));
  }
  async function apiNoSerialList(token, text, offset, limit) {
    await need(INV);
    let qy = sb.from('devices_no_serial_v').select('*', { count: 'exact' }).order('computerName').range(offset || 0, (offset || 0) + (limit || 100) - 1);
    const t = String(text || '').trim().replace(/[%,()]/g, ' ');
    if (t) qy = qy.or(['computerName','currentUser','currentUserDisplayName','model','ipAddress','macAddress'].map(c => c + '.ilike.%' + t + '%').join(','));
    const { data, error, count } = await qy;
    if (error) fail(error);
    return { rows: data || [], total: count || 0 };
  }
  async function apiAdStaleSummary() {
    await need(INV);
    return q(sb.rpc('kh_ad_stale_summary'));
  }
  async function apiAdStaleList(token, text, status, offset, limit, filt) {
    await need(INV);
    offset = Math.max(0, Number(offset) || 0); limit = Math.min(500, Math.max(1, Number(limit) || 100));
    const r = await adFilters(sb.from('ad_stale_v').select('*', { count: 'exact' }).order('computerName').range(offset, offset + limit - 1), text, status, filt);
    if (r.error) fail(r.error);
    return { rows: r.data || [], total: r.count || 0 };
  }
  async function apiAdStaleExport(token, text, status, format, filt) {
    await need(INV);
    format = ['csv', 'xlsx', 'xls'].indexOf(format) >= 0 ? format : 'csv';
    const rows = [];
    for (let from = 0; from < 20000; from += 1000) {
      const part = await q(adFilters(sb.from('ad_stale_v').select('*').order('computerName').range(from, from + 999), text, status, filt));
      rows.push(...part);
      if (part.length < 1000) break;
    }
    const cols = [['Computer Name', 'computerName'], ['AD Path', 'adPath'], ['OU', 'ouGroup'], ['Device Type', 'kind'], ['In Inventory', '_inv'], ['Serial Number', 'serialNumber'], ['Status', 'status'], ['First Listed', 'firstListed'], ['Last Listed', 'lastListed'], ['Source Report', 'sourceReport']];
    rows.forEach(d => { d._inv = d.inInventory ? 'Yes' : 'No (AD only)'; });
    const aoa = [cols.map(c => c[0])].concat(rows.map(d => cols.map(c => d[c[1]] == null ? '' : String(d[c[1]]))));
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '_');
    const name = 'AD_Cleanup_' + stamp + '.' + format;
    let bytes, mime;
    if (format === 'csv') {
      const esc = v => /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
      bytes = new TextEncoder().encode('\ufeff' + aoa.map(r => r.map(esc).join(',')).join('\r\n')); mime = 'text/csv';
    } else {
      await loadXlsx();
      const ws = window.XLSX.utils.aoa_to_sheet(aoa);
      ws['!cols'] = cols.map(c => ({ wch: Math.min(50, Math.max(14, c[0].length)) }));
      const wb = window.XLSX.utils.book_new();
      window.XLSX.utils.book_append_sheet(wb, ws, 'AD Cleanup');
      bytes = new Uint8Array(window.XLSX.write(wb, { bookType: format === 'xls' ? 'biff8' : 'xlsx', type: 'array' }));
      mime = format === 'xls' ? 'application/vnd.ms-excel' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    }
    await audit('AD_CLEANUP_EXPORT', 'Computer', 'list', { format, rows: rows.length, status: status || 'LISTED' });
    let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return { name, mimeType: mime, base64: btoa(bin), rows: rows.length };
  }
  async function apiAdHistory(token, months) {
    await need(INV);
    return q(sb.rpc('kh_ad_history', { p_months: Number(months) || 12 }));
  }
  async function apiAdHistoryExport(token) {
    await need(INV);
    const h = await q(sb.rpc('kh_ad_history', { p_months: 36 }));
    const ev = [];
    for (let from = 0; from < 50000; from += 1000) {
      const part = await q(sb.from('ad_stale_events').select('*').order('at', { ascending: false }).order('id', { ascending: false }).range(from, from + 999));
      ev.push(...part); if (part.length < 1000) break;
    }
    await loadXlsx();
    const X = window.XLSX, wb = X.utils.book_new();
    const m = [['Month', 'Cleared', 'Cleared WFH', 'Cleared WFS', 'New listed', 'Back in list']].concat((h.monthly || []).map(x => [x.month, x.cleared, x.wfh, x.wfs, x.listed, x.relisted]));
    const ws1 = X.utils.aoa_to_sheet(m); ws1['!cols'] = [{ wch: 12 }, { wch: 10 }, { wch: 14 }, { wch: 14 }, { wch: 12 }, { wch: 14 }];
    X.utils.book_append_sheet(wb, ws1, 'Monthly summary');
    const lab = { LISTED: 'Listed (35+ days no logon)', CLEARED: 'Cleared (left the report)', RELISTED: 'Back in the report' };
    const rows = [['Computer Name', 'Event', 'Date (Cairo)', 'Device Type', 'OU', 'Report', 'Date is approximate']].concat(ev.map(e => [e.computerName, lab[e.event] || e.event, new Date(e.at).toLocaleString('en-GB', { timeZone: 'Africa/Cairo' }), e.kind, e.ouGroup, e.sourceReport, e.backfilled ? 'Yes' : '']));
    const ws2 = X.utils.aoa_to_sheet(rows); ws2['!cols'] = [{ wch: 26 }, { wch: 28 }, { wch: 20 }, { wch: 12 }, { wch: 22 }, { wch: 50 }, { wch: 18 }];
    X.utils.book_append_sheet(wb, ws2, 'All events');
    const bytes = new Uint8Array(X.write(wb, { bookType: 'xlsx', type: 'array' }));
    const stamp = new Date().toISOString().slice(0, 10);
    let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    await audit('AD_CLEANUP_EXPORT', 'Computer', 'history', { format: 'xlsx', rows: ev.length });
    return { name: 'AD_Cleanup_History_' + stamp + '.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', base64: btoa(bin), rows: ev.length };
  }
  async function apiListDevices(token, text, status) {
    await need(INV);
    let query = sb.from('devices').select('*').order('computerName').limit(250);
    if (status === 'ACTIVE' || status === 'MISSING' || status === 'RETIRED') query = query.eq('status', status);
    else if (status === 'INACTIVE') query = query.in('status', ['MISSING', 'RETIRED']);
    const s = String(text || '').replace(/[,()*%\\"]/g, ' ').trim();
    if (s) {
      const p = '*' + s + '*';
      query = query.or(['serialNumber', 'computerName', 'model', 'currentUser', 'ipAddress'].map(c => c + '.ilike.' + p).join(','));
    }
    return q(query);
  }
  async function apiGetDevice(token, serial) {
    const u = await need(INV);
    if (String(serial).startsWith('nosn:')) {
      const key = String(serial).slice(5);
      const row = await q(sb.from('devices_no_serial_v').select('*').eq('computerKey', key).maybeSingle());
      if (!row) throw new Error('Device not found');
      let adStale = null;
      try { adStale = await q(sb.from('ad_stale_v').select('status,firstListed,lastListed,adPath').eq('computerKey', key).eq('status', 'LISTED').maybeSingle()); } catch (e) { adStale = null; }
      const nsApps = await fetchAll(() => sb.from('software').select('*').eq('serialNumber', serial).eq('presentInLatest', true).order('name'));
      return { device: Object.assign({}, row, { serialNumber: '', status: 'ACTIVE', noSerial: true }), disks: [], apps: nsApps, bitlocker: [], bitlockerRestricted: true, driveSpace: [], windows: [], history: [], adStale };
    }
    const device = await q(sb.from('devices').select('*').eq('serialNumber', serial).maybeSingle());
    if (!device) throw new Error('Device not found');
    try { const cat = await q(sb.from('devices_v').select('devCode,devCategory,devCategoryLabel,hwType,typeMismatch,suggestedName').eq('serialNumber', serial).maybeSingle()); if (cat) Object.assign(device, cat); } catch (e) { /* category is optional */ }
    const isAdmin = u.role === 'ADMIN';
    const [disks, apps, bitlocker, driveSpace, windows, history] = await Promise.all([
      q(sb.from('disks').select('*').eq('serialNumber', serial).not('active', 'is', false)),
      fetchAll(() => sb.from('software').select('*').eq('serialNumber', serial).eq('presentInLatest', true).order('name')),
      isAdmin ? q(sb.from('bitlocker').select('*').eq('serialNumber', serial)) : Promise.resolve([]),
      q(sb.from('drive_space').select('*').eq('serialNumber', serial)),
      q(sb.from('windows_details').select('*').eq('serialNumber', serial)),
      q(sb.from('device_history').select('*').eq('serialNumber', serial).order('changedAt', { ascending: false }).order('id', { ascending: false }).limit(500))
    ]);
    await audit('DEVICE_PROFILE_VIEW', 'Computer', serial, {});
    if (bitlocker.length) await audit('BITLOCKER_DATA_VIEW', 'Computer', serial, { records: bitlocker.length });
    let adStale = null;
    try { adStale = await q(sb.from('ad_stale_v').select('status,firstListed,lastListed,adPath').eq('computerKey', String(device.computerName || '').trim().toLowerCase()).eq('status', 'LISTED').maybeSingle()); } catch (e) { adStale = null; }
    return { device, disks, apps, bitlocker, bitlockerRestricted: !isAdmin, driveSpace, windows, history, adStale };
  }
  async function apiGetBitLocker(token, serial) {
    await need(['ADMIN']);
    const rows = await q(sb.from('bitlocker').select('*').eq('serialNumber', serial));
    await audit('BITLOCKER_DATA_VIEW', 'Computer', serial, { records: rows.length });
    return rows;
  }

  // ---------------------------------------------------------------- users
  async function apiAdminUsers() {
    await need(['ADMIN']);
    const rows = await q(sb.from('profiles').select('*').order('displayName'));
    return rows.map(u => ({ email: u.email, displayName: u.displayName, role: u.role, active: !!u.active,
      lastLogin: u.lastLogin || '', mustChangePassword: !!u.mustChangePassword }));
  }
  async function apiAdminAddUser(token, email, name, role, password) {
    await need(['ADMIN']);
    const e = String(email || '').trim().toLowerCase();
    if (!e || !/@/.test(e)) throw new Error('Valid email is required.');
    if (['ADMIN', 'CONTRIBUTOR', 'VIEWER', 'IT_TEAM', 'ODIGEO', 'SHIFT'].indexOf(role) < 0) throw new Error('Invalid role');
    if (!password || String(password).length < 14) throw new Error('Password must be at least 14 characters.');
    await invokeFn('admin-users', { action: 'create', email: e, name: String(name || e).trim(), role, password: String(password) });
    await audit('USER_CREATE', 'User', e, { role });
    return true;
  }
  async function apiAdminUpdateUser(token, email, name, role, password) {
    await need(['ADMIN']);
    const e = String(email || '').trim().toLowerCase();
    if (['ADMIN', 'CONTRIBUTOR', 'VIEWER', 'IT_TEAM', 'ODIGEO', 'SHIFT'].indexOf(role) < 0) throw new Error('Invalid role');
    if (password && String(password).length < 14) throw new Error('Password must be at least 14 characters.');
    await invokeFn('admin-users', { action: 'update', email: e, name: String(name || '').trim(), role, password: password ? String(password) : '' });
    await audit('USER_UPDATE', 'User', e, { role, passwordReset: !!password });
    return true;
  }
  async function apiAdminDeleteUser(token, email) {
    await need(['ADMIN']);
    const e = String(email || '').trim().toLowerCase();
    await invokeFn('admin-users', { action: 'delete', email: e });
    await audit('USER_DELETE', 'User', e, {});
    return true;
  }
  async function apiAdminSetUserActive(token, email, active) {
    await need(['ADMIN']);
    await q(sb.rpc('kh_admin_set_user_active', { p_email: email, p_active: !!active }));
    return true;
  }

  // ---------------------------------------------------------------- PDQ rules / history / audit
  async function apiAdminRules() {
    await need(['ADMIN']);
    return q(sb.from('pdq_rules').select('*').order('createdAt'));
  }
  async function apiAdminHistory() {
    await need(['ADMIN']);
    return q(sb.from('import_history').select('*').order('processedAt', { ascending: false }).limit(200));
  }
  async function apiAdminAudit() {
    await need(['ADMIN']);
    return q(sb.from('audit_log').select('*').order('timestamp', { ascending: false }).limit(200));
  }
  function validateRule(r) {
    if (!r || !String(r.name || '').trim() || !String(r.subjectPattern || '').trim() || !String(r.attachmentRegex || '').trim()) {
      throw new Error('Rule name, subject and attachment pattern are required.');
    }
    try { new RegExp(r.attachmentRegex, 'i'); } catch (e) { throw new Error('Invalid attachment filename regular expression.'); }
    if (FAMILIES.indexOf(r.reportFamily || 'ARCHIVE_ONLY') < 0) throw new Error('Invalid report family.');
    try { JSON.parse(r.columnMapJson || '{}'); } catch (e) { throw new Error('Column map must be valid JSON.'); }
  }
  async function apiAddRule(token, r) {
    await need(['ADMIN']);
    validateRule(r);
    const s = await allSettings();
    const row = await q(sb.from('pdq_rules').insert({
      name: String(r.name).trim().slice(0, 120), enabled: r.enabled !== false,
      sender: r.sender || s.gmailSender || DEFAULT_SENDER,
      subjectMode: r.subjectMode === 'EXACT' ? 'EXACT' : 'CONTAINS',
      subjectPattern: String(r.subjectPattern).trim(), attachmentRegex: String(r.attachmentRegex).trim(),
      reportFamily: r.reportFamily || 'ARCHIVE_ONLY', headerRow: Math.max(1, Number(r.headerRow || 1)),
      serialColumn: r.serialColumn || 'Serial', columnMapJson: r.columnMapJson || '{}',
      groupHeaderMode: r.groupHeaderMode || '', notes: r.notes || ''
    }).select('ruleId').single());
    await audit('PDQ_RULE_CREATE', 'PDQRule', row.ruleId, {});
    return row.ruleId;
  }
  async function apiToggleRule(token, id, enabled) {
    await need(['ADMIN']);
    const rows = await q(sb.from('pdq_rules').update({ enabled: !!enabled, updatedAt: nowIso() }).eq('ruleId', id).select('ruleId'));
    if (!rows.length) throw new Error('Rule not found');
    await audit('PDQ_RULE_TOGGLE', 'PDQRule', id, { enabled: !!enabled });
    return true;
  }
  async function apiUpdateRule(token, id, r) {
    await need(['ADMIN']);
    validateRule(r);
    if (FAMILIES.indexOf(r.reportFamily) < 0) throw new Error('Invalid report family.');
    const rows = await q(sb.from('pdq_rules').update({
      name: String(r.name).trim().slice(0, 120), sender: String(r.sender || '').trim(),
      subjectMode: r.subjectMode === 'EXACT' ? 'EXACT' : 'CONTAINS',
      subjectPattern: String(r.subjectPattern).trim(), attachmentRegex: String(r.attachmentRegex).trim(),
      reportFamily: r.reportFamily, headerRow: Math.max(1, Number(r.headerRow) || 1),
      columnMapJson: String(r.columnMapJson || '{}'), updatedAt: nowIso()
    }).eq('ruleId', id).select('ruleId'));
    if (!rows.length) throw new Error('Rule not found.');
    await audit('PDQ_RULE_UPDATE', 'PDQRule', id, { reportFamily: r.reportFamily });
    return true;
  }
  async function apiDeleteRule(token, id) {
    await need(['ADMIN']);
    const rows = await q(sb.from('pdq_rules').delete().eq('ruleId', id).select('ruleId,name'));
    if (!rows.length) throw new Error('Rule not found.');
    await audit('PDQ_RULE_DELETE', 'PDQRule', id, { name: rows[0].name });
    return true;
  }
  async function apiScanState() {
    await need(['ADMIN']);
    return q(sb.rpc('kh_scan_state'));
  }
  async function apiSaveScanSettings(token, s) {
    await need(['ADMIN']);
    return q(sb.rpc('kh_save_scan_settings', {
      p_mode: s.mode, p_interval: s.intervalMinutes == null ? null : Number(s.intervalMinutes),
      p_daily: s.dailyTime || null, p_once: s.onceAt || null, p_lookback: Number(s.lookbackDays)
    }));
  }
  async function apiBackupState() {
    await need(['ADMIN']);
    return q(sb.rpc('kh_backup_state'));
  }
  async function apiBackupSave(token, s) {
    await need(['ADMIN']);
    return q(sb.rpc('kh_backup_save_settings', { p_mode: s.mode, p_time: s.time, p_weekday: Number(s.weekday), p_storage: s.storage, p_keep: Number(s.keepDays) }));
  }
  async function apiArchiveKeepSave(token, days) {
    await need(['ADMIN']);
    return q(sb.rpc('kh_archive_keep_save', { p_days: Number(days) }));
  }
  async function apiBackupRequest() {
    await need(['ADMIN']);
    return q(sb.rpc('kh_backup_request'));
  }
  let presenceTimer = null, hbErrors = 0;
  function presencePage() {
    if (window.khHbPage && /index|^\/?$/.test(location.pathname.split('/').pop() || 'index')) return window.khHbPage;
    const f = (location.pathname.split('/').pop() || 'index.html').replace('.html', '');
    return f === 'index' ? (window.khHbPage || 'dashboard') : f;
  }
  async function presenceBeat() {
    if (!loggedIn) return;
    const r = await apiHeartbeat(null, presencePage());
    if (r && r.alive === false) {
      stopPresence(); loggedIn = false; cached = null;
      try { await sb.auth.signOut(); } catch (e) { /* ignore */ }
      if (window.khSessionEnded) window.khSessionEnded(r.reason); else location.reload();
    }
  }
  function startPresence() { stopPresence(); presenceBeat(); presenceTimer = setInterval(() => { if (!document.hidden) presenceBeat(); }, 30000); }
  function stopPresence() { clearInterval(presenceTimer); presenceTimer = null; }
  window.khPresenceNow = () => { if (presenceTimer) presenceBeat(); };
  async function apiHeartbeat(token, page) {
    if (!loggedIn) return { alive: true };
    // a failed/timed-out call is NOT proof the session ended: only an explicit {alive:false} from the server signs the user out
    let r;
    try { r = await sb.rpc('kh_heartbeat', { p_page: String(page || '') }); } catch (e) { return { alive: true, transient: true }; }
    if (r.error) {
      const authErr = r.status === 401 || /jwt|not authenticated/i.test(String(r.error.message || ''));
      hbErrors = authErr ? hbErrors + 1 : 0;
      return hbErrors >= 3 ? { alive: false, reason: 'error' } : { alive: true, transient: true };
    }
    hbErrors = 0;
    return r.data || { alive: true };
  }
  async function apiLiveUsers(token, minutes) { await need(['ADMIN']); return q(sb.rpc('kh_live_users', { p_minutes: Number(minutes) || 15 })); }
  async function apiLiveUserActions(token, email, limit) { await need(['ADMIN']); return q(sb.rpc('kh_live_user_actions', { p_email: email, p_limit: Number(limit) || 50 })); }
  async function apiKillSession(token, sessionId) { await need(['ADMIN']); await q(sb.rpc('kh_kill_session', { p_session: sessionId })); return true; }
  async function apiKillUserSessions(token, email) { await need(['ADMIN']); return q(sb.rpc('kh_kill_user_sessions', { p_email: email })); }
  async function apiNotifications() {
    await need(['ADMIN']);
    const items = await q(sb.from('notifications').select('*').order('createdAt', { ascending: false }).order('id', { ascending: false }).limit(30));
    const { count } = await sb.from('notifications').select('id', { count: 'exact', head: true }).is('readAt', null);
    return { items, unread: count || 0 };
  }
  async function apiMarkNotificationsRead() {
    await need(['ADMIN']);
    await q(sb.from('notifications').update({ readAt: nowIso() }).is('readAt', null).select('id'));
    return true;
  }
  async function apiRunEmailScan() {
    await need(['ADMIN']);
    const res = await invokeFn('gmail-intake', { manual: true });
    return res || { scannedThreads: 0, matchedAttachments: 0, processed: 0, skipped: 0, errors: 0 };
  }

  // ---------------------------------------------------------------- my profile
  async function apiSaveProfile(token, data) {
    const u = await me();
    const patch = {};
    ['displayName', 'jobTitle', 'department', 'aboutMe', 'photoUrl', 'language'].forEach(k => {
      if (data && data[k] !== undefined) patch[k] = String(data[k]).slice(0, k === 'aboutMe' ? 3000 : 500);
    });
    const row = await q(sb.from('profiles').update(patch).eq('id', u.id).select('*').single());
    cached = row;
    await audit('PROFILE_UPDATE', 'User', u.id, {});
    return profileSafe(row);
  }
  async function apiUploadProfilePhoto(token, b64, mime) {
    const u = await me();
    if (!/^image\/(png|jpeg|webp)$/.test(mime)) throw new Error('Only PNG, JPEG or WebP images are allowed.');
    const bytes = b64ToBytes(b64);
    if (bytes.length > 2 * 1024 * 1024) throw new Error('Image exceeds 2 MB.');
    const path = u.id + '/photo';
    const up = await sb.storage.from('avatars').upload(path, new Blob([bytes], { type: mime }), { contentType: mime, upsert: true });
    if (up.error) fail(up.error);
    const row = await q(sb.from('profiles').update({ photoPath: path, photoUrl: '' }).eq('id', u.id).select('*').single());
    cached = row;
    await audit('PROFILE_PHOTO_UPLOAD', 'User', u.id, {});
    return profileSafe(row);
  }
  async function apiGetProfilePhoto() {
    const u = await me();
    if (!u.photoPath) return null;
    const dl = await sb.storage.from('avatars').download(u.photoPath);
    if (dl.error) return null;
    return { mimeType: dl.data.type || 'image/png', base64: await blobToBase64(dl.data) };
  }

  // ---------------------------------------------------------------- manual import (runs in the browser)
  let xlsxPromise = null;
  function loadXlsx() {
    if (window.XLSX) return Promise.resolve();
    if (!xlsxPromise) {
      xlsxPromise = new Promise((res, rej) => {
        const s = document.createElement('script');
        s.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
        s.onload = () => res();
        s.onerror = () => { xlsxPromise = null; rej(new Error('Could not load the spreadsheet parser. Check your internet connection.')); };
        document.head.appendChild(s);
      });
    }
    return xlsxPromise;
  }
  function cellStr(v) {
    if (v === null || v === undefined) return '';
    if (v instanceof Date) return isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 19);
    return String(v);
  }
  async function parseGrid(bytes, fileName, pickShift) {
    await loadXlsx();
    const e = ext(fileName);
    let wb;
    if (e === 'csv') {
      let text = new TextDecoder('utf-8').decode(bytes);
      if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
      wb = window.XLSX.read(text, { type: 'string', raw: true });
    } else {
      wb = window.XLSX.read(bytes, { type: 'array', cellDates: true });
    }
    if (pickShift && e !== 'csv') {
      // shift schedule workbooks can start with chart sheets: use the sheet with the "Date" header
      const norm = x => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const base = norm(String(fileName || '').replace(/\.[^.]+$/, ''));
      const cands = [];
      wb.SheetNames.forEach((n, i) => {
        try {
          const s = wb.Sheets[n];
          if (!s || s['!type'] === 'chart') return;
          const rows = window.XLSX.utils.sheet_to_json(s, { header: 1, raw: true, defval: '', blankrows: true }).map(r => r.map(cellStr));
          if (!rows.slice(0, 15).some(r => /^\s*date/i.test(String((r && r[0]) || '')))) return;
          const hidden = !!(wb.Workbook && wb.Workbook.Sheets && wb.Workbook.Sheets[i] && wb.Workbook.Sheets[i].Hidden);
          cands.push({ rows, hidden, inName: !!norm(n) && base.indexOf(norm(n)) >= 0 });
        } catch (x) { /* skip unreadable sheet */ }
      });
      const c = cands.find(x => x.inName && !x.hidden) || cands.find(x => !x.hidden) || cands[0];
      return c ? c.rows : [];
    }
    const ws = wb.Sheets[wb.SheetNames[0]];
    if (!ws) return [];
    return window.XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '', blankrows: true }).map(r => r.map(cellStr));
  }
  const normHeader = v => String(v == null ? '' : v).trim().replace(/^PowerShell\s*\([^)]*\)\s*/i, '').replace(/\s+/g, ' ').toLowerCase();
  function buildMap(map) { const o = {}; Object.keys(map || {}).forEach(k => { o[normHeader(k)] = map[k]; }); return o; }
  function mapRow(heads, row, map) {
    const o = {};
    heads.forEach((h, i) => { const d = map[normHeader(h)]; if (d) o[d] = row[i] == null ? '' : row[i]; });
    return o;
  }
  const rowEmpty = row => !row || row.every(v => v === '' || v == null);

  async function apiPreviewManualImport(token, b64, fileName, headerRow) {
    await need(['ADMIN']);
    if (['csv', 'xls', 'xlsx'].indexOf(ext(fileName)) < 0) throw new Error('Only CSV, XLS and XLSX are supported for tabular import.');
    const bytes = b64ToBytes(b64);
    if (bytes.length > 10 * 1024 * 1024) throw new Error('Import file exceeds 10 MB. Split large reports before importing.');
    const grid = await parseGrid(bytes, fileName);
    const idx = Math.max(1, Number(headerRow || 1)) - 1;
    return { totalRows: Math.max(0, grid.length - idx - 1), headers: (grid[idx] || []).map(String), sample: grid.slice(idx + 1, idx + 6) };
  }

  const jobs = new Map();
  function jobSummary(j) {
    return { jobId: j.jobId, sourceName: j.sourceName, totalDataRows: j.total, nextSourceRow: j.hr + 1 + j.pos,
      added: j.added, updated: j.updated, exceptions: j.exceptions, status: j.status, processedRows: Math.min(j.total, j.pos) };
  }
  async function apiRunManualImport(token, b64, fileName, family, headerRow, columnMapJson) {
    const u = await need(['ADMIN']);
    if (FAMILIES.indexOf(family) < 0 || family === 'ARCHIVE_ONLY') throw new Error('Unsupported report family: ' + family);
    let map;
    try { map = JSON.parse(columnMapJson || '{}'); } catch (e) { throw new Error('Column mapping is not valid JSON.'); }
    if (family === 'MASTER' && map['Computer Serial Number'] !== 'serialNumber') {
      throw new Error('Master mapping must map Computer Serial Number to serialNumber.');
    }
    if (['csv', 'xls', 'xlsx'].indexOf(ext(fileName)) < 0) throw new Error('Unsupported report file type.');
    if (family === 'SHIFT_SCHEDULE') { const r = await apiImportShift(token, b64, fileName); return { jobId: '', sourceName: fileName, totalDataRows: r.days, nextSourceRow: 0, added: r.days, updated: 0, exceptions: 0, status: 'COMPLETED', processedRows: r.days }; }
    const bytes = b64ToBytes(b64);
    if (bytes.length > 10 * 1024 * 1024) throw new Error('Import file exceeds 10 MB.');
    const grid = await parseGrid(bytes, fileName);
    const hr = family === 'APPLICATIONS_GROUPED' ? 0 : Math.max(1, Number(headerRow || 1));
    const job = {
      jobId: uuid(), sourceName: fileName, family, hr, map: buildMap(map), grid,
      heads: hr > 0 ? (grid[hr - 1] || []).map(x => String(x || '').trim()) : [],
      total: Math.max(0, grid.length - hr), pos: 0, group: '', added: 0, updated: 0, exceptions: 0,
      status: 'RUNNING', owner: u.email, busy: false, storagePath: ''
    };
    // best-effort archive of the original file
    try {
      const path = 'manual/' + new Date().toISOString().replace(/[:.]/g, '-') + '_' + fileName.replace(/[^\w.\-]+/g, '_');
      const up = await sb.storage.from('pdq-archive').upload(path, new Blob([bytes]), { upsert: false });
      if (!up.error) job.storagePath = path;
    } catch (e) { /* ignore */ }
    jobs.set(job.jobId, job);
    await audit('PDQ_IMPORT_STARTED', 'ImportJob', job.jobId, { fileName, family, totalRows: job.total });
    return jobSummary(job);
  }
  async function finishJob(j) {
    j.status = 'COMPLETED';
    if (j.family === 'MASTER' && j.runStart) {
      try { j.missing = await q(sb.rpc('kh_mark_missing', { p_run_started: j.runStart })); } catch (e) { j.missing = null; }
    }
    await q(sb.from('import_history').insert({
      importId: j.jobId, messageId: 'MANUAL', attachmentName: j.sourceName, reportFamily: j.family, ruleId: 'MANUAL_BATCH',
      status: j.exceptions ? 'IMPORTED_WITH_EXCEPTIONS' : 'IMPORTED', rowsRead: j.total,
      rowsMerged: j.added + j.updated, exceptions: j.exceptions, storagePath: j.storagePath
    }));
    await audit('PDQ_IMPORT_COMPLETED', 'ImportJob', j.jobId, { family: j.family, added: j.added, updated: j.updated, exceptions: j.exceptions });
    j.grid = null;
  }
  async function apiContinueManualImport(token, jobId) {
    await need(['ADMIN']);
    const j = jobs.get(jobId);
    if (!j) throw new Error('Import job not found. If you reloaded the page, start the import again (it is safe to re-run).');
    if (j.status !== 'RUNNING') return jobSummary(j);
    if (j.busy) throw new Error('Another import batch is running. Please wait and retry.');
    j.busy = true;
    try {
      const grouped = j.family === 'APPLICATIONS_GROUPED';
      const size = (grouped || j.family === 'APPLICATIONS') ? 1000 : 400;
      const start = j.hr + j.pos;
      const end = Math.min(j.grid.length, start + size);
      const rows = [];
      let group = j.group;
      for (let i = start; i < end; i++) {
        const row = j.grid[i];
        if (rowEmpty(row)) continue;
        if (grouped) {
          const first = String(row[0] || '').trim();
          if (normHeader(first) === 'name') continue;
          if (first && row.slice(1).every(v => v === '' || v == null)) { group = first; continue; }
          if (!first) continue;
          rows.push({ computerName: group, name: first, version: row[1] || '', scanDate: row[2] || '' });
        } else {
          rows.push(mapRow(j.heads, row, j.map));
        }
      }
      if (rows.length) {
        if (j.family === 'MASTER' && !j.runStart) j.runStart = await q(sb.rpc('kh_now'));
        const r = await q(sb.rpc('kh_import_batch', { p_family: j.family, p_rows: rows, p_source: j.sourceName, p_msg: 'MANUAL' }));
        j.added += Number(r.added || 0); j.updated += Number(r.updated || 0); j.exceptions += Number(r.exceptions || 0);
      }
      j.group = group;
      j.pos = end - j.hr;
      if (end >= j.grid.length) await finishJob(j);
    } finally { j.busy = false; }
    return jobSummary(j);
  }
  async function apiGetActiveManualImport() {
    const u = await need(['ADMIN']);
    for (const j of jobs.values()) if (j.owner === u.email && j.status === 'RUNNING') return jobSummary(j);
    return null;
  }

  // ---------------------------------------------------------------- shift schedule (ADMIN + the shared IT-Shift account)
  const SHIFT_ROLES = ['ADMIN', 'SHIFT'];
  async function apiShiftMonths() {
    await need(SHIFT_ROLES);
    return q(sb.rpc('kh_shift_months'));
  }
  async function apiShiftSchedule(token, month) {
    await need(SHIFT_ROLES);
    const m = String(month || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(m)) throw new Error('Invalid month.');
    const r = await q(sb.from('shift_schedules').select('data,importedAt,sourceName').eq('month', m + '-01').maybeSingle());
    if (r) audit('SHIFT_VIEW', 'ShiftSchedule', m, {});
    return r;
  }
  async function apiImportShift(token, b64, fileName) {
    await need(['ADMIN']);
    if (['csv', 'xls', 'xlsx'].indexOf(ext(fileName)) < 0) throw new Error('Choose the Excel schedule file (.xlsx).');
    const bytes = b64ToBytes(b64);
    if (bytes.length > 10 * 1024 * 1024) throw new Error('File exceeds 10 MB.');
    const grid = await parseGrid(bytes, fileName, true);
    const r = await q(sb.rpc('kh_import_shift', { p_grid: grid, p_source: String(fileName || '').slice(0, 200), p_msg: 'MANUAL' }));
    let storagePath = '';
    try {
      const path = 'manual/' + new Date().toISOString().replace(/[:.]/g, '-') + '_' + String(fileName).replace(/[^\w.\-]+/g, '_');
      const up = await sb.storage.from('pdq-archive').upload(path, new Blob([bytes]), { upsert: false });
      if (!up.error) storagePath = path;
    } catch (e) { /* ignore */ }
    try {
      await q(sb.from('import_history').insert({ importId: uuid(), messageId: 'MANUAL', attachmentName: fileName, reportFamily: 'SHIFT_SCHEDULE', ruleId: 'MANUAL',
        status: 'IMPORTED', rowsRead: Number(r.days || 0), rowsMerged: Number(r.assignments || 0), exceptions: 0, storagePath }));
    } catch (e) { /* history is best-effort */ }
    return r;
  }

  async function apiShiftNotices() {
    await need(SHIFT_ROLES);
    // changes/notices for the last 40 days and every coming day (newest first)
    const from = new Date(Date.now() - 40 * 864e5).toISOString().slice(0, 10);
    return q(sb.from('shift_notices').select('id,createdAt,day,person,kind,reason,note,deviceId,cancelled,cancelledAt,newShift,oldShift,swapWith,replacedBy')
      .gte('day', from).order('id', { ascending: false }).limit(300));
  }
  async function apiShiftNoticeSend(token, o) {
    await need(SHIFT_ROLES);
    o = o || {};
    return q(sb.rpc('kh_shift_notice', { p_person: String(o.person || ''), p_kind: String(o.kind || ''), p_reason: String(o.reason || ''),
      p_note: String(o.note || ''), p_day: o.day || null, p_device: String(o.device || ''),
      p_new_shift: String(o.newShift || ''), p_swap_with: String(o.swapWith || '') }));
  }
  async function apiShiftNoticeCancel(token, id, device) {
    await need(SHIFT_ROLES);
    return q(sb.rpc('kh_shift_notice_cancel', { p_id: Number(id), p_device: String(device || '') }));
  }

  async function apiPushKey() {
    const r = await invokeFn('shift-push', { action: 'key' });
    return (r && r.key) || '';
  }
  async function apiPushSubscribe(token, sub, device, ua, scope) {
    await need(scope === 'admin' ? ['ADMIN'] : SHIFT_ROLES);
    return q(sb.rpc('kh_push_subscribe', { p_endpoint: String(sub.endpoint || ''), p_p256dh: String(sub.p256dh || ''), p_auth: String(sub.auth || ''),
      p_device: String(device || ''), p_ua: String(ua || '').slice(0, 200), p_scope: scope === 'admin' ? 'admin' : 'shift' }));
  }
  // returns true when this device follows nothing any more (the browser subscription can be dropped)
  async function apiPushUnsubscribe(token, endpoint, scope) {
    await need(SHIFT_ROLES);
    return q(sb.rpc('kh_push_unsubscribe', { p_endpoint: String(endpoint || ''), p_scope: scope === 'admin' ? 'admin' : 'shift' }));
  }
  async function apiPushAdminPrefs(token, kinds) {
    await need(['ADMIN']);
    return q(sb.rpc('kh_push_admin_prefs', { p_kinds: Array.isArray(kinds) ? kinds : null }));
  }
  async function apiPushCount() {
    await need(SHIFT_ROLES);
    return q(sb.rpc('kh_push_count'));
  }
  async function apiPushTest(token, device, hub) {
    await need(SHIFT_ROLES);
    return invokeFn('shift-push', { action: 'test', deviceId: String(device || ''), hub: !!hub });
  }

  // ---------------------------------------------------------------- dispatcher
  const API = {
    apiLogin, apiResume, apiLogout, apiChangePassword, apiPublicHome, apiBootstrap, apiPublicListContent, apiListContent,
    apiCreateContent, apiUpdateContent, apiDeleteContent, apiSetContentVisibility, apiGetFile, apiListDevices, apiSearchDevices, apiExportDevices, apiExportClientForm, apiDeviceCounts, apiDeviceFacets, apiAccountFreshness, apiSetDeviceStatus, apiUsage, apiCreatorCard, apiItActivity, apiRoleActivity, apiNoSerialList, apiAdStaleSummary, apiAdHistory, apiAdHistoryExport, apiAdStaleList, apiAdStaleExport,
    apiGetDevice, apiAdminUsers, apiAdminAddUser, apiAdminSetUserActive, apiAdminUpdateUser, apiAdminDeleteUser, apiAdminRules, apiAdminHistory,
    apiAdminAudit, apiAddRule, apiToggleRule, apiUpdateRule, apiDeleteRule, apiRunEmailScan, apiScanState, apiSaveScanSettings, apiSoftwareSuggest, apiSoftwareSummary, apiSoftwareSummaryFor, apiSoftwareSuggestFor, apiSoftwareList, apiExportSoftwareList, apiHeartbeat, apiLiveUsers, apiLiveUserActions, apiKillSession, apiKillUserSessions, apiBackupState, apiBackupSave, apiArchiveKeepSave, apiBackupRequest, apiNotifications, apiMarkNotificationsRead, apiSaveProfile,
    apiSaveBranding, apiGetSettings, apiAdminStats, apiUploadProfilePhoto, apiGetProfilePhoto, apiCreatorCard,
    apiPreviewManualImport, apiRunManualImport, apiContinueManualImport, apiGetActiveManualImport,
    apiSaveLogo, apiGetLogo, apiGetBitLocker, apiShiftMonths, apiShiftSchedule, apiImportShift, apiShiftNotices, apiShiftNoticeSend, apiShiftNoticeCancel, apiPushKey, apiPushSubscribe, apiPushUnsubscribe, apiPushCount, apiPushTest, apiPushAdminPrefs
  };

  // Timestamps come back from Postgres as UTC ISO strings; show them like the old
  // portal did (local time, yyyy-MM-ddTHH:mm:ss).
  const TS_KEYS = ['processedAt', 'lastLogin', 'createdAt', 'updatedAt', 'timestamp', 'lastUpdated', 'firstSeen', 'changedAt', 'lastSeen'];
  function localIso(str) {
    const d = new Date(str);
    if (isNaN(d.getTime())) return str;
    const p = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function fmt(x) {
    if (Array.isArray(x)) return x.map(fmt);
    if (x && typeof x === 'object') {
      const o = {};
      Object.keys(x).forEach(k => { o[k] = (TS_KEYS.indexOf(k) >= 0 && typeof x[k] === 'string') ? localIso(x[k]) : fmt(x[k]); });
      return o;
    }
    return x;
  }

  window.runApi = async function (fn) {
    const f = API[fn];
    if (typeof f !== 'function') throw new Error('Unsupported API operation: ' + fn);
    return fmt(await f.apply(null, Array.prototype.slice.call(arguments, 1)));
  };
})();
