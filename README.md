# Athlete Report Card – Sparta Skate Probolinggo (Node.js + PostgreSQL)

Aplikasi yang sama dengan versi file tunggal, sekarang dengan **server (Node.js)**, **database PostgreSQL**, dan **login 2 peran**.

| Peran | Login | Menu |
|---|---|---|
| **Admin** | No. HP/WA + PIN | Semua menu (Dashboard, Atlet, Latihan Bebas, Absensi, Event, Champion, Tagihan, Pengeluaran, Pemasukan Lain, Laporan) + menu **Akun** |
| **Orang tua** | No. HP/WA + PIN | Dashboard, Atlet, Event, **Champion**, Tagihan, **Laporan** (hanya data anak sendiri) |

Akun orang tua otomatis terhubung ke atlet yang **No. HP Ortu**-nya sama dengan No. HP akun tersebut (format 08…, +62…, 62… dianggap sama).

## Isi folder
```
server.js            pintu masuk (jika gagal start, menampilkan penyebabnya di halaman, bukan 503 kosong)
app.js               server HTTP + API (tanpa framework, hanya modul bawaan Node + pg)
lib/config.js        pembacaan .env & pengaturan database yang tahan salah-ketik
lib/logic.js         login/PIN, filter data orang tua, aturan pendaftaran event & pembayaran
lib/store.js         penyimpanan PostgreSQL (dan penyimpanan memori untuk uji coba)
schema.sql           skema tabel (dibuat otomatis saat server start)
public/index.html    aplikasi (tampilan sama seperti sebelumnya)
public/boot.js       login, sinkron ke server, pembatasan menu per peran
test/api-test.js     uji API dasar (login, peran, event, pembayaran, berkas)
test/parent-entry-test.js  uji pengisian data anak oleh orang tua (draf, kirim, kunci)
.env.example         contoh pengaturan
```

## Pasang di hosting

Butuh: Node.js 18+ dan PostgreSQL.

1. **Buat database** PostgreSQL (mis. lewat cPanel / phpPgAdmin / `createdb sparta`) dan catat user, password, nama database.
2. **Upload** seluruh folder ini ke hosting, lalu jalankan `npm install --omit=dev` (hanya memasang `pg`).
3. **Buat file `.env`** (salin dari `.env.example`, isi **tanpa tanda kutip**):
   - `DB_HOST=127.0.0.1` (jangan `localhost`), `DB_PORT=5432`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`
   - `SESSION_SECRET=` teks acak panjang (jangan dibagikan)
   - `COOKIE_SECURE=true` jika memakai HTTPS (disarankan)
   - `BASE_PATH` boleh dikosongkan: alamat sub-folder seperti `https://domain.com/sparta/` dikenali otomatis. Isi (mis. `/sparta`) hanya bila Anda ingin memaksanya.
   - `ADMIN_HP` dan `ADMIN_PIN` = akun admin pertama (dipakai sekali saat tabel `users` masih kosong)
   - File `.env` diutamakan dibanding variabel di panel hosting. Cek koneksi database kapan saja dengan `npm run dbcheck`.
4. **Jalankan**: `node server.js` (di VPS: `pm2 start server.js --name sparta`). Di cPanel → *Setup Node.js App*: Application startup file = `server.js`, isi variabel lingkungan yang sama.
   - Jalankan **satu proses saja** (jangan mode cluster), karena penulisan data diserialkan di dalam satu proses.
