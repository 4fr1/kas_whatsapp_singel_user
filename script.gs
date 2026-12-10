
/************************************************************
 * BUKU KAS WHATSAPP
 * Google Apps Script + Fonnte + OpenAI + Google Sheets
 *
 * Timezone: Asia/Jakarta
 * Currency: IDR
 ************************************************************/

/* =========================================================
   1. KONFIGURASI
   ========================================================= */

const CONFIG = {
  TIMEZONE: 'Asia/Jakarta',
  CURRENCY: 'IDR',

  GEMINI_MODEL: 'gemini-3.5-flash-lite',
  GEMINI_URL: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent', 
  FONNTE_URL: 'https://api.fonnte.com/send',
  SHEET_NAME: 'TRANSAKSI',
  LOG_SHEET: 'LOG',
  MAX_MESSAGE_LENGTH: 2000,
  CONFIDENCE_MIN: 0.70
};

/*
 * Isi Script Properties melalui fungsi setConfiguration().
 *
 * GEMINI_API_KEY
 * FONNTE_TOKEN
 * SPREADSHEET_ID
 * ALLOWED_NUMBERS
 */

/* =========================================================
   2. SETUP AWAL
   ========================================================= */

function setConfiguration() {
  const props = PropertiesService.getScriptProperties();

  props.setProperties({
    GEMINI_API_KEY:'TOKEN_API',
    FONNTE_TOKEN: 'WA_API',
    SPREADSHEET_ID: 'GOOGLE_SHEET',
    WEBHOOK_SECRET: 'YOUR_IMAGINE_SECRET',

    //Webhook fonte (jika dibutuhkan)
    //https://script.google.com/macros/s/DEPLOYMENT_ID/exec?key=WEBHOOK_SECRET
    // Gunakan nomor internasional tanpa tanda +
    // Bisa beberapa nomor, pisahkan dengan koma.
    ALLOWED_NUMBERS: 'NO_PENGGUNA'
  });

  Logger.log('Konfigurasi berhasil disimpan.');
}


function setupSheets() {
  const ss = getSpreadsheet();

  let sheet = ss.getSheetByName(CONFIG.SHEET_NAME);

  if (!sheet) {
    sheet = ss.insertSheet(CONFIG.SHEET_NAME);
  }

  const headers = [
    'ID',
    'Timestamp',
    'Tanggal',
    'Nomor WA',
    'Tipe',
    'Nominal',
    'Keterangan',
    'Kategori',
    'Pesan Asli',
    'Status',
    'Verifikasi'
  ];

  sheet.getRange(1, 1, 1, headers.length)
    .setValues([headers]);

  sheet.getRange('K2:K').setDataValidation(
  SpreadsheetApp.newDataValidation()
    .requireValueInList(['reported', 'verified'], true)
    .build()
  );

  sheet.setFrozenRows(1);
  sheet.getRange('B:B').setNumberFormat('dd/MM/yyyy HH:mm:ss');
  sheet.getRange('C:C').setNumberFormat('dd/MM/yyyy');
  sheet.getRange('F:F').setNumberFormat('"Rp" #,##0');

  sheet.autoResizeColumns(1, headers.length);

  let log = ss.getSheetByName(CONFIG.LOG_SHEET);

  if (!log) {
    log = ss.insertSheet(CONFIG.LOG_SHEET);
    log.appendRow([
      'Timestamp',
      'Nomor WA',
      'Pesan',
      'Status',
      'Detail'
    ]);
  }

  log.setFrozenRows(1);

  Logger.log('Sheet berhasil dibuat.');
} 
 
function getSpreadsheet() {
  const id = PropertiesService
    .getScriptProperties()
    .getProperty('SPREADSHEET_ID');

  if (!id) {
    throw new Error('SPREADSHEET_ID belum diatur.');
  }

  return SpreadsheetApp.openById(id);
}

function testGetConfig() {
  const keys = [
    'GEMINI_API_KEY',
    'FONNTE_TOKEN',
    'SPREADSHEET_ID',
    'WEBHOOK_SECRET',
    'ALLOWED_NUMBERS'
  ];

  const props = PropertiesService.getScriptProperties();

  keys.forEach(function(key) {
    const value = props.getProperty(key);

    if (value === null || value.trim() === '') {
      Logger.log(key + ' = KOSONG / BELUM DIATUR');
    } else {
      Logger.log(key + ' = ADA (panjang: ' + value.length + ')');
    }
  });
}
function getConfig(key) {
  const value = PropertiesService
    .getScriptProperties()
    .getProperty(key);

  if (!value ) {
    throw new Error('Konfigurasi belum diisi: ' + key);
  }

  return value;
}


/* =========================================================
   3. WEBHOOK FONNTE
   ========================================================= */

function doGet() {
  return jsonResponse({
    status: 'Online',
    app: 'Buku Kas WhatsApp ElCica',
    version: '1.2'
  });
}



