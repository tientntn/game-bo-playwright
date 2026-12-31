// Nạp session từ playwright/.auth/session.txt thành storageState GỌN cho Playwright.
//
// session.txt là nguyên khối localStorage copy từ DevTools (mỗi dòng "KEY<TAB>VALUE") nên rất dài,
// phần lớn là rác không liên quan tới việc đăng nhập:
//   - iconify*        : cache icon của thư viện icon (vài KB)
//   - *_filter        : filter đã lưu của từng màn hình -> làm test phụ thuộc trạng thái cũ
//   - *_page_size     : số dòng/trang đã lưu của từng màn hình -> như trên
//   - sorter__*       : cách sắp xếp đã lưu của từng màn hình -> như trên (làm trang không mở với sort mặc định)
// Các key này bị loại bỏ; chỉ giữ lại các key đăng nhập (DEV-ctoken, DEV-rtoken, DEV-userId...).
//
// Dùng cho cả script của playwright-skill lẫn spec @playwright/test:
//   test.use({ storageState: buildStorageState() });
//
// File này do `npm run login` ghi (tests/helpers/login.js) và được cập nhật token mới mỗi khi gia hạn phiên (tests/helpers/session-renew.js).
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const SESSION_FILE = path.resolve(__dirname, "../../playwright/.auth/session.txt");

// Key bị loại bỏ (không dùng khi chạy test)
const DROP_KEYS = [/^iconify/i, /_filter$/i, /_page_size$/i, /^sorter__/i];

// Đọc toàn bộ cặp { name, value } trong session.txt (bỏ dòng trống / dòng thiếu giá trị)
function readSessionEntries(file = SESSION_FILE) {
  if (!fs.existsSync(file)) {
    throw new Error(`Không thấy ${file} - chạy: npm run login (hoặc copy localStorage từ DevTools > Application vào file này).`);
  }
  return fs
    .readFileSync(file, "utf-8")
    .split(/\r?\n/)
    .map((line) =>
      line
        .split(/\t+/)
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .filter((parts) => parts.length >= 2)
    .map(([name, value]) => ({ name, value }));
}

// Chỉ giữ key cần cho đăng nhập
function slimSessionEntries(file) {
  return readSessionEntries(file).filter(({ name }) => !DROP_KEYS.some((re) => re.test(name)));
}

// storageState dùng được cho browser.newContext({ storageState }) và test.use({ storageState })
function buildStorageState({ domain = process.env.BO_DOMAIN || "dev-bo.royaledge.io", file } = {}) {
  return {
    cookies: [],
    origins: [{ origin: `https://${domain}`, localStorage: slimSessionEntries(file) }],
  };
}

// Tiền tố key localStorage của app theo môi trường: dev-bo -> "DEV" (DEV-ctoken, DEV-appLang...), staging-bo -> "STAGING".
// Thứ tự: BO_STORAGE_PREFIX trong .env -> suy ra từ key "<PREFIX>-ctoken" trong session.txt (cùng môi trường với BO_DOMAIN)
// -> suy ra từ BO_DOMAIN ("staging-bo.xxx" -> "STAGING") -> "DEV".
function appStoragePrefix() {
  if (process.env.BO_STORAGE_PREFIX) return process.env.BO_STORAGE_PREFIX;
  try {
    for (const { name } of readSessionEntries()) {
      const m = /^(.+)-ctoken$/.exec(name);
      if (m) return m[1];
    }
  } catch {
    // không có session.txt -> thử suy ra từ domain bên dưới
  }
  const sub = (process.env.BO_DOMAIN || "dev-bo.royaledge.io").split(".")[0].replace(/-bo$/i, "");
  return (sub || "dev").toUpperCase();
}

// ----- Token trong session.txt -----
// App mã hoá localStorage bằng thư viện encrypt-storage = CryptoJS AES với mật khẩu: base64("Salted__" + salt 8 byte + dữ liệu AES-256-CBC),
// key và iv sinh từ mật khẩu + salt bằng MD5. Mật khẩu là VITE_APP_KEY của FE, đặt ở BO_APP_KEY trong .env.
function appCipher(create, salt) {
  let bytes = Buffer.alloc(0);
  for (let block = Buffer.alloc(0); bytes.length < 48; bytes = Buffer.concat([bytes, block])) {
    block = crypto.createHash("md5").update(Buffer.concat([block, Buffer.from(process.env.BO_APP_KEY), salt])).digest();
  }
  return create("aes-256-cbc", bytes.subarray(0, 32), bytes.subarray(32));
}

function decryptValue(value) {
  const data = Buffer.from(value, "base64");
  const decipher = appCipher(crypto.createDecipheriv, data.subarray(8, 16));
  return Buffer.concat([decipher.update(data.subarray(16)), decipher.final()]).toString("utf8");
}

function encryptValue(text) {
  const salt = crypto.randomBytes(8);
  const cipher = appCipher(crypto.createCipheriv, salt);
  return Buffer.concat([Buffer.from("Salted__"), salt, cipher.update(text, "utf8"), cipher.final()]).toString("base64");
}

// Lúc token hết hạn (ms), đọc từ chính token (JWT)
const tokenExpiry = (token) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).exp * 1000;

// { token, refreshToken } trong session.txt; null nếu chưa có BO_APP_KEY / chưa có session.txt / không giải mã được
let warned = false;
function readTokens() {
  if (!process.env.BO_APP_KEY || !fs.existsSync(SESSION_FILE)) return null;
  const values = new Map(readSessionEntries().map(({ name, value }) => [name, value]));
  const prefix = appStoragePrefix();
  try {
    const tokens = { token: decryptValue(values.get(`${prefix}-ctoken`)), refreshToken: decryptValue(values.get(`${prefix}-rtoken`)) };
    tokenExpiry(tokens.token); // không phải JWT -> sai khoá
    return tokens;
  } catch {
    if (!warned) console.log("⚠ Không đọc được token trong session.txt nên không tự gia hạn phiên được (thiếu token, hoặc BO_APP_KEY trong .env sai).");
    warned = true;
    return null;
  }
}

// Ghi file tạm rồi đổi tên, để worker khác không bao giờ đọc phải file đang ghi dở. Windows khoá file đang được đọc nên có thể phải thử lại
function writeSessionFile(text) {
  const tmp = `${SESSION_FILE}.tmp`;
  fs.mkdirSync(path.dirname(SESSION_FILE), { recursive: true });
  fs.writeFileSync(tmp, text);
  for (let attempt = 1; ; attempt++) {
    try {
      return fs.renameSync(tmp, SESSION_FILE);
    } catch (e) {
      if (attempt === 50 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

// Thay cặp token cũ (from) bằng cặp mới (to), giữ nguyên các dòng khác. Trả về cặp token đang có trong file.
// Trong lúc gia hạn mà session.txt đã được thay bằng phiên khác (vừa npm run login) thì giữ phiên đó, không ghi đè.
function saveTokens(from, to) {
  const current = readTokens();
  if (current && current.refreshToken !== from.refreshToken) return current;
  const prefix = appStoragePrefix();
  const values = { [`${prefix}-ctoken`]: to.token, [`${prefix}-rtoken`]: to.refreshToken };
  const lines = fs.readFileSync(SESSION_FILE, "utf-8").split(/\r?\n/);
  writeSessionFile(
    lines
      .map((line) => {
        const name = line.split("\t")[0].trim();
        return name in values ? `${name}\t${encryptValue(values[name])}` : line;
      })
      .join("\n"),
  );
  return to;
}

// Lưu nguyên localStorage của 1 phiên vừa đăng nhập ([{ name, value }]), bỏ các key không dùng
function saveSession(entries) {
  const lines = entries.filter(({ name }) => !DROP_KEYS.some((re) => re.test(name))).map(({ name, value }) => `${name}\t${value}`);
  writeSessionFile(`${lines.join("\n")}\n`);
}

module.exports = {
  readSessionEntries,
  slimSessionEntries,
  buildStorageState,
  appStoragePrefix,
  readTokens,
  saveTokens,
  saveSession,
  tokenExpiry,
  SESSION_FILE,
};
