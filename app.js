'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const L = require('./lib/logic');
const D = require('./lib/diff'), N = require('./lib/notify'), B = require('./lib/backup'), F = require('./lib/fonnte');
const { memoryStore, pgStore } = require('./lib/store');

const C = require('./lib/config');
try { Object.assign(process.env, C.parseEnv(fs.readFileSync(path.join(__dirname, '.env'), 'utf8'))); } catch (e) {}   // file .env diutamakan agar tidak bentrok dengan variabel panel hosting

const PORT = +process.env.PORT || 3000;
const BASE = (C.clean(process.env.BASE_PATH).replace(/^\/+|\/+$/g, '') ? '/' + C.clean(process.env.BASE_PATH).replace(/^\/+|\/+$/g, '') : '');   // mis. /sparta bila dipasang di sub-alamat
const SECRET = C.clean(process.env.SESSION_SECRET);
const SECURE = C.clean(process.env.COOKIE_SECURE) === 'true';
const TRUST_PROXY = C.clean(process.env.TRUST_PROXY) === 'true';   // hanya true jika server berada di belakang reverse proxy tepercaya
// alamat klien: X-Forwarded-For hanya dipercaya bila TRUST_PROXY=true; jika tidak, pakai alamat koneksi asli
const clientIp = (req) => (TRUST_PROXY ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '') || req.socket.remoteAddress || '';
// koneksi HTTPS (langsung atau lewat proxy tepercaya)
const isHttps = (req) => !!(req.socket.encrypted || (TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https'));
if (!SECURE) console.warn('INFO: cookie Secure aktif otomatis saat diakses lewat HTTPS. Di belakang reverse proxy, isi TRUST_PROXY=true di .env.');
const USE_MEMORY = process.env.STORE === 'memory';
const CONFIG_ERR = SECRET.length < 16 ? 'SESSION_SECRET wajib diisi (minimal 16 karakter) di file .env' : '';
let store;
const PUB = path.join(__dirname, 'public');
const TTL = 7 * 24 * 3600;
const MAX_BODY = 64 * 1024 * 1024;   // data atlet menyimpan foto & berkas (base64) di satu data; 25 MB ternyata tidak cukup

/* ---- util ---- */
let chain = Promise.resolve();                       // satu penulis pada satu waktu (jalankan 1 proses)
const locked = (fn) => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };
const send = (res, code, obj, headers) => { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(b); };
const fail = (res, code, msg) => send(res, code, { error: msg });
const readBody = (req) => req._body !== undefined ? Promise.resolve(req._body) : new Promise((ok, no) => {
  let n = 0; const ch = [];
  req.on('data', c => { n += c.length; if (n > MAX_BODY) { no(Object.assign(new Error('too big'), { code: 413 })); req.destroy(); } else ch.push(c); });
  req.on('end', () => { try { req._body = ch.length ? JSON.parse(Buffer.concat(ch).toString()) : {}; ok(req._body); } catch (e) { no(Object.assign(new Error('JSON tidak valid'), { code: 400 })); } });
  req.on('error', no);
});
const cookie = (req, n) => { const m = String(req.headers.cookie || '').match(new RegExp('(?:^|; )' + n + '=([^;]*)')); return m ? decodeURIComponent(m[1]) : ''; };
const setCookie = (req, v, maxAge) => `sp_session=${encodeURIComponent(v)}; Path=${req._prefix || BASE || '/'}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${(SECURE || isHttps(req)) ? '; Secure' : ''}`;
const pub = (u) => ({ id: u.id, hp: u.hp, name: u.name, role: u.role, cabang: u.cabang || '' });
// pelatih wajib ditugaskan minimal satu cabang yang dikenal (daftar cabang di pengaturan, atau bawaan)
async function coachCabang(input) {
  const { kv } = await kvOf();
  const known = L.jparse(kv[L.K.CAB], null) || L.DEFAULT_CAB;
  const cabs = [...new Set(String(input || '').split(',').map(x => x.trim()).filter(Boolean))];
  if (!cabs.length) return { error: 'Pelatih wajib ditugaskan minimal satu cabang.' };
  const bad = cabs.filter(c => !known.includes(c));
  if (bad.length) return { error: 'Cabang tidak dikenal: ' + bad.join(', ') + '. Tambahkan dulu di Pengaturan cabang.' };
  return { cabang: cabs.join(',').slice(0, 200) };
}
async function revokedFor(p) {
  if (await store.getMeta('rv:' + p.jti)) return true;                 // sesi ini sudah di-logout
  const at = +(await store.getMeta('revoke:' + p.uid)) || 0;           // semua sesi sebelum waktu ini dicabut
  return at > (p.iat || 0);
}
async function revokeUser(uid) { await store.setMeta('revoke:' + uid, String(Date.now() + 1)); }
async function authUser(req) {
  const p = L.verifyToken(cookie(req, 'sp_session'), SECRET); if (!p) return null;
  if (await revokedFor(p)) return null;
  const u = await store.userById(p.uid); return u && u.active ? u : null;
}
// pembatas percobaan login — disimpan di database (meta 'fail:<kunci>') agar tidak hilang saat server restart
const FAIL_WIN = 15 * 60 * 1000;
async function failRec(key) { return L.jparse(await store.getMeta('fail:' + key), null) || { n: 0, t: 0 }; }
async function throttled(key) { const f = await failRec(key); return f.n >= 5 && Date.now() - f.t < FAIL_WIN; }
async function noteFail(key) { const f = await failRec(key); f.n = (Date.now() - f.t > FAIL_WIN) ? 1 : f.n + 1; f.t = Date.now(); await store.setMeta('fail:' + key, JSON.stringify(f)); }
async function clearFail(key) { await store.setMeta('fail:' + key, ''); }
const today = () => new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);  // WIB