function doPost(e) {
  let sender = '';
  let message = '';

  try {
    if (!e || !e.postData) {
      throw new Error('Request kosong.');
    }

    // 1. Validasi webhook
    const props = PropertiesService.getScriptProperties();
    const secret = props.getProperty('WEBHOOK_SECRET');

    if (!secret || !e.parameter || e.parameter.key !== secret) {
      return jsonResponse({ status: 'unauthorized' });
    }

    // 2. Baca pesan Fonnte
    let data = {};
    if (e.parameter && e.parameter.message) {
      data = e.parameter;
    } else {
      data = JSON.parse(e.postData.contents || '{}');
    }

    sender = normalizePhone(data.sender || data.from || data.phone || data.target || '');
    message = String(data.message || data.text || data.body || '').trim();
    const messageId = String(data.id || data.message_id || data.messageId || '');

    if (!sender || !message) {
      return jsonResponse({ status: 'ignored' });
    }

    if (message.length > CONFIG.MAX_MESSAGE_LENGTH) {
      sendWhatsApp(sender, 'Pesan terlalu panjang. Silakan kirim lebih singkat.');
      return jsonResponse({ status: 'ignored' });
    }

    if (!isAllowed(sender)) {
      logEvent(sender, message, 'BLOCKED', 'Nomor tidak diizinkan.');
      return jsonResponse({ status: 'blocked' });
    }

    // 3. Proses dengan lock (sekali saja)
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) {
      sendWhatsApp(sender, 'Sistem sedang sibuk. Silakan kirim ulang.');
      return jsonResponse({ status: 'busy' });
    }

    try {
      if (isDuplicate(sender, message, messageId)) {
        return jsonResponse({ status: 'duplicate' });
      } 

      if (handleCommand(sender, message)) {
        markMessageProcessed(sender, message, messageId);
        return jsonResponse({ status: 'command' });
      } 

      processMessage(sender, message);
      markMessageProcessed(sender, message, messageId);

      return jsonResponse({ status: 'success' });
    } finally {
      lock.releaseLock();
    }

  } catch (err) {
    console.error('ERROR doPost: ' + err.stack);
    

    try {
      logEvent(sender, message, 'ERROR', String(err));
    } catch (logErr) {
      console.error('ERROR LOG: ' + logErr);
    }

    if (sender && isAllowed(sender)) {
      try {
        //sendWhatsApp(sender, 'Maaf, terjadi kesalahan sistem: ' + String(err.message || err));
        sendWhatsApp(sender, 'Maaf, terjadi kesalahan sistem (doPost). Sudah dicatat.');
      } catch (sendErr) {
        console.error('ERROR WA: ' + sendErr);
      }
    }

    return jsonResponse({ status: 'error', message: String(err) });
  }
}



function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}


function normalizePhone(phone) {
  let p = String(phone || '').replace(/\D/g, '');

  if (p.startsWith('0')) {
    p = '62' + p.substring(1);
  }

  if (p.startsWith('8')) {
    p = '62' + p;
  }

  return p;
}


function isAllowed(phone) {
  const list = getConfig('ALLOWED_NUMBERS')
    .split(',')
    .map(x => normalizePhone(x.trim()));

  return list.includes(normalizePhone(phone));
}


/* =========================================================
   4. DUPLICATE PROTECTION
   ========================================================= */

function getMessageCacheKey(sender, message, messageId) {
  const raw = messageId
    ? sender + '|' + messageId
    : sender + '|' + message + '|' +
      Utilities.formatDate(
        new Date(),
        CONFIG.TIMEZONE,
        'yyyyMMddHHmm'
      );

  const hash = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    raw
  );

  return 'MSG_' + Utilities.base64EncodeWebSafe(hash);
}

function isDuplicate(sender, message, messageId) {
  const cache = CacheService.getScriptCache();
  const key = getMessageCacheKey(sender, message, messageId);

  return Boolean(cache.get(key));
}

function markMessageProcessed(sender, message, messageId) {
  const cache = CacheService.getScriptCache();
  const key = getMessageCacheKey(sender, message, messageId);

  cache.put(key, '1', 21600);
}


/* =========================================================
   5. PROSES PESAN UTAMA
   ========================================================= */

function processMessage(phone, message) {

  // Konfirmasi tindakan yang sedang menunggu.
  const pending = getPending(phone);

  if (pending) {
    const answer = message.trim().toLowerCase();

    if (['ya', 'iya', 'setuju', 'konfirmasi'].includes(answer)) {
      executePending(phone, pending);
      return;
    }

    if (['batal', 'tidak', 'cancel'].includes(answer)) {
      clearPending(phone);
      sendWhatsApp(phone, 'Tindakan dibatalkan. Tidak ada perubahan data.');
      return;
    }
  }

  const result = analyzeMessage(message);

  if (!result) {
    sendWhatsApp(phone, 'Maaf, saya belum memahami pesan tersebut. Coba ketik bantuan.');
    return;
  }

  switch (result.action) {

    case 'transaction':
      handleTransaction(phone, message, result);
      break;

    case 'balance':
      sendWhatsApp(phone, getBalanceText());
      break;

    case 'report':
      sendWhatsApp(phone, getReport(result.period));
      break;

    case 'list':
      sendWhatsApp(phone, getRecentTransactions());
      break;

    case 'edit_last':
      prepareEdit(phone, message, result);
      break;

    case 'delete_last':
      prepareDeleteLast(phone);
      break;

    case 'delete_id':
      prepareDeleteById(phone, result.transaction_id);
      break;

    case 'help':
      sendWhatsApp(phone, getHelp());
      break;

    default:
      sendWhatsApp(
        phone,
        result.reply || 'Pesan belum dipahami. Ketik bantuan untuk melihat perintah.'
      );
  }
}


/* =========================================================
   6. OPENAI - PEMAHAMAN BAHASA INDONESIA
   ========================================================= */

