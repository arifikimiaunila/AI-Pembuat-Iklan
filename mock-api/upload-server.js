// upload-server.js — FIX 2026-12-17: upload foto + simpan final.mp4
// Jalankan di VPS: node upload-server.js  (PORT default 3001, HOST 0.0.0.0)
// Endpoint:
//   POST /uploads/:token            -> upload foto jalur web
//   POST /uploads/telegram/:token   -> upload foto jalur telegram
//   POST /uploads/:token/final      -> simpan video final (field "video") jadi uploads/:token/final.mp4
//   GET  /uploads/:token/final.mp4  -> unduh video final
// (semua juga terima prefix /upload/... dari nginx)
// Token Bot Telegram TIDAK PERNAH di sini.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3001;
const HOST = process.env.HOST || '0.0.0.0';
const UPLOAD_BASE = 'https://buatiklanah.duckdns.org/upload';
const DOWNLOAD_BASE = 'https://buatiklanah.duckdns.org/api';
const TELEGRAM_TRIGGER_WEBHOOK_URL = process.env.TELEGRAM_TRIGGER_WEBHOOK_URL || 'https://buatiklanah.duckdns.org/webhook/ca1e04eb-d142-4a31-af57-fbb1470ed2f5/webhook';
const WEB_UPLOAD_WEBHOOK_URL = process.env.WEB_UPLOAD_WEBHOOK_URL || '/api/brief';
const TELEGRAM_SECRET_FIELD_NAMES = ['telegram_bot_token','telegram_token','bot_token','botToken','telegramBotToken','TELEGRAM_BOT_TOKEN','telegram_api_token','telegram','token_bot'];
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const MAX_PHOTOS = 5;
const MAX_PER_FILE = 10 * 1024 * 1024;
const MAX_TOTAL = 30 * 1024 * 1024;
const MAX_FINAL = 150 * 1024 * 1024;
const MIME = { '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.png':'image/png', '.webp':'image/webp', '.mp4':'video/mp4' };

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const GAYA_VIDEO_MAP = {
  cinematic: 'Gaya video: CINEMATIC.',
  ugc: 'Gaya video: UGC.',
  minimal: 'Gaya video: MINIMAL.'
};

function gayaVideo(v) {
  const g = String(v || 'cinematic').toLowerCase().trim();
  if (GAYA_VIDEO_MAP[g]) return { gaya_video: g, gaya_video_prompt: GAYA_VIDEO_MAP[g] };
  return { gaya_video: 'cinematic', gaya_video_prompt: GAYA_VIDEO_MAP.cinematic };
}

function send(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS'
  });
  res.end(JSON.stringify(obj));
}

function safeToken(t) { return String(t || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80); }
function safeChatId(v) { const s = String(v == null ? '' : v).trim(); return /^-?\d+$/.test(s) ? s : ''; }
function safeName(n) { return path.basename(String(n || 'foto.jpg')).replace(/[^A-Za-z0-9._-]/g, '_'); }
function isTelegramSecretField(n) { return TELEGRAM_SECRET_FIELD_NAMES.includes(String(n || '').trim()); }

function detectImage(buf) {
  if (buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return '.jpg';
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return '.png';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return '.webp';
  return null;
}

function isMp4(buf) {
  return buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp';
}

function parseMultipart(body, boundary) {
  const delimiter = Buffer.from('--' + boundary);
  const files = [];
  const textFields = [];
  let stripped = false;
  let cursor = 0;

  while (cursor < body.length) {
    let start = body.indexOf(delimiter, cursor);
    if (start === -1) break;
    start += delimiter.length;

    if (body.subarray(start, start + 2).toString('ascii') === '--') break;
    if (body.subarray(start, start + 2).toString('ascii') === '\r\n') start += 2;
    else if (body[start] === 10) start += 1;

    let headerEnd = body.indexOf('\r\n\r\n', start);
    let sepLen = 4;
    if (headerEnd === -1) {
      headerEnd = body.indexOf('\n\n', start);
      sepLen = 2;
      if (headerEnd === -1) break;
    }

    const headers = body.subarray(start, headerEnd).toString('utf8');
    const nameM = headers.match(/;\s*name="([^"]+)"/i);

    let fileM = headers.match(/filename="([^"]*)"/i);
    if (!fileM) {
      const fm2 = headers.match(/filename\*=([^;\r\n]+)/i);
      if (fm2) fileM = [null, decodeURIComponent(String(fm2[1]).replace(/^utf-8''/i, ''))];
    }

    const fieldName = nameM && nameM[1];
    if (!fieldName) { cursor = headerEnd + sepLen; continue; }

    const dataStart = headerEnd + sepLen;
    let akhir = body.indexOf(Buffer.from('\r\n--' + boundary), dataStart);
    if (akhir === -1) akhir = body.indexOf(Buffer.from('\n--' + boundary), dataStart);
    if (akhir === -1) break;

    const isi = body.subarray(dataStart, akhir);

    if (fileM) {
      if (isTelegramSecretField(fieldName)) {
        stripped = true;
      } else {
        files.push({ name: fieldName, filename: fileM[1], data: isi });
      }
    } else if (isTelegramSecretField(fieldName)) {
      stripped = true;
    } else {
      textFields.push({ name: fieldName, value: isi.toString('utf8') });
    }

    cursor = akhir + 2;
  }

  return { files, textFields, telegramTokenStripped: stripped };
}

