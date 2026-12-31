// Gia hạn phiên đăng nhập DÙNG CHUNG cho mọi worker, để 1 lần đăng nhập (npm run login) chạy được nhiều giờ.
//
// Token sống khoảng 1 giờ. Hết hạn thì app gọi POST auth/refresh-token để lấy cặp token + refreshToken mới, và mỗi refreshToken chỉ dùng được
// 1 LẦN. Nếu để app tự làm trong từng test: token mới mất theo trang của test đó, mọi test sau dùng lại refreshToken cũ -> bị đẩy về /login.
//
// Ở đây chỉ 1 worker gia hạn, các worker khác dùng chung kết quả:
//   1. Mỗi token có 1 file status trong thư mục tạm. Worker đầu tiên tạo được file (status = processing) là worker đi gia hạn.
//   2. Worker khác thấy processing thì chờ, tối đa 30s.
//   3. Gia hạn xong: ghi token mới vào playwright/.auth/session.txt rồi đổi status = done; các worker đang chờ đọc lại session.txt.
//      Server từ chối: status = rejected, các worker khác không gọi lại (test báo "Bị chuyển về /login" như trước, xem continue-reporter.js).
//
// Được gọi ở 2 chỗ (tests/helpers/base-test.js): đầu mỗi test nếu token đã hết hạn, và ngay trong trang nếu token hết hạn giữa test.
// Chỉ gia hạn khi token ĐÃ hết hạn, không làm sớm: gia hạn sớm có thể huỷ token mà các worker khác còn đang dùng.
//
// Cần BO_APP_KEY trong .env (khoá app dùng để mã hoá localStorage). Không có thì tính năng này tắt, mọi thứ chạy như cũ.
// Chuỗi gia hạn có hạn chót tính từ lúc đăng nhập (đo ở dev: 12 giờ); quá hạn hoặc có người đăng nhập cùng tài khoản thì phải npm run login lại.
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { devices } = require("@playwright/test");
const { readSessionEntries, readTokens, saveTokens, tokenExpiry } = require("./session");

const WAIT_MS = 30_000; // worker khác chờ tối đa
const REQUEST_TIMEOUT_MS = 20_000; // phải nhỏ hơn WAIT_MS để worker đang chờ luôn nhận được kết quả
const CLOCK_SKEW_MS = 120_000; // server đã báo hết hạn: token còn dưới chừng này coi như hết hạn (đồng hồ máy lệch với server)
const MAX_TRIES = 3; // số lần thử trong 1 lần gọi, khi lỗi mạng / server lỗi tạm thời. Server từ chối phiên thì không thử lại
const RETRY_DELAY_MS = 1500;
const EXPIRED_FOR_MS = 10_000; // đầu test: token phải hết hạn được chừng này mới gia hạn. Đồng hồ máy chạy nhanh hơn server thì token vẫn còn được
// worker khác dùng, và gia hạn sẽ huỷ nó ngay. Test chờ hết khoảng này rồi mới mở trang, để không bắt trúng response TOKEN_EXPIRED
const TEMPORARY_ERROR = /UNKNOWN_ERROR|RATE_LIMIT|TOO_MANY/; // messageCode không có nghĩa là phiên đã hỏng

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const time = (ms) => new Date(ms).toLocaleTimeString("vi-VN");

class RejectedError extends Error {}

// ----- File status -----
const STATUS_DIR = path.join(os.tmpdir(), "bo-session-renew");

// Tên file chỉ chứa hash của token, không chứa token
function statusFile(token, attempt) {
  const hash = crypto.createHash("sha256").update(token).digest("hex").slice(0, 16);
  return path.join(STATUS_DIR, `${hash}-${attempt}.json`);
}

const setStatus = (file, status, flag = "w") => fs.writeFileSync(file, JSON.stringify(status), { flag });

function getStatus(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return { status: "processing" }; // đang được ghi dở
  }
}

// Tạo file kiểu độc quyền nên không bao giờ có 2 worker cùng gia hạn 1 token
function claim(file) {
  fs.mkdirSync(STATUS_DIR, { recursive: true });
  for (const name of fs.readdirSync(STATUS_DIR)) {
    const old = path.join(STATUS_DIR, name);
    if (Date.now() - (fs.statSync(old, { throwIfNoEntry: false })?.mtimeMs ?? 0) > 2 * 24 * 3600_000) fs.rmSync(old, { force: true });
  }
  try {
    setStatus(file, { status: "processing", pid: process.pid }, "wx");
    return true;
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    return false;
  }
}

