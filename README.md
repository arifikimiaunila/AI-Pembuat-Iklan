# AI Pembuat Iklan

Proyek ini menjalankan agen pembuatan iklan berbasis n8n, dengan:

- console web untuk memasukkan brief dan mengunggah foto produk;
- upload foto terpisah untuk jalur web dan Telegram;
- workflow n8n untuk pemrosesan gambar, pembuatan prompt/naskah, generate video, dan pengiriman hasil;
- VirusTotal sebagai pemeriksaan keamanan file;
- Node.js `capstone` sebagai API/console;
- nginx sebagai reverse proxy untuk console, upload, webhook n8n, dan dashboard n8n;
- Docker Compose untuk menjalankan seluruh stack.

Nama domain/IP dan webhook yang ada di repositori adalah contoh konfigurasi deployment. Sesuaikan dengan domain, VPS, dan akun layanan Anda sebelum dipakai.

## Alur singkat

1. Pengguna membuka console web dan mengisi nama produk, brief, gaya video, durasi, serta foto.
2. Foto jalur web diunggah melalui upload service.
3. API capstone memvalidasi data dan meneruskan brief ke webhook n8n.
4. Workflow n8n memproses foto, menjalankan pemeriksaan VirusTotal, membuat prompt/naskah dengan model AI, lalu meneruskan proses pembuatan video ke layanan terkait.
5. Hasil dapat diunduh lewat browser atau dikirim ke Telegram, tergantung jalur yang dipilih.

Jalur web dan Telegram harus konsisten. Jalur Telegram memerlukan `chat_id`; jalur web memerlukan URL foto hasil upload dari upload service.

## Komponen

| Komponen | Lokasi/layanan | Peran |
|---|---|---|
| Console/API | `mock-api/server.js` dan `mock-api/console.*` | Menyajikan console, validasi brief, job in-memory, serta endpoint `/api/*` |
| Upload foto | `mock-api/upload-server.js` | Menerima foto ke folder upload |
| Orkestrasi AI | `AI Utama.json` | Workflow utama n8n |
| Setup checker | `aien-setup-check.json` | Workflow pemeriksaan setup |
| Error watcher | `Error Watcher.json` | Workflow notifikasi error Telegram |
| Reverse proxy | `nginx/` | Routing HTTPS/HTTP, upload, webhook, dan dashboard n8n |
| Container | `compose.yaml` | Menjalankan n8n, runner, console, upload, dan nginx |

## Prasyarat

- Docker Engine dan Docker Compose plugin.
- Domain yang mengarah ke server jika memakai HTTPS publik.
- Port yang dibutuhkan terbuka: `80`, `443`, dan `5680` sesuai konfigurasi nginx.
- Akun/credential untuk layanan yang dipakai workflow, misalnya:
  - model AI/Gemini atau OpenAI;
  - Google Veo atau layanan generate video lain;
  - VirusTotal;
  - Telegram Bot.

ID credential yang tersimpan di file workflow n8n bersifat deployment-spesifik. Setelah mengimpor workflow, hubungkan kembali node yang membutuhkan credential dengan akun milik Anda.

## Struktur proyek

```text
.
├── AI Utama.json
├── aien-setup-check.json
├── Error Watcher.json
├── compose.yaml
├── .env.example
├── Dockerfile.n8n
├── Dockerfile.runners
├── mock-api/
│   ├── server.js
│   ├── upload-server.js
│   ├── console.html
│   └── console.js
├── nginx/
│   └── conf.d/
├── certbot/
├── install-ssl.sh
└── READMe.md
```

## Konfigurasi awal

1. Buat file environment:

   ```bash
   cp .env.example .env
   ```

2. Isi minimal variabel webhook pada `.env`:

   ```dotenv
   N8N_WEBHOOK_URL=https://domain-anda/webhook/<id-webhook-workflow>
   N8N_RUNNERS_AUTH_TOKEN=<token-rahasia-acak>
   ```

   `N8N_RUNNERS_AUTH_TOKEN` harus sama pada layanan n8n dan task-runners di Compose. Gunakan nilai acak yang kuat.