async function kvOf() { const s = await store.allState(); const kv = {}, ver = {}; for (const k in s) { kv[k] = s[k].value; ver[k] = s[k].version; } return { kv, ver }; }

/* ---- API ---- */
/* ---- audit, antrean WhatsApp, notifikasi, tugas terjadwal ---- */
const BACKUP_DIR = path.resolve(__dirname, C.clean(process.env.BACKUP_DIR) || 'backups'), KEEP = +C.clean(process.env.BACKUP_KEEP) || 14;
const BACKUP_HOUR = Number.isFinite(+C.clean(process.env.BACKUP_HOUR)) && C.clean(process.env.BACKUP_HOUR) !== '' ? +C.clean(process.env.BACKUP_HOUR) : 2;
const DAILY_HOUR = Number.isFinite(+C.clean(process.env.DAILY_HOUR)) && C.clean(process.env.DAILY_HOUR) !== '' ? +C.clean(process.env.DAILY_HOUR) : 8;
const APP_URL = C.clean(process.env.APP_URL);
const queue = F.createQueue({ send: F.sendWA, delayMs: +C.clean(process.env.WA_DELAY_MS) || 1500, onFail: (j, e) => { console.error('WA gagal:', e.message); if (store) store.addAudit({ action: 'wa_gagal', detail: j.target + ': ' + e.message }).catch(() => {}); } });
const PUSH = require('./lib/push');
const ctx = () => ({ store, queue, appUrl: APP_URL, push: (uid, p) => PUSH.sendToUser(store, uid, p).catch(() => 0) });
const audit = async (me, action, detail) => { try { await store.addAudit({ userId: me && me.id, userName: me && (me.name || me.hp), role: me && me.role, action, detail: String(detail || '').slice(0, 1500) }); } catch (e) {} };
const notifyAdmins = async (kind, title, body, link = '') => { try { await N.deliver(ctx(), [{ kind, title, body, link, toAdmins: true }]); } catch (e) { console.error('notif admin gagal:', e.message); } };
function afterWrite(me, key, oldStr, newStr) {
  (async () => {
    const d = D.diffState(key, oldStr, newStr);
    if (d.summary.length) await audit(me, 'ubah_data', d.summary.join(' | '));
    else if (oldStr !== newStr) await audit(me, 'ubah_data', (D.NAMES[key] || key) + ': diubah');
    if (d.events.length) { const { kv } = await kvOf(); await N.deliver(ctx(), N.eventMessages(d.events, kv)); }
  })().catch(e => console.error('afterWrite gagal:', e.message));
}
async function runJobs(force) {
  const hourWIB = new Date(Date.now() + 7 * 3600e3).getUTCHours(), day = today(), out = {};
  if (force || (hourWIB >= DAILY_HOUR && (await store.getMeta('daily_last')) !== day)) {
    await store.setMeta('daily_last', day); const { kv } = await kvOf(); out.notif = await N.deliver(ctx(), N.dailyMessages(kv, day));
  }
  if (force === 'backup' || (!force && hourWIB >= BACKUP_HOUR && (await store.getMeta('backup_last')) !== day)) {
    await store.setMeta('backup_last', day); const r = await B.createBackup(store, BACKUP_DIR, KEEP); out.backup = r.name; await audit(null, 'backup_otomatis', r.name);
  }
  return out;
}
function startJobs() {
  const tick = () => runJobs(false).catch(e => console.error('tugas terjadwal gagal:', e.message));
  setTimeout(tick, 20000); setInterval(tick, 30 * 60e3).unref();
}
let A2 = null;
const a2 = () => A2 || (A2 = require('./lib/api2')({ store, L, N, B, F, send, fail, readBody, locked, kvOf, today, audit, pub, SECRET, clientIp, backupDir: BACKUP_DIR, keepBackups: KEEP, queue, ctx, revokeUser, afterWrite, runJobs }));