// Lần thử đã hỏng: lỗi tạm thời, hoặc worker gia hạn bị tắt ngang nên kẹt ở processing. Phiên vẫn có thể còn tốt nên được thử tiếp
function isFailed(file) {
  const { status } = getStatus(file);
  return status === "error" || (status === "processing" && Date.now() - fs.statSync(file).birthtimeMs > WAIT_MS);
}

async function waitWhileProcessing(file) {
  while (getStatus(file).status === "processing" && !isFailed(file)) await sleep(200);
  return getStatus(file);
}

// ----- Gia hạn -----
async function requestNewTokens({ url, headers }, saved) {
  const response = await fetch(url, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json; charset=UTF-8", authorization: `Bearer ${saved.token}` },
    body: JSON.stringify({ traceId: crypto.randomUUID(), refreshToken: saved.refreshToken }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const json = await response.json().catch(() => null);
  const { token, refreshToken } = json?.data ?? {};
  if (["success", "SC_OK"].includes(json?.status) && token) return { token, refreshToken: refreshToken || saved.refreshToken };
  if (response.status >= 500 || !json?.messageCode || TEMPORARY_ERROR.test(json.messageCode)) throw new Error(json?.messageCode || `HTTP ${response.status}`);
  throw new RejectedError(json.messageCode);
}

// Trả về { token, refreshToken } còn hạn; ném RejectedError nếu phiên không gia hạn được nữa.
// request: { url, headers } của auth/refresh-token. marginMs: token mà server vừa báo hết hạn (header authorization) còn dưới chừng này thì coi như
// đã hết hạn. Chỉ áp dụng cho đúng token đó: session.txt đã có token khác còn hạn thì dùng luôn, gia hạn nữa sẽ huỷ token vừa mới
async function renew(request, marginMs) {
  const usedToken = request.headers.authorization?.replace(/^Bearer\s+/i, "");
  let reason = "";
  let tries = 0;
  // Mỗi lần thử 1 file status riêng (không xoá file cũ rồi tạo lại: 2 worker có thể cùng gia hạn)
  for (let attempt = 1; tries < MAX_TRIES; attempt++) {
    const saved = readTokens();
    if (!saved) throw new RejectedError("session.txt không có token");
    const margin = usedToken && usedToken !== saved.token ? 0 : marginMs;
    if (tokenExpiry(saved.token) - margin > Date.now()) return saved; // worker khác vừa gia hạn, hoặc user vừa đăng nhập lại

    const file = statusFile(saved.token, attempt);
    const claimed = claim(file);
    if (!claimed && isFailed(file)) continue; // lần thử hỏng từ trước, không tính
    if (tries++) await sleep(RETRY_DELAY_MS);
    if (claimed) {
      try {
        const current = saveTokens(saved, await requestNewTokens(request, saved));
        setStatus(file, { status: "done" });
        console.log(`🔄 Đã gia hạn phiên đăng nhập lúc ${time(Date.now())}, dùng tới ${time(tokenExpiry(current.token))} (đã ghi vào session.txt)`);
        return current;
      } catch (e) {
        reason = e.message;
        setStatus(file, { status: e instanceof RejectedError ? "rejected" : "error", reason });
        if (e instanceof RejectedError) {
          console.log(`⚠ Không gia hạn được phiên đăng nhập (${reason}). Đăng nhập lại: npm run login`);
          throw e;
        }
      }
    } else {
      const result = await waitWhileProcessing(file);
      if (result.status === "done") {
        const latest = readTokens();
        if (latest && tokenExpiry(latest.token) > Date.now()) return latest;
        throw new RejectedError("session.txt là bản cũ, mã gia hạn của nó đã được dùng"); // vd user dán lại session cũ
      }
      reason = result.reason || result.status;
      if (result.status === "rejected") throw new RejectedError(reason);
    }
  }
  console.log(`⚠ Chưa gia hạn được phiên đăng nhập (${reason}), test sau sẽ thử lại.`);
  throw new Error(reason);
}

// Các lần gia hạn đang chạy của worker này: phải chờ xong trước khi worker tắt, nếu không token mới bị mất
const running = new Set();
function renewSession(request, marginMs = 0) {
  const job = renew(request, marginMs);
  running.add(job);
  job.catch(() => {}).finally(() => running.delete(job));
  return job;
}
const renewDone = () => Promise.allSettled([...running]);

// ----- Đầu mỗi test: token trong session.txt đã hết hạn thì gia hạn trước khi mở trang -----
// Địa chỉ API: dev-bo.xxx -> https://dev-boapi.xxx/sas-web/net/api/v1 (đổi bằng BO_API_URL trong .env)
function apiRequest(endpoint, userAgent = devices["Desktop Chrome"].userAgent) {
  const domain = process.env.BO_DOMAIN || "dev-bo.royaledge.io";
  const base = process.env.BO_API_URL || `https://${domain.replace(/-bo\./, "-boapi.")}/sas-web/net/api/v1`;
  const origin = `https://${domain}`;
  const fingerprint = readSessionEntries().find((e) => e.name === "device-unique-signature")?.value;
  const headers = { "user-agent": userAgent, origin, referer: `${origin}/`, ...(fingerprint && { "browser-fingerprint": fingerprint }) };
  return { url: `${base.replace(/\/$/, "")}/${endpoint}`, headers };
}

async function renewIfExpired(userAgent) {
  const saved = readTokens();
  if (!saved || tokenExpiry(saved.token) > Date.now()) return;
  while (tokenExpiry(saved.token) + EXPIRED_FOR_MS > Date.now()) {
    await sleep(500);
    if (readTokens()?.token !== saved.token) return; // trang của worker khác vừa gia hạn
  }
  // Không gia hạn được thì cứ để test chạy: app tự về /login và spec báo lỗi "Bị chuyển về /login" như trước
  await renewSession(apiRequest("auth/refresh-token", userAgent)).catch(() => {});
}

// ----- Nhiều test cùng bị đẩy về /login: hỏi server xem phiên trong session.txt còn dùng được không -----
// "alive": còn dùng được | "dead": phải đăng nhập lại | "unknown": không biết (server lỗi, hoặc chưa có BO_APP_KEY)
async function sessionStatus() {
  try {
    for (let i = 0; i < 3; i++) {
      const saved = readTokens();
      if (!saved) return "unknown";
      const { url, headers } = apiRequest("user/details");
      headers.authorization = `Bearer ${saved.token}`;
      const response = await fetch(url, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json; charset=UTF-8" },
        body: JSON.stringify({ traceId: crypto.randomUUID() }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const { status, messageCode } = (await response.json().catch(() => null)) ?? {};
      if (status === "success") return "alive";
      if (messageCode === "TOKEN_EXPIRED") await renewSession({ ...apiRequest("auth/refresh-token"), headers }, CLOCK_SKEW_MS);
      else if (messageCode !== "UNAUTHORIZED_USER") return "unknown";
      else if (readTokens()?.token === saved.token) return "dead"; // khác nhau: worker khác vừa gia hạn, hỏi lại bằng token mới
    }
    return "unknown";
  } catch (e) {
    return e instanceof RejectedError ? "dead" : "unknown";
  }
}

// ----- Giữa test: thay request auth/refresh-token của app bằng lần gia hạn dùng chung -----
// Bọc window.fetch thay vì dùng route: blockWrites của các spec chặn auth/refresh-token, và route làm trình duyệt tắt cache.
let pageExpiredAt = 0; // lần gần nhất 1 trang của worker này báo token hết hạn
async function renewInPage(context) {
  await context.exposeBinding("__renewBoSession", async (_source, request) => {
    if (!readTokens()) return null; // chưa cấu hình BO_APP_KEY: để app tự gọi như cũ
    pageExpiredAt = Date.now();
    const reply = (status, messageCode, data) => ({ traceId: crypto.randomUUID(), status, messageCode, message: messageCode, data });
    try {
      const { token, refreshToken } = await renewSession(request, CLOCK_SKEW_MS);
      return reply("success", "SUCCESS", { token, refreshToken });
    } catch (e) {
      return reply("fail", e instanceof RejectedError ? "UNAUTHORIZED_USER" : "REFRESH_TOKEN_EXPIRED", null);
    }
  });
  await context.addInitScript(() => {
    const realFetch = window.fetch;
    window.fetch = async (input, init) => {
      if (!/boapi.*\/auth\/refresh-token(\?|$)/.test(input?.url ?? String(input))) return realFetch(input, init);
      const request = new Request(input, init);
      const headers = { ...Object.fromEntries(request.headers), "user-agent": navigator.userAgent, origin: location.origin, referer: `${location.origin}/` };
      const json = await window.__renewBoSession({ url: request.url, headers });
      if (!json) return realFetch(request);
      return new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json" } });
    };
  });
}

// ----- Test đỏ đúng lúc token hết hạn -----
// Vd spec bắt trúng response TOKEN_EXPIRED trước khi app kịp gửi lại bằng token mới. base-test.js ghi chú EXPIRED_NOTE vào test đỏ như vậy để
// npm run continue chạy lại (continue-reporter.js). token: token trong session.txt lúc test bắt đầu
const EXPIRED_NOTE = "token hết hạn giữa test";
const expiredSince = (token, startedAt) =>
  !!token && (pageExpiredAt >= startedAt || readTokens()?.token !== token || tokenExpiry(token) <= Date.now());

module.exports = { renewSession, renewIfExpired, renewInPage, renewDone, sessionStatus, expiredSince, EXPIRED_NOTE };