function analyzeMessage(message) {

  const today = Utilities.formatDate(
    new Date(),
    CONFIG.TIMEZONE,
    'yyyy-MM-dd'
  );

  const systemPrompt = `
Kamu adalah AI asisten buku kas pribadi Indonesia.

Tugas:
1. Memahami bahasa Indonesia sehari-hari.
2. Memperbaiki typo secara kontekstual.
3. Mengenali pemasukan dan pengeluaran.
4. Memahami nominal rupiah.
5. Mengerti singkatan seperti:
   50rb = 50000
   50k = 50000
   1jt = 1000000
   1,5 juta = 1500000
6. Memahami tanggal relatif.
7. Mengelompokkan kategori transaksi.

Tanggal hari ini: ${today}

Aturan:
- Pemasukan: gaji, bayaran, transfer masuk, bonus, penjualan, dll.
- Pengeluaran: makan, belanja, bensin, tagihan, dll.
- Jangan mengarang nominal.
- Jangan menganggap kata "transfer" otomatis pemasukan.
- Jika jenis transaksi atau nominal tidak jelas, gunakan unknown.
- Jangan mencatat jika pesan hanya pertanyaan.
- Jangan mengubah saldo.
- Tanggal default adalah tanggal hari ini.
- Jika pesan menyebut kemarin, gunakan tanggal kemarin.
- Untuk laporan, kenali hari ini, kemarin, minggu ini, bulan ini.
- Jika pengguna meminta edit transaksi terakhir, gunakan edit_last.
- Jika meminta hapus transaksi terakhir, gunakan delete_last.
- Jika meminta hapus dengan ID, gunakan delete_id.
- Jangan menjalankan tindakan hapus sendiri.
- Pesan "ya" hanya merupakan konfirmasi jika ada tindakan pending; aplikasi menangani konfirmasi tersebut.
- Jika pesan berisi aktivitas membeli, makan, minum,
  membayar, atau menggunakan jasa disertai nominal,
  tetapkan action = "transaction" dan type = "expense".
- Jika pesan berisi menerima uang, mendapatkan bayaran,
  gaji, bonus, atau pemasukan disertai nominal,
  tetapkan action = "transaction" dan type = "income".
- Pesan "Makan 5000" wajib dikenali sebagai transaksi
  pengeluaran kategori Makanan.
- Jangan gunakan action = "unknown" jika jenis transaksi
  dapat disimpulkan dari konteks.

Kategori:
Makanan, Transportasi, Belanja, Tagihan, Kesehatan,
Hiburan, Pendidikan, Rumah Tangga, Gaji, Freelance,
Bisnis, Investasi, Hadiah, Lainnya.

Contoh:
"abis makan 50000"
= pengeluaran 50000, Makanan

"dapat bayaran job freelance 500000"
= pemasukan 500000, Freelance

"beli bensin 30rb"
= pengeluaran 30000, Transportasi

"kemarin dapat gaji 5 juta"
= pemasukan 5000000

"saldo"
= balance

"rekap bulan ini"
= report

"lihat transaksi terakhir"
= list

"hapus terakhir"
= delete_last

"edit transaksi terakhir jadi 75000 untuk makan"
= edit_last

Balas hanya JSON yang valid.
`;

  
  const payload = {
    systemInstruction: {
      parts: [
        { text: systemPrompt }
      ]
    },

    contents: [
      {
        role: 'user',
        parts: [
          { text: String(message) }
        ]
      }
    ],

    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json'
    }
  };

  const response = UrlFetchApp.fetch(
    CONFIG.GEMINI_URL,
    {
      method: 'post',
      contentType: 'application/json',

      headers: {
        'x-goog-api-key': getConfig('GEMINI_API_KEY')
      },

      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    }
  );

  const status = response.getResponseCode();
  const body = response.getContentText();

  if (status < 200 || status >= 300) {
    throw new Error(
      'Gemini API error HTTP ' + status + ': ' +
      body.substring(0, 500)
    );
  }

  const api = JSON.parse(body);

  const parts =
    api.candidates &&
    api.candidates[0] &&
    api.candidates[0].content &&
    api.candidates[0].content.parts
      ? api.candidates[0].content.parts
      : [];

  const content = parts
    .map(part => part.text || '')
    .join('')
    .trim();

  if (!content) {
    throw new Error('Gemini tidak menghasilkan respons JSON.');
  }

  const cleanContent = content
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  let result;

  try {
    result = JSON.parse(cleanContent);
  } catch (err) {
    throw new Error(
      'Respons Gemini bukan JSON valid: ' +
      cleanContent.substring(0, 300)
    );
  }

  return normalizeAIResult(result);
 
}


function normalizeAIResult(r) {
  r = r || {};

  const ACTIONS = ['transaction','balance','report','list',
                   'edit_last','delete_last','delete_id','help','unknown'];
  const PERIODS = ['today','yesterday','week','month','all'];
  const KATEGORI = ['Makanan','Transportasi','Belanja','Tagihan','Kesehatan',
    'Hiburan','Pendidikan','Rumah Tangga','Gaji','Freelance','Bisnis',
    'Investasi','Hadiah','Lainnya'];

  const hariIni = Utilities.formatDate(
    new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd'
  );

  let action = String(r.action || '').toLowerCase().trim();
  if (!ACTIONS.includes(action)) action = 'unknown';

  let type = String(r.type || '').toLowerCase().trim();
  if (type !== 'income' && type !== 'expense') type = 'unknown';

  // FIX 1: amount string "25.000" jangan jadi 25
  let amount = null;
  if (typeof r.amount === 'number') {
    amount = r.amount;
  } else if (typeof r.amount === 'string') {
    const bersih = r.amount.replace(/[^\d]/g, '');
    amount = bersih ? Number(bersih) : null;
  }
  if (!Number.isFinite(amount) || amount <= 0) amount = null;

  const description = String(r.description || '').trim().substring(0, 150);

  let correctedByRule = false;
  if (action === 'unknown' && amount &&
      /\b(makan|minum|beli|belanja|bayar|bensin|parkir)\b/i.test(description)) {
    action = 'transaction';
    type = 'expense';
    correctedByRule = true;
  }

  // FIX 2: transaksi tanpa nominal / tanpa arah = tolak
  let alasan = '';
  if (action === 'transaction') {
    if (!amount) alasan = 'nominal tidak valid';
    else if (type === 'unknown') alasan = 'jenis transaksi tidak jelas';
    if (alasan) { action = 'unknown'; correctedByRule = false; }
  }

  // FIX 3: kategori disamakan
  const kategoriBersih = String(r.category || '').trim().toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\b\w/g, function (c) { return c.toUpperCase(); });
  const category = KATEGORI.includes(kategoriBersih) ? kategoriBersih : 'Lainnya';

  // FIX 4: tanggal kosong / ngawur -> hari ini
  let date = String(r.date || '').trim();
  const md = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!md || +md[2] < 1 || +md[2] > 12 || +md[3] < 1 || +md[3] > 31) {
    date = hariIni;
  }

  let period = String(r.period || '').toLowerCase().trim();
  if (!PERIODS.includes(period)) period = 'month';

  // FIX 5: confidence biar jujur
  let confidence = Number(r.confidence);
  if (!Number.isFinite(confidence)) confidence = 0;
  confidence = Math.max(0, Math.min(1, confidence));

  return {
    action: action,
    type: type,
    amount: amount,
    description: description,
    category: category,
    date: date,
    period: period,
    confidence: confidence,
    correctedByRule: correctedByRule,
    alasan: alasan,
    transaction_id: String(r.transaction_id || ''),
    reply: String(r.reply || '').substring(0, 500)
  };
}
// function normalizeAIResult(r) {
//   r = r || {};

