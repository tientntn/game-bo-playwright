// OTP khi ghi dữ liệu (2FA Verification).
//
// Mỗi lần tải trang, app gọi POST auth/otp-policy để lấy danh sách API cần nhập OTP (role/create, house/update-status, user/create, download, ...).
// Bấm Save / Confirm / Export của 1 API trong danh sách thì app mở hộp thoại "2FA Verification" TRƯỚC khi gửi request, rồi gửi mã ở header X-OTP.
//
// 1) Test KHÔNG ghi dữ liệu thật (blockWrites, mockWrites): hộp thoại làm test kẹt trước khi có request để kiểm tra payload / response GIẢ.
//    -> trả về response thật của server nhưng danh sách API để TRỐNG. Đây KHÔNG phải cách vượt OTP: server vẫn tự kiểm tra OTP.
//
//      await page.route(/boapi/, (route) => {
//        const r = route.request();
//        if (isOtpPolicy(r)) return fulfillEmptyOtpPolicy(route);
//        ...
//
// 2) Test gửi request THẬT (Export, nhóm CRUD): tự gắn mã OTP thật, sinh từ secret 2FA của tài khoản test trong .env
//    (BO_OTP_SECRET, không có thì dùng API_OTP_SECRET). Chỉ dùng cho môi trường dev.
//
//      await attachOtp(page, ["download"]);   // trước khi mở trang; hoặc sau khi mở nếu trang đã dùng fulfillEmptyOtpPolicy
//      await reserveOtp(page);                // NGAY TRƯỚC mỗi lần bấm nút gửi request (1 lần giữ mã = 1 request)
//      await exportBtn(page).click();
//
//    - Server chỉ nhận mỗi mã 1 LẦN (gửi lại -> OTP_ALREADY_USED) và mã đổi mỗi 30s -> cả tài khoản chỉ gửi được khoảng 1 request / 30s.
//      reserveOtp giữ chỗ 1 mã (chung cho mọi worker) và chờ tới lượt TRƯỚC khi bấm, nên các timeout sau khi bấm không bị ảnh hưởng;
//      timeout của test được cộng thêm đúng thời gian chờ.
//    - Nhóm test ghi nhiều API mà chỉ vài API cần OTP: truyền tên API sắp gọi, vd reserveOtp(page, "currency/update"), để không tốn mã / thời gian chờ
//      cho API không cần OTP.
//    - Bấm mà không gọi reserveOtp trước: request bị chặn, không tới server. Test chỉ kiểm tra payload thì cứ để vậy (đỡ tốn 1 mã).
//    - Mã sai (INCORRECT_OTP): không gửi lại và dừng mọi test cần OTP của lần chạy này, tránh khoá tài khoản.
//    - Môi trường không yêu cầu OTP cho API đó: attachOtp / reserveOtp không làm gì, request đi thẳng.
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { test } = require("@playwright/test");
const { generateTotp } = require("../api/helpers/totp");

const STEP_MS = 30000;
const MIN_LEFT_MS = 8000; // mã hiện tại còn ít hơn chừng này thì dùng mã kế tiếp, tránh hết hạn giữa chừng
const STEP_MARGIN_MS = 1500; // chờ thêm sau lúc đổi mã, phòng đồng hồ máy chạy nhanh hơn server

const isOtpPolicy = (r) => r.method() === "POST" && /\/auth\/otp-policy(\?|$)/.test(r.url());

// Danh sách API cần OTP mà server THẬT trả về, theo từng page (dù response đưa cho app đã được làm trống)
const realEndpoints = new WeakMap();
// page -> { endpoints: API được phép gắn OTP, step: mã đang giữ }
const attached = new WeakMap();

// Test đã kết thúc / trang đã đóng trong lúc đang gọi: không phải lỗi
const isClosedError = (e) => /closed|test ended|disposed/i.test(e.message);

// Trả về policy thật nhưng bỏ các API thoả drop(endpoint)
async function fulfillPolicyWithout(route, drop) {
  try {
    const response = await route.fetch();
    const json = await response.json().catch(() => null);
    if (!json?.data?.endpoints) return await route.fulfill({ response });
    realEndpoints.set(route.request().frame().page(), json.data.endpoints);
    // Giữ nguyên version: app so version này với header của các response khác, lệch thì tải lại danh sách
    return await route.fulfill({ response, json: { ...json, data: { ...json.data, endpoints: json.data.endpoints.filter((x) => !drop(x)) } } });
  } catch (e) {
    if (!isClosedError(e)) throw e;
  }
}

const fulfillEmptyOtpPolicy = (route) => fulfillPolicyWithout(route, () => true);

// ----- Giữ chỗ mã OTP -----
const otpSecret = () => process.env.BO_OTP_SECRET || process.env.API_OTP_SECRET || "";
const currentStep = () => Math.floor(Date.now() / STEP_MS);