async function api(req, res, url) {
  const route = req.method + ' ' + url.pathname;
  if (await a2().publicRoutes(req, res, url, route)) return;
  if (route === 'POST /api/login') {
    const b = await readBody(req), hp = L.normPhone(b.hp), key = clientIp(req) + '|' + hp;
    if ((await throttled(key)) || (await throttled('hp|' + hp))) return fail(res, 429, 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.');
    const u = await store.userByHp(hp);
    // selalu jalankan pengecekan PIN yang sama (anti-enumerasi lewat waktu balas): nomor tak terdaftar memakai hash dummy
    const pinOk = L.verifyPin(String(b.pin || ''), u ? u.pinHash : DUMMY_PIN_HASH);
    if (!u || !u.active || !pinOk) { await noteFail(key); await noteFail('hp|' + hp); await audit(u || null, 'login_gagal', 'No. HP ' + hp); return fail(res, 401, 'No. HP atau PIN salah'); }
    await clearFail(key); await audit(u, 'login', '');
    return send(res, 200, { user: pub(u) }, { 'Set-Cookie': setCookie(req, L.signToken({ uid: u.id }, SECRET, TTL), TTL) });
  }
  if (route === 'POST /api/logout') { const p0 = L.verifyToken(cookie(req, 'sp_session'), SECRET); if (p0 && p0.jti) await store.setMeta('rv:' + p0.jti, '1'); const u0 = await authUser(req); if (u0) await audit(u0, 'logout', ''); return send(res, 200, { ok: true }, { 'Set-Cookie': setCookie(req, '', 0) }); }

  if (route === 'GET /api/me') { const u0 = await authUser(req); return send(res, 200, { user: u0 ? pub(u0) : null }); }
  const me = await authUser(req);
  if (!me) return fail(res, 401, 'Belum login');
  const admin = me.role === 'admin', parent = me.role === 'parent', coach = me.role === 'coach';

  if (route === 'GET /api/me') return send(res, 200, { user: pub(me) });
  if (route === 'POST /api/me/pin') {
    const b = await readBody(req);
    if (!L.verifyPin(b.old, me.pinHash)) return fail(res, 400, 'PIN lama salah');
    if (!L.validPin(b.new)) return fail(res, 400, 'PIN baru harus 4-8 angka');
    if (me.role === 'admin' && String(b.new).length < 6) return fail(res, 400, 'PIN admin minimal 6 digit');
    await store.updateUser(me.id, { pinHash: L.hashPin(b.new) }); await revokeUser(me.id); await audit(me, 'ganti_pin', ''); return send(res, 200, { ok: true });
  }
  if (route === 'GET /api/state' || route === 'GET /api/versions') {
    const { kv, ver } = await kvOf();
    if (route === 'GET /api/versions') return send(res, 200, { versions: ver });
    const data = admin ? kv : (coach ? L.coachState(kv, L.cabsOfUser(me)) : L.parentState(kv, L.normPhone(me.hp)));
    const resetAt = await store.getMeta('data_reset_at');
    return send(res, 200, { user: pub(me), versions: ver, data, resetAt: resetAt || null });
  }
  let m;
  if (admin && req.method === 'PUT' && (m = url.pathname.match(/^\/api\/state\/([\w-]+)$/))) {
    if (!L.ALL_KEYS.includes(m[1])) return fail(res, 400, 'Kunci tidak dikenal');
    const b = await readBody(req);
    if (typeof b.value !== 'string') return fail(res, 400, 'value harus string JSON');
    try { JSON.parse(b.value); } catch (e) { return fail(res, 400, 'value bukan JSON'); }
    let old = null;
    const r = await locked(async () => { const c = await store.getKey(m[1]); old = c ? c.value : null; return store.setKey(m[1], b.value, Number.isInteger(b.base) ? b.base : null); });
    if (!r.conflict) afterWrite(me, m[1], old, b.value);
    return r.conflict ? send(res, 409, { error: 'Data berubah di server', version: r.version }) : send(res, 200, { version: r.version });
  }
  if (parent && route === 'POST /api/parent/sync') {
    const b = await readBody(req);
    const out = await locked(async () => {
      const { kv } = await kvOf();
      const changed = L.mergeParent(kv, L.normPhone(me.hp), b, today());
      for (const k in changed) await store.setKey(k, changed[k], null);
      if (Object.keys(changed).length) { audit(me, 'ortu_sync', Object.keys(changed).map(k => D.NAMES[k] || k).join(', ')); if (changed[L.K.PAY] && Array.isArray(b.pay) && b.pay.length) notifyAdmins('pay_wait', 'Pembayaran menunggu verifikasi', (me.name || me.hp) + ' mengirim pembayaran. Buka Dashboard untuk memeriksa.', 'pay'); }
      const { kv: kv2, ver } = await kvOf();
      const ps = L.parentState(kv2, L.normPhone(me.hp));
      return { versions: ver, data: { [L.K.EV]: ps[L.K.EV], [L.K.PAY]: ps[L.K.PAY] } };
    });
    return send(res, 200, out);
  }
  if (parent && route === 'POST /api/parent/athlete') {
    const b = await readBody(req), hp = L.normPhone(me.hp);
    const out = await locked(async () => {
      const { kv } = await kvOf(); const r = L.saveParentAthlete(kv, hp, b.athlete, today());
      if (r.error) return r;
      await store.setKey(L.K.ATH, r.athletes, null); const { ver } = await kvOf(); return { athlete: r.athlete, versions: ver };
    });
    if (!out.error) await audit(me, 'ortu_simpan_data', (out.athlete && out.athlete.nama) || '');
    return out.error ? fail(res, out.code || 400, out.error) : send(res, 200, out);
  }
  if (parent && req.method === 'POST' && (m = url.pathname.match(/^\/api\/parent\/athlete\/([\w-]+)\/(submit|delete)$/))) {
    const hp = L.normPhone(me.hp), pb = await readBody(req);
    const out = await locked(async () => {
      const { kv } = await kvOf(); let r;
      if (m[2] === 'submit') {
        const a = L.jparse(kv[L.K.ATH], []).find(x => x.id === m[1]);
        const ok = !!(a && a.aktaFile && a.ktpFile && await store.getFile(a.aktaFile.id) && await store.getFile(a.ktpFile.id));
        r = L.submitParentAthlete(kv, hp, m[1], new Date().toISOString(), ok, !!pb.consent);
      } else r = L.deleteParentAthlete(kv, hp, m[1]);
      if (r.error) return r;
      await store.setKey(L.K.ATH, r.athletes, null); const { ver } = await kvOf(); return { athlete: r.athlete, versions: ver };
    });
    if (!out.error) { await audit(me, m[2] === 'submit' ? 'ortu_kirim_data' : 'ortu_hapus_draf', (out.athlete && out.athlete.nama) || m[1]); if (m[2] === 'submit') notifyAdmins('data_baru', 'Data atlet dikirim orang tua', (out.athlete.nama || '') + ' (' + (out.athlete.cabang || '-') + ') — buka menu Dashboard untuk memeriksa.', out.athlete && out.athlete.id != null ? 'detail:' + out.athlete.id : 'list'); }
    return out.error ? fail(res, out.code || 400, out.error) : send(res, 200, out);
  }
  if ((m = url.pathname.match(/^\/api\/files\/([\w-]{4,64})$/))) {
    if (req.method === 'PUT') {
      if (!admin && !parent) return fail(res, 403, 'Tidak diizinkan');
      const b = await readBody(req);
      if (typeof b.data !== 'string' || b.data.length > 12 * 1024 * 1024) return fail(res, 400, 'File tidak valid / terlalu besar');
      // hanya gambar dan PDF. MIME diambil dari awalan data-URL bila ada, atau dari field mime.
      // Isi diperiksa: harus base64 dan tanda awal berkasnya (magic bytes) sesuai MIME yang diklaim.
      const ALLOWED = { 'image/jpeg': [0xFF, 0xD8, 0xFF], 'image/png': [0x89, 0x50, 0x4E, 0x47], 'image/gif': [0x47, 0x49, 0x46, 0x38], 'application/pdf': [0x25, 0x50, 0x44, 0x46] };
      const raw = String(b.data);
      const pre = /^data:([a-z0-9.+\/-]+);base64,/i.exec(raw);
      const b64 = pre ? raw.slice(pre[0].length) : raw;
      if (pre && b.mime && String(b.mime).toLowerCase() !== pre[1].toLowerCase()) return fail(res, 400, 'Jenis berkas tidak cocok dengan isinya.');
      const mime = String(pre ? pre[1] : (b.mime || '')).toLowerCase();
      const isWebp = (buf) => buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
      if (!/^[A-Za-z0-9+/=\r\n]*$/.test(b64)) return fail(res, 400, 'Format berkas tidak valid.');
      const head = Buffer.from(b64.slice(0, 16), 'base64');
      const sigOk = mime === 'image/webp' ? isWebp(Buffer.from(b64.slice(0, 24), 'base64')) : (ALLOWED[mime] && ALLOWED[mime].every((x, i) => head[i] === x));
      if (!sigOk) return fail(res, 400, 'Jenis berkas tidak diizinkan. Gunakan foto (JPG/PNG/WebP/GIF) atau PDF.');
      await store.putFile(m[1], { kind: String(b.kind || 'dataurl'), mime, name: String(b.name || '').replace(/[\r\n"<>]/g, '').slice(0, 120), data: raw });
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET') {
      if (parent) {                                   // orang tua: hanya berkas yang ada di datanya (foto, sertifikat, bukti)
        const { kv } = await kvOf(), ps = L.parentState(kv, L.normPhone(me.hp));
        if (!(ps[L.K.CH] + ps[L.K.PAY] + ps[L.K.ATH] + ps[L.K.EV]).includes(m[1])) return fail(res, 403, 'Tidak diizinkan');
      }
      const f = await store.getFile(m[1]); return f ? send(res, 200, f) : fail(res, 404, 'Tidak ditemukan');
    }
  }
  if (await a2().authedRoutes(req, res, url, route, me)) return;
  if (url.pathname.startsWith('/api/admin/')) {
    if (!admin) return fail(res, 403, 'Khusus admin');
    if (route === 'GET /api/admin/users') return send(res, 200, { users: (await store.listUsers()).map(pub) });
    if (route === 'POST /api/admin/users') {
      const b = await readBody(req), hp = L.normPhone(b.hp), role = ['admin', 'coach'].includes(b.role) ? b.role : 'parent';
      if (!L.validPhone(hp)) return fail(res, 400, 'No. HP tidak valid');
      if (await store.userByHp(hp)) return fail(res, 409, 'No. HP sudah terdaftar');
      let cabangBaru = '';
      if (role === 'coach') { const cc = await coachCabang(b.cabang); if (cc.error) return fail(res, 400, cc.error); cabangBaru = cc.cabang; }
      const pin = (L.validPin(b.pin) && (role !== 'admin' || String(b.pin).length >= 6)) ? String(b.pin) : (role === 'admin' ? L.randPin() : L.randPin());
      if (role === 'admin' && b.pin && String(b.pin).length < 6) return fail(res, 400, 'PIN admin minimal 6 digit');
      const u = await store.createUser({ hp, name: String(b.name || '').slice(0, 80), role, pinHash: L.hashPin(pin), cabang: cabangBaru });
      await audit(me, 'akun_baru', role + ' ' + hp);
      return send(res, 200, { user: pub(u), pin });
    }
    if (route === 'POST /api/admin/generate-parents') {
      const { kv } = await kvOf(), seen = {}, made = [];
      for (const a of L.jparse(kv[L.K.ATH], [])) {
        const hp = L.normPhone(a.hpOrtu); if (!L.validPhone(hp)) continue;
        (seen[hp] = seen[hp] || { name: a.ortu || '', kids: [] }).kids.push(a.nama);
      }
      for (const hp in seen) {
        if (await store.userByHp(hp)) continue;
        const pin = L.randPin();
        await store.createUser({ hp, name: seen[hp].name, role: 'parent', pinHash: L.hashPin(pin) });
        made.push({ hp, name: seen[hp].name, anak: seen[hp].kids.join(', '), pin });
      }
      return send(res, 200, { made });
    }
    if ((m = url.pathname.match(/^\/api\/admin\/users\/(\d+)(\/pin)?$/))) {
      const u = await store.userById(m[1]); if (!u) return fail(res, 404, 'Akun tidak ada');
      if (m[2] && req.method === 'POST') {
        const b = await readBody(req), pin = L.validPin(b.pin) ? String(b.pin) : L.randPin();
        await store.updateUser(u.id, { pinHash: L.hashPin(pin) }); await revokeUser(u.id); return send(res, 200, { pin });
      }
      if (req.method === 'PUT' && !m[2]) {
        const b = await readBody(req);
        // ---- ubah peran (admin / pelatih / orang tua) ----
        let peranBaru = u.role, pinBaru = null, peranDiubah = false;
        if (b.role != null && ['admin', 'coach', 'parent'].includes(b.role) && b.role !== u.role) {
          if (u.id === me.id) return fail(res, 400, 'Tidak bisa mengubah peran akun sendiri.'), true;
          if (u.role === 'admin') {
            const admins = (await store.listUsers()).filter(x => x.role === 'admin' && x.active);
            if (admins.length <= 1) return fail(res, 400, 'Tidak bisa menurunkan peran admin terakhir.'), true;
          }
          peranBaru = b.role; peranDiubah = true;
          if (peranBaru === 'admin') { pinBaru = L.randPin(); }                    // admin wajib PIN 6 digit: PIN baru dibuat & ditampilkan
        }
        let cabangUbah = u.cabang;
        if (peranBaru === 'coach') {
          const src = b.cabang != null ? b.cabang : u.cabang;
          const cc = await coachCabang(src); if (cc.error) return fail(res, 400, cc.error); cabangUbah = cc.cabang;
        } else cabangUbah = '';                                                   // cabang hanya untuk pelatih
        if (b.active === false || peranDiubah) await revokeUser(u.id);            // perubahan hak akses: sesi lama dicabut
        const upd = { active: b.active !== false, name: b.name != null ? String(b.name).slice(0, 80) : u.name, cabang: cabangUbah, role: peranBaru };
        if (pinBaru) upd.pinHash = L.hashPin(pinBaru);
        const r = await store.updateUser(u.id, upd);
        if (peranDiubah) await audit(me, 'ubah_peran', (u.name || u.hp) + ': ' + u.role + ' → ' + peranBaru);
        if (b.cabang != null) await audit(me, 'cabang_pelatih', (u.name || u.hp) + ' → ' + (cabangUbah || '-'));
        return send(res, 200, { user: pub(r), pin: pinBaru || undefined });
      }
      if (req.method === 'DELETE' && !m[2]) {
        if (u.id === me.id) return fail(res, 400, 'Tidak bisa menghapus akun sendiri');
        await store.deleteUser(u.id); return send(res, 200, { ok: true });
      }
    }
  }
  return fail(res, 404, 'Endpoint tidak ada');
}

/* ---- static ---- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
function serve(req, res, url) {
  let p = decodeURIComponent(url.pathname); if (p.endsWith('/')) p += 'index.html';
  const parts = p.split('/').filter(Boolean);
  let f = null;
  for (let i = 0; i < Math.max(1, parts.length) && !f; i++) {               // /sparta/boot.js -> boot.js bila hosting tidak memotong awalan
    const c = path.normalize(path.join(PUB, parts.slice(i).join('/') || 'index.html'));
    if (c.startsWith(PUB) && fs.existsSync(c) && fs.statSync(c).isFile()) f = c;
  }
  if (!f) f = path.join(PUB, 'index.html');
  fs.readFile(f, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    const ext = path.extname(f);
    if (ext === '.html') {                                                     // <base> agar alamat relatif (boot.js, api/...) benar di sub-alamat
      const last = url.pathname.split('/').pop();
      const baseHref = req._prefix ? req._prefix + '/' : (url.pathname.endsWith('/') ? url.pathname : (last.includes('.') ? url.pathname.slice(0, url.pathname.lastIndexOf('/') + 1) : url.pathname + '/'));
      buf = Buffer.from(buf.toString('utf8').replace('<head>', '<head><base href="' + baseHref.replace(/"/g, '') + '">'));
    }
    const noCache = ext === '.html' || ext === '.js' || path.basename(f) === 'manifest.webmanifest';   // .js tidak di-cache browser (agar update langsung terpakai)
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': noCache ? 'no-cache' : 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'same-origin' });
    res.end(buf);
  });
}

const DUMMY_PIN_HASH = L.hashPin('000000-dummy-anti-enum');   // hash tetap untuk menyamakan waktu balas login
// Content-Security-Policy: membatasi sumber skrip/gaya/font/koneksi (skrip inline tetap diizinkan karena aplikasi memakainya)
const CSP = "default-src 'self'; script-src 'self' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net; script-src-attr 'none'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";
// halaman Speed Slalom (ss.html): skrip hanya dari halaman ini sendiri dan jsPDF (cdnjs); tanpa inline
const CSP_SS = "default-src 'self'; script-src 'self' https://cdnjs.cloudflare.com; script-src-attr 'none'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self'; manifest-src 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";
const CSP_DAFTAR = "default-src 'self'; script-src 'self'; script-src-attr 'none'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";
const server = http.createServer(async (req, res) => {
  // halaman pendaftaran publik: tanpa skrip inline sama sekali (script-src 'self', tanpa 'unsafe-inline')
  const isDaftar = ((req.url || '').split('?')[0]).endsWith('/daftar.html');
  const isSS = ((req.url || '').split('?')[0]).endsWith('/ss.html');
  res.setHeader('Content-Security-Policy', isSS ? CSP_SS : (isDaftar ? CSP_DAFTAR : CSP));
  if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');   // HSTS hanya saat HTTPS
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'same-origin'); res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  // anti-CSRF: permintaan yang mengubah data hanya boleh datang dari asal (origin) yang sama dengan server
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin !== undefined) {
    let sameOrigin = false;
    try {
      const host = (TRUST_PROXY && req.headers['x-forwarded-host']) || req.headers.host || '';
      sameOrigin = new URL(String(req.headers.origin)).host === String(host).split(',')[0].trim();
    } catch (e) { sameOrigin = false; }
    if (!sameOrigin) { res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' }); return res.end(JSON.stringify({ error: 'Permintaan lintas-situs ditolak' })); }
  }
  const url = new URL(req.url, 'http://x');
  if (BASE && url.pathname === BASE) { res.writeHead(302, { Location: BASE + '/' }); return res.end(); }
  if (BASE && url.pathname.startsWith(BASE + '/')) { req._prefix = BASE; url.pathname = url.pathname.slice(BASE.length); }   // jika hosting tidak memotong awalan sendiri
  else { const m = url.pathname.match(/^(.+?)(\/api\/.*)$/); if (m && /^[\w\-./]+$/.test(m[1])) { req._prefix = m[1]; url.pathname = m[2]; } }          // deteksi otomatis, mis. /sparta/api/login
  try { if (url.pathname.startsWith('/api/')) await api(req, res, url); else serve(req, res, url); }
  catch (e) { console.error(e); if (!res.headersSent) fail(res, e.code === 413 ? 413 : (e.code === 400 ? 400 : 500), e.code === 413 ? 'Data terlalu besar' : (e.code === 400 ? e.message : 'Kesalahan server')); else res.end(); }
});

async function start() {
  if (CONFIG_ERR) throw new Error(CONFIG_ERR);
  try { store = USE_MEMORY ? memoryStore() : pgStore(C.dbConfig(process.env)); }
  catch (e) { e.hint = /Cannot find module 'pg'/.test(e.message) ? "Modul 'pg' belum terpasang. Jalankan 'npm install --omit=dev' di folder aplikasi (atau tombol Run NPM Install di panel Node.js)." : 'Periksa pengaturan DB_* di file .env.'; throw e; }
  try { await store.init(); }
  catch (e) { e.message = 'Gagal terhubung ke PostgreSQL: ' + (e.message || e.code); e.hint = C.dbHint(e); throw e; }
  if (!(await store.listUsers()).length) {
    const hp = L.normPhone(C.clean(process.env.ADMIN_HP)), pin = C.clean(process.env.ADMIN_PIN);
    if (!L.validPhone(hp) || !L.validPin(pin)) throw Object.assign(new Error('Belum ada akun admin.'), { hint: 'Isi ADMIN_HP (08xxxxxxxxxx) dan ADMIN_PIN (4-8 angka) di file .env lalu restart.' });
    await store.createUser({ hp, name: 'Admin', role: 'admin', pinHash: L.hashPin(pin) });
    console.log('Akun admin pertama dibuat: ' + hp);
  }
  if (process.argv.includes('--check')) { console.log('Koneksi PostgreSQL OK. Jumlah akun: ' + (await store.listUsers()).length); process.exit(0); }
  startJobs();
  await new Promise((ok, no) => { server.once('error', no); server.listen(PORT, () => { console.log('Sparta Skate berjalan di port ' + PORT + (USE_MEMORY ? ' (penyimpanan MEMORI - hanya uji coba)' : '')); ok(); }); });
}
module.exports = { start, PORT };
