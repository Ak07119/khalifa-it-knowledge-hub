import re,subprocess
# Builds shifts.html: the IT shift schedule page (shared IT-Shift account + ADMIN).
# The schedule UI itself lives in index.html between /*SHIFTS:BEGIN*/ and /*SHIFTS:END*/ (also used by the admin Hub).
V=subprocess.check_output(['git','hash-object','api.js']).decode()[:8]
TV=subprocess.check_output(['git','hash-object','themes.js']).decode()[:8]
s=open('index.html').read()
style=s[s.find('<style>')+7:s.find('</style>')]
a=s.find('/*SHIFTS:BEGIN*/');b=s.find('/*SHIFTS:END*/')+len('/*SHIFTS:END*/')
assert a>0 and b>a
mod=s[a:b]
logo='inv-logo.png'
html='''<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>IT Shift Schedule</title><meta name="theme-color" content="#061426"><link rel="manifest" href="manifest-shifts.webmanifest"><link rel="icon" type="image/png" href="icons/shift-192.png"><link rel="apple-touch-icon" href="icons/shift-apple-touch-icon.png"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="IT Shifts"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<script src="themes.js?v='''+TV+'''"></script>
<style>'''+style+'''
.hidden{display:none!important}#creatorBtn{padding:0;width:44px;height:44px;border-radius:50%;border:2px solid var(--cyan);overflow:hidden;background:#163c5a;flex:none;margin-left:auto;margin-right:10px;display:flex;align-items:center;justify-content:center;color:var(--cyan);font-weight:800;font-size:18px;cursor:pointer}#creatorBtn img{width:100%;height:100%;object-fit:cover}#creatorModal{position:fixed;inset:0;background:rgba(2,8,20,.72);z-index:60;display:flex;align-items:center;justify-content:center;padding:18px}#creatorModal.hidden{display:none}.credit{position:relative;max-width:420px;width:100%;background:#0a2a47;border:1px solid #17628a;border-radius:16px;padding:22px 20px;text-align:center}.credit img,.credit .ph{width:104px;height:104px;border-radius:50%;border:3px solid var(--cyan);object-fit:cover;margin:0 auto 12px;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:38px;color:var(--cyan)}.credit .who{font-weight:800;font-size:20px}.credit .tiny{line-height:1.7}.credit a{color:var(--cyan);font-weight:700}.credit .x{position:absolute;top:8px;right:10px;background:none;border:0;color:#9fb3d1;font-size:22px;cursor:pointer;padding:4px 8px}.aboutbox{background:#0a2a47;border:1px solid #17628a;border-radius:12px;padding:12px 14px;margin:8px 0 12px;line-height:1.7;font-size:14px;color:#cfe6f5}.aboutbox b{color:#7fdff4}.invbar{display:flex;align-items:center;gap:12px;padding:10px 18px}.invbar .t{flex:1;min-width:0}.invbar .t b{font-size:18px}
#backHub{display:none}body.isAdmin #backHub{display:inline-flex}
@media(max-width:640px){.invbar{padding:8px 10px;gap:6px}.invbar .shsub{display:none}.invbar .t>b{font-size:15px;line-height:1.2;display:block}.invbar .brandLogo{height:36px!important}.invbar button,.invbar #backHub{padding:7px 9px!important;font-size:13px;margin-right:0!important}#creatorBtn{width:36px;height:36px;margin-right:2px;font-size:15px}}
</style>
<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
<script src="config.js"></script>
<script src="api.js?v='''+V+'''"></script>
</head><body>
<div id="loginView"><header class="topbrand"><div class="logo"><img class="brandLogo" alt="Logo" src="'''+logo+'''"></div><div><div class="brandname">IT Shift Schedule</div><div class="brandtag">IT Support team</div></div></header>
<div class="loginbox"><div class="panel"><div class="logo" style="margin:auto"><img class="brandLogo" alt="Logo" src="'''+logo+'''"></div><h2>IT Shift Schedule</h2>
<div class="aboutbox"><b>About this page</b><br>The monthly shift schedule of the IT Support team: who is on shift today, tomorrow, by person and for the whole month.<br>Sign in with the shared account below. The password can only be changed by the administrator.<div style="margin-top:8px;font-size:15px">👤 Username: <b style="color:#fff;background:#0a74da;border-radius:7px;padding:2px 9px;letter-spacing:.3px">IT-Shift</b></div></div>
<form id="loginForm" onsubmit="event.preventDefault();doLogin()" autocomplete="on"><label for="loginEmail">Username</label><input id="loginEmail" name="username" type="text" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="username" value="IT-Shift" required><label for="loginPassword">Password</label><div class="password-field"><input id="loginPassword" name="password" type="password" autocomplete="current-password" placeholder="Password" required><button class="ghost password-toggle" type="button" onclick="togglePassword(this)" aria-label="Show password">Show</button></div><div class="actions"><button id="loginBtn" type="submit" style="width:100%">Sign In</button></div></form><div id="loginError" class="muted"></div></div></div></div>
<div id="appView" class="hidden"><header class="topbrand invbar"><div class="logo"><img class="brandLogo" alt="Logo" src="'''+logo+'''" style="height:44px"></div><div class="t"><b>IT Shift Schedule</b><div class="tiny muted">👤 <b id="shWho" style="color:var(--text)"></b><span class="shsub"> · IT Support team · Cairo time</span></div></div><button id="creatorBtn" class="hidden" onclick="showCreator()" title="About the creator"></button><a id="backHub" class="ghost" href="index.html" style="align-items:center;padding:8px 12px;border-radius:9px;border:1px solid #246084;color:var(--text);text-decoration:none;font-weight:700;margin-right:6px" title="Back to the Hub">⌂ Hub</a><button class="ghost" id="shBellTop" onclick="shNoticesOpen()" aria-label="Notices" title="Notices" style="position:relative;margin-right:6px">🔔<span id="shBellCount" class="hidden" style="position:absolute;top:-4px;right:-4px;background:#ff5574;color:#fff;border-radius:999px;font-size:10px;padding:1px 5px;min-width:16px">0</span></button><button class="ghost" onclick="toggleTheme()" title="Change theme" aria-label="Change theme">☼</button><button class="secondary" onclick="logoutNow()">Logout</button></header><main id="main" style="max-width:1300px;margin:0 auto;padding:16px"></main></div><div id="creatorModal" class="hidden" onclick="if(event.target===this)closeCreator()"></div>
<footer style="text-align:center;padding:22px 16px 30px;font-size:13px;color:#8fb3cc;line-height:1.7">Created by <b style="color:#4fd8ff">Khalifa IT Knowledge Hub</b><br><span style="font-size:12px;opacity:.85">Ahmed Khalifa · IT Support Senior Supervisor</span></footer>
<div id="toast" class="toast hidden"></div>
<script>
const token='';let profile=null;
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function toast(s){let t=document.getElementById('toast');t.textContent=s;t.classList.remove('hidden');clearTimeout(window._tt);window._tt=setTimeout(()=>t.classList.add('hidden'),3200)}
window.toast=toast;
function show(id){['loginView','appView'].forEach(x=>document.getElementById(x).classList.add('hidden'));document.getElementById(id).classList.remove('hidden')}
function togglePassword(btn){const el=document.getElementById('loginPassword');const v=el.type==='password';el.type=v?'text':'password';btn.textContent=v?'Hide':'Show'}
function pageHead(title,sub,action=''){return `<div class="pagehead"><div><h1>${title}</h1><div class="muted">${sub||''}</div></div>${action}</div>`}
'''+mod+'''
const SH_OK=['SHIFT','ADMIN'];
function shEnter(p){profile=p;const w=document.getElementById('shWho');if(w)w.textContent=p.displayName||(String(p.email||'').split('@')[0])||'';document.body.classList.toggle('isAdmin',p.role==='ADMIN');show('appView');loadCreator();return shiftsPage()}
async function doLogin(){const btn=document.getElementById('loginBtn'),err=document.getElementById('loginError');err.textContent='';btn.disabled=true;
 try{let r=await runApi('apiLogin',document.getElementById('loginEmail').value.trim(),document.getElementById('loginPassword').value);
  if(!SH_OK.includes(r.profile.role)){await runApi('apiLogout');throw Error('This account is not authorized for the shift schedule.')}
  if(r.profile.mustChangePassword){await runApi('apiLogout');throw Error('Please sign in to the Hub first and change your password.')}
  document.getElementById('loginPassword').value='';await shEnter(r.profile)}
 catch(e){err.textContent=e.message}finally{btn.disabled=false}}
let creatorData=null;
async function loadCreator(){try{const c=await runApi('apiCreatorCard');const bt=document.getElementById('creatorBtn');if(!c||!bt)return;creatorData=c;bt.innerHTML=c.photo?`<img alt="" src="data:${esc(c.photo.mimeType)};base64,${c.photo.base64}">`:esc((c.displayName||'?').trim().charAt(0).toUpperCase());bt.setAttribute('aria-label','About the creator: '+c.displayName);bt.classList.remove('hidden')}catch(e){}}
function showCreator(){const c=creatorData,m=document.getElementById('creatorModal');if(!c||!m)return;const ph=c.photo?`<img alt="" src="data:${esc(c.photo.mimeType)};base64,${c.photo.base64}">`:`<div class="ph">${esc((c.displayName||'?').trim().charAt(0).toUpperCase())}</div>`;const mail=c.email?`<a href="mailto:${esc(c.email)}?subject=${encodeURIComponent('IT Shift Schedule feedback')}">Report a problem or request a feature</a>`:'';m.innerHTML=`<div class="credit"><button class="x" onclick="closeCreator()" aria-label="Close">×</button>${ph}<div class="tiny muted">Built and maintained by</div><div class="who">${esc(c.displayName)}</div><div class="tiny muted">${esc(c.jobTitle)}${c.department?' · '+esc(c.department):''}</div>${c.aboutMe?`<div class="tiny" style="margin-top:10px;white-space:pre-line">${esc(c.aboutMe)}</div>`:''}${mail?`<div class="tiny" style="margin-top:12px">${mail}</div>`:''}</div>`;m.classList.remove('hidden')}
function closeCreator(){const m=document.getElementById('creatorModal');if(m){m.classList.add('hidden');m.innerHTML=''}}
function logoutNow(){clearInterval(window.shTimer);runApi('apiLogout').finally(()=>{profile=null;document.getElementById('main').innerHTML='';shSt.recs={};shSt.notices=[];shModalClose();creatorData=null;closeCreator();document.body.classList.remove('isAdmin');const cb=document.getElementById('creatorBtn');if(cb){cb.innerHTML='';cb.classList.add('hidden')}document.getElementById('loginPassword').value='';show('loginView')})}
(async()=>{try{const r=await runApi('apiResume');if(!r||!r.profile||!SH_OK.includes(r.profile.role)||r.profile.mustChangePassword)return;await shEnter(r.profile)}catch(e){}})();
</script><script>if('serviceWorker' in navigator)window.addEventListener('load',()=>navigator.serviceWorker.register('shifts-sw.js',{scope:'./shifts.html'}).catch(()=>{}))</script></body></html>'''
open('shifts.html','w').write(html)
print('shifts.html',len(html))