//   const allowedActions = [
//     'transaction', 'balance', 'report', 'list',
//     'edit_last', 'delete_last', 'delete_id',
//     'help', 'unknown'
//   ];

//   let action = String(r.action || '').toLowerCase().trim();
//   let type = String(r.type || '').toLowerCase().trim();

//   const amount = Number(r.amount);

//   // Koreksi transaksi yang jelas tetapi salah dikenali AI
//   const description = String(r.description || '').trim();

//   let correctedByRule = false;

// if (
//   action === 'unknown' &&
//   Number.isFinite(amount) &&
//   amount > 0 &&
//   /\b(makan|minum|beli|belanja|bayar|bensin|parkir)\b/i.test(description)
// ) {
//   action = 'transaction';
//   type = 'expense';
//   correctedByRule = true;
// }

//   if (!allowedActions.includes(action)) {
//     action = 'unknown';
//   }

//   return {
//     action: action,

//     type: type === 'income' || type === 'expense'
//       ? type
//       : 'unknown',

//     amount: Number.isFinite(amount) && amount > 0
//       ? amount
//       : null,

//     description: description.substring(0, 150),
//     category: String(r.category || 'Lainnya').substring(0, 50),
//     date: String(r.date || ''),
//     confidence: (  r.action === 'transaction' &&  (r.type === 'income' || r.type === 'expense') &&  Number(r.amount) > 0 &&  String(r.description || '').trim() !== ''
// )  ? Math.max(0.90, Math.min(1, Number(r.confidence) || 0))  : Math.max(0, Math.min(1, Number(r.confidence) || 0)),    period: ['today', 'yesterday', 'week', 'month', 'all']      .includes(r.period) ? r.period : 'month',

//     transaction_id: String(r.transaction_id || ''),
//     reply: String(r.reply || '').substring(0, 500)
//   };
// }



/* =========================================================
   7. SIMPAN TRANSAKSI
   ========================================================= */

function handleTransaction(phone, originalMessage, r) {

  if (
    r.type === 'unknown' ||
    !r.amount ||
    !r.description ||
    r.confidence < CONFIG.CONFIDENCE_MIN
  ) {
    sendWhatsApp(
      phone,
      'Saya perlu memastikan transaksi ini.\n\n' +
      'Kirim ulang dengan nominal dan keterangan yang jelas.'
    );
    return;
  }

  if (
    !Number.isSafeInteger(r.amount) ||
    r.amount > 1000000000000
  ) {
    sendWhatsApp(phone, 'Nominal tidak valid.');
    return;
  }

  const date = parseTransactionDate(r.date);

  if (!date) {
    sendWhatsApp(phone, 'Tanggal transaksi tidak valid.');
    return;
  }

  const sheet = getSpreadsheet()
    .getSheetByName(CONFIG.SHEET_NAME);

  const id = Utilities.getUuid();

  sheet.appendRow([
    id,
    new Date(),
    date,
    phone,
    r.type,
    r.amount,
    r.description,
    r.category,
    originalMessage,
    'AKTIF',
    'reported'
  ]);

  const label = r.type === 'income'
    ? 'PEMASUKAN'
    : 'PENGELUARAN';

  const sign = r.type === 'income' ? '+' : '-';

  sendWhatsApp(
    phone,
    '✅ TRANSAKSI BERHASIL DICATAT\n\n' +
    label + '\n' +
    'Nominal: ' + sign + formatRupiah(r.amount) + '\n' +
    'Keterangan: ' + r.description + '\n' +
    'Kategori: ' + r.category + '\n' +
    'Tanggal: ' + formatDate(date) + '\n' +
    'ID: ' + id.substring(0, 8) + '\n\n' +
    getBalanceText()
  );

  logEvent(phone, originalMessage, 'SAVED', id);
}


 


function parseTransactionDate(value) {
  if (!value) return new Date();

  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);

  if (!match) return null;

  const date = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    12, 0, 0
  );

  if (
    date.getFullYear() !== Number(match[1]) ||
    date.getMonth() !== Number(match[2]) - 1 ||
    date.getDate() !== Number(match[3])
  ) {
    return null;
  }

  return date;
}


/* =========================================================
   8. SALDO
   ========================================================= */