function textField(p, ...names) {
  for (const n of names) {
    const f = p.textFields.find(x => x.name === n);
    if (f) return f.value;
  }
  return '';
}

function bacaBody(req, res, maxBytes, cb) {
  const chunks = [];
  let total = 0;
  let tooBig = false;
  req.on('data', c => {
    total += c.length;
    if (total > maxBytes) { tooBig = true; return; }
    chunks.push(c);
  });
  req.on('end', () => cb(tooBig, Buffer.concat(chunks)));
  req.on('error', e => send(res, 500, { error: String(e.message || e) }));
}

function handleUpload(req, res, token, jalurDefault) {
  const ct = req.headers['content-type'] || '';
  const bM = ct.match(/boundary=(.+)/);
  if (!bM) return send(res, 400, { error: 'Harus multipart/form-data' });

  bacaBody(req, res, MAX_TOTAL + 5 * 1024 * 1024, (tooBig, body) => {
    try {
      if (tooBig) return send(res, 422, { status: 'REJECTED', code: 'MAX_TOTAL', message: 'Total foto melebihi max 30 MB' });

      const boundary = bM[1].trim().replace(/^"|"$/g, '');
      const parsed = parseMultipart(body, boundary);
      const q = new URL(req.url, 'http://x').searchParams;

      const jalurField = textField(parsed, 'uploadJalur', 'source', 'jalur', 'upload_jalur');
      const jalurQuery = q.get('uploadJalur') || q.get('source') || q.get('jalur') || '';
      const jalurDiminta = (jalurField || jalurQuery || '').toLowerCase().trim();
      let uploadJalur;

      if (jalurDiminta) {
        if (jalurDiminta !== 'web' && jalurDiminta !== 'telegram') {
          return send(res, 422, { status: 'REJECTED', code: 'JALUR_TIDAK_VALID', message: 'uploadJalur harus "web" atau "telegram"' });
        }
        if (jalurDiminta !== jalurDefault) {
          return send(res, 422, { status: 'REJECTED', code: 'JALUR_TIDAK_COCOR', message: 'Endpoint ini untuk "' + jalurDefault + '", tapi field bilang "' + jalurDiminta + '"' });
        }
        uploadJalur = jalurDiminta;
      } else {
        uploadJalur = jalurDefault;
      }

      const chat_id = safeChatId(textField(parsed, 'chat_id', 'chatId', 'telegram_chat_id') || q.get('chat_id') || q.get('chatId') || '');
      if (uploadJalur === 'telegram' && !chat_id) {
        return send(res, 422, { status: 'REJECTED', code: 'CHAT_ID_KOSONG', message: 'Jalur Telegram wajib chat_id (message.chat.id)' });
      }

      const parts = parsed.files.filter(p => ['photos','photo','files','file','image'].includes(p.name) && p.filename);
      const gv = gayaVideo(textField(parsed, 'gaya_video') || 'cinematic');
      const baseResp = {
        uploadJalur,
        source: uploadJalur,
        ...(chat_id ? { chat_id } : {}),
        gaya_video: gv.gaya_video,
        gaya_video_prompt: gv.gaya_video_prompt,
        ...(parsed.telegramTokenStripped ? { telegram_token_stripped: true } : {})
      };

      if (!parts.length) {
        return send(res, 400, {
          error: 'Belum ada foto (field "photos")',
          ...baseResp,
          debug_fields: parsed.files.map(f => f.name),
          debug_text: parsed.textFields.map(f => f.name)
        });
      }
      if (parts.length > MAX_PHOTOS) {
        return send(res, 422, { status: 'REJECTED', code: 'MAX_PHOTOS', message: 'Maksimal ' + MAX_PHOTOS + ' foto', ...baseResp });
      }

      const total = parts.reduce((s, p) => s + p.data.length, 0);
      if (total > MAX_TOTAL) {
        return send(res, 422, { status: 'REJECTED', code: 'MAX_TOTAL', message: 'Total foto melebihi max 30 MB', ...baseResp });
      }

      const dir = uploadJalur === 'telegram'
        ? path.join(UPLOAD_DIR, token, 'telegram')
        : path.join(UPLOAD_DIR, token);
      fs.mkdirSync(dir, { recursive: true });

      const folderRel = uploadJalur === 'telegram'
        ? 'uploads/' + token + '/telegram'
        : 'uploads/' + token;

      const siap = [];
      for (const p of parts) {
        if (p.data.length > MAX_PER_FILE) {
          return send(res, 422, { status: 'REJECTED', code: 'MAX_PER_FILE', message: '"' + p.filename + '" melebihi max 10 MB', ...baseResp });
        }
        const real = detectImage(p.data);
        if (!real) {
          return send(res, 422, { status: 'REJECTED', code: 'NOT_IMAGE', message: '"' + p.filename + '" bukan JPG/PNG/WebP asli (cek magic bytes).', ...baseResp });
        }
        siap.push({ p, ext: real });
      }

      const used = new Set();
      const files = [];

      siap.forEach(({ p, ext }) => {
        const dasar = safeName(p.filename);
        let batang = path.basename(dasar, path.extname(dasar)) || 'foto';
        batang = batang.replace(/[^A-Za-z0-9_-]/g, '_') || 'foto';

        let name = batang + ext;
        let n = 2;
        while (used.has(name)) { name = batang + '-' + n + ext; n++; }
        used.add(name);

        fs.writeFileSync(path.join(dir, name), p.data);

        const url = UPLOAD_BASE + '/uploads/' + token + '/'
          + (uploadJalur === 'telegram' ? 'telegram/' : '')
          + encodeURIComponent(name);

        files.push({
          name,
          path: folderRel + '/' + name,
          url,
          img_url: url,
          imageUrl: url,
          size: p.data.length,
          type: MIME[ext]
        });
      });

      return send(res, 200, {
        ok: true,
        token,
        folder: folderRel,
        ...baseResp,
        files,
        imageUrls: files.map(f => f.url),
        img_url: files[0] ? files[0].url : '',
        ...(parsed.telegramTokenStripped ? { telegram_note: 'Field token Telegram dibuang.' } : {})
      });
    } catch (e) {
      return send(res, 500, { error: String(e.message || e) });
    }
  });
}