3. Ganti domain, IP, URL webhook, sertifikat, dan publikasi port yang masih menjadi milik konfigurasi lama.

   Periksa sekurang-kurangnya:

   - `compose.yaml`;
   - `nginx/conf.d/*.conf`;
   - `mock-api/server.js`;
   - `mock-api/upload-server.js`;
   - workflow n8n.

4. Jangan commit `.env`, credential, private key, atau token. Berkas `.env` sudah diabaikan oleh `.gitignore`.

> `N8N_WEBHOOK_URL` harus menunjuk ke webhook Production workflow utama yang mengelola brief/download. Gunakan URL `webhook-test` hanya saat workflow sedang diuji dari editor n8n.

## Menjalankan dengan Docker Compose

```bash
docker compose up --build -d
docker compose ps
```

Lihat log jika ada layanan yang gagal:

```bash
docker compose logs -n 200 n8n
docker compose logs -n 200 capstone
docker compose logs -n 200 nginx
```

Secara bawaan, konfigurasi proyek mengharapkan:

- console: `https://domain-anda/`;
- upload: `https://domain-anda/upload/...`;
- dashboard n8n: `https://domain-anda:5680/`;
- pintasan n8n: `https://domain-anda/n8n`;
- webhook n8n: `https://domain-anda/webhook/...`.

Untuk pengujian HTTP lokal/IP, port 80 dapat menyajikan console tanpa TLS. Konfigurasi n8n pada `compose.yaml` saat ini hardcoded ke domain/DNS HTTPS tertentu; ubah `N8N_HOST`, `N8N_PROTOCOL`, `WEBHOOK_URL`, dan variabel editor agar sesuai lingkungan Anda.

## Mengimpor dan mengaktifkan workflow

1. Buka dashboard n8n.
2. Impor `AI Utama.json`.
3. Impor `aien-setup-check.json` dan `Error Watcher.json` jika diperlukan.
4. Aktifkan workflow dan buka node webhook untuk mengonfirmasi/mendapatkan URL Production.
5. Isi nilai `N8N_WEBHOOK_URL` di `.env` dengan URL Production yang relevan.
6. Hubungkan ulang semua credential milik Anda:
   - Telegram;
   - VirusTotal;
   - Gemini/OpenAI;
   - layanan generate video;
   - layanan lain yang terpasang pada node HTTP atau AI.
7. Jalankan kembali `docker compose up -d` setelah mengubah `.env` agar container capstone membaca konfigurasi baru.

Workflow utama berisi node untuk:

- menerima webhook web dan Telegram;
- normalisasi foto/path;
- pemeriksaan VirusTotal;
- pembuatan prompt video;
- pemanggilan model AI dan layanan video;
- pengecekan status;
- unduh/pengiriman video;
- penghapusan file.

Nama node dan integrasi dapat berubah saat workflow diedit. Periksa node aktif, URL webhook, dan ekspresi n8n setelah impor.

## Endpoint API capstone

Endpoint utama disediakan oleh `mock-api/server.js`. Contoh penggunaan:

```http
POST /api/brief
Content-Type: application/json
```

Contoh brief minimal jalur web:

```json
{
  "action": "brief",
  "productName": "Nama Produk",
  "brief": "Deskripsi singkat produk",
  "gaya_video": "cinematic",
  "duration": 30,
  "uploadJalur": "web",
  "imageUrls": [
    "https://domain-anda/upload/uploads/TOKEN/foto1.jpg"
  ]
}
```

Endpoint lain yang digunakan oleh console/workflow antara lain:

- `GET /api/health`;
- `GET /api/jobs`;
- `POST /api/brief`;
- `POST /api/brief` dengan `action: "download"` untuk unduh video web;
- `POST /api/brief` dengan `action: "download_telegram"` untuk kirim video Telegram.

Unduh/download hanya menggunakan POST pada jalur yang didesain saat ini.

## Jalur upload

Upload web:

```text
POST /upload/uploads/<token>
```

Upload Telegram:

```text
POST /upload/uploads/telegram/<token>
```

