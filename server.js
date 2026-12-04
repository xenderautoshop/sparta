'use strict';
// Pintu masuk. Bila aplikasi gagal start (modul hilang, database salah, dsb.), proses TIDAK dimatikan:
// halaman menampilkan penyebabnya supaya mudah diperbaiki, dan kesalahan dicatat di logs/error.log.
const http = require('http'), fs = require('fs'), path = require('path');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function logErr(err) {
  const line = '[' + new Date().toISOString() + '] ' + (err && err.stack || err) + '\n';
  console.error(line);
  try { fs.mkdirSync(path.join(__dirname, 'logs'), { recursive: true }); fs.appendFileSync(path.join(__dirname, 'logs', 'error.log'), line); } catch (e) {}
}
function fallback(err, port) {
  logErr(err);
  const showErr = String(process.env.SHOW_ERRORS || 'true').toLowerCase() !== 'false';
  const hint = (err && err.hint) || (/Cannot find module/.test(String(err && err.message)) ? 'Ada berkas/modul yang belum terunggah atau belum terpasang. Unggah ulang SELURUH isi folder (termasuk lib/ dan public/) lalu jalankan npm install --omit=dev.' : 'Lihat pesan di atas dan file logs/error.log.');
  http.createServer((req, res) => {
    res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Aplikasi belum siap</title>' +
      '<body style="font-family:system-ui;max-width:640px;margin:30px auto;padding:0 16px;line-height:1.5"><h2>Aplikasi belum bisa dijalankan</h2>' +
      (showErr ? '<p><b>Penyebab:</b></p><pre style="white-space:pre-wrap;background:#f4f4f4;padding:12px;border-radius:8px">' + esc((err && err.message) || err) + '</pre><p><b>Saran:</b> ' + esc(hint) + '</p>' : '<p>Hubungi administrator.</p>') +
      '<p style="color:#666;font-size:13px">Setelah memperbaiki, tekan Restart di panel Node.js. Halaman ini hilang otomatis saat aplikasi berhasil berjalan.</p></body>');
  }).listen(port, () => console.error('Mode diagnosa aktif di port ' + port));
}
process.on('unhandledRejection', logErr);
process.on('uncaughtException', logErr);

// baca PORT / SHOW_ERRORS dari .env tanpa bergantung pada modul lain
try { fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/).forEach((l) => { const m = l.match(/^\s*(PORT|SHOW_ERRORS)\s*=\s*["']?([^"'\s]*)/); if (m) process.env[m[1]] = m[2]; }); } catch (e) {}
const port = +process.env.PORT || 3000;
const checkOnly = process.argv.includes('--check');
const onFail = (e) => { if (checkOnly) { console.error('GAGAL: ' + ((e && e.message) || e) + '\n=> ' + ((e && e.hint) || '')); process.exit(1); } fallback(e, port); };
try { require('./app.js').start().catch(onFail); }
catch (e) { onFail(e); }