// Thư mục dùng chung cho mọi worker / lần chạy trên máy: mỗi file = 1 mã đã có người giữ. Tên thư mục chỉ chứa hash, không chứa secret
function slotDir() {
  const dir = path.join(os.tmpdir(), `bo-otp-${crypto.createHash("sha256").update(`bo-otp:${otpSecret()}`).digest("hex").slice(0, 12)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Các worker của cùng 1 lần chạy có chung tiến trình cha
const stopFile = () => path.join(slotDir(), `stop-${process.ppid}`);

function assertCanSend() {
  const domain = process.env.BO_DOMAIN || "dev-bo.royaledge.io";
  if (!/^dev-/i.test(domain)) throw new Error(`Tự gắn mã OTP chỉ dùng cho môi trường dev (BO_DOMAIN hiện tại: ${domain}).`);
  if (!otpSecret()) throw new Error("API này cần OTP nhưng .env chưa có BO_OTP_SECRET / API_OTP_SECRET (secret 2FA của tài khoản test).");
  if (fs.existsSync(stopFile())) {
    throw new Error("Server đã báo INCORRECT_OTP ở 1 test trước đó trong lần chạy này nên không gửi thêm mã (tránh khoá tài khoản). Kiểm tra secret 2FA trong .env có đúng tài khoản của session.txt không.");
  }
}

// Giữ mã sớm nhất chưa ai dùng (tạo file kiểu độc quyền nên 2 worker không bao giờ giữ trùng)
function claimStep() {
  const dir = slotDir();
  const now = currentStep();
  for (const f of fs.readdirSync(dir)) if (/^\d+$/.test(f) && Number(f) < now - 10) fs.rmSync(path.join(dir, f), { force: true });
  let step = (now + 1) * STEP_MS - Date.now() < MIN_LEFT_MS ? now + 1 : now;
  for (; ; step++) {
    try {
      fs.closeSync(fs.openSync(path.join(dir, String(step)), "wx"));
      return step;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
  }
}

const msUntil = (step) => (step <= currentStep() ? 0 : step * STEP_MS + STEP_MARGIN_MS - Date.now());
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 1 mã OTP chưa ai dùng, chờ tới lượt nếu cần. Dùng cho màn 2FA lúc đăng nhập (login.js)
async function nextOtp() {
  assertCanSend();
  await sleep(msUntil(claimStep()));
  return generateTotp(otpSecret());
}

const endpointOf = (url, endpoints) => endpoints.find((x) => new URL(url).pathname.endsWith(`/${x}`));

// endpoints: các API mà test này được phép gửi kèm OTP thật, vd ["role/create", "role/edit"]
async function attachOtp(page, endpoints) {
  const state = { endpoints, step: null };
  attached.set(page, state);

  await page.route(
    (url) => /boapi/.test(url.href) && (/\/auth\/otp-policy$/.test(url.pathname) || !!endpointOf(url.href, endpoints)),
    async (route) => {
      const r = route.request();
      if (isOtpPolicy(r)) return fulfillPolicyWithout(route, (x) => endpoints.includes(x));
      const endpoint = r.method() === "POST" && endpointOf(r.url(), endpoints);
      if (!endpoint || !(realEndpoints.get(page) ?? []).includes(endpoint)) return route.fallback();

      let step = state.step;
      state.step = null; // 1 lần giữ mã = 1 request
      if (step === null) return route.abort();
      try {
        for (let attempt = 1; ; attempt++) {
          if (step !== currentStep()) {
            // Mã đã giữ hết hạn (hoặc vừa bị báo đã dùng) -> giữ mã khác
            step = claimStep();
            await sleep(msUntil(step));
          }
          assertCanSend();
          const response = await route.fetch({ headers: { ...r.headers(), "x-otp": generateTotp(otpSecret()) }, timeout: 90000 });
          const code = (await response.json().catch(() => null))?.messageCode;
          if (code === "INCORRECT_OTP") fs.writeFileSync(stopFile(), "");
          // Mã đã bị dùng ngoài bộ test (vd vừa đăng nhập bằng app Authenticator): chờ mã sau, gửi lại đúng 1 lần
          if (code === "OTP_ALREADY_USED" && attempt === 1) {
            step = null;
            continue;
          }
          return await route.fulfill({ response });
        }
      } catch (e) {
        if (isClosedError(e)) return;
        await route.abort().catch(() => {});
        throw e;
      }
    },
  );
}

// Giữ 1 mã OTP cho request kế tiếp của page và chờ tới lượt. Gọi ngay trước khi bấm nút gửi request.
// endpoint: API sắp gọi (1 trong các API đã khai báo ở attachOtp); bỏ trống = bất kỳ API nào đã khai báo
async function reserveOtp(page, endpoint) {
  const state = attached.get(page);
  if (!state) throw new Error("reserveOtp: chưa gọi attachOtp(page, [...]) cho page này");
  if (endpoint && !state.endpoints.includes(endpoint)) throw new Error(`reserveOtp: "${endpoint}" chưa được khai báo trong attachOtp`);
  if (!(endpoint ? [endpoint] : state.endpoints).some((x) => (realEndpoints.get(page) ?? []).includes(x))) return; // môi trường không yêu cầu OTP
  assertCanSend();
  const step = claimStep();
  const wait = Math.max(0, msUntil(step));
  const info = test.info();
  if (info.timeout > 0) info.setTimeout(info.timeout + wait);
  await sleep(wait);
  assertCanSend();
  state.step = step;
}

module.exports = { isOtpPolicy, fulfillEmptyOtpPolicy, attachOtp, reserveOtp, nextOtp };