Untuk jalur Telegram, payload/brief harus memiliki `chat_id` numerik valid. Folder penyimpanan dipisahkan agar tidak bercampur antara jalur web dan Telegram.

## HTTPS dan sertifikat

Untuk deployment domain publik, service `certbot` dan konfigurasi nginx/certbot disediakan. Pastikan DNS domain mengarah ke VPS dan port HTTP tersedia untuk challenge sebelum menerbitkan sertifikat.

Jika belum punya sertifikat produksi, stack nginx dapat memakai sertifikat self-signed yang dibuat `n8n-cert`. Browser mungkin menampilkan peringatan sampai sertifikat produksi dipasang.

Gunakan [install-ssl.sh](./install-ssl.sh) sebagai panduan/skrip bantuan deployment SSL yang sesuai lingkungan VPS Anda, dan tinjau skrip tersebut sebelum dijalankan.

## Keamanan

- Jangan commit `.env`, API key, bot token, private key, atau hasil ekspor credential n8n.
- Putar ulang semua secret yang pernah tersimpan atau terlihat pada file/log deployment.
- Batasi dashboard n8n dan webhook dengan firewall/TLS/autentikasi yang sesuai.
- Lindungi upload dari ukuran, tipe, dan volume file yang tidak diinginkan.
- Jangan mengandalkan penghapusan file sebagai satu-satunya kontrol retensi data.
- Brief dan workflow saat ini memiliki guardrails dasar untuk klaim tertentu; tetap lakukan review untuk kebutuhan hukum, iklan berbayar, hak cipta, dan privasi.

## Pemeriksaan dan troubleshooting

### Console tidak bisa diakses

- Jalankan `docker compose ps`.
- Pastikan layanan `nginx` dan `capstone` berjalan.
- Periksa log:

  ```bash
  docker compose logs -n 200 nginx capstone
  ```

### n8n tidak dapat dihubungi dari console

- Pastikan `N8N_WEBHOOK_URL` sudah diisi dan workflow aktif.
- Pastikan URL memakai `/webhook/<id>` atau `/webhook-test/<id>` yang benar.
- Periksa bahwa routing `/webhook/` pada nginx mengarah ke n8n.
- Jika mengubah domain, update variabel n8n pada `compose.yaml`.

### Upload gagal

- Pastikan `upload-foto` berjalan.
- Periksa batas/route nginx `client_max_body_size`.
- Pastikan URL foto web berupa URL publik hasil upload, bukan base64 atau path relatif.
- Periksa service `upload-foto` memiliki mount/volume yang dapat ditulis.

### Workflow gagal setelah impor

- Credential pada workflow tidak otomatis terbawa/valid lintas instance.
- Hubungkan ulang credential dan verifikasi nama node/endpoint API.
- Aktifkan workflow dan gunakan eksekusi n8n untuk melihat node yang gagal.
- Periksa credential dan variabel environment layanan AI/video/Telegram/VirusTotal.

### Video tidak ditemukan saat download

- Pastikan proses generate video telah menghasilkan/menyimpan video.
- Pastikan token dan status job konsisten.
- Jika mengandalkan forward ke n8n, pastikan n8n merespons dengan content type yang sesuai dan bukan 404/502.

## Pengembangan lokal

Untuk perubahan pada console/upload, edit berkas di `mock-api/`, lalu bangun ulang container yang memakai mount file:

```bash
docker compose up -d --build
docker compose restart capstone upload-foto
```

Untuk perubahan workflow, edit/import dari editor n8n lalu ekspor workflow kembali ke file JSON agar perubahan ikut tersimpan di repositori.

## Catatan

- Jobs disimpan in-memory pada `mock-api/server.js`; restart container dapat menghapus data job.
- Konfigurasi deployment saat ini memuat nama domain/IP dan beberapa ID/URL khusus. Tinjau sebelum dipublikasikan atau dipindahkan.
- Sebelum produksi, tentukan penyimpanan hasil yang permanen, mekanisme antrean, autentikasi, retensi file, dan observabilitas.