function getBalance() {

  const sheet = getSpreadsheet().getSheetByName(CONFIG.SHEET_NAME);

  if (sheet.getLastRow() < 2) {
    return {
      income: 0,
      expense: 0,
      balance: 0
    };
  }

  const rows = sheet.getRange(
    2, 1, sheet.getLastRow() - 1, 10
  ).getValues();

  let income = 0;
  let expense = 0;

  rows.forEach(row => {

    if (row[9] !== 'AKTIF') return;

    const amount = Number(row[5]) || 0;

    if (row[4] === 'income') {
      income += amount;
    }

    if (row[4] === 'expense') {
      expense += amount;
    }

  });

  return {
    income,
    expense,
    balance: income - expense
  };
}


function getBalanceText() {

  const b = getBalance();

  return (
    '💰 RINGKASAN SALDO\n\n' +
    'Total pemasukan: ' + formatRupiah(b.income) + '\n' +
    'Total pengeluaran: ' + formatRupiah(b.expense) + '\n' +
    '━━━━━━━━━━━━━━\n' +
    'SALDO: ' + formatRupiah(b.balance)
  );
}


/* =========================================================
   9. LAPORAN
   ========================================================= */

function getReport(period) {

  const sheet = getSpreadsheet().getSheetByName(CONFIG.SHEET_NAME);

  if (sheet.getLastRow() < 2) {
    return 'Belum ada transaksi.';
  }

  const rows = sheet.getRange(
    2, 1, sheet.getLastRow() - 1, 10
  ).getValues();

  const now = new Date();

  const today = Utilities.formatDate(
    now, CONFIG.TIMEZONE, 'yyyy-MM-dd'
  );

  const yesterdayDate = new Date(now);
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);

  const yesterday = Utilities.formatDate(
    yesterdayDate, CONFIG.TIMEZONE, 'yyyy-MM-dd'
  );

  const currentMonth = Utilities.formatDate(
    now, CONFIG.TIMEZONE, 'yyyy-MM'
  );

  const weekStart = new Date(now);
  const day = weekStart.getDay();
  weekStart.setDate(weekStart.getDate() - ((day + 6) % 7));
  weekStart.setHours(0, 0, 0, 0);

  let income = 0;
  let expense = 0;
  let count = 0;
  const categories = {};

  rows.forEach(row => {

    if (row[9] !== 'AKTIF') return;

    const date = row[2] instanceof Date
      ? Utilities.formatDate(row[2], CONFIG.TIMEZONE, 'yyyy-MM-dd')
      : String(row[2]).substring(0, 10);

    let include = true;

    if (period === 'today') include = date === today;
    if (period === 'yesterday') include = date === yesterday;
    if (period === 'month') include = date.substring(0, 7) === currentMonth;

    if (period === 'week') {
      include = row[2] instanceof Date &&
        row[2] >= weekStart &&
        row[2] <= now;
    }

    if (!include) return;

    const amount = Number(row[5]) || 0;
    const category = String(row[7] || 'Lainnya');

    if (row[4] === 'income') {
      income += amount;
    } else if (row[4] === 'expense') {
      expense += amount;
      categories[category] = (categories[category] || 0) + amount;
    }

    count++;
  });

  const periodName = {
    today: 'HARI INI',
    yesterday: 'KEMARIN',
    week: 'MINGGU INI',
    month: 'BULAN INI',
    all: 'SEMUA TRANSAKSI'
  }[period] || 'BULAN INI';

  // Untuk periode all, hitung seluruh transaksi.
  if (period === 'all') {
    const b = getBalance();
    income = b.income;
    expense = b.expense;
  }

  let categoryText = '';

  Object.keys(categories)
    .sort((a, b) => categories[b] - categories[a])
    .forEach(k => {
      categoryText += '\n- ' + k + ': ' + formatRupiah(categories[k]);
    });

  return (
    '📊 REKAP ' + periodName + '\n\n' +
    'Jumlah transaksi: ' + count + '\n' +
    'Pemasukan: ' + formatRupiah(income) + '\n' +
    'Pengeluaran: ' + formatRupiah(expense) + '\n' +
    '━━━━━━━━━━━━━━\n' +
    'Selisih: ' + formatRupiah(income - expense) +
    (categoryText ? '\n\nPENGELUARAN PER KATEGORI:' + categoryText : '')
  );
}


/* =========================================================
   10. LIHAT TRANSAKSI
   ========================================================= */

function getRecentTransactions() {

  const sheet = getSpreadsheet().getSheetByName(CONFIG.SHEET_NAME);

  if (sheet.getLastRow() < 2) {
    return 'Belum ada transaksi.';
  }

  const rows = sheet.getRange(
    2, 1, sheet.getLastRow() - 1, 10
  ).getValues();

  const active = rows.filter(r => r[9] === 'AKTIF').slice(-10).reverse();

  if (!active.length) return 'Belum ada transaksi aktif.';

  let text = '📋 10 TRANSAKSI TERAKHIR\n\n';

  active.forEach((r, i) => {

    const sign = r[4] === 'income' ? '+' : '-';
    const type = r[4] === 'income' ? 'Masuk' : 'Keluar';

    text +=
      (i + 1) + '. ' + type + ' ' + sign + formatRupiah(r[5]) + '\n' +
      r[6] + ' (' + r[7] + ')\n' +
      'ID: ' + String(r[0]).substring(0, 8) + '\n\n';
  });

  return text;
}


/* =========================================================
   11. HAPUS TRANSAKSI
   ========================================================= */

