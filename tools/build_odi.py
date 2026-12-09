# Generates odigeo.html (Odigeo Account Inventory page) from the shared device UI in index.html.
# Run from the repo root:  python3 tools/build_odi.py    (build_inv.py generates inventory.html the same way)
import re,subprocess
V=subprocess.check_output(['git','hash-object','api.js']).decode()[:8]
s=open('index.html').read()
style=s[s.find('<style>')+7:s.find('</style>')]
logo='inv-logo.png'
a=s.find('function mm(d)')
b=s.find('window.scrollTo(0,0)}',a)+len('window.scrollTo(0,0)}')
dev=s[a:b]
ident=re.search(r'function identityStat\(l,v,i\)\{[^\n]*?\}(?=function tile)',s).group(0)
# this page is always scoped to the Odigeo account; no account switch button
dev=dev.replace("let invAccount='';","let invAccount='ODIGEO';")
dev=re.sub(r"function invAcctBtn\(\)\{[^\n]*\}","function invAcctBtn(){return ''}",dev,count=1)
assert "let invAccount='ODIGEO';" in dev and "function invAcctBtn(){return ''}" in dev
html='''<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Odigeo Account Inventory</title><meta name="theme-color" content="#061426"><link rel="manifest" href="manifest-odigeo.webmanifest"><link rel="icon" type="image/png" href="icons/icon-192.png"><link rel="apple-touch-icon" href="icons/apple-touch-icon.png">
<style>'''+style+'''
.hidden{display:none!important}.aboutbox{background:#0a2a47;border:1px solid #17628a;border-radius:12px;padding:12px 14px;margin:8px 0 12px;line-height:1.7;font-size:14px;color:#cfe6f5}.aboutbox b{color:#7fdff4}.invbar{display:flex;align-items:center;gap:12px;padding:10px 18px}.invbar .t{flex:1;min-width:0}.invbar .t b{font-size:18px}.invbar .gap{display:flex;gap:8px}
#pwModal{position:fixed;inset:0;background:rgba(2,8,20,.78);z-index:60;display:flex;align-items:center;justify-content:center;padding:18px}#pwModal .box{max-width:420px;width:100%;background:#0a2a47;border:1px solid #17628a;border-radius:16px;padding:22px 20px}#pwModal h2{margin-top:0}#pwModal input{width:100%;margin:4px 0 10px}
</style>
<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
<script src="config.js"></script>
<script src="api.js?v='''+V+'''"></script>
</head><body>
<div id="loginView"><header class="topbrand"><div class="logo"><img class="brandLogo" alt="Logo" src="'''+logo+'''"></div><div><div class="brandname">Odigeo Account Inventory</div><div class="brandtag">Odigeo devices</div></div></header>
<div class="loginbox"><div class="panel"><div class="logo" style="margin:auto"><img class="brandLogo" alt="Logo" src="'''+logo+'''"></div><h2>Odigeo Account Inventory</h2>
<div class="aboutbox"><b>About this page</b><br>Latest inventory of the Odigeo computers (read-only).<br>Shows user, IP, model, disks, installed software and Travel Port client ID, with search, filters and export.<br>Sign in with your personal username.</div>
<form id="loginForm" onsubmit="event.preventDefault();doLogin()" autocomplete="on"><label for="loginEmail">Username</label><input id="loginEmail" name="username" type="text" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="username" placeholder="Username" required><label for="loginPassword">Password</label><div class="password-field"><input id="loginPassword" name="password" type="password" autocomplete="current-password" placeholder="Password" required><button class="ghost password-toggle" type="button" onclick="togglePassword(this)" aria-label="Show password">Show</button></div><div class="actions"><button id="loginBtn" type="submit" style="width:100%">Sign In</button></div></form><div id="loginError" class="muted"></div></div></div></div>
<div id="appView" class="hidden"><header class="topbrand invbar"><div class="logo"><img class="brandLogo" alt="Logo" src="'''+logo+'''" style="height:44px"></div><div class="t"><b>Odigeo Account Inventory</b><div class="tiny muted" id="whoami">Read-only</div></div><div class="gap"><span id="odiAvatar" class="avatar" title="My profile" onclick="profOpen()" style="cursor:pointer;display:inline-flex;align-items:center;justify-content:center;font-weight:700;overflow:hidden"></span><button class="secondary" onclick="logoutNow()">Logout</button></div></header><main id="main" style="max-width:1200px;margin:0 auto;padding:16px"></main></div>
<div id="pwModal" class="hidden"><div class="box" id="pwBox"></div></div>
<footer style="text-align:center;padding:22px 16px 30px;font-size:13px;color:#8fb3cc;line-height:1.7">Created by <b style="color:#4fd8ff">Khalifa IT Knowledge Hub</b><br><span style="font-size:12px;opacity:.85">Ahmed Khalifa · IT Support Senior Supervisor</span></footer>
<div id="toast" class="toast hidden"></div>
<script>
const token='';let profile=null,inventorySearchTimer=null,inventorySearchValue='';
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function toast(s){let t=document.getElementById('toast');t.textContent=s;t.classList.remove('hidden');setTimeout(()=>t.classList.add('hidden'),3200)}
window.toast=toast;
function show(id){['loginView','appView'].forEach(x=>document.getElementById(x).classList.add('hidden'));document.getElementById(id).classList.remove('hidden')}
function togglePassword(btn){const el=document.getElementById('loginPassword');const v=el.type==='password';el.type=v?'text':'password';btn.textContent=v?'Hide':'Show'}
function pageHead(title,sub,action=''){return `<div class="pagehead"><div><h1>${title}</h1><div class="muted">${sub||''}</div></div>${action}</div>`}
'''+ident+'''
'''+dev+'''
function fileBase64(f){return new Promise((res,rej)=>{let r=new FileReader();r.onload=()=>res(r.result.split(',')[1]);r.onerror=rej;r.readAsDataURL(f)})}
let myPhoto='';
function setAvatar(){const el=document.getElementById('odiAvatar');if(!el)return;if(myPhoto){el.innerHTML='<img alt="" src="'+myPhoto+'" style="width:100%;height:100%;object-fit:cover">'}else{const n=(profile.displayName||profile.email||'?').trim();el.textContent=n.slice(0,1).toUpperCase()}document.getElementById('whoami').textContent=(profile.displayName||profile.email)+' \u00b7 read-only'}
async function loadMyPhoto(){myPhoto='';if(profile.hasPhoto){try{const r=await runApi('apiGetProfilePhoto',token);if(r)myPhoto='data:'+r.mimeType+';base64,'+r.base64}catch(e){}}setAvatar()}
function profOpen(){document.getElementById('pwBox').innerHTML=`<h2>My profile</h2><div style="display:flex;gap:16px;align-items:center;margin:8px 0 14px"><span class="avatar" style="width:90px;height:90px;display:inline-flex;align-items:center;justify-content:center;font-size:34px;font-weight:700;overflow:hidden">${myPhoto?'<img alt="" src="'+myPhoto+'" style="width:100%;height:100%;object-fit:cover">':esc((profile.displayName||'?').slice(0,1).toUpperCase())}</span><div><div class="tiny muted">Profile photo (PNG, JPEG or WebP, max 2 MB)</div><input id="pPhotoFile" type="file" accept="image/png,image/jpeg,image/webp"></div></div><label>Display Name</label><input id="pName" value="${esc(profile.displayName||'')}"><label>Job Title</label><input id="pJob" value="${esc(profile.jobTitle&&profile.jobTitle!=='IT Support Senior Supervisor'?profile.jobTitle:'')}"><label>About Me</label><textarea id="pAbout" rows="4">${esc(profile.aboutMe||'')}</textarea><div class="actions" style="margin-top:12px"><button onclick="profSave()">Save</button><button class="secondary" onclick="pwClose()">Close</button></div>`;document.getElementById('pwModal').classList.remove('hidden')}
async function profSave(){try{const pf=document.getElementById('pPhotoFile').files[0];if(pf){if(!/^image\/(png|jpeg|webp)$/.test(pf.type))throw Error('Please select a PNG, JPEG or WebP image');if(pf.size>2*1024*1024)throw Error('Profile photo must be 2 MB or smaller');profile=await runApi('apiUploadProfilePhoto',token,await fileBase64(pf),pf.type,pf.name)}profile=await runApi('apiSaveProfile',token,{displayName:document.getElementById('pName').value,jobTitle:document.getElementById('pJob').value,aboutMe:document.getElementById('pAbout').value});await loadMyPhoto();pwClose();toast('Profile saved')}catch(e){toast(e.message)}}
let pwForced=false;
function pwOpen(forced){pwForced=!!forced;document.getElementById('pwBox').innerHTML=`<h2>${forced?'Set your password':'Change password'}</h2>${forced?'<p class="muted">Your account was created with a temporary password. Set your own password to continue.</p>':''}<label>${forced?'Temporary password':'Current password'}</label><input id="oldPass" type="password" autocomplete="current-password"><label>New password (minimum 14 characters)</label><input id="newPass" type="password" autocomplete="new-password"><label>Confirm new password</label><input id="confirmPass" type="password" autocomplete="new-password"><div class="actions"><button onclick="pwSave()">${forced?'Set password':'Update password'}</button>${forced?'':'<button class="secondary" onclick="pwClose()">Cancel</button>'}</div>`;document.getElementById('pwModal').classList.remove('hidden')}
function pwClose(){document.getElementById('pwModal').classList.add('hidden');document.getElementById('pwBox').innerHTML=''}
async function pwSave(){const a=document.getElementById('oldPass').value,b=document.getElementById('newPass').value,c=document.getElementById('confirmPass').value;if(b!==c)return toast('New passwords do not match');try{await runApi('apiChangePassword',token,a,b);pwClose();toast('Password updated');if(pwForced){profile.mustChangePassword=false;await inventory()}}catch(e){toast(e.message)}}
async function doLogin(){const btn=document.getElementById('loginBtn'),err=document.getElementById('loginError');err.textContent='';btn.disabled=true;
 try{let r=await runApi('apiLogin',document.getElementById('loginEmail').value.trim(),document.getElementById('loginPassword').value);
  if(!['ODIGEO','ADMIN'].includes(r.profile.role)){await runApi('apiLogout');throw Error('This account is not authorized for the Odigeo Account Inventory.')}
  profile=r.profile;document.getElementById('loginPassword').value='';document.getElementById('whoami').textContent=(profile.displayName||profile.email)+' · read-only';show('appView');loadMyPhoto();
  await inventory()}
 catch(e){err.textContent=e.message}finally{btn.disabled=false}}
function logoutNow(){runApi('apiLogout').finally(()=>{profile=null;invList=[];invTotal=0;document.getElementById('main').innerHTML='';pwClose();document.getElementById('loginPassword').value='';show('loginView')})}
async function inventory(q='',keep=false){inventorySearchValue=q;let counts=null,fresh=null;[,counts,fresh]=await Promise.all([(keep&&invList.length)?Promise.resolve(true):fetchInv(q.trim(),false),runApi('apiDeviceCounts',token,invAccount),runApi('apiAccountFreshness',token,invAccount).catch(()=>null),loadInvFacets()]);
 const sub=fresh&&fresh.lastUpdated?'Latest data · updated '+esc(shortDate(fresh.lastUpdated)):'Latest data from the PDQ inventory reports';
 document.getElementById('main').innerHTML=pageHead('Odigeo Account Inventory',sub)+`<div class="panel">${invTabsHtml(counts)}<input id="deviceSearch" placeholder="Search Serial, Computer Name, Model, User or IP" value="${esc(q)}" oninput="scheduleInventorySearch(this.value)" autocomplete="off"><span id="deviceSearchStatus" class="tiny muted"></span><p class="tiny muted" id="deviceCount">${invCountText()}</p>${invBarHtml()}<div class="tablewrap"><table class="cards"><thead><tr><th>Computer</th><th>User</th><th>IP</th><th>Model</th><th>OS</th><th>Last scan</th><th></th></tr></thead><tbody id="deviceRows">${invRowsHtml()}</tbody></table></div></div>`;if(keep)invScrollTo()}
</script><script>if('serviceWorker' in navigator)window.addEventListener('load',()=>navigator.serviceWorker.register('sw.js').catch(()=>{}))</script></body></html>'''
open('odigeo.html','w').write(html)