5. **HTTPS**: letakkan di belakang Nginx/Apache atau fitur proxy hosting, dan pasang sertifikat (Let's Encrypt). Contoh Nginx:
   ```
   location / { proxy_pass http://127.0.0.1:3000; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto $scheme; client_max_body_size 30m; }
   ```
6. Buka situs, masuk sebagai admin, **ganti PIN** lewat tombol 🔑 di pojok kanan atas.


## Fitur tambahan (v2)

- **Cadangan otomatis:** tiap malam (`BACKUP_HOUR`, WIB) database diekspor ke folder `backups/`. Admin bisa membuat, mengunduh, dan memulihkan cadangan dari menu **Akun → 💾 Cadangan**. Memulihkan mengganti data saat ini.
- **Log aktivitas:** login, perubahan data, pengiriman orang tua, reset PIN, dan tindakan admin tercatat di **Akun → 🗒 Log aktivitas**.
- **Lupa PIN:** jika WhatsApp (Fonnte) aktif, orang tua menerima kode 6 digit (10 menit). Jika tidak, permintaan muncul untuk admin di **Akun → 🔑 Permintaan reset PIN**.
- **WhatsApp (Fonnte, opsional):** isi token di **Akun → ⚙ Pengaturan layanan**. Tanpa token, semua notifikasi tetap masuk ke dalam aplikasi. Pengingat tagihan, paket hampir habis, dan juara dikirim otomatis.
- **Kuitansi PDF:** tombol 🧾 Kuitansi di riwayat pembayaran lunas.
- **Izin / sakit / alpa:** tombol di kartu absen. Hanya status Hadir yang memakai kuota paket.
- **Pengumuman & jadwal per cabang:** admin menulis di Dashboard, orang tua hanya melihat pengumuman cabang anaknya dan pengumuman umum.
- **Pelatih:** akun dengan peran *Pelatih* dan satu/lebih cabang. Hanya melihat atlet cabangnya, mengisi absen dan penilaian, tanpa data keuangan atau kontak orang tua.
- **Calon member:** formulir publik `daftar.html` (bisa dibagikan sebagai link). Admin melihat daftar di **Akun → 🌱 Calon member** dan bisa menjadikannya atlet. Kuota per cabang diatur di server (daftar tunggu otomatis).
- **QRIS otomatis (opsional):** aktif bila admin mengisi Server Key Midtrans di pengaturan. Tagihan lunas otomatis saat webhook settlement valid.
- **Laporan keuangan:** menu Laporan (admin) menampilkan laba rugi 6 bulan, grafik, dan daftar tunggakan.
- **Aplikasi HP (PWA):** bisa ditambahkan ke layar utama dari browser. Kerangka aplikasi tetap bisa dibuka saat sinyal lemah. Data tidak pernah disimpan offline.

Catatan: fitur WhatsApp dan QRIS bergantung pada layanan pihak ketiga dan belum diuji dengan akun sungguhan. Lakukan uji satu kali di hosting sebelum dipakai.


## Notifikasi HP (Web Push) — admin & orang tua

- Setelah login, tekan **🔕 Aktifkan HP** di baris atas, lalu izinkan notifikasi. Notifikasi tetap masuk walaupun aplikasi ditutup.
- Admin menerima push untuk pendaftar baru, pembayaran menunggu verifikasi, data dari orang tua, dan permintaan reset PIN. Orang tua menerima push untuk pembayaran diterima/ditolak, juara, sertifikat, penilaian, paket, tagihan, dan pengumuman.
- Kunci VAPID dibuat otomatis saat server pertama kali jalan dan disimpan di database. **Tidak perlu `npm install` tambahan dan tidak ada variabel baru yang wajib diisi.**
- iPhone: push hanya berfungsi bila aplikasi sudah dipasang ke layar utama (Safari → Bagikan → Tambahkan ke Layar Utama), iOS 16.4 ke atas. Tombol 🔕 akan mengarahkan ke petunjuk pemasangan bila belum dipasang.
- Setiap akun dapat memiliki hingga 5 perangkat terdaftar. Langganan yang sudah tidak valid (410/404) dihapus otomatis.

## Memindahkan data dari versi lama (yang tersimpan di HP)

Data versi lama ada di penyimpanan browser HP, jadi dipindahkan lewat file cadangan:

1. **Di HP, buka versi lama dengan alamat/berkas yang sama seperti biasa** (data hanya terlihat dari tempat yang sama dengan saat data dibuat). Buka menu **Atlet** → **Unduh cadangan**. File `raport-atlet-TANGGAL.json` tersimpan (berisi atlet, event, juara, pembayaran, penjualan, stok, pengeluaran, foto, sertifikat, dan bukti transfer).
2. **Buka versi baru** (alamat hosting), masuk sebagai **admin**.
3. Menu **Atlet** → **Pulihkan** → pilih file JSON tadi → konfirmasi. Tunggu beberapa detik sampai data tersimpan ke server (file besar dengan banyak foto bisa memakan waktu).
4. Menu **Akun** → **Buat akun orang tua dari data atlet**.

Catatan: level lama (Beginner, Intermediate, Advance) otomatis menjadi Beginner A, Intermediate A, Advance A. Paket yang dibeli lebih dari sebulan lalu akan tampil "perlu perpanjang" sesuai aturan paket yang baru. Format cadangan lama (hanya daftar atlet, atau atlet + event) juga bisa dipulihkan.

## Orang tua mengisi data anak sendiri

Di akun orang tua, menu **Atlet** (dan Dashboard) punya tombol **➕ Tambah data atlet**.

1. **Isi bertahap.** Form berisi: foto atlet, nama, NIK (16 digit), tanggal lahir, cabang latihan, catatan, nama orang tua, serta unggah **akte kelahiran** dan **KTP** (PDF/foto, maks 10 MB). Tekan **💾 Simpan** setiap selesai mengisi; status menunjukkan "Ada perubahan yang belum disimpan" atau "Semua perubahan tersimpan". Boleh ditutup dan dilanjutkan di hari lain (data berstatus *Draf*). Pindah halaman dengan perubahan yang belum disimpan memunculkan peringatan.
2. **Tombol Kirim hanya muncul bila lengkap.** Bilah progres menunjukkan `n/8 data lengkap` dan item yang kurang. Setelah 8/8 lengkap **dan tersimpan**, muncul **📤 Kirim Data Ke Admin**.
3. **Setelah dikirim, data terkunci.** Orang tua tidak bisa mengubah atau menghapusnya; server juga menolak (kode 403). Hanya admin yang bisa mengubah.
4. **Admin:** Dashboard menampilkan kotak **📥 Data atlet baru dari orang tua** (Buka / ✔ Dicek). Di tab Data atlet ada kartu *Pengisian data oleh orang tua* dengan tombol **🔓 Buka kunci untuk orang tua** (orang tua bisa merevisi lagi) dan **🔒 Kunci**. Admin melengkapi level, paket, dan status seperti biasa lewat tombol Ubah.

Yang diatur server (tidak bisa dilewati dari browser): No. HP orang tua selalu mengikuti akun yang login; level, status, paket, absensi, dan penilaian tidak bisa diisi orang tua; pengiriman ditolak jika data belum lengkap atau file akte/KTP belum benar-benar terunggah; data atlet buatan admin (yang lama) tetap terkunci untuk orang tua kecuali admin membuka kuncinya.

## Cara memakai

- **Pindahkan data lama**: di aplikasi lama klik *Unduh cadangan*; di aplikasi baru (login admin) buka Atlet → *Pulihkan*. Semua data dan foto/bukti ikut tersimpan ke server.
- **Buat akun orang tua**: menu **Akun → ✨ Buat akun orang tua dari data atlet**. Sistem membuat satu akun per nomor HP ortu dengan PIN acak 6 angka, lalu menampilkan tombol kirim WhatsApp. PIN hanya tampil sekali (bisa direset kapan saja).
- **Orang tua** dapat: melihat data & rapor anak, melihat **Champion** (juara, medali, dan sertifikat PDF/gambar yang diunggah admin) per event, mengunduh **Laporan** anak (Penilaian & Progress, Absensi, Pembayaran dalam PDF) serta membuka rapor harian/bulanan, mendaftarkan anak ke event (centang mata lomba), melihat tagihan, dan membayar (upload bukti). Pembayaran masuk berstatus *Menunggu verifikasi*; **admin** yang menerima/menolak di menu Tagihan.
- Data yang dilihat orang tua selalu mengikuti pembaruan admin: halaman memeriksa perubahan tiap 20 detik dan memuat ulang otomatis bila ada data baru (tidak saat sedang mengetik).
- Ganti PIN sendiri: tombol 🔑. Keluar: tombol ⏻.

## Keamanan yang diterapkan di server
- PIN disimpan sebagai hash (scrypt), sesi memakai cookie HttpOnly + SameSite, batas 5 kali salah login per 15 menit per IP+nomor.
- Orang tua **hanya menerima data anak sendiri** (atlet, pembayaran, event, juara, tagihan barang). Stok, pengeluaran, laporan keuangan, dan data atlet lain tidak pernah dikirim ke orang tua.
- Berkas (foto, sertifikat, bukti) hanya bisa dibuka orang tua bila terkait dengan data anaknya sendiri; admin bisa membuka semuanya.
- Orang tua tidak bisa menulis data admin. Pendaftaran event dihitung ulang di server (harga dari daftar mata lomba, bukan dari kiriman browser), pembayaran dari orang tua selalu berstatus *menunggu*, dan hanya untuk anak sendiri.
- Penulisan admin memakai nomor versi per data: jika dua orang mengubah data yang sama, yang terlambat diminta memuat ulang (data tidak saling menimpa). Halaman juga memuat ulang otomatis bila ada perubahan dari pengguna lain dan Anda sedang tidak mengetik.

## Batasan yang perlu diketahui
- Hasil timer **SpeedSlalom** disimpan di browser perangkat yang dipakai; ringkasannya masuk ke data Latihan Bebas dan laporan (tersinkron ke server), tetapi data mentah aplikasinya tidak.
- Foto dan bukti pembayaran disimpan di tabel `files` (teks base64). Untuk ribuan foto, pertimbangkan penyimpanan berkas terpisah.
- Uji API (jalankan keduanya): `node test/api-test.js` dan `node test/parent-entry-test.js`, dengan server uji: `STORE=memory PORT=3111 SESSION_SECRET=uji-rahasia-1234567 ADMIN_HP=081234567890 ADMIN_PIN=123456 node server.js` lalu di terminal lain `node test/api-test.js`.

## Jika muncul 503 / aplikasi tidak mau jalan (cPanel)

1. **Buka alamat situs.** Jika aplikasi gagal start karena modul/berkas hilang, database salah, atau pengaturan kurang, halaman akan menampilkan **Penyebab** dan **Saran** (juga tercatat di `logs/error.log`). Perbaiki sesuai saran lalu **Restart**. Setelah semuanya benar dan sudah rapi, Anda boleh mengisi `SHOW_ERRORS=false` agar pesan teknis tidak tampil ke publik.
2. Jika yang tampil tetap **503 polos dari hosting** (bukan halaman "Aplikasi belum bisa dijalankan"), berarti aplikasi sama sekali tidak terstart. Periksa di panel *Setup Node.js App*: *Application root* = folder yang berisi `server.js`, *Application startup file* = `server.js`, versi Node 18+, tombol **Run NPM Install** sudah dijalankan, dan **seluruh isi folder** (termasuk `lib/` dan `public/`) sudah terunggah.
3. Pesan **"Cannot convert undefined or null to object"** di layar login berarti alamat API tidak terarah ke aplikasi (server membalas halaman HTML). Versi ini mendeteksi sub-alamat otomatis; bila masih terjadi, isi `BASE_PATH=/sparta` dan Restart.
4. Rincian pesan yang umum:

| Pesan di log | Penyebab dan solusi |
|---|---|
| `no pg_hba.conf entry for host "::1"` | `localhost` diterjemahkan ke IPv6. Pakai `DB_HOST=127.0.0.1` (server kini otomatis mengubah `localhost` menjadi 127.0.0.1). Pastikan user sudah ditambahkan ke database dengan semua hak akses (cPanel → PostgreSQL Databases → *Add User To Database*). Jika hosting mewajibkan SSL, isi `DATABASE_SSL=true`. |
| `user ""nama"` (ada tanda kutip pada nama user) | Nilai pengaturan ditulis dengan tanda kutip. Server sekarang membuang kutip otomatis, tetapi tetap tulis tanpa kutip. |
| `eval: unexpected EOF while looking for matching` | Variabel lingkungan di panel *Setup Node.js App* berisi tanda kutip atau karakter khusus (`" ' $ \` `). **Hapus semua variabel di panel itu** dan isi lewat file `.env`. Gunakan password database tanpa karakter khusus. |
| `password authentication failed` | User atau password database salah. |
| `database ... does not exist` | `DB_NAME` salah (di cPanel biasanya berawalan nama akun, mis. `akun_sparta`). |

Setelah mengubah `.env`, **Restart** aplikasi di panel Node.js. Jalankan `npm run dbcheck` di terminal untuk melihat pesan kesalahan koneksi yang lebih jelas.