function prepareDeleteLast(phone) {

  const row = findLastActiveRow();

  if (!row) {
    sendWhatsApp(phone, 'Tidak ada transaksi aktif yang dapat dihapus.');
    return;
  }

  const sheet = getSpreadsheet().getSheetByName(CONFIG.SHEET_NAME);
  const data = sheet.getRange(row, 1, 1, 10).getValues()[0];

  setPending(phone, {
    action: 'delete',
    row: row,
    id: data[0]
  });

  sendWhatsApp(
    phone,
    '⚠️ KONFIRMASI HAPUS TRANSAKSI\n\n' +
    data[6] + '\n' +
    formatRupiah(data[5]) + '\n\n' +
    'Ketik YA untuk menghapus.\n' +
    'Ketik BATAL untuk membatalkan.'
  );
}


function prepareDeleteById(phone, shortId) {

  const found = findTransaction(shortId);

  if (!found) {
    sendWhatsApp(phone, 'Transaksi dengan ID tersebut tidak ditemukan.');
    return;
  }

  setPending(phone, {
    action: 'delete',
    row: found.row,
    id: found.data[0]
  });

  sendWhatsApp(
    phone,
    'Konfirmasi penghapusan:\n\n' +
    found.data[6] + '\n' +
    formatRupiah(found.data[5]) + '\n\n' +
    'Ketik YA atau BATAL.'
  );
}


function findLastActiveRow() {

  const sheet = getSpreadsheet().getSheetByName(CONFIG.SHEET_NAME);

  for (let row = sheet.getLastRow(); row >= 2; row--) {
    const status = sheet.getRange(row, 10).getValue();

    if (status === 'AKTIF') return row;
  }

  return null;
}


/* =========================================================
   12. EDIT TRANSAKSI TERAKHIR
   ========================================================= */

function prepareEdit(phone, message, result) {

  const row = findLastActiveRow();

  if (!row) {
    sendWhatsApp(phone, 'Belum ada transaksi yang bisa diedit.');
    return;
  }

  if (
    !result.amount ||
    result.type === 'unknown' ||
    !result.description ||
    result.confidence < CONFIG.CONFIDENCE_MIN
  ) {
    sendWhatsApp(
      phone,
      'Untuk mengedit, sebutkan data baru dengan jelas.\n\n' +
      'Contoh: "Edit transaksi terakhir jadi pengeluaran 75000 untuk makan".'
    );
    return;
  }

  const sheet = getSpreadsheet().getSheetByName(CONFIG.SHEET_NAME);
  const old = sheet.getRange(row, 1, 1, 10).getValues()[0];

  setPending(phone, {
    action: 'edit',
    row: row,
    id: old[0],
    type: result.type,
    amount: result.amount,
    description: result.description,
    category: result.category,
    date: result.date
  });

  sendWhatsApp(
    phone,
    '✏️ KONFIRMASI EDIT TRANSAKSI\n\n' +
    'Data lama:\n' +
    old[6] + ' - ' + formatRupiah(old[5]) + '\n\n' +
    'Data baru:\n' +
    result.description + ' - ' + formatRupiah(result.amount) + '\n' +
    (result.type === 'income' ? 'Pemasukan' : 'Pengeluaran') +
    '\nKategori: ' + result.category + '\n\n' +
    'Ketik YA untuk mengubah.\n' +
    'Ketik BATAL untuk membatalkan.'
  );
}


function findTransaction(shortId) {

  if (!shortId) return null;

  const sheet = getSpreadsheet().getSheetByName(CONFIG.SHEET_NAME);

  if (sheet.getLastRow() < 2) return null;

  const rows = sheet.getRange(
    2, 1, sheet.getLastRow() - 1, 10
  ).getValues();

  const matches = [];

  rows.forEach((r, i) => {
    if (
      r[9] === 'AKTIF' &&
      String(r[0]).toLowerCase().startsWith(shortId.toLowerCase())
    ) {
      matches.push({
        row: i + 2,
        data: r
      });
    }
  });

  return matches.length === 1 ? matches[0] : null;
}


/* =========================================================
   13. EKSEKUSI KONFIRMASI
   ========================================================= */

function executePending(phone, pending) {

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {

    const sheet = getSpreadsheet().getSheetByName(CONFIG.SHEET_NAME);

    const current = sheet.getRange(
      pending.row, 1, 1, 10
    ).getValues()[0];

    // Pastikan baris belum berubah.
    if (
      current[0] !== pending.id ||
      current[9] !== 'AKTIF'
    ) {
      clearPending(phone);
      sendWhatsApp(phone, 'Transaksi sudah berubah atau tidak ditemukan. Silakan periksa kembali.');
      return;
    }

    if (pending.action === 'delete') {

      sheet.getRange(pending.row, 10).setValue('DIHAPUS');

      clearPending(phone);

      sendWhatsApp(
        phone,
        '🗑️ Transaksi berhasil dihapus.\n\n' +
        'Keterangan: ' + current[6] + '\n' +
        'Nominal: ' + formatRupiah(current[5]) + '\n\n' +
        getBalanceText()
      );

      return;
    }

    if (pending.action === 'edit') {
  const date = parseTransactionDate(pending.date);

    if (
      !Number.isSafeInteger(pending.amount) ||
      pending.amount <= 0 ||
      !date
    ) {
      clearPending(phone);
      sendWhatsApp(phone, 'Data edit tidak valid. Silakan ulangi.');
      return;
    }

    // [1] Pastikan barisnya masih transaksi yang sama
    const idDiBaris = sheet.getRange(pending.row, 1).getValue();
    if (idDiBaris !== current[0]) {
      clearPending(phone);
      sendWhatsApp(phone, 'Data sudah berubah. Silakan ulangi.');
      return;
    }

    // [2] Tulis perubahan
    sheet.getRange(pending.row, 3, 1, 6).setValues([[
      date,
      phone,
      pending.type,
      pending.amount,
      pending.description,
      pending.category
    ]]);

    // [3] Jejak edit + reset verifikasi
    sheet.getRange(pending.row, 9).setValue(current[8] + ' | EDIT');
    sheet.getRange(pending.row, 10).setValue('AKTIF');

    // [4] Catat ke Log
    logEvent(phone, current[8], 'EDIT', 'baris ' + pending.row);

    clearPending(phone);

    sendWhatsApp(
      phone,
      '✅ Transaksi berhasil diperbarui.\n\n' +
      pending.description + '\n' +
      formatRupiah(pending.amount) + '\n\n' +
      getBalanceText()
    );

    return;
  }

  } finally {
    // Pending dihapus pada masing-masing proses berhasil.
    lock.releaseLock();
  }
}


