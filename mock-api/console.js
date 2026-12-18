(function () {
  // console.js — 2 JALUR upload foto + 2 JALUR unduh video.
  // PERBAIKAN 2026-12-17 (DOWNLOAD WEB):
  // - Jalur Web TIDAK lagi POST {action:'download'} ke /api/brief. POST itu memulai
  //   execution n8n baru yang error HTTP 500 dan tidak pernah membangunkan node Wait.
  // - File final sudah diunduh ke server sebelum harmonisasi, jadi browser mengambil
  //   langsung: GET {UPLOAD_BASE}/uploads/:token/final.mp4 (cache:'no-store').
  // - Balasan JSON/HTML dari server TIDAK disimpan sebagai .mp4.
  // PERBAIKAN 2026-12-17 (GABUNGAN console-fix.js -> ke dalam file ini, BUKAN file terpisah):
  // - console-fix.js DILEBUR: tidak ada lagi file kedua yang menimpa window.CapstoneUpload.uploadPhotos.
  //   Satu-satunya uploadPhotos adalah yang di bawah ini.
  // - Foto HP (PNG/WebP/ukuran apa pun) DINORMALISASI di browser ke JPG 1080x1920 cover-crop
  //   kualitas 0.85 SEBELUM upload. Server baru terima JPG/PNG/WebP, downstream (n8n/AI)
  //   tetap dapat JPG 9:16 konsisten. HEIC -> pesan jelas, bukan gagal diam-diam.
  // - UPLOAD_RULES lama (hanya JPG, 2 MB, TEPAT 1080x1920) adalah biang img-url kosong.
  // PERBAIKAN 2026-12-16:
  // - Token Bot Telegram DIHAPUS TOTAL dari file ini: tidak ada localStorage token,
  //   tidak ada input token, tidak ada get/set token, tidak ada kirim token ke server mana pun.
  //   Token hanya ada di n8n (Credentials Telegram Trigger) dan @BotFather.
  // - Yang DIPERTAHANKAN: input Webhook URL Telegram Trigger (bukan secret, bisa diubah).
  // - UPLOAD 2 jalur (jangan dicampur):
  //     Jalur 1 WEB:      POST {UPLOAD_BASE}/uploads/:token
  //     Jalur 2 TELEGRAM: POST {UPLOAD_BASE}/uploads/telegram/:token  (+ chat_id WAJIB)
  // - DOWNLOAD 2 jalur (jangan dicampur):
  //     Jalur 1 WEB:      GET {UPLOAD_BASE}/uploads/:token/final.mp4 -> browser unduh MP4 langsung dari server
  //     Jalur 2 TELEGRAM: POST {DOWNLOAD_BASE}/api/brief {action:'download_telegram', chat_id} -> n8n kirim video ke Unigram via Telegram, browser TIDAK unduh blob
  //   Kalau jalur tidak cocok dengan endpoint -> DITOLAK di sini, sebelum fetch.
  const DEFAULT_URL = 'console.html';
  const LEGACY_URL = 'capstone.html';
  const UPLOAD_BASE = 'https://buatiklanah.duckdns.org/upload';
  const DOWNLOAD_BASE = 'https://buatiklanah.duckdns.org';
  const WEBHOOK_STORAGE_KEY = 'capstone_n8n_webhook_url';
  const ADMIN_HASH_KEY = 'capstone_admin_pw_hash';
  const ADMIN_SALT_KEY = 'capstone_admin_pw_salt';
  const ADMIN_UNLOCK_KEY = 'capstone_admin_unlocked';
  const ADMIN_LOCK_TIMEOUT_MS = 15 * 60 * 1000;
  const DEFAULT_N8N_WEBHOOK_URL = '/api/brief';

  // ====== TELEGRAM: HANYA WEBHOOK URL — TANPA TOKEN ======
  // Webhook URL ini BUKAN secret. Boleh disimpan di localStorage + diubah dari UI.
  const TELEGRAM_TRIGGER_DEFAULT_URL = 'https://buatiklanah.duckdns.org/webhook/ca1e04eb-d142-4a31-af57-fbb1470ed2f5/webhook';
  const TELEGRAM_TRIGGER_URL_KEY = 'capstone_telegram_trigger_url';
  function getTelegramWebhookUrl(){
    try { return localStorage.getItem(TELEGRAM_TRIGGER_URL_KEY) || TELEGRAM_TRIGGER_DEFAULT_URL; }
    catch(_){ return TELEGRAM_TRIGGER_DEFAULT_URL; }
  }
  function setTelegramWebhookUrl(url){
    const u = String(url || '').trim();
    if (!u) { try { localStorage.removeItem(TELEGRAM_TRIGGER_URL_KEY); } catch(_){} return { ok:true, url: TELEGRAM_TRIGGER_DEFAULT_URL }; }
    if (!u.startsWith('https://') || !u.includes('/webhook/')) return { ok:false, error:'URL Telegram Trigger harus https://.../webhook/... (Production URL dari n8n, bukan webhook-test).' };
    try { localStorage.setItem(TELEGRAM_TRIGGER_URL_KEY, u); } catch(e){ return { ok:false, error: e.message }; }
    window.dispatchEvent(new CustomEvent('capstone:telegram-webhook-changed', { detail: { url: u } }));
    return { ok:true, url: u };
  }
  function clearTelegramWebhookUrl(){ try { localStorage.removeItem(TELEGRAM_TRIGGER_URL_KEY); } catch(_){} return { ok:true, url: TELEGRAM_TRIGGER_DEFAULT_URL }; }
  function isTelegramWebhookUrl(u){ return String(u||'').trim() === getTelegramWebhookUrl(); }
  // Tes pasangan lama (token+webhook) DIHAPUS. Tes sekarang: URL valid + sama dengan yang dipakai n8n.
  function testTelegramWebhookUrl(){
    const u = getTelegramWebhookUrl();
    if (!u.startsWith('https://') || !u.includes('/webhook/')) return { ok:false, error:'URL Telegram Trigger belum valid. Isi Production URL dari n8n -> Telegram Trigger.' };
    return { ok:true, webhookUrl: u, telegram_webhook_url: u, hasToken:false, message:'URL Telegram Trigger tersimpan. Token TIDAK disimpan di sini — token hanya di n8n (Credentials) dan @BotFather.' };
  }
  // Kompat: kode lama yang manggil CapstoneTelegram.getAuth()/withAuth() sekarang gagal dengan pesan jelas, bukan diam-diam kirim token.
  function _tokenRemovedError(){ return { ok:false, error:'Token Bot Telegram TIDAK lagi dipakai di console.js. Token hanya di n8n (Credentials Telegram Trigger). Console ini hanya menyimpan Webhook URL.' }; }
  window.CapstoneTelegram = { webhookUrl: TELEGRAM_TRIGGER_DEFAULT_URL, telegramWebhookUrl: TELEGRAM_TRIGGER_DEFAULT_URL, KEY: TELEGRAM_TRIGGER_URL_KEY, getWebhookUrl: getTelegramWebhookUrl, getTriggerUrl: getTelegramWebhookUrl, setWebhookUrl: setTelegramWebhookUrl, clearWebhookUrl: clearTelegramWebhookUrl, isTelegramWebhookUrl, test: testTelegramWebhookUrl, getAuth: _tokenRemovedError, withAuth: function(){ return _tokenRemovedError(); }, getToken: function(){ return ''; }, setToken: _tokenRemovedError, clearToken: function(){ return { ok:true }; } };

  // ====== DUA JALUR — SATU SUMBER KEBENARAN ======
  const JALUR = { WEB: 'web', TELEGRAM: 'telegram' };
  function normalisasiJalur(v, fallback){
    const j = String(v || fallback || '').toLowerCase().trim();
    if (j === 'web' || j === 'telegram') return j;
    return fallback || 'web';
  }
  function uploadEndpointUntukJalur(token, jalur){
    const t = encodeURIComponent(String(token || '').trim());
    return jalur === 'telegram' ? `${UPLOAD_BASE}/uploads/telegram/${t}` : `${UPLOAD_BASE}/uploads/${t}`;
  }
  function folderUntukJalur(token, jalur){
    return jalur === 'telegram' ? `uploads/${token}/telegram/` : `uploads/${token}/`;
  }
  function safeChatId(v){ const s = String(v == null ? '' : v).trim(); return /^-?\d+$/.test(s) ? s : ''; }
  window.CapstoneJalur = { JALUR, normalisasiJalur, uploadEndpointUntukJalur, folderUntukJalur };

  // width/height = TARGET normalisasi, bukan syarat tolak. Foto input boleh ukuran apa pun.
  const UPLOAD_RULES = { maxPhotos: 5, maxPerFile: 10*1024*1024, maxTotal: 30*1024*1024, width: 1080, height: 1920, acceptExt: ['jpg','jpeg','png','webp'], acceptMime: ['image/jpeg','image/jpg','image/png','image/webp'], uploadBase: UPLOAD_BASE };
  const GAYA_VIDEO_MAP = {
    cinematic: 'Gaya video: CINEMATIC. Sinematik, lighting dramatis, gerakan kamera slow, transisi halus, tone warna film, narasi elegan.',
    ugc: 'Gaya video: UGC. Gaya konten kreator, natural, handheld, ngomong seperti ke teman, ringan, jujur, tidak terlalu dipoles.',
    minimal: 'Gaya video: MINIMAL. Bersih, teks sedikit, transisi sederhana, fokus ke produk, tanpa efek berlebihan.'
  };
  function getGayaVideo(){ const el = document.querySelector('[name="gaya_video"]') || document.querySelector('#gayaVideo') || document.querySelector('#gaya_video'); const v = String(el ? el.value : 'cinematic').toLowerCase().trim(); return GAYA_VIDEO_MAP[v] ? v : 'cinematic'; }
  function getGayaVideoPrompt(gaya){ const g = String(gaya || getGayaVideo()).toLowerCase().trim(); return GAYA_VIDEO_MAP[g] || GAYA_VIDEO_MAP.cinematic; }
  function withGayaVideo(payload){ const gaya_video = getGayaVideo(); return { ...(payload||{}), gaya_video, gaya_video_prompt: getGayaVideoPrompt(gaya_video) }; }
  window.CapstoneGayaVideo = { get: getGayaVideo, getPrompt: getGayaVideoPrompt, withGayaVideo, MAP: GAYA_VIDEO_MAP };

  function getEl(sel){ if (typeof sel === 'string') return document.querySelector(sel); return sel || document.body; }
  function runScripts(container, scripts){ scripts.forEach((code)=>{ const s=document.createElement('script'); s.textContent=code; container.appendChild(s); s.remove(); }); }
  function normalizeOnProgress(opts){ if (typeof opts === 'function') return opts; if (opts && typeof opts === 'object'){ if (typeof opts.onProgress === 'function') return opts.onProgress; if (typeof opts.onprogress === 'function') return opts.onprogress; if (typeof opts.progress === 'function') return opts.progress; } return ()=>{}; }
  function safeProgress(onProgress, p){ try { if (typeof onProgress === 'function') onProgress(p); } catch(_){} }
  function extOf(name){ return String(name||'').split('.').pop().toLowerCase(); }
  // --- Normalisasi foto (dari console-fix.js, dilebur) ---
  async function loadImageFile(file){ return new Promise((res,rej)=>{ const u=URL.createObjectURL(file); const img=new Image(); img.onload=()=>{ URL.revokeObjectURL(u); res(img); }; img.onerror=()=>{ URL.revokeObjectURL(u); rej(new Error('tidak bisa dibaca browser (kemungkinan HEIC iPhone). Ubah ke JPG dulu di Galeri.')); }; img.src=u; }); }
  async function normalizeToJpg(file){
    if(/\.heic$|\.heif$/i.test(file.name||'')) throw new Error('HEIC "'+file.name+'" belum bisa diproses browser. Ubah ke JPG dulu.');
    const img=await loadImageFile(file);
    const c=document.createElement('canvas'); c.width=1080; c.height=1920; const ctx=c.getContext('2d');
    const s=Math.max(1080/img.naturalWidth, 1920/img.naturalHeight), w=img.naturalWidth*s, h=img.naturalHeight*s;
    ctx.drawImage(img,(1080-w)/2,(1920-h)/2,w,h);
    const blob=await new Promise(r=>c.toBlob(r,'image/jpeg',0.85));
    if(!blob) throw new Error('Gagal konversi "'+file.name+'" ke JPG.');
    const baseName=(file.name||'foto').replace(/\.[^.]+$/,'').replace(/[^A-Za-z0-9_-]/g,'_')||'foto';
    return new File([blob], baseName+'.jpg', { type:'image/jpeg' });
  }
  async function isImageBytes(file){ try { const b=new Uint8Array(await file.slice(0,12).arrayBuffer());
    if(b[0]===0xFF&&b[1]===0xD8&&b[2]===0xFF) return true;
    if(b[0]===0x89&&b[1]===0x50&&b[2]===0x4E&&b[3]===0x47) return true;
    if(b[0]===0x52&&b[1]===0x49&&b[2]===0x46&&b[3]===0x46&&b[8]===0x57&&b[9]===0x45&&b[10]===0x42&&b[11]===0x50) return true;
    return false; } catch(_){ return false; } }
  function getDimensions(file){ return new Promise((resolve,reject)=>{ const url=URL.createObjectURL(file); const img=new Image(); img.onload=()=>{ const d={width:img.naturalWidth,height:img.naturalHeight}; URL.revokeObjectURL(url); resolve(d); }; img.onerror=()=>{ URL.revokeObjectURL(url); reject(new Error('tidak bisa dibaca sebagai gambar')); }; img.src=url; }); }
  async function validatePhoto(file, existingCount, existingBytes){
    const name=file.name||'foto'; const ext=extOf(name);
    if(!UPLOAD_RULES.acceptExt.includes(ext) || (file.type && !UPLOAD_RULES.acceptMime.includes(file.type))) return { ok:false, error:'GAGAL: "'+name+'" format '+(ext.toUpperCase()||file.type)+' ditolak - hanya JPG / PNG / WebP (HEIC ubah ke JPG dulu).' };
    if(file.size > UPLOAD_RULES.maxPerFile) return { ok:false, error:'GAGAL: "'+name+'" '+(file.size/1024/1024).toFixed(2)+' MB - melebihi max 10 MB per foto.' };
    if(existingCount >= UPLOAD_RULES.maxPhotos) return { ok:false, error:'GAGAL: Maksimal '+UPLOAD_RULES.maxPhotos+' foto.' };
    if(existingBytes + file.size > UPLOAD_RULES.maxTotal) return { ok:false, error:'GAGAL: Total akan jadi '+((existingBytes+file.size)/1024/1024).toFixed(2)+' MB - melebihi max total 30 MB.' };
    if(!(await isImageBytes(file))) return { ok:false, error:'GAGAL: "'+name+'" bukan file gambar JPG/PNG/WebP asli (magic bytes tidak cocok).' };
    let dim; try { dim=await getDimensions(file); } catch(e){ return { ok:false, error:'GAGAL: "'+name+'" '+e.message+'.' }; }
    return { ok:true, meta:{ name, size:file.size, width:dim.width, height:dim.height, type:file.type||'image/jpeg' } };
  }
  async function validatePhotos(files, existingCount, existingBytes){
    const accepted=[], rejected=[]; let count=existingCount||0, bytes=existingBytes||0;
    for (const f of Array.from(files||[])){ const r=await validatePhoto(f,count,bytes); if (r.ok){ accepted.push({file:f, ...r.meta}); count++; bytes+=f.size; } else rejected.push(r.error); }
    return { accepted, rejected, count, bytes };
  }

  // ====== UPLOAD 2 JALUR ======
  // uploadPhotos(files, token, opts)
  // opts: { uploadJalur | source | jalur: 'web'|'telegram', chat_id | chatId, gaya_video, onProgress }
  // - Web:      endpoint /uploads/:token, folder uploads/<token>/, chat_id TIDAK wajib, TIDAK dikirim kalau kosong.
  // - Telegram: endpoint /uploads/telegram/:token, folder uploads/<token>/telegram/, chat_id WAJIB.
  // Kalau opts.uploadJalur tidak diisi -> default 'web' (biar console lama tetap jalan, tidak tiba-tiba jadi Telegram).
  async function uploadPhotos(files, token, opts){
    if (!token) throw new Error('token wajib diisi untuk upload foto');
    const list = Array.from(files||[]).map((f)=> f.file || f);
    if (!list.length) throw new Error('Belum ada foto yang valid untuk diupload');
    const o = (opts && typeof opts === 'object') ? opts : {};
    const uploadJalur = normalisasiJalur(o.uploadJalur || o.source || o.jalur || o.upload_jalur || 'web', 'web');
    const chat_id = safeChatId(o.chat_id || o.chatId || o.telegram_chat_id || '');
    if (uploadJalur === 'telegram' && !chat_id) throw new Error('Jalur Telegram wajib kirim chat_id (dari Telegram Trigger: message.chat.id). chat_id kosong = webhook bot masih nyasar ke URL Web. Perbaiki webhook bot ke URL Telegram Trigger dulu, jangan upload lewat jalur Telegram tanpa chat_id.');
    const onProgress = normalizeOnProgress(o.onProgress !== undefined ? o : o.onProgress);
    let gaya_video = getGayaVideo();
    if (typeof o.gaya_video === 'string' && o.gaya_video) gaya_video = o.gaya_video;
    if (typeof o.gayaVideo === 'string' && o.gayaVideo) gaya_video = o.gayaVideo;
    const v = await validatePhotos(list, 0, 0);
    if (v.rejected.length) return { ok:false, uploadJalur, source: uploadJalur, rejected: v.rejected, files: [] };
    // NORMALISASI (inti console-fix.js): semua foto -> JPG 1080x1920. Gagal (mis. HEIC) ->
    // kembalikan {ok:false, rejected} seperti validatePhotos, JANGAN throw mentah.
    const normalized=[];
    for (const a of v.accepted){ try { normalized.push(await normalizeToJpg(a.file)); } catch(e){ return { ok:false, uploadJalur, source: uploadJalur, rejected:['GAGAL: '+e.message], files: [] }; } }
    const accepted = normalized.map((f)=>({ file:f, name:f.name, size:f.size, width:1080, height:1920, type:'image/jpeg' }));
    const fd = new FormData();
    accepted.forEach((a)=> fd.append('photos', a.file, a.name));
    fd.append('gaya_video', gaya_video);
    fd.append('uploadJalur', uploadJalur);
    fd.append('source', uploadJalur);
    if (uploadJalur === 'telegram') fd.append('chat_id', chat_id);
    // JANGAN append token apa pun. Token bot TIDAK PERNAH dikirim dari sini.
    safeProgress(onProgress, { stage:'uploading', uploadJalur, source: uploadJalur, count: accepted.length, percent: 0 });
    const endpoint = uploadEndpointUntukJalur(token, uploadJalur);
    const data = await new Promise((resolve, reject)=>{
      const xhr = new XMLHttpRequest();
      xhr.open('POST', endpoint);
      xhr.upload.onprogress = (e)=>{ if (e.lengthComputable) safeProgress(onProgress, { stage:'uploading', uploadJalur, source: uploadJalur, count: accepted.length, loaded: e.loaded, total: e.total, percent: Math.round((e.loaded/e.total)*100) }); };
      xhr.onload = ()=>{ let j={}; try { j=JSON.parse(xhr.responseText||'{}'); } catch(_){ j={ raw: xhr.responseText }; } if (xhr.status>=200 && xhr.status<300) return resolve(j); return reject(new Error(j.message || j.error || ('Upload gagal HTTP '+xhr.status+' (jalur '+uploadJalur+')'))); };
      xhr.onerror = ()=> reject(new Error('Tidak bisa menjangkau '+endpoint+' — pastikan upload-server.js jalan.'));
      xhr.send(fd);
    });
    safeProgress(onProgress, { stage:'done', uploadJalur, source: uploadJalur, count: accepted.length, percent: 100 });
    // BUG FIX (jalur Web): dulu fungsi ini selalu return { ok:true } walau server TIDAK balas files[].
    // Contoh: nginx balas 200 + halaman HTML error / upload-server balas { raw: ... } / files[] kosong
    // karena parseMultipart gagal -> data.files = [] -> ok:true dengan 0 foto.
    // console.html lalu kirim brief dengan imageUrls kosong / fallback base64, dan n8n
    // Unduh File Foto error "URL parameter cannot be empty". Upload gagal HARUS throw di sini.
    if (!data || typeof data !== 'object' || data.raw !== undefined || !Array.isArray(data.files)) {
      throw new Error('Upload gagal — server tidak membalas files[] (balasan bukan JSON upload-server, cek nginx / upload-server.js jalan).');
    }
    if (data.files.length !== accepted.length) {
      throw new Error(`Upload tidak lengkap: dikirim ${accepted.length} foto, server hanya simpan ${data.files.length}. Jangan kirim brief — upload ulang.`);
    }
    if (data.files.some((f) => !f || !f.url && !f.path && !f.name)) {
      throw new Error('Upload gagal — server balas files[] tanpa url/path/name.');
    }
    const folder = folderUntukJalur(token, uploadJalur);
    data.files = data.files.map((f)=> ({ ...f, url: (f.url||f.img_url) && String(f.url||f.img_url).startsWith('http') ? (f.url||f.img_url) : `${UPLOAD_BASE}/${String(f.path || (folder + f.name)).replace(/^\//,'')}`, img_url: f.img_url || f.url }));
    if (data.files.some((f) => !String(f.url || '').startsWith('http'))) {
      throw new Error('Upload gagal — URL foto hasil upload bukan http(s).');
    }
    return { ok:true, ...data, uploadJalur, source: uploadJalur, ...(chat_id ? { chat_id } : {}), folder: data.folder || folder, gaya_video: data.gaya_video || gaya_video };
  }
  // Shortcut eksplisit — pakai ini dari UI supaya tidak salah jalur karena typo opts.
  function uploadPhotosWeb(files, token, opts){ return uploadPhotos(files, token, { ...(opts||{}), uploadJalur:'web' }); }
  function uploadPhotosTelegram(files, token, chat_id, opts){ return uploadPhotos(files, token, { ...(opts||{}), uploadJalur:'telegram', chat_id }); }
  async function checkUploadServer(){ try { const r=await fetch(`${UPLOAD_BASE}/health`); return { ok:r.ok, status:r.status, url:UPLOAD_BASE }; } catch(e){ return { ok:false, status:0, url:UPLOAD_BASE, error:e.message }; } }
  window.CapstoneUpload = { RULES: UPLOAD_RULES, UPLOAD_BASE, validatePhoto, validatePhotos, normalizeToJpg, uploadPhotos, uploadPhotosWeb, uploadPhotosTelegram, checkServer: checkUploadServer };

  // ====== WEBHOOK n8n (Web) — tidak disentuh logikanya, hanya hapus token ======
  function isValidWebhookUrl(u){ try { const x=new URL(String(u||'').trim()); if (x.protocol!=='http:' && x.protocol!=='https:') return false; if (/(namamu|example|localhost:5678\/webhook-test)/.test(x.href)) return false; return true; } catch(_){ return false; } }
  function getN8nWebhookUrl(){ try { return localStorage.getItem(WEBHOOK_STORAGE_KEY) || ''; } catch(_){ return ''; } }
  function getActiveWebhookUrl(){ return getN8nWebhookUrl() || DEFAULT_N8N_WEBHOOK_URL; }
  function setN8nWebhookUrl(url){
    if (!isAdminPasswordSet()) return { ok:false, locked:true, needSetup:true, error:'Set Password Admin dulu sebelum mengubah webhook.' };
    if (isWebhookLocked()) return { ok:false, locked:true, error:'Setting webhook TERKUNCI. Masukkan password admin lalu klik Unlock.' };
    const u=String(url||'').trim();
    if (!u){ try { localStorage.removeItem(WEBHOOK_STORAGE_KEY); } catch(_){} window.dispatchEvent(new CustomEvent('capstone:webhook-changed',{detail:{url:''}})); return { ok:true, url:'' }; }
    if (!isValidWebhookUrl(u)) return { ok:false, error:'URL webhook tidak valid.' };
    try { localStorage.setItem(WEBHOOK_STORAGE_KEY, u); } catch(e){ return { ok:false, error:'Gagal simpan: '+e.message }; }
    window.dispatchEvent(new CustomEvent('capstone:webhook-changed',{detail:{url:u}})); return { ok:true, url:u };
  }
  function clearN8nWebhookUrl(){ return setN8nWebhookUrl(''); }
  async function testN8nWebhookUrl(url){
    const u=String(url || getActiveWebhookUrl()).trim();
    // Telegram: webhook ini dipanggil server Telegram, bukan browser. Tesnya hanya validasi URL, TIDAK POST, TIDAK butuh token.
    if (u === getTelegramWebhookUrl() || u.includes('/webhook/ca1e04eb')) { const t=testTelegramWebhookUrl(); return t.ok ? { ok:true, status:200, message:t.message } : { ok:false, status:0, error:t.error }; }
    if (!u) return { ok:false, status:0, error:'Belum ada webhook URL yang diregistrasi.' };
    if (u.startsWith('http')){
      try { const r=await fetch('/api/webhook-test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:u, action:'ping'})}); const j=await r.json().catch(()=>({})); if (r.ok || j.status) return { ok:!!j.ok, status:j.status||r.status, message:j.message||j.error||'', error: j.ok ? undefined : (j.error||j.message||'') }; } catch(_){}
    }
    if (u === DEFAULT_N8N_WEBHOOK_URL){ try { const r=await fetch('/api/health'); return { ok:r.ok, status:r.status, message: r.ok ? 'Server Node (/api/brief) jalan' : 'Server Node tidak menjawab' }; } catch(e){ return { ok:false, status:0, error:e.message }; } }
    try { const r=await fetch(u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'ping',source:'capstone-console',token:'PING',timestamp:new Date().toISOString()})}); let body=''; try { body=(await r.text()).slice(0,300); } catch(_){} if (r.ok) return { ok:true, status:r.status, message:'Terhubung — workflow n8n menjawab.', body }; if (r.status===404) return { ok:false, status:404, error:'Webhook tidak ditemukan (404). Cek: workflow sudah Active?', body }; return { ok:false, status:r.status, error:'n8n menjawab HTTP '+r.status, body }; } catch(e){ return { ok:false, status:0, error:'Tidak bisa menjangkau webhook: '+e.message }; }
  }
  function _ls(k){ try { return localStorage.getItem(k); } catch(_){ return null; } }
  function _ss(k){ try { return sessionStorage.getItem(k); } catch(_){ return null; } }
  async function _sha256Hex(str){ const buf=await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str)); return [...new Uint8Array(buf)].map((b)=> b.toString(16).padStart(2,'0')).join(''); }
  function isAdminPasswordSet(){ return !!_ls(ADMIN_HASH_KEY); }
  function isWebhookLocked(){ if (!isAdminPasswordSet()) return false; const u=_ss(ADMIN_UNLOCK_KEY); if (!u) return true; const at=Number(u||0); if (!at || Date.now()-at > ADMIN_LOCK_TIMEOUT_MS){ try { sessionStorage.removeItem(ADMIN_UNLOCK_KEY); } catch(_){} return true; } return false; }
  function lockWebhookSettings(){ try { sessionStorage.removeItem(ADMIN_UNLOCK_KEY); } catch(_){} window.dispatchEvent(new CustomEvent('capstone:webhook-lock-changed',{detail:{locked:true}})); return { ok:true, locked:true }; }
  async function setAdminPassword(newPw, oldPw){ const pw=String(newPw||''); if (pw.length<8) return { ok:false, error:'Password admin minimal 8 karakter.' }; if (isAdminPasswordSet()){ if (!oldPw) return { ok:false, error:'Password lama wajib diisi.' }; if (!(await verifyAdminPassword(oldPw))) return { ok:false, error:'Password lama salah.' }; } const salt=[...crypto.getRandomValues(new Uint8Array(16))].map((b)=> b.toString(16).padStart(2,'0')).join(''); const hash=await _sha256Hex(salt+':'+pw); try { localStorage.setItem(ADMIN_SALT_KEY,salt); localStorage.setItem(ADMIN_HASH_KEY,hash); } catch(e){ return { ok:false, error:'Gagal simpan: '+e.message }; } lockWebhookSettings(); return { ok:true, message:'Password admin tersimpan.' }; }
  async function verifyAdminPassword(pw){ const hash=_ls(ADMIN_HASH_KEY), salt=_ls(ADMIN_SALT_KEY); if (!hash||!salt) return false; return (await _sha256Hex(salt+':'+String(pw||'')))===hash; }
  async function unlockWebhookSettings(pw){ if (!isAdminPasswordSet()) return { ok:false, error:'Belum ada password admin.' }; if (!(await verifyAdminPassword(pw))) return { ok:false, error:'Password admin salah.' }; try { sessionStorage.setItem(ADMIN_UNLOCK_KEY, String(Date.now())); } catch(e){ return { ok:false, error:e.message }; } window.dispatchEvent(new CustomEvent('capstone:webhook-lock-changed',{detail:{locked:false}})); return { ok:true, message:'Terbuka — auto-lock 15 menit.' }; }
  window.CapstoneWebhook = { KEY: WEBHOOK_STORAGE_KEY, get: getN8nWebhookUrl, getActive: getActiveWebhookUrl, set: setN8nWebhookUrl, clear: clearN8nWebhookUrl, test: testN8nWebhookUrl, isValid: isValidWebhookUrl, isLocked: isWebhookLocked, isAdminSet: isAdminPasswordSet, isPasswordSet: isAdminPasswordSet, lock: lockWebhookSettings, unlock: unlockWebhookSettings, setAdminPassword, setPassword: setAdminPassword, verifyAdminPassword, changeAdminPassword: setAdminPassword };

  // ====== UI SETTING — Webhook Web + Webhook URL Telegram (tanpa token) ======
  function renderWebhookSettings(target){
    const container=getEl(target); if (!container) return null;
    const cur=getN8nWebhookUrl(); container.innerHTML='';
    const wrap=document.createElement('div'); wrap.className='capstone-webhook-card';
    wrap.innerHTML = `
      <style>.capstone-webhook-card{border:1px solid #26262A;background:#131315;border-radius:20px;padding:18px;margin:0 0 20px}.capstone-webhook-card h2{margin:0 0 4px;font-size:17px}.capstone-webhook-card p{margin:0;color:#9B9BA3;font-size:13px;line-height:1.6}.capstone-webhook-card .row{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}.capstone-webhook-card input{flex:1;min-width:220px;background:#0D0D0E;border:1px solid #26262A;color:#fff;border-radius:12px;padding:12px 14px;font-size:14px}.capstone-webhook-card button{border:1px solid #D4FF3F;background:transparent;color:#D4FF3F;padding:10px 16px;border-radius:99px;cursor:pointer;font-weight:700}.capstone-webhook-card button.primary{background:#D4FF3F;color:#000}.capstone-webhook-card button.danger{border-color:rgba(239,68,68,.6);color:#fca5a5}.capstone-webhook-card .status{margin-top:10px;font-family:monospace;font-size:12px;white-space:pre-line}</style>
      <h2>🔗 Webhook AI n8n (Jalur Web)</h2>
      <p>URL webhook WF3 untuk kirim brief Jalur Web. Disimpan di localStorage browser ini saja. Kosong = pakai <code>/api/brief</code>.</p>
      <div class="row"><input type="url" data-webhook-input placeholder="https://buatiklanah.duckdns.org/webhook/xxxx" value=""><button type="button" class="primary" data-webhook-save>Simpan</button><button type="button" data-webhook-test>Tes Koneksi</button><button type="button" class="danger" data-webhook-clear>Hapus</button></div>
      <div class="row" style="margin-top:8px"><input type="password" data-admin-pw placeholder="Password admin" autocomplete="off" style="flex:1"><button type="button" data-admin-unlock>🔓 Unlock</button><button type="button" data-admin-lock>🔒 Lock</button><button type="button" data-admin-setpw>Set / Ganti Password Admin</button></div>
      <div class="status" data-webhook-status></div>
      <hr style="border:0;border-top:1px solid #26262A;margin:14px 0">
      <h2 style="margin-top:0">🤖 Telegram Trigger (n8n) — Jalur Telegram</h2>
      <p>Webhook ini dipanggil server Telegram saat ada pesan/foto masuk dari Unigram. <b style="color:#fff">Bukan untuk kirim brief / download.</b> Isi dari n8n → node Telegram Trigger → copy Production URL-nya. Ini BUKAN token bot.</p>
      <div class="row"><input type="url" data-telegram-url-input placeholder="https://buatiklanah.duckdns.org/webhook/xxxx/webhook" value=""><button type="button" class="primary" data-telegram-url-save>Simpan URL</button><button type="button" data-telegram-url-clear>Hapus</button><button type="button" data-telegram-url-copy>Salin URL</button><button type="button" data-telegram-setwebhook-copy>Salin Format setWebhook (tanpa token)</button></div>
      <div class="status" data-telegram-url-status></div>
      <p style="margin-top:10px"><b>🔑 Token Bot Telegram — TIDAK disimpan di console ini.</b> Token hanya di n8n (Credentials Telegram Trigger) dan @BotFather. Jangan paste token di browser.</p>
      <p style="margin-top:8px" data-upload-server-status>📤 Upload Server: ⏳ Mengecek…</p>`;
    container.appendChild(wrap);
    const input=wrap.querySelector('[data-webhook-input]'); const status=wrap.querySelector('[data-webhook-status]');
    input.value=cur;
    const show=(msg,ok)=>{ status.textContent=msg; status.style.color= ok ? '#4ADE80' : '#fca5a5'; };
    if (cur) show('✅ Terdaftar: '+cur, true); else show('ℹ Belum diregistrasi — memakai /api/brief (server.js).', true);
    // Telegram URL
    const tgInput=wrap.querySelector('[data-telegram-url-input]'); const tgStatus=wrap.querySelector('[data-telegram-url-status]');
    const tgRefresh=()=>{ tgInput.value=getTelegramWebhookUrl(); if (tgStatus) tgStatus.textContent='URL aktif: '+getTelegramWebhookUrl()+'\nToken: TIDAK disimpan di sini.'; };
    tgRefresh();
    wrap.querySelector('[data-telegram-url-save]')?.addEventListener('click', ()=>{ const r=setTelegramWebhookUrl(tgInput.value); if (tgStatus) tgStatus.textContent = r.ok ? '✅ Tersimpan: '+r.url : '❌ '+r.error; tgRefresh(); });
    wrap.querySelector('[data-telegram-url-clear]')?.addEventListener('click', ()=>{ clearTelegramWebhookUrl(); tgRefresh(); });
    wrap.querySelector('[data-telegram-url-copy]')?.addEventListener('click', ()=>{ navigator.clipboard.writeText(getTelegramWebhookUrl()); if (tgStatus) tgStatus.textContent='✅ URL Telegram Trigger disalin.'; });
    wrap.querySelector('[data-telegram-setwebhook-copy]')?.addEventListener('click', ()=>{ const tpl='https://api.telegram.org/bot<TOKEN-DARI-BOTFATHER>/setWebhook?url='+encodeURIComponent(getTelegramWebhookUrl()); navigator.clipboard.writeText(tpl); if (tgStatus) tgStatus.textContent='Format disalin (token TIDAK ikut tersalin):\n'+tpl; });
    window.addEventListener('capstone:telegram-webhook-changed', tgRefresh);
    wrap.querySelector('[data-webhook-save]').addEventListener('click', ()=>{ const r=setN8nWebhookUrl(input.value); show(r.ok ? (r.url ? '✅ Tersimpan: '+r.url : '✅ Dihapus — kembali ke /api/brief.') : '❌ '+r.error, r.ok); });
    wrap.querySelector('[data-webhook-test]').addEventListener('click', async ()=>{ show('⏳ Mengetes…', true); const r=await testN8nWebhookUrl(input.value||undefined); show(r.ok ? '✅ '+(r.message||'Terhubung')+' (HTTP '+r.status+')' : '❌ '+(r.error||'Gagal')+(r.status ? ' (HTTP '+r.status+')' : ''), r.ok); });
    wrap.querySelector('[data-webhook-clear]').addEventListener('click', ()=>{ const r=clearN8nWebhookUrl(); show(r.ok ? '✅ Dihapus — kembali ke /api/brief.' : '❌ '+r.error, r.ok); refreshLock(); });
    const pwInput=wrap.querySelector('[data-admin-pw]');
    const refreshLock=()=>{ const locked=isWebhookLocked(), hasPw=isAdminPasswordSet(); const saveBtn=wrap.querySelector('[data-webhook-save]'), clearBtn=wrap.querySelector('[data-webhook-clear]'); input.disabled=locked; if (saveBtn) saveBtn.disabled=locked; if (clearBtn) clearBtn.disabled=locked; show((getN8nWebhookUrl() ? 'Webhook: '+getN8nWebhookUrl()+'\n' : '')+(hasPw ? (locked ? '🔒 TERKUNCI' : '🔓 TERBUKA — auto-lock 15 menit.') : '⚠ Belum ada password admin.'), !locked); };
    wrap.querySelector('[data-admin-unlock]').addEventListener('click', async ()=>{ const r=await unlockWebhookSettings(pwInput.value); show((r.ok ? '✅ ' : '❌ ')+(r.message||r.error), r.ok); pwInput.value=''; refreshLock(); });
    wrap.querySelector('[data-admin-lock]').addEventListener('click', ()=>{ lockWebhookSettings(); pwInput.value=''; refreshLock(); });
    wrap.querySelector('[data-admin-setpw]').addEventListener('click', async ()=>{ const hasPw=isAdminPasswordSet(); let oldPw=''; if (hasPw){ oldPw=prompt('Masukkan PASSWORD LAMA admin:')||''; if (!oldPw) return; } const npw=prompt('Masukkan PASSWORD BARU admin (min 8 karakter):')||''; if (!npw) return; const r=await setAdminPassword(npw, oldPw||undefined); show((r.ok ? '✅ ' : '❌ ')+(r.message||r.error), r.ok); refreshLock(); });
    window.addEventListener('capstone:webhook-lock-changed', refreshLock); refreshLock();
    checkUploadServer().then((r)=>{ const el=wrap.querySelector('[data-upload-server-status]'); if (!el) return; el.textContent = r.ok ? `📤 Upload Server: ✅ Hidup — ${UPLOAD_BASE}` : `📤 Upload Server: ❌ Mati — jalankan: node upload-server.js`; el.style.color = r.ok ? '#4ADE80' : '#fca5a5'; });
    return wrap;
  }
  window.CapstoneWebhook.renderUI = renderWebhookSettings;
  function bindWebhookCard(scope){
    const root=scope||document; if (root.__capstoneWebhookBound) return; root.__capstoneWebhookBound=true;
    const toggleBtn=root.querySelector('#n8nWebhookToggleBtn'); const toggleBody=root.querySelector('#n8nWebhookBody');
    if (toggleBtn && toggleBody){ const apply=()=>{ let h=false; try{ h=localStorage.getItem('capstone_webhook_collapsed')==='1'; }catch(_){} toggleBody.style.display=h?'none':''; toggleBtn.textContent=h?'▸ Tampilkan':'▾ Sembunyikan'; }; toggleBtn.addEventListener('click',()=>{ const h=toggleBody.style.display!=='none'; toggleBody.style.display=h?'none':''; try{ localStorage.setItem('capstone_webhook_collapsed', h?'1':'0'); }catch(_){} apply(); }); apply(); }
    const input=root.querySelector('#n8nWebhookUrl');
    // Telegram URL di console.html (id: telegramTriggerUrlInput) — bind tanpa token
    const tgInput=root.querySelector('#telegramTriggerUrlInput');
    if (tgInput){
      const tgText=root.querySelector('#telegramTriggerUrlText');
      const sync=()=>{ tgInput.value=getTelegramWebhookUrl(); if (tgText) tgText.textContent=getTelegramWebhookUrl(); };
      sync();
      root.querySelector('#telegramTriggerUrlSaveBtn')?.addEventListener('click', ()=>{ const r=setTelegramWebhookUrl(tgInput.value); const el=root.querySelector('#telegramWebhookCheck'); if (el) el.textContent = r.ok ? '✅ URL Telegram Trigger tersimpan:\n'+r.url : '❌ '+r.error; sync(); });
      root.querySelector('#telegramTriggerUrlClearBtn')?.addEventListener('click', ()=>{ clearTelegramWebhookUrl(); sync(); });
      root.querySelector('#copyTelegramUrlBtn')?.addEventListener('click', ()=>{ navigator.clipboard.writeText(getTelegramWebhookUrl()); alert('URL Telegram Trigger disalin:\n'+getTelegramWebhookUrl()); });
      root.querySelector('#copySetWebhookBtn')?.addEventListener('click', ()=>{ const tpl='https://api.telegram.org/bot<TOKEN-DARI-BOTFATHER>/setWebhook?url='+encodeURIComponent(getTelegramWebhookUrl()); navigator.clipboard.writeText(tpl); alert('Format setWebhook disalin — token TIDAK ikut tersalin.'); });
      window.addEventListener('capstone:telegram-webhook-changed', sync);
    }
    if (!input) return;
    const status=root.querySelector('#n8nWebhookStatus');
    const show=(m,ok)=>{ if (status){ status.textContent=m; status.style.color= ok ? '#4ADE80' : '#fca5a5'; } };
    input.value=getN8nWebhookUrl();
    const refreshLockHtml=()=>{ const locked=isWebhookLocked(), hasPw=isAdminPasswordSet(); const inp=root.querySelector('#n8nWebhookUrl'); if (inp) inp.disabled=locked; ['#n8nWebhookSaveBtn','#n8nWebhookClearBtn'].forEach((s)=>{ const b=root.querySelector(s); if (b) b.disabled=locked; }); show((getN8nWebhookUrl() ? 'Webhook: '+getN8nWebhookUrl()+'\n' : '')+(hasPw ? (locked ? '🔒 TERKUNCI' : '🔓 TERBUKA') : '⚠ Belum ada password admin.'), !locked); };
    root.querySelector('#n8nWebhookSaveBtn')?.addEventListener('click', ()=>{ const r=setN8nWebhookUrl(input.value); show(r.ok ? (r.url ? '✅ Tersimpan: '+r.url : '✅ Dihapus') : '❌ '+r.error, r.ok); refreshLockHtml(); });
    root.querySelector('#n8nWebhookUnlockBtn')?.addEventListener('click', async ()=>{ const pw=root.querySelector('#n8nAdminPw')?.value||''; const r=await unlockWebhookSettings(pw); show((r.ok ? '✅ ' : '❌ ')+(r.message||r.error), r.ok); const pi=root.querySelector('#n8nAdminPw'); if (pi) pi.value=''; refreshLockHtml(); });
    root.querySelector('#n8nWebhookLockBtn')?.addEventListener('click', ()=>{ lockWebhookSettings(); refreshLockHtml(); });
    root.querySelector('#n8nWebhookTestBtn')?.addEventListener('click', async ()=>{ show('⏳ Mengetes…', true); const r=await testN8nWebhookUrl(input.value||undefined); show(r.ok ? '✅ '+(r.message||'Terhubung')+' (HTTP '+r.status+')' : '❌ '+(r.error||'Gagal'), r.ok); });
    root.querySelector('#n8nWebhookClearBtn')?.addEventListener('click', ()=>{ input.value=''; clearN8nWebhookUrl(); show('✅ Dihapus — kembali ke /api/brief.', true); });
    window.addEventListener('capstone:webhook-lock-changed', refreshLockHtml); refreshLockHtml();
  }
  window.CapstoneWebhook.bind = bindWebhookCard;

  // ====== DOWNLOAD VIDEO 2 JALUR ======
  // downloadVideoByToken(token, opts)
  // opts: { downloadJalur | downloadVia | jalur: 'web'|'telegram', chat_id, onProgress, onStatus }
  // - Web (default): GET {UPLOAD_BASE}/uploads/:token/final.mp4 -> blob MP4 -> browser unduh. chat_id TIDAK dipakai.
  //   TIDAK POST ke /api/brief: POST itu memulai execution n8n baru yang error.
  // - Telegram: POST /api/brief {action:'download_telegram', chat_id} -> server/n8n kirim video ke Unigram via Telegram.
  //   Browser TIDAK unduh blob (biar tidak dobel: satu video, satu pengiriman). chat_id WAJIB.
  async function fetchWithProgress(url, opts, onProgress){
    const safe=normalizeOnProgress(onProgress); const res=await fetch(url, opts);
    if (!res.ok){ const t=await res.text().catch(()=> ''); throw new Error('HTTP '+res.status+(t ? ' — '+t.slice(0,200) : '')); }
    const total=Number(res.headers.get('Content-Length')||0);
    if (!res.body || !res.body.getReader || !total){ const blob=await res.blob(); safeProgress(safe,{received:blob.size,total:blob.size,pct:100,stage:'done'}); return { res, blob }; }
    const reader=res.body.getReader(); const chunks=[]; let received=0;
    for (;;){ const { done, value }=await reader.read(); if (done) break; chunks.push(value); received+=value.length; safeProgress(safe,{received,total,pct:Math.min(100,Math.round((received/total)*100)),stage:'downloading'}); }
    return { res, blob:new Blob(chunks,{type:res.headers.get('Content-Type')||'video/mp4'}) };
  }
  function saveBlob(blob, filename){ const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=filename||'hasil-video.mp4'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=> URL.revokeObjectURL(a.href), 10000); return a.href; }
  async function downloadVideoByToken(token, opts={}){
    const t=String(token||'').trim(); if (!t) throw new Error('Token kosong. Isi token dulu.');
    const o=(opts && typeof opts === 'object') ? opts : {};
    const downloadJalur=normalisasiJalur(o.downloadJalur || o.downloadVia || o.jalur || o.download_jalur || 'web', 'web');
    const chat_id=safeChatId(o.chat_id || o.chatId || o.telegram_chat_id || '');
    if (downloadJalur === 'telegram' && !chat_id) throw new Error('Download Jalur Telegram wajib kirim chat_id. Tanpa chat_id, n8n tidak tahu kirim video ke Unigram siapa.');
    const onProgress=normalizeOnProgress(o.onProgress !== undefined ? o : o.onProgress);
    safeProgress(onProgress,{received:0,total:0,pct:0,stage:'requesting',downloadJalur});
    // --- JALUR TELEGRAM: minta n8n kirim ke Unigram, jangan unduh blob di browser ---
    if (downloadJalur === 'telegram'){
      const _active=getActiveWebhookUrl();
      if (isTelegramWebhookUrl(_active)) throw new Error('Download video tidak lewat webhook Telegram. Pakai /api/brief via server.js (3101) untuk download.');
      const webhook=(_active===DEFAULT_N8N_WEBHOOK_URL || _active==='/api/brief') ? (DOWNLOAD_BASE+'/api/brief') : _active;
      const r=await fetch(webhook,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'download_telegram', downloadJalur:'telegram', source:'telegram', token:t, chat_id})});
      const j=await r.json().catch(()=>({}));
      if (!r.ok) throw new Error(j.error || j.message || ('Gagal minta kirim video ke Telegram HTTP '+r.status));
      safeProgress(onProgress,{received:0,total:0,pct:100,stage:'done',downloadJalur});
      return { ok:true, downloadJalur:'telegram', source:'telegram', chat_id, sent_to_telegram:true, filename: t+'-video.mp4', ...j };
    }
    // --- JALUR WEB: file final sudah ada di server, ambil langsung.
    // TIDAK POST ke /api/brief lagi: POST itu memulai execution n8n baru
    // yang error, dan tidak pernah membangunkan node Wait.
    const videoUrl = String(o.videoUrl || o.download_url || o.downloadUrl || '').trim()
      || `${UPLOAD_BASE}/uploads/${encodeURIComponent(t)}/final.mp4`;
    try {
      if (o.onStatus) o.onStatus('Mengunduh file video…');
      // cache:'no-store' + penanda waktu: jangan sampai browser menyajikan
      // 404 lama dari cache padahal final.mp4 baru saja jadi.
      const urlAmbil = videoUrl + (videoUrl.includes('?') ? '&' : '?') + 't=' + Date.now();
      const { res, blob }=await fetchWithProgress(urlAmbil,{cache:'no-store'}, onProgress);
      if (!blob || blob.size===0) throw new Error('File video kosong.');
      // Server bisa balas 200 berisi halaman error JSON/HTML, bukan mp4.
      // Itu jangan disimpan sebagai .mp4.
      const ct=String((res && res.headers.get('Content-Type')) || blob.type || '').toLowerCase();
      if (ct.includes('application/json') || ct.includes('text/html')){
        let pesan='';
        try { const j=JSON.parse(await blob.text()); pesan=j.message || j.error || ''; } catch(_){}
        throw new Error('Video belum siap di server'+(pesan ? ': '+pesan : ''));
      }
      saveBlob(blob, t+'-video.mp4');
      return { ok:true, downloadJalur:'web', source:'web', filename:t+'-video.mp4', size:blob.size, via:'final.mp4', videoUrl };
    } catch(e){
      throw new Error('Gagal download video untuk token '+t+': '+(e && e.message)
        + ' — cek file ada di '+videoUrl);
    }
  }
  function downloadVideoWeb(token, opts){ return downloadVideoByToken(token, { ...(opts||{}), downloadJalur:'web' }); }
  function downloadVideoTelegram(token, chat_id, opts){ return downloadVideoByToken(token, { ...(opts||{}), downloadJalur:'telegram', chat_id }); }
  // downloadVideoUrl(tokenAtauUrl, filename, opts)
  // - Argumen pertama URL http  -> URL itu yang diunduh langsung.
  // - Argumen pertama token     -> final.mp4 token itu yang diunduh.
  async function downloadVideoUrl(urlOrToken, filename, opts){
    const o = (opts && typeof opts === 'object') ? opts : {};
    const downloadJalur = normalisasiJalur(o.downloadJalur || o.downloadVia || o.jalur || 'web', 'web');
    const chat_id = safeChatId(o.chat_id || o.chatId || '');
    if (downloadJalur === 'telegram' && !chat_id) throw new Error('downloadVideoUrl Jalur Telegram wajib chat_id.');
    const arg = String(urlOrToken || '').trim();
    if (!arg) throw new Error('videoUrl/token kosong.');
    if (downloadJalur === 'telegram'){
      const token = arg.startsWith('http')
        ? String(filename || '').replace(/-video\.mp4$/i, '').replace(/\.mp4$/i, '').trim()
        : arg;
      if (!token) throw new Error('Token kosong untuk download Telegram.');
      return downloadVideoByToken(token, { downloadJalur:'telegram', chat_id, onProgress: o.onProgress });
    }
    if (arg.startsWith('http')){
      const token = String(filename || '').replace(/-video\.mp4$/i, '').replace(/\.mp4$/i, '').trim() || 'video';
      return downloadVideoByToken(token, { downloadJalur:'web', videoUrl: arg, onProgress: o.onProgress, onStatus: o.onStatus });
    }
    return downloadVideoByToken(arg, { downloadJalur:'web', onProgress: o.onProgress, onStatus: o.onStatus });
  }
  async function deletePhotos(token){
    const tk=String(token||'').trim(); if (!tk) return { ok:false, error:'token kosong' };
    const url=DOWNLOAD_BASE+'/api/brief';
    try { const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'delete_photos', token:tk})}); const j=await r.json().catch(()=>({})); return { ok:r.ok, status:r.status, ...j }; } catch(e){ return { ok:false, error:e.message }; }
  }
  window.CapstoneDownload = { downloadVideoByToken, downloadVideoWeb, downloadVideoTelegram, downloadVideoUrl, saveBlob, deletePhotos, DOWNLOAD_BASE, UPLOAD_BASE };

  async function renderCapstone(target, opts={}){
    const container=getEl(target); if (!container) throw new Error('renderCapstone: container tidak ditemukan: '+target);
    const url=opts.url || DEFAULT_URL; container.innerHTML='<p style="padding:16px;color:#9B9BA3;font-family:monospace">Memuat AI Content Studio…</p>';
    let res=await fetch(url).catch(()=> null); let html='';
    if (res && res.ok) html=await res.text();
    else if (!opts.url && url===DEFAULT_URL){ const legacy=await fetch(LEGACY_URL).catch(()=> null); if (!legacy || !legacy.ok) throw new Error('Gagal memuat '+url); html=await legacy.text(); }
    else throw new Error('Gagal memuat '+url);
    const doc=new DOMParser().parseFromString(html,'text/html');
    const styles=[...doc.querySelectorAll('style')].map((el)=> el.textContent);
    const scripts=[...doc.querySelectorAll('script')].map((el)=> el.textContent);
    const bodyHtml=doc.body ? doc.body.innerHTML : html;
    container.innerHTML=''; const scope=document.createElement('div'); scope.className='capstone-scope'; scope.setAttribute('data-capstone-page','ai-content-studio'); container.appendChild(scope);
    styles.forEach((css)=>{ const st=document.createElement('style'); st.textContent=css; scope.appendChild(st); });
    const bodyWrap=document.createElement('div'); bodyWrap.innerHTML=bodyHtml; while (bodyWrap.firstChild) scope.appendChild(bodyWrap.firstChild);
    runScripts(scope, scripts);
    try { if (!scope.querySelector('[data-webhook-card]')){ const slot=document.createElement('div'); slot.setAttribute('data-webhook-card','auto'); const main=scope.querySelector('main')||scope; main.insertBefore(slot, main.firstChild); renderWebhookSettings(slot); } else bindWebhookCard(scope); } catch(_){}
    return scope;
  }
  function mountOnRoute(){ if (location.hash==='#/capstone'){ const slot=document.querySelector('#capstone-slot')||document.querySelector('#app')||document.body; renderCapstone(slot).catch((e)=>{ slot.innerHTML='<p style="color:#fca5a5">Gagal render capstone: '+e.message+'</p>'; }); } }
  document.addEventListener('DOMContentLoaded', ()=>{ try { if (document.querySelector('#n8nWebhookUrl')) bindWebhookCard(document); } catch(_){} try { if (document.querySelector('#telegramTriggerUrlInput')) bindWebhookCard(document); } catch(_){} });
  window.addEventListener('hashchange', mountOnRoute);
  document.addEventListener('DOMContentLoaded', mountOnRoute);
  window.renderCapstone=renderCapstone;
  window.CAPSTONE={ render: renderCapstone, url: DEFAULT_URL, legacyUrl: LEGACY_URL, uploadBase: UPLOAD_BASE, downloadBase: DOWNLOAD_BASE, webhook: window.CapstoneWebhook, telegram: window.CapstoneTelegram };
})();