// Đăng nhập BO bán tự động rồi ghi playwright/.auth/session.txt, thay cho việc copy localStorage từ DevTools:
//   npm run login
//
//   1. Mở Chrome bình thường ở trang /login (hồ sơ riêng playwright/.auth/chrome-profile, không đụng Chrome bạn đang dùng).
//   2. BẠN nhập tài khoản, bấm Login, qua captcha. Tới màn nhập mã 2FA thì ĐÓNG cửa sổ. (Cho Chrome lưu mật khẩu thì lần sau được điền sẵn.)
//   3. Script mở lại đúng hồ sơ đó: tự nhập mã 2FA (secret trong .env, xem otp.js), chờ vào trang chủ, lưu session.txt rồi đóng.
//
// Trong bước 2 không có script nào nối vào Chrome: captcha do người dùng tự qua, như khi đăng nhập hằng ngày.
// Backend chỉ cho 1 phiên / tài khoản: đăng nhập ở đây sẽ thoát mọi phiên khác của tài khoản đó, kể cả lượt test đang chạy.
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env"), quiet: true });
const { chromium } = require("@playwright/test");
const { nextOtp } = require("./otp");
const { readTokens, saveSession, tokenExpiry } = require("./session");

const ORIGIN = `https://${process.env.BO_DOMAIN || "dev-bo.royaledge.io"}`;
const PROFILE_DIR = path.resolve(__dirname, "../../playwright/.auth/chrome-profile");
const TIMEOUT_MS = 5 * 60_000; // cho bước 3, kể cả khi phải nhập tay mã 2FA

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const time = (ms) => new Date(ms).toLocaleTimeString("vi-VN");

function chromePath() {
  const found = [
    process.env.CHROME_PATH,
    ...[process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].map((dir) => dir && path.join(dir, "Google/Chrome/Application/chrome.exe")),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
  ].find((file) => file && fs.existsSync(file));
  if (!found) throw new Error("Không tìm thấy Google Chrome. Đặt CHROME_PATH=<đường dẫn chrome.exe> trong .env.");
  return found;
}

// Xoá phiên của lần trước để app luôn hiện form đăng nhập; mật khẩu Chrome đã lưu vẫn còn
function clearOldSession() {
  try {
    for (const dir of ["Local Storage", "Session Storage", "Sessions"]) fs.rmSync(path.join(PROFILE_DIR, "Default", dir), { recursive: true, force: true });
  } catch {
    throw new Error("Cửa sổ Chrome của lần npm run login trước vẫn đang mở. Đóng cửa sổ đó rồi chạy lại.");
  }
}

// Bước 2: chờ người dùng đăng nhập rồi đóng cửa sổ
function loginByHand() {
  console.log(`Đang mở Chrome ở ${ORIGIN}/login (mọi phiên khác của tài khoản sẽ bị thoát khi bạn đăng nhập)`);
  console.log("→ Nhập tài khoản, bấm Login, qua captcha. Thấy màn nhập mã 2FA thì ĐÓNG cửa sổ Chrome, không cần nhập mã.");
  return new Promise((resolve, reject) => {
    spawn(chromePath(), [`--user-data-dir=${PROFILE_DIR}`, "--no-first-run", "--no-default-browser-check", `${ORIGIN}/login`], { stdio: "ignore" })
      .on("error", reject)
      .on("exit", resolve);
  });
}

async function enterOtp(page) {
  try {
    const otp = await nextOtp();
    await page.locator("#otp").fill(otp);
    const reply = page.waitForResponse((r) => /\/auth\/verifyOtp(\?|$)/.test(r.url()) && r.request().method() === "POST");
    reply.catch(() => {}); // click lỗi thì không còn ai chờ reply
    await page.locator('button[type="submit"]').click();
    const { status, messageCode } = await (await reply).json();
    if (status !== "success") throw new Error(`server trả về ${messageCode}`);
    console.log("✔ Đã nhập mã 2FA.");
  } catch (e) {
    // Không tự thử lại để tránh khoá tài khoản
    console.log(`⚠ Không tự nhập được mã 2FA (${e.message}). Hãy nhập tay trong cửa sổ đang mở.`);
  }
}

// localStorage của phiên đã đăng nhập xong; null nếu chưa. Còn key "-route" là app vẫn đang ở bước 2FA / đổi mật khẩu
async function finishedSession(page) {
  const { pathname, entries } = await page.evaluate(() => ({
    pathname: location.pathname,
    entries: Object.entries(localStorage).map(([name, value]) => ({ name, value })),
  }));
  const has = (key) => entries.some(({ name }) => name === key || name.endsWith(`-${key}`));
  return !pathname.startsWith("/login") && ["region", "ctoken", "rtoken", "sasEntityId", "userTimezone"].every(has) && !has("route") ? entries : null;
}

// Bước 3
async function finishLogin() {
  const context = await chromium.launchPersistentContext(PROFILE_DIR, { channel: "chrome", executablePath: process.env.CHROME_PATH, headless: false, viewport: null });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(ORIGIN); // app tự chuyển tới màn 2FA, hoặc trang chủ nếu người dùng đã tự nhập mã
    if (!(await page.evaluate(() => Object.keys(localStorage).some((key) => key.endsWith("-ctoken"))))) {
      throw new Error("Chưa đăng nhập (cửa sổ Chrome bị đóng trước khi tới màn 2FA). session.txt giữ nguyên, chạy lại: npm run login");
    }
    let otpEntered = false;
    const deadline = Date.now() + TIMEOUT_MS;
    for (;;) {
      if (!otpEntered && (await page.locator("#otp").isVisible())) {
        otpEntered = true;
        await enterOtp(page);
      }
      const entries = await finishedSession(page).catch((e) => {
        if (page.isClosed()) throw e;
        return null; // trang đang chuyển, thử lại
      });
      if (entries) return saveSession(entries);
      if (Date.now() > deadline) throw new Error("Quá thời gian chờ đăng nhập xong, session.txt giữ nguyên.");
      await sleep(500);
    }
  } finally {
    await context.close(); // KHÔNG logout: để cửa sổ mở thì khoảng 20 phút sau app tự logout và huỷ phiên
  }
}

async function main() {
  clearOldSession();
  await loginByHand();
  await finishLogin();
  console.log("✔ Đã lưu playwright/.auth/session.txt.");
  const tokens = readTokens();
  if (tokens) console.log(`  Phiên tự gia hạn khi chạy test, dùng được tới ${time(tokenExpiry(tokens.refreshToken))} ${new Date(tokenExpiry(tokens.refreshToken)).toLocaleDateString("vi-VN")}.`);
  else console.log("  Chưa bật tự gia hạn (kiểm tra BO_APP_KEY trong .env): phiên chỉ dùng được khoảng 1 giờ.");
  if (fs.existsSync(path.resolve(__dirname, "../../.continue.txt"))) console.log("  Lượt chạy trước còn dở, chạy tiếp: npm run continue");
}

main().catch((e) => {
  console.error(`✘ ${e.message}`);
  process.exitCode = 1;
});