/* =========================================================
   14. PENYIMPANAN PENDING ACTION
   ========================================================= */

function pendingKey(phone) {
  return 'PENDING_' + phone;
}


function getPending(phone) {
  const value = PropertiesService
    .getScriptProperties()
    .getProperty(pendingKey(phone));

  return value ? JSON.parse(value) : null;
}


function setPending(phone, data) {
  PropertiesService.getScriptProperties().setProperty(
    pendingKey(phone),
    JSON.stringify(data)
  );
}


function clearPending(phone) {
  PropertiesService.getScriptProperties().deleteProperty(
    pendingKey(phone)
  );
}


/* =========================================================
   15. WHATSAPP FONNTE
   ========================================================= */

function sendWhatsApp(phone, message) {

  const token = getConfig('FONNTE_TOKEN');

  const response = UrlFetchApp.fetch(
    CONFIG.FONNTE_URL,
    {
      method: 'post',
      headers: {
        Authorization: token
      },
      payload: {
        target: phone,
        message: message
      },
      muteHttpExceptions: true
    }
  );

  const status = response.getResponseCode();
  const body = response.getContentText();

  if (status < 200 || status >= 300) {
    throw new Error('Fonnte error: ' + body.substring(0, 500));
  }

  const result = JSON.parse(body);

  if (result.status === false) {
    throw new Error('Fonnte gagal mengirim: ' + body);
  }

  return result;
}


/* =========================================================
   16. BANTUAN
   ========================================================= */

function getHelp() {

  return (
    '📚 BUKU KAS WHATSAPP\n\n' +
    'Kamu bisa mengetik dengan bahasa biasa.\n\n' +
    'CONTOH TRANSAKSI:\n' +
    '• Abis makan 50000\n' +
    '• Beli bensin 30rb\n' +
    '• Dapat gaji 5 juta\n' +
    '• Bayaran freelance 500rb\n\n' +
    'PERINTAH:\n' +
    '• saldo\n' +
    '• rekap hari ini\n' +
    '• rekap kemarin\n' +
    '• rekap minggu ini\n' +
    '• rekap bulan ini\n' +
    '• rekap semua\n' +
    '• transaksi terakhir\n' +
    '• hapus terakhir\n' +
    '• hapus ID transaksi\n' +
    '• edit transaksi terakhir jadi ...\n' +
    '• bantuan\n\n' +
    'Hapus dan edit selalu memerlukan konfirmasi.'
  );
}


/* =========================================================
   17. FORMAT RUPIAH
   ========================================================= */

function formatRupiah(value) {

  return 'Rp' + Math.round(Number(value) || 0)
    .toLocaleString('id-ID');
}


function formatDate(date) {

  return Utilities.formatDate(
    new Date(date),
    CONFIG.TIMEZONE,
    'dd/MM/yyyy'
  );
}


/* =========================================================
   18. LOG
   ========================================================= */

function logEvent(phone, message, status, detail) {

  try {

    const sheet = getSpreadsheet().getSheetByName(CONFIG.LOG_SHEET);

    if (!sheet) return;

    sheet.appendRow([
      new Date(),
      phone,
      message,
      status,
      detail
    ]);

  } catch (err) {
    console.error(err);
  }
}


/* =========================================================
   19. TEST KONEKSI
   ========================================================= */

function testOpenAI() {

  const result = analyzeMessage(
    'Abis makan siang 50000'
  );

  Logger.log(JSON.stringify(result));
}


function testFonnte() {

  const phone = normalizePhone(
    getConfig('ALLOWED_NUMBERS').split(',')[0]
  );

  sendWhatsApp(
    phone,
    'Tes koneksi Buku Kas WhatsApp berhasil.'
  );
}


function testDatabase() {

  const ss = getSpreadsheet();

  Logger.log('Nama spreadsheet: ' + ss.getName());

  Logger.log('Jumlah transaksi: ' +
    ss.getSheetByName(CONFIG.SHEET_NAME).getLastRow());
}

function testGeminiConnection() {
  const apiKey = getConfig('GEMINI_API_KEY');
 
const url = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent';
  const payload = {
    contents: [{
      parts: [{
        text: 'Balas dengan kata: KONEKSI BERHASIL'
      }]
    }]
  };

  const response = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'x-goog-api-key': apiKey
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });

  Logger.log('STATUS: ' + response.getResponseCode());
  Logger.log('BODY: ' + response.getContentText());
}

function testAnalyzeMessage() {
  const result = analyzeMessage('Makan 5000');

  Logger.log(
    JSON.stringify(result, null, 2)
  );
}

// Jarak edit (Levenshtein) — untuk mendeteksi typo
function jarakEdit(a, b) {
  const m = a.length, n = b.length;
  let prev = [];
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = cur;
  }
  return prev[n];
}


