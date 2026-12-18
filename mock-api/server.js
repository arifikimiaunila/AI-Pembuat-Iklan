// server.js — AI Content Studio (brief + download) di https://buatiklanah.duckdns.org/api
// PORT default 3101 (bukan 3000). Jangan kembalikan ke 3000.
// PERBAIKAN 2026-12-10: /api -> console.html, /api/console.js dll dilayani.
// PERBAIKAN 2026-12-11 (Telegram): Token Bot TIDAK PERNAH disimpan / diteruskan / di-log.
// PERBAIKAN 2026-12-12: gaya_video diteruskan ke n8n + disimpan ke job.
// PERBAIKAN 2026-12-12 (502): server.listen(PORT, '0.0.0.0') — WAJIB.
// PERBAIKAN 2026-12-16 — DUA JALUR UPLOAD FOTO + DUA JALUR UNDUH VIDEO:
//   UPLOAD (foto masuk, lewat upload-server.js 3001 — server.js ini HANYA catat jalurnya di job/brief, TIDAK terima file):
//     Jalur 1 WEB:      POST {UPLOAD_BASE}/uploads/:token           -> folder uploads/<token>/            | chat_id tidak wajib
//     Jalur 2 TELEGRAM: POST {UPLOAD_BASE}/uploads/telegram/:token   -> folder uploads/<token>/telegram/   | chat_id WAJIB (message.chat.id)
//   DOWNLOAD (video keluar, lewat server.js ini 3101 -> n8n):
//     Jalur 1 WEB:      POST /api/brief {action:'download', downloadJalur:'web'}                 -> balas blob MP4, browser unduh (POST SAJA, tanpa GET) (POST SAJA, tanpa GET)
//     Jalur 2 TELEGRAM: POST /api/brief {action:'download_telegram', downloadJalur:'telegram', chat_id} -> teruskan ke n8n, n8n kirim video ke Unigram via Telegram, browser TIDAK unduh blob (POST SAJA, tanpa GET) (POST SAJA, tanpa GET)
//   Aturan keras: jalur upload dan jalur download harus konsisten dengan yang diminta.
//   Kalau body bilang uploadJalur='telegram' tapi chat_id kosong -> 422, jangan disimpan.
//   Kalau body bilang downloadJalur='telegram' tapi chat_id kosong -> 422, jangan diteruskan.
//   Kalau body bilang downloadJalur='web' tapi action='download_telegram' (atau sebaliknya) -> 422 JALUR_TIDAK_COCOR.
try { require('dotenv').config(); } catch (_) {}
const http = require('http');
const fs = require('fs');
const path = require('path');
const PORT = Number(process.env.PORT || 3101);
const HOST = process.env.HOST || '0.0.0.0';
const UPLOAD_BASE = 'https://buatiklanah.duckdns.org/upload';
const DOWNLOAD_BASE = 'https://buatiklanah.duckdns.org/api';
const N8N_WEBHOOK_URL = (process.env.N8N_WEBHOOK_URL || '').trim();
const TELEGRAM_TRIGGER_WEBHOOK_URL = process.env.TELEGRAM_TRIGGER_WEBHOOK_URL || 'https://buatiklanah.duckdns.org/webhook/ca1e04eb-d142-4a31-af57-fbb1470ed2f5/webhook';
const TELEGRAM_SECRET_KEYS = ['telegram_bot_token', 'telegram_token', 'bot_token', 'botToken', 'telegramBotToken', 'TELEGRAM_BOT_TOKEN', 'telegram_api_token'];
function stripTelegramSecrets(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (TELEGRAM_SECRET_KEYS.includes(k)) continue;
    if (k === 'telegram' && v && typeof v === 'object') {
      const t = {}; for (const [k2, v2] of Object.entries(v)) { if (!TELEGRAM_SECRET_KEYS.includes(k2) && k2 !== 'bot_token' && k2 !== 'token') t[k2] = v2; }
      if (Object.keys(t).length) out[k] = t;
      continue;
    }
    out[k] = v;
  }
  return out;
}
function isTelegramWebhookUrl(u) { return String(u || '').trim() === TELEGRAM_TRIGGER_WEBHOOK_URL; }
// ====== DUA JALUR — SATU SUMBER KEBENARAN (server.js) ======
function normalisasiJalur(v, fallback) {
  const j = String(v || fallback || '').toLowerCase().trim();
  if (j === 'web' || j === 'telegram') return j;
  return fallback || 'web';
}
function safeChatId(v) { const s = String(v == null ? '' : v).trim(); return /^-?\d+$/.test(s) ? s : ''; }
function folderUntukJalur(token, jalur) { return jalur === 'telegram' ? `uploads/${token}/telegram/` : `uploads/${token}/`; }
function uploadEndpointUntukJalur(token, jalur) {
  const t = encodeURIComponent(String(token || '').trim());
  return jalur === 'telegram' ? `${UPLOAD_BASE}/uploads/telegram/${t}` : `${UPLOAD_BASE}/uploads/${t}`;
}
// Validasi pasangan jalur + chat_id. Kembalikan {ok} atau {ok:false, code, message}.
function validasiJalur(body) {
  const uploadJalurRaw = body.uploadJalur || body.source || body.jalur || body.upload_jalur || '';
  const downloadJalurRaw = body.downloadJalur || body.downloadVia || body.download_jalur || '';
  const action = String(body.action || body.type || 'brief').toLowerCase();
  const uploadJalur = uploadJalurRaw ? normalisasiJalur(uploadJalurRaw, '') : '';
  if (uploadJalurRaw && uploadJalur !== String(uploadJalurRaw).toLowerCase().trim()) return { ok:false, code:'JALUR_TIDAK_VALID', message:'uploadJalur harus "web" atau "telegram".' };
  const downloadJalur = downloadJalurRaw ? normalisasiJalur(downloadJalurRaw, '') : '';
  if (downloadJalurRaw && downloadJalur !== String(downloadJalurRaw).toLowerCase().trim()) return { ok:false, code:'JALUR_TIDAK_VALID', message:'downloadJalur harus "web" atau "telegram".' };
  const chat_id = safeChatId(body.chat_id || body.chatId || body.telegram_chat_id || '');
  // Jalur Telegram (upload maupun download) WAJIB chat_id.
  if (uploadJalur === 'telegram' && !chat_id) return { ok:false, code:'CHAT_ID_KOSONG', message:'Jalur Telegram (upload) wajib kirim chat_id (dari Telegram Trigger: message.chat.id). chat_id kosong = webhook bot masih nyasar ke URL Web.' };
  if (downloadJalur === 'telegram' && !chat_id) return { ok:false, code:'CHAT_ID_KOSONG', message:'Download Jalur Telegram wajib kirim chat_id. Tanpa chat_id, n8n tidak tahu kirim video ke Unigram siapa.' };
  // Action download harus cocok dengan downloadJalur-nya.
  if (action === 'download' && downloadJalur === 'telegram') return { ok:false, code:'JALUR_TIDAK_COCOR', message:'action "download" adalah Jalur Web (balas blob MP4). Untuk kirim ke Unigram pakai action "download_telegram" + downloadJalur "telegram".' };
  if ((action === 'download_telegram' || action === 'download_telegram_video') && downloadJalur === 'web') return { ok:false, code:'JALUR_TIDAK_COCOR', message:'action "download_telegram" adalah Jalur Telegram. Untuk unduh di browser pakai action "download" + downloadJalur "web".' };
  if (action === 'download_telegram' && !chat_id) return { ok:false, code:'CHAT_ID_KOSONG', message:'action "download_telegram" wajib chat_id.' };
  return { ok:true, uploadJalur: uploadJalur || '', downloadJalur: downloadJalur || '', chat_id };
}
const HERE = __dirname;
const VIDEOS_DIR = path.join(HERE, 'videos');
const MAX_BODY = 5 * 1024 * 1024;
const jobs = new Map();
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.mp4': 'video/mp4' };
function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-Api-Key', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function sendFile(res, filename) {
  const f = path.join(HERE, filename);
  if (!fs.existsSync(f)) return send(res, 404, { error: 'Not found', hint: filename + ' belum ada di folder yang sama dengan server.js' });
  return send(res, 200, fs.readFileSync(f), MIME[path.extname(filename)] || 'application/octet-stream');
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = ''; let tooBig = false;
    req.on('data', (c) => { if (tooBig) return; d += c; if (d.length > MAX_BODY) { tooBig = true; reject(new Error('Body terlalu besar (max 5 MB). Foto tidak dikirim lewat server ini.')); } });
    req.on('end', () => { if (tooBig) return; if (!d) return resolve({}); try { resolve(JSON.parse(d)); } catch (_) { resolve({ __raw: d }); } });
    req.on('error', reject);
  });
}
function buatToken(nama) {
  const s = (nama || 'PRODUK').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'PRODUK';
  return `JOB-${s}-${Date.now().toString(36).toUpperCase()}`;
}
const BANNED = [/tanpa gula/i, /100%\s*sembuh/i, /dijamin/i];
const GAYA_VIDEO_MAP = {
  cinematic: 'Gaya video: CINEMATIC. Sinematik, lighting dramatis, gerakan kamera slow, transisi halus, tone warna film, narasi elegan.',
  ugc: 'Gaya video: UGC. Gaya konten kreator, natural, handheld, ngomong seperti ke teman, ringan, jujur, tidak terlalu dipoles.',
  minimal: 'Gaya video: MINIMAL. Bersih, teks sedikit, transisi sederhana, fokus ke produk, tanpa efek berlebihan.'
};
function normalisasiGayaVideo(p) {
  const src = p || {};
  const g = String(src.gaya_video || 'cinematic').toLowerCase().trim();
  const gaya_video = GAYA_VIDEO_MAP[g] ? g : 'cinematic';
  src.gaya_video = gaya_video;
  src.gaya_video_prompt = src.gaya_video_prompt || GAYA_VIDEO_MAP[gaya_video];
  return src;
}
function guardrails(p, uploadJalur) {
  const text = [p.productName, p.brief, p.nama, p.namaProduk].filter(Boolean).join(' ');
  if (!p.productName || !String(p.productName).trim()) return { pass: false, code: 'NAMA_KOSONG', message: 'Nama produk wajib diisi.' };
  if (p.brief && String(p.brief).length > 1000) return { pass: false, code: 'BRIEF_TOO_LONG', message: 'Brief maksimal 1000 karakter.' };
  if (BANNED.some((re) => re.test(text))) return { pass: false, code: 'KLAIM_DILARANG', message: 'Klaim dilarang: tanpa gula / 100% sembuh / dijamin.' };
  // BUG FIX (jalur Web): dulu cek ini lolos hanya karena photoNames ada, walau imageUrls kosong /
  // berisi base64 / path relatif. Contoh: photoNames=["foto1.jpg"] tapi imageUrls=[] atau
  // imageUrls=["data:image/jpeg;base64,..."] -> lolos ke n8n -> Unwrap Web: img_url tidak http
  // -> file_location='' -> Unduh File Foto "URL parameter cannot be empty".
  // Jalur Telegram DIKECUALIKAN: fotonya datang via Telegram Trigger, bukan via brief, jadi
  // brief Telegram boleh tanpa imageUrls.
  if (uploadJalur !== 'telegram') {
    const urls = Array.isArray(p.imageUrls) ? p.imageUrls : (p.imageUrls ? [p.imageUrls] : []);
    if (!urls.length) return { pass: false, code: 'FOTO_KOSONG', message: 'Jalur Web wajib kirim imageUrls (URL https:// hasil upload ke upload-server). photoNames saja tidak cukup — n8n tidak bisa download dari nama file.' };
    const buruk = urls.find((u) => typeof u !== 'string' || !u.startsWith('http'));
    if (buruk !== undefined) return { pass: false, code: 'IMG_URL_TIDAK_VALID', message: 'imageUrls Jalur Web harus URL https:// dari upload-server (contoh https://buatiklanah.duckdns.org/upload/uploads/<token>/foto1.jpg). Jangan kirim data:image/... (base64) atau path relatif uploads/... — n8n Unduh File Foto tidak bisa buka itu.' };
    const hitung = Number(p.photoCount || p.fileCount || 0);
    if (hitung && hitung !== urls.length) return { pass: false, code: 'JUMLAH_FOTO_TIDAK_COCOR', message: `photoCount/fileCount (${hitung}) tidak sama dengan jumlah imageUrls (${urls.length}). Upload tidak lengkap — upload ulang, jangan kirim brief.` };
  } else if (!p.photoCount && !p.fileCount && !(p.imageUrls || []).length && !(p.photoNames || p.fileNames || []).length) {
    return { pass: false, code: 'FOTO_KOSONG', message: 'Belum ada foto yang valid.' };
  }
  return { pass: true };
}
async function forwardToN8n(payload, req) {
  if (!N8N_WEBHOOK_URL) return null;
  // SELALU POST — download Web & Telegram jangan pernah GET ke n8n.
  // Dulu: kalau request GET, forward juga GET + token di query string. Itu yang bikin download masih GET.
  const safePayload = stripTelegramSecrets(payload);
  const r = await fetch(N8N_WEBHOOK_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(safePayload) });
  return r;
}
async function pipeResponse(n8nRes, res) {
  const ct = n8nRes.headers.get('content-type') || 'application/json';
  res.writeHead(n8nRes.status, { 'Content-Type': ct, 'Access-Control-Allow-Origin': '*' });
  const buf = Buffer.from(await n8nRes.arrayBuffer());
  res.end(buf);
}
async function handleBriefPost(req, res, body) {
  body = stripTelegramSecrets(body || {});
  const action = String(body.action || body.type || 'brief').toLowerCase();
  if (action === 'ping') {
    if (N8N_WEBHOOK_URL) { try { const r = await forwardToN8n(body, req); if (r) return pipeResponse(r, res); } catch (_) {} }
    return send(res, 200, { ok: true, status: 'ok', message: 'Server Node (/api/brief) jalan', n8n: !!N8N_WEBHOOK_URL });
  }
  // ====== DOWNLOAD 2 JALUR ======
  // Jalur 2 TELEGRAM: minta n8n kirim video ke Unigram. JANGAN balas blob di sini.
  if (action === 'download_telegram' || action === 'download_telegram_video') {
    const v = validasiJalur(body);
    if (!v.ok) return send(res, 422, { status: 'REJECTED', code: v.code, message: v.message });
    const token = String(body.token || '').trim();
    if (!token) return send(res, 400, { error: 'token_required', hint: 'kirim { action: "download_telegram", token, chat_id }' });
    const chat_id = v.chat_id;
    // Simpan jalur download ke job kalau job sudah ada, biar /api/jobs konsisten.
    const j0 = jobs.get(token); if (j0) { j0.downloadJalur = 'telegram'; j0.source = j0.source || 'telegram'; j0.chat_id = chat_id; j0.downloadAt = new Date().toISOString(); }
    if (!N8N_WEBHOOK_URL) return send(res, 502, { status: 'N8N_NOT_CONFIGURED', token, message: 'N8N_WEBHOOK_URL kosong — tidak bisa minta n8n kirim video ke Telegram.' });
    try {
      const r = await forwardToN8n({ action: 'download_telegram', downloadJalur: 'telegram', source: 'telegram', token, chat_id, jobId: token }, req);
      if (r) {
        const ct = (r.headers.get('content-type') || '').toLowerCase();
        // n8n untuk jalur Telegram sebaiknya balas JSON {ok, sent_to_telegram:true}. Kalau n8n malah balas blob MP4, jangan teruskan blob ke browser (itu Jalur Web).
        if (ct.includes('json')) { const j = await r.json(); return send(res, r.status, { ...stripTelegramSecrets(j), downloadJalur: 'telegram', source: 'telegram', token, chat_id, sent_to_telegram: j.sent_to_telegram !== false }); }
        const txt = await r.text().catch(() => '');
        return send(res, 502, { error: 'n8n_balas_blob_untuk_telegram', hint: 'Workflow n8n untuk download_telegram harus kirim video via node Telegram Send Video + balas JSON, bukan balas blob MP4. Blob MP4 hanya untuk download Jalur Web.', n8n_raw_preview: txt.slice(0, 200) });
      }
    } catch (e) { return send(res, 502, { error: 'n8n_unreachable', hint: String(e.message || e) }); }
    return send(res, 502, { error: 'n8n_no_response' });
  }
  // Jalur 1 WEB: balas blob MP4 ke browser.
  if (action === 'download' || action === 'download_video' || action === 'get_video') {
    const v = validasiJalur(body);
    if (!v.ok) return send(res, 422, { status: 'REJECTED', code: v.code, message: v.message });
    const token = String(body.token || '').trim();
    if (!token) return send(res, 400, { error: 'token_required', hint: 'kirim { action: "download", token }' });
    const downloadJalur = v.downloadJalur || 'web';
    const j0 = jobs.get(token); if (j0) { j0.downloadJalur = 'web'; j0.downloadAt = new Date().toISOString(); }
    if (N8N_WEBHOOK_URL) { try { const r = await forwardToN8n({ ...body, action: 'download', downloadJalur: 'web', source: 'web', token }, req); if (r) return pipeResponse(r, res); } catch (e) { return send(res, 502, { error: 'n8n_unreachable', hint: String(e.message || e) }); } }
    for (const name of [`${token}-video.mp4`, `${token}.mp4`]) {
      const f = path.join(VIDEOS_DIR, name);
      if (fs.existsSync(f)) return send(res, 200, fs.readFileSync(f), 'video/mp4');
    }
    return send(res, 404, { error: 'video_not_found', hint: 'Video belum ada. Isi N8N_WEBHOOK_URL di .env agar download diteruskan ke n8n, atau taruh file di videos/<token>-video.mp4.' });
  }
  if (action === 'delete_photos' || action === 'delete') {
    if (N8N_WEBHOOK_URL) { try { const r = await forwardToN8n(body, req); if (r) return pipeResponse(r, res); } catch (_) {} }
    return send(res, 200, { ok: true, deleted: false, message: 'N8N_WEBHOOK_URL kosong — delete_photos diteruskan ke n8n, tidak ada mock.' });
  }
  // ====== BRIEF (buat job) — catat jalur upload-nya ======
  const vBrief = validasiJalur(body);
  if (!vBrief.ok) return send(res, 422, { status: 'REJECTED', code: vBrief.code, message: vBrief.message });
  const p = normalisasiGayaVideo(body);
  const g = guardrails(p, vBrief.uploadJalur || 'web'); // vBrief sudah divalidasi di atas; Telegram boleh tanpa imageUrls
  if (!g.pass) return send(res, 422, { status: 'REJECTED_BY_GUARDRAILS', guardrails: 'fail', pass: false, code: g.code, message: g.message });
  const token = p.token || buatToken(p.productName);
  // Jalur upload: kalau body tidak kirim, default 'web' (console lama). Kalau kirim 'telegram', chat_id sudah divalidasi di atas.
  const uploadJalur = vBrief.uploadJalur || 'web';
  const chat_id = vBrief.chat_id || '';
  // Jalur download mengikuti jalur upload, kecuali body kirim downloadJalur sendiri.
  const downloadJalur = vBrief.downloadJalur || uploadJalur;
  const job = { token, jobId: token, productName: p.productName, category: p.category || '', brief: p.brief || '', duration: p.duration || '24', durationLabel: p.durationLabel || '24 detik', style: p.style || 'Segar', gaya_video: p.gaya_video || 'cinematic', gaya_video_prompt: p.gaya_video_prompt || GAYA_VIDEO_MAP[p.gaya_video || 'cinematic'], status: 'WF3: Agent sedang menulis naskah', photoCount: p.photoCount || p.fileCount || 0, photoNames: p.photoNames || p.fileNames || [], imageUrls: p.imageUrls || [], uploadJalur, source: uploadJalur, ...(chat_id ? { chat_id } : {}), downloadJalur, folder: folderUntukJalur(token, uploadJalur), uploadEndpoint: uploadEndpointUntukJalur(token, uploadJalur), createdAt: new Date().toISOString(), autoApprove: !!p.autoApprove };
  jobs.set(token, job);
  let n8n = null, n8nErr = null;
  if (N8N_WEBHOOK_URL) {
    try {
      const r = await forwardToN8n({ ...p, token, jobId: token, uploadJalur, source: uploadJalur, ...(chat_id ? { chat_id } : {}), downloadJalur, folder: job.folder, uploadEndpoint: job.uploadEndpoint }, req);
      if (r) {
        const ct = (r.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('json')) { n8n = await r.json(); if (n8n && (n8n.status === 'REJECTED_BY_GUARDRAILS' || n8n.status === 'REJECTED' || n8n.pass === false)) return send(res, 422, n8n); }
        else n8n = { raw: await r.text(), status: r.status };
      }
    } catch (e) { n8nErr = e; }
  }
  if (!N8N_WEBHOOK_URL) {
    job.status = 'GAGAL: N8N_WEBHOOK_URL kosong — isi di .env, tidak ada mock lagi';
    return send(res, 502, { status: 'N8N_NOT_CONFIGURED', token, jobId: token, job, message: 'N8N_WEBHOOK_URL kosong. Isi di .env agar brief diteruskan ke workflow n8n.' });
  }
  if (n8nErr) {
    job.status = 'GAGAL: n8n tidak bisa dihubungi';
    job.n8nError = String(n8nErr.message || n8nErr);
    return send(res, 502, { status: 'N8N_UNREACHABLE', token, jobId: token, job, message: 'n8n tidak bisa dihubungi: ' + job.n8nError });
  }
  job.wf3 = (n8n && (n8n.wf3 || n8n.data || n8n)) || null;
  job.status = 'WF3: Selesai — menunggu Approve (WF4)';
  job.n8n = n8n;
  return send(res, 200, { status: 'OK', token, jobId: token, job, wf3: job.wf3 });
}
async function handleBriefGet(req, res, u) {
  const action = String(u.searchParams.get('action') || '').toLowerCase();
  const token = String(u.searchParams.get('token') || '').trim();
  const chat_id = String(u.searchParams.get('chat_id') || u.searchParams.get('chatId') || '').trim();
  // Download Web & Telegram HANYA POST. GET ditolak 405, TIDAK diteruskan ke handleBriefPost.
  // Dulu: GET ?action=download&token=... diteruskan ke handleBriefPost, jadi download masih bisa GET.
  if (action === 'download' || action === 'download_video' || action === 'get_video' || action === 'download_telegram' || action === 'download_telegram_video') {
    return send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: "Download hanya POST /api/brief {action:'" + action + "', token" + (action.includes('telegram') ? ', chat_id' : '') + "}. GET tidak dipakai lagi." });
  }
  if (action === 'delete_photos' || action === 'delete' || action === 'ping') {
    return handleBriefPost(req, res, { action, token, ...(chat_id ? { chat_id } : {}), downloadJalur: u.searchParams.get('downloadJalur') || u.searchParams.get('downloadVia') || '' });
  }
  if (token) { const j = jobs.get(token); return j ? send(res, 200, { job: j }) : send(res, 404, { error: 'Job tidak ditemukan' }); }
  return send(res, 200, { jobs: [...jobs.values()] });
}
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `https://localhost:${PORT}`);
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    if (req.method === 'GET' && (u.pathname === '/api/health' || u.pathname === '/health')) return send(res, 200, { ok: true, service: 'ai-content-studio', n8n: !!N8N_WEBHOOK_URL, n8nWebhook: N8N_WEBHOOK_URL ? 'terisi (disembunyikan)' : '(n8n belum diset)', telegramWebhookUrl: TELEGRAM_TRIGGER_WEBHOOK_URL, telegramTokenOnServer: false, jobs: jobs.size, uploadServer: UPLOAD_BASE + ' (terpisah, upload-server.js)', downloadServer: DOWNLOAD_BASE + ' (file ini, server.js)', jalur: { upload: { web: 'POST /upload/uploads/:token', telegram: 'POST /upload/uploads/telegram/:token' }, download: { web: 'POST /api/brief {action:"download"}', telegram: 'POST /api/brief {action:"download_telegram", chat_id}' } }, time: new Date().toISOString() });
    if (req.method === 'GET' && u.pathname === '/api/jalur') return send(res, 200, { ok: true, jalur: [
      { jenis: 'upload', jalur: 'web', source: 'web', endpoint: 'POST ' + UPLOAD_BASE + '/uploads/:token', dari: 'console.html Jalur 1 - Web', folder: 'uploads/<token>/', chat_id: 'tidak wajib' },
      { jenis: 'upload', jalur: 'telegram', source: 'telegram', endpoint: 'POST ' + UPLOAD_BASE + '/uploads/telegram/:token', dari: 'n8n setelah Telegram Trigger download foto dari Unigram', folder: 'uploads/<token>/telegram/', chat_id: 'WAJIB' },
      { jenis: 'download', jalur: 'web', source: 'web', endpoint: 'POST /api/brief {action:"download", downloadJalur:"web"}', hasil: 'balas blob MP4, browser unduh', chat_id: 'tidak dipakai' },
      { jenis: 'download', jalur: 'telegram', source: 'telegram', endpoint: 'POST /api/brief {action:"download_telegram", downloadJalur:"telegram", chat_id}', hasil: 'n8n kirim video ke Unigram via Telegram, browser TIDAK unduh blob', chat_id: 'WAJIB' }
    ], webhookUrl: { web: '/api/brief', telegram: TELEGRAM_TRIGGER_WEBHOOK_URL }, hasTokenOnServer: false });
    if (req.method === 'GET' && u.pathname === '/api/jobs') return send(res, 200, { jobs: [...jobs.values()].map((j) => ({ ...j, wf3: j.wf3 ? { scenes: j.wf3.scenes } : undefined })) });
    if (req.method === 'GET' && u.pathname.startsWith('/api/jobs/')) { const j = jobs.get(decodeURIComponent(u.pathname.slice(10))); return j ? send(res, 200, { job: j }) : send(res, 404, { error: 'Job tidak ditemukan' }); }
    if (req.method === 'GET' && (u.pathname === '/api/telegram' || u.pathname === '/api/telegram/')) return send(res, 200, { ok: true, webhookUrl: TELEGRAM_TRIGGER_WEBHOOK_URL, telegram_webhook_url: TELEGRAM_TRIGGER_WEBHOOK_URL, hasTokenOnServer: false, note: 'Token Bot Telegram TIDAK disimpan di server ini. Token hanya di n8n (Credentials) dan @BotFather. Server ini membuang field telegram_bot_token dari setiap request.' });
    // PERBAIKAN: webhook Telegram TIDAK BISA dibuka di browser (GET selalu 404/405 — webhook n8n hanya terima POST dari server Telegram).
    // Dulu user buka URL webhook di browser -> 404 -> dikira webhook rusak. Endpoint ini yang dipakai tombol "Cek Webhook Telegram" di console:
    // GET ke webhook dari server, lalu artikan hasilnya: HTTP 404/405 = endpoint ADA & nginx/n8n hidup (NORMAL untuk webhook POST-only).
    // Hanya kalau fetch GAGAL total (koneksi putus / DNS / nginx mati) itu yang berarti webhook benar-benar tidak bisa dihubungi.
    if (req.method === 'GET' && u.pathname === '/api/telegram/check') {
      try {
        const r = await fetch(TELEGRAM_TRIGGER_WEBHOOK_URL, { method: 'GET' });
        const txt = await r.text().catch(() => '');
        const normalGetDitolak = r.status === 404 || r.status === 405 || r.status === 400;
        return send(res, 200, { ok: true, reachable: true, webhookUrl: TELEGRAM_TRIGGER_WEBHOOK_URL, httpStatusSaatGET: r.status, artinya: normalGetDitolak ? 'NORMAL — webhook Telegram hanya terima POST dari server Telegram, jadi GET dari browser/server selalu ditolak 404/405. Ini BUKAN rusak. Cara ngetes yang benar: kirim 1 foto dari Unigram ke bot, lalu cek Executions di n8n.' : 'Server menjawab GET dengan HTTP ' + r.status + '. Webhook terjangkau.', preview: txt.slice(0, 200) });
      } catch (e) { return send(res, 200, { ok: false, reachable: false, webhookUrl: TELEGRAM_TRIGGER_WEBHOOK_URL, artinya: 'RUSAK — server tidak bisa menjangkau webhook sama sekali: ' + String(e.message || e) + '. Cek nginx / n8n hidup / domain buatiklanah.duckdns.org.' }); }
    }
    if (u.pathname === '/api/webhook-test' || u.pathname === '/api/webhook-test/') {
      if (req.method === 'GET') return send(res, 200, { ok: true, message: 'Endpoint tes webhook siap. POST { url } untuk mengetes.' });
      if (req.method !== 'POST') return send(res, 405, { error: 'method_not_allowed' });
      let body = {}; try { body = await readBody(req); } catch (e) { return send(res, 413, { error: 'payload_too_large', hint: e.message }); }
      const target = String(body.url || N8N_WEBHOOK_URL || '').trim();
      if (!target) return send(res, 200, { ok: false, status: 0, error: 'Belum ada webhook URL.' });
      if (!/^https?:\/\//.test(target)) return send(res, 200, { ok: false, status: 0, error: 'URL webhook tidak valid.' });
      if (isTelegramWebhookUrl(target)) return send(res, 200, { ok: false, status: 0, error: 'Webhook Telegram TIDAK bisa dibuka / dites dengan GET atau POST ping dari browser. Webhook n8n hanya menerima POST update dari server Telegram. Pakai tombol "Cek Webhook Telegram" (GET /api/telegram/check) untuk cek keterjangkauan, lalu tes beneran dengan kirim 1 foto dari Unigram ke bot dan cek Executions di n8n.', webhookUrl: TELEGRAM_TRIGGER_WEBHOOK_URL, pakai: 'GET /api/telegram/check' });
      try {
        const r = await fetch(target, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'ping', source: 'capstone-console', token: 'PING', timestamp: new Date().toISOString() }) });
        const txt = await r.text().catch(() => '');
        if (r.ok) return send(res, 200, { ok: true, status: r.status, message: 'Terhubung — workflow n8n menjawab.' });
        if (r.status === 404) return send(res, 200, { ok: false, status: 404, error: 'Webhook tidak ditemukan (404). Cek: workflow sudah Active?' });
        return send(res, 200, { ok: false, status: r.status, error: 'n8n menjawab HTTP ' + r.status + (txt ? ' — ' + txt.slice(0, 200) : '') });
      } catch (e) { return send(res, 200, { ok: false, status: 0, error: 'Tidak bisa menjangkau webhook: ' + String(e.message || e) }); }
    }
    if (u.pathname === '/api/brief' || u.pathname === '/api/brief/') {
      if (req.method === 'POST') { let body = {}; try { body = await readBody(req); } catch (e) { return send(res, 413, { error: 'payload_too_large', hint: e.message }); } return handleBriefPost(req, res, body); }
      if (req.method === 'GET') return handleBriefGet(req, res, u);
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (req.method === 'POST' && u.pathname === '/api/approve') { const p = await readBody(req); const j = jobs.get(p.token); if (!j) return send(res, 404, { error: 'Job tidak ditemukan' }); j.status = 'WF4: Approved — dijadwalkan (WF5: Retry siap)'; j.approvedAt = new Date().toISOString(); return send(res, 200, { status: 'APPROVED', job: j }); }
    if (u.pathname === '/uploads' || u.pathname.startsWith('/uploads/')) return send(res, 404, { error: 'wrong_server', hint: 'Upload foto lewat upload-server.js: Jalur Web POST ' + UPLOAD_BASE + '/uploads/<token> | Jalur Telegram POST ' + UPLOAD_BASE + '/uploads/telegram/<token> (wajib chat_id). Bukan lewat server.js ini (port 3101).' });
    if (req.method === 'GET' && (u.pathname === '/api' || u.pathname === '/api/')) return sendFile(res, 'console.html');
    if (req.method === 'GET' && u.pathname.startsWith('/api/')) {
      const rest = decodeURIComponent(u.pathname.slice(5));
      const allowedApiStatic = new Set(['console.html', 'console.js', 'console-demo.html', 'README.md']);
      if (allowedApiStatic.has(rest)) return sendFile(res, rest);
      return send(res, 404, { error: 'Not found', hint: 'API yang ada: /api/brief, /api/health, /api/jobs, /api/approve, /api/jalur. Halaman: / atau /api -> console.html' });
    }
    const file = u.pathname === '/' ? 'console.html' : decodeURIComponent(u.pathname.replace(/^\//, ''));
    if (!file || file.includes('..') || file.includes('/') || file.includes('\\')) return send(res, 403, { error: 'Forbidden' });
    const allowed = new Set(['console.html', 'console.js', 'console-demo.html', 'README.md']);
    if (!allowed.has(file)) return send(res, 404, { error: 'Not found', hint: 'File statis yang dilayani: console.html, console.js, console-demo.html' });
    return sendFile(res, file);
  } catch (e) { return send(res, 500, { error: 'internal_error', hint: String((e && e.message) || e) }); }
});
server.listen(PORT, HOST, () => console.log(`AI Content Studio jalan di ${DOWNLOAD_BASE} (port ${PORT}, host ${HOST}) | upload foto di ${UPLOAD_BASE} (upload-server.js, terpisah) | Jalur: upload Web /uploads/:token + Telegram /uploads/telegram/:token | download Web /api/brief download + Telegram download_telegram`));
