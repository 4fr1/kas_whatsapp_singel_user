# Automated Bookkeeping Bot (WhatsApp + Google Apps Script + Gemini AI)

Prototype (Proof of Concept / MVP) sistem pencatatan keuangan otomatis berbasis chat WhatsApp. Proyek ini dibangun dengan arsitektur *zero-cost* (free tier) untuk menguji integrasi API AI dalam menormalisasi teks bebas menjadi data terstruktur.

## Arsitektur & Teknologi
- **Google Apps Script (JavaScript):** Berfungsi sebagai *webhook endpoint* dan orkestrasi logika backend.
- **Fonnte API:** Gateway WhatsApp untuk menerima pesan masuk dan mengirim balasan otomatis.
- **Google Gemini API:** Digunakan untuk *parsing* bahasa alami, koreksi *typo*, serta kategorisasi transaksi (Debit/Kredit).
- **Google Sheets:** Basis data ringan untuk penyimpanan riwayat transaksi dan rekapitulasi.

## Alur Kerja (Workflow)
1. Pengguna mengirim pesan transaksi dalam bahasa bebas melalui WhatsApp (contoh: `bli bhan bku 150rb`).
2. Fonnte meneruskan pesan ke *webhook* Google Apps Script (`doPost`).
3. Google Apps Script memvalidasi nomor pengirim (*single-user whitelist* untuk keamanan akses).
4. Teks dikirim ke **Google Gemini API** dengan instruksi (*prompt*) terstruktur untuk mengoreksi *typo*, mengekstrak nominal, dan mengklasifikasikan jenis transaksi.
5. Output divalidasi lalu disimpan ke baris baru di Google Sheets, dan bot mengirim pesan konfirmasi ke pengguna.

## Fokus Implementasi
- **Normalisasi Data & Prompt Engineering:** Mengubah input teks tidak baku (*typo*/singkatan) menjadi data rapi dan konsisten sebelum masuk ke tabel.
- **Kontrol Akses Dasar:** Pembatasan satu nomor pengguna (*whitelist*) untuk memastikan hanya nomor terdaftar yang dapat memicu pencatatan.
- **Efisiensi Biaya:** Seluruh komponen dijalankan pada layanan gratis (*free tier*) sebagai *testbed* pengembangan sebelum diintegrasikan ke sistem skala produksi.

## Catatan
Versi ini merupakan *single-user prototype* untuk keperluan pengujian dan eksplorasi integrasi AI API.