function handleCommand(sender, teks) {
  const t = String(teks || '')
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!t) return false;

  const kata = t.split(' ');

  // --- cek ---
  if (['cek', 'chek', 'cekk', 'ck', 'list'].includes(t)) {
    sendWhatsApp(sender, daftarBelumVerifikasi());
    return true;
  }

  // --- bantuan ---
  if (['bantuan', 'help', 'bantu', 'h'].includes(t)) {
    sendWhatsApp(sender,
      'Perintah:\n' +
      '• cek — transaksi belum diverifikasi\n' +
      '• verifikasi 12 — tandai baris 12\n' +
      '• saldo — saldo saat ini\n' +
      '• selain itu dicatat sebagai transaksi, contoh: jajan 25rb'
    );
    return true;
  }

  // --- verifikasi (toleran typo) ---
  const miripVerifikasi = kata.some(function (k) {
    if (k.length < 4) return false;
    return jarakEdit(k, 'verifikasi') <= 2 || 'verifikasi'.indexOf(k) === 0;
  });

  if (miripVerifikasi) {
    const angka = t.match(/\d+/);

    if (!angka) {
      sendWhatsApp(sender,
        'Sebutkan nomor barisnya. Contoh: verifikasi 12');
      return true;
    }

    sendWhatsApp(sender, tandaiVerifikasi(Number(angka[0]), sender));
    return true;
  }

  return false;
}

function daftarBelumVerifikasi() {
  const sheet = getSpreadsheet().getSheetByName(CONFIG.SHEET_NAME);
  const data = sheet.getDataRange().getValues();

  const belum = [];

  for (let i = 1; i < data.length; i++) {
    const row = data[i];

    if (!row[0]) continue;                                  // baris kosong
    if (String(row[9] || '').trim() === 'DIHAPUS') continue; // sudah dihapus
    if (String(row[10] || '').trim().toLowerCase() === 'verified') continue;

    const tgl = row[2] instanceof Date
      ? Utilities.formatDate(row[2], CONFIG.TIMEZONE, 'dd/MM')
      : String(row[2] || '');

    belum.push(
      (i + 1) + '. ' + tgl + ' ' + (row[7] || 'Lainnya') +
      ' ' + formatRupiah(row[5]) + ' — ' + (row[6] || '')
    );
  }

  if (belum.length === 0) {
    return 'Semua transaksi sudah diverifikasi. 👍';
  }

  const tampil = belum.slice(0, 15).join('\n');
  const sisa = belum.length > 15
    ? '\n\n... dan ' + (belum.length - 15) + ' lagi.'
    : '';

  return 'Belum diverifikasi (' + belum.length + '):\n\n' +
         tampil + sisa +
         '\n\nKetik: verifikasi <nomor baris>';
}


function tandaiVerifikasi(baris, sender) {
  if (!Number.isInteger(baris) || baris < 2) {
    return 'Nomor baris tidak valid. Ketik: verifikasi 12';
  }

  const sheet = getSpreadsheet().getSheetByName(CONFIG.SHEET_NAME);

  if (baris > sheet.getLastRow()) {
    return 'Baris ' + baris + ' tidak ada. Kirim "cek" untuk lihat daftar.';
  }

  const id = sheet.getRange(baris, 1).getValue();
  if (!id) {
    return 'Baris ' + baris + ' kosong. Kirim "cek" untuk lihat daftar.';
  }

  const status = String(sheet.getRange(baris, 10).getValue() || '').trim();
  if (status === 'DIHAPUS') {
    return 'Baris ' + baris + ' sudah dihapus.';
  }

  const verif = String(sheet.getRange(baris, 11).getValue() || '')
    .trim().toLowerCase();

  if (verif === 'verified') {
    return 'Baris ' + baris + ' sudah diverifikasi sebelumnya.';
  }

  sheet.getRange(baris, 11).setValue('verified');
  logEvent(sender || '', '', 'VERIFIKASI', 'baris ' + baris + ' id ' + id);

  return '✅ Baris ' + baris + ' ditandai terverifikasi.';
}

function testSaveTransaction() {
  const testPhone = 'TEST_ONLY';

  const testResult = {
    action: 'transaction',
    type: 'expense',
    amount: 5000,
    description: 'Makan',
    category: 'Makanan',
    date: Utilities.formatDate(
      new Date(),
      CONFIG.TIMEZONE,
      'yyyy-MM-dd'
    ),
    confidence: 0.90
  };

  handleTransaction(
    testPhone,
    'Makan 5000 (TES)',
    testResult
  );

  Logger.log('Tes penyimpanan selesai.');
}

 function testNormalize() {
  const kasus = [
    {action:'transaction', type:'expense', amount:25000,
     description:'kopi', category:'Makanan', date:'2026-12-10'},

    {action:'transaction', type:'expense', amount:"25.000",
     description:'kopi', category:'Makanan', date:'2026-12-10'},

    {action:'transaction', type:'pengeluaran', amount:25000,
     description:'kopi', category:'Makanan', date:'2026-12-10'},

    {action:'transaction', type:'expense', amount:25000,
     description:'kopi', category:'makanan ', date:'2026-12-10'},

    {action:'transaction', type:'expense', amount:25000,
     description:'kopi', category:'Makanan', date:''},

    {action:'transaction', type:'', amount:25000, description:'tes'},

    {action:'transaksi', type:'expense', amount:25000, description:'kopi'},

    {action:'transaction', type:'expense', amount:0, description:'kopi'}
  ];

  kasus.forEach(function(c, i) {
    const r = normalizeAIResult(c);
    Logger.log('#' + i + ' MASUK : ' + JSON.stringify(c));
    Logger.log('#' + i + ' KELUAR: ' + JSON.stringify(r));
  });
}
/* =========================================================
   SELESAI
   ========================================================= */