function handleFinal(req, res, token) {
  const ct = req.headers['content-type'] || '';
  const bM = ct.match(/boundary=(.+)/);

  const simpan = (buf) => {
    if (!buf || !buf.length) return send(res, 400, { error: 'Belum ada video (field "video")' });
    if (buf.length > MAX_FINAL) return send(res, 422, { status: 'REJECTED', code: 'MAX_FINAL', message: 'Video final melebihi max 150 MB' });
    if (!isMp4(buf)) return send(res, 422, { status: 'REJECTED', code: 'NOT_MP4', message: 'File yang dikirim bukan MP4 asli (cek magic bytes ftyp)' });

    const dir = path.join(UPLOAD_DIR, token);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'final.mp4'), buf);

    const url = UPLOAD_BASE + '/uploads/' + token + '/final.mp4';
    return send(res, 200, {
      ok: true,
      token,
      jobId: token,
      file: 'final.mp4',
      path: 'uploads/' + token + '/final.mp4',
      url,
      video_url: url,
      download_url: url,
      size: buf.length,
      type: 'video/mp4'
    });
  };

  if (bM) {
    return bacaBody(req, res, MAX_FINAL + 5 * 1024 * 1024, (tooBig, body) => {
      try {
        if (tooBig) return send(res, 422, { status: 'REJECTED', code: 'MAX_FINAL', message: 'Video final melebihi max 150 MB' });

        const boundary = bM[1].trim().replace(/^"|"$/g, '');
        const parsed = parseMultipart(body, boundary);

        const part = parsed.files.find(p => ['video','file','data','final','files'].includes(p.name) && p.data.length)
          || parsed.files.find(p => p.data.length);

        if (!part) {
          return send(res, 400, {
            error: 'Belum ada video (field "video")',
            debug_fields: parsed.files.map(f => f.name),
            debug_text: parsed.textFields.map(f => f.name)
          });
        }
        return simpan(part.data);
      } catch (e) {
        return send(res, 500, { error: String(e.message || e) });
      }
    });
  }

  return bacaBody(req, res, MAX_FINAL, (tooBig, body) => {
    if (tooBig) return send(res, 422, { status: 'REJECTED', code: 'MAX_FINAL', message: 'Video final melebihi max 150 MB' });
    return simpan(body);
  });
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');

  if (u.pathname === '/upload') u.pathname = '/';
  else if (u.pathname.startsWith('/upload/')) u.pathname = u.pathname.slice('/upload'.length) || '/';

  if (req.method === 'OPTIONS') return send(res, 204, {});

  if (req.method === 'GET' && ['/upload-jalur','/jalur','/telegram','/telegram/'].includes(u.pathname)) {
    return send(res, 200, {
      ok: true,
      jalur: [
        { jalur: 'web', endpoint: 'POST /uploads/:token' },
        { jalur: 'telegram', endpoint: 'POST /uploads/telegram/:token', chat_id: 'WAJIB' }
      ],
      webhookUrl: { web: WEB_UPLOAD_WEBHOOK_URL, telegram: TELEGRAM_TRIGGER_WEBHOOK_URL },
      hasTokenOnServer: false
    });
  }

  if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/health')) {
    return send(res, 200, {
      ok: true,
      service: 'upload-foto',
      uploadBase: UPLOAD_BASE,
      downloadBase: DOWNLOAD_BASE,
      rules: {
        maxPhotos: MAX_PHOTOS,
        maxPerFile: MAX_PER_FILE,
        maxTotal: MAX_TOTAL,
        maxFinal: MAX_FINAL,
        format: 'JPG/PNG/WebP (magic bytes)',
        dimensi: 'bebas, dinormalisasi di browser ke 1080x1920'
      },
      jalur: {
        web: 'POST /uploads/:token',
        telegram: 'POST /uploads/telegram/:token',
        final: 'POST /uploads/:token/final'
      }
    });
  }

  if (req.method === 'GET' && u.pathname.startsWith('/uploads/')) {
    let rel;
    try { rel = decodeURIComponent(u.pathname).replace(/^\/+/, ''); }
    catch (_) { return send(res, 400, { error: 'Path tidak valid' }); }

    const f = path.resolve(UPLOAD_DIR, rel.replace(/^uploads[\\/]/, ''));
    const r = path.relative(UPLOAD_DIR, f);

    if (r === '' || r.startsWith('..' + path.sep) || path.isAbsolute(r)
        || !fs.existsSync(f) || !fs.statSync(f).isFile()) {
      return send(res, 404, { error: 'Tidak ditemukan' });
    }

    res.writeHead(200, {
      'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream',
      'Content-Length': fs.statSync(f).size,
      'Content-Disposition': 'attachment; filename="' + path.basename(f) + '"',
      'Access-Control-Allow-Origin': '*'
    });
    return fs.createReadStream(f).pipe(res);
  }

  const mFinal = u.pathname.match(/^\/uploads\/([^/]+)\/final$/);
  if (req.method === 'POST' && mFinal) {
    const t = safeToken(mFinal[1]);
    if (!t) return send(res, 400, { error: 'Token tidak valid' });
    return handleFinal(req, res, t);
  }

  const mTg = u.pathname.match(/^\/uploads\/telegram\/([^/]+)$/);
  if (req.method === 'POST' && mTg) {
    const t = safeToken(mTg[1]);
    if (!t) return send(res, 400, { error: 'Token tidak valid' });
    return handleUpload(req, res, t, 'telegram');
  }

  const m = u.pathname.match(/^\/uploads\/([^/]+)$/);
  if (req.method === 'POST' && m) {
    const t = safeToken(m[1]);
    if (!t) return send(res, 400, { error: 'Token tidak valid' });
    return handleUpload(req, res, t, 'web');
  }

  return send(res, 404, { error: 'Not found' });
});

server.listen(PORT, HOST, () => {
  console.log('Upload server FIX jalan di ' + UPLOAD_BASE + ' (port ' + PORT + ')');
});

module.exports = { UPLOAD_BASE, DOWNLOAD_BASE, TELEGRAM_TRIGGER_WEBHOOK_URL, WEB_UPLOAD_WEBHOOK_URL };