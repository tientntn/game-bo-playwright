// Helper UI dùng chung cho các spec trong tests/*.spec.js (màn hình BO dùng Ant Design).
//
// Chỉ chứa các hàm GIỐNG HỆT nhau ở nhiều spec (trước đây mỗi spec tự khai báo lại).
// Hàm phụ thuộc hằng số riêng của từng màn hình (openPage, isList, READ, headers, rows, ...) vẫn khai báo trong spec.
//
// Cách dùng: chỉ import đúng những tên cần dùng, và KHÔNG tự khai báo lại tên đã import (sẽ lỗi "already been declared"):
//   const { filterEl, openDropdown, waitTableIdle, settle } = require("./helpers/ui");
// Màn hình cần hành vi khác (vd hộp thoại riêng, spinner riêng) thì khai báo hàm riêng với TÊN KHÁC hoặc không import tên đó.
// Màn hình mà ô filter tìm phía server làm spinner chạy lâu dùng bản "Scoped":
//   const { waitTableIdleScoped: waitTableIdle, settleScoped: settle } = require("./helpers/ui");
const { test, expect } = require("@playwright/test");

// Phần tử bao 1 filter (theo id của input bên trong)
const filterEl = (page, id) => page.locator(".NextGen-filter-element").filter({ has: page.locator(`#${id}`) });

const resetBtn = (page) => page.getByRole("button", { name: "close Reset" });

// Hộp thoại chung (role=dialog). Spec có hộp thoại đặc biệt thì tự khai báo riêng, không import tên này.
const dialog = (page) => page.getByRole("dialog");

// Body gửi API luôn kèm traceId ngẫu nhiên -> bỏ đi trước khi so sánh
const bodyOf = (req) => {
  const { traceId, ...rest } = JSON.parse(req.postData());
  return rest;
};

// Origin của BO đang test (dùng cho header CORS khi trả response giả cho request ghi).
// PHẢI trùng origin của trang (BO_DOMAIN trong .env, cùng nguồn với baseURL ở playwright.config.js): response giả mà
// access-control-allow-origin lệch origin của trang thì trình duyệt chặn response -> app không nhận được gì,
// không hiện toast Success/Error và hộp thoại không đóng.
const ORIGIN = `https://${process.env.BO_DOMAIN || "dev-bo.royaledge.io"}`;

// Mở dropdown của 1 filter bằng cách click vào LABEL (tiêu đề nổi) của ô.
// KHÔNG click giữa ô: với dropdown chọn nhiều, vị trí đó có thể rơi vào nút (x) của chip đã chọn
// (vị trí chip còn đổi theo lúc antd đo lại) -> bấm vào sẽ XOÁ giá trị đang chọn.
async function openDropdown(page, id) {
  await filterEl(page, id).locator(".NextGen-filter-dropdown__control label").first().click();
}

// Tổng số giá trị đang chọn của 1 filter chọn nhiều: ô chỉ hiện 1 chip + chip "+ N ..." (không có title) nên cộng cả hai.
async function selectedCount(page, id) {
  const shown = await filterEl(page, id)
    .locator('.ant-select-selection-overflow-item:not([aria-hidden="true"]) .ant-select-selection-item[title]')
    .count();
  const rest = await filterEl(page, id).locator(".ant-select-selection-overflow-item-rest").allInnerTexts();
  const hidden = rest.reduce((sum, t) => sum + Number(t.match(/\+\s*(\d+)/)?.[1] ?? 0), 0);
  return shown + hidden;
}

// Chờ bảng render xong sau 1 lần gọi API (spinner của antd biến mất)
async function waitTableIdle(page) {
  await expect(page.locator(".ant-spin-spinning")).toHaveCount(0);
}

// Khi filter vừa đổi, Search đôi khi gửi 2 request list GIỐNG HỆT nhau cách nhau ~200ms: chờ mạng yên sau mỗi lần gọi
// để request thừa không bị nhầm là request của thao tác kế tiếp.
// LƯU Ý (kiểm chứng 11/12/2026): trong SPA, waitForLoadState("networkidle") chỉ chờ 1 lần sau khi tải trang; các lần gọi sau trả về NGAY
// kể cả khi đang có request chạy -> hàm này thực chất chỉ chờ spinner. Cần chờ request thừa thật sự thì dùng trackRequests + waitRequestsQuiet.
async function settle(page) {
  await waitTableIdle(page);
  await page.waitForLoadState("networkidle").catch(() => {});
  await waitTableIdle(page);
}

// Như waitTableIdle nhưng chỉ tính spinner của bảng: các ô filter tìm phía server (vd Name / Code / Username)
// cũng có thể hiện spinner khi đang nạp option.
async function waitTableIdleScoped(page) {
  await expect(page.locator(".ant-table-wrapper .ant-spin-spinning")).toHaveCount(0);
}

// Như settle nhưng dùng waitTableIdleScoped.
async function settleScoped(page) {
  await waitTableIdleScoped(page);
  await page.waitForLoadState("networkidle").catch(() => {});
  await waitTableIdleScoped(page);
}

// Theo dõi các request API của bảng (khớp `match`) để biết lúc nào API thật sự "yên".
// Gọi 1 lần cho mỗi page, TRƯỚC khi tải trang (vd đầu openPage); gọi lại với cùng page thì giữ nguyên bộ theo dõi cũ.
const requestTrackers = new WeakMap();
function trackRequests(page, match) {
  if (requestTrackers.has(page)) return;
  const st = { inflight: new Set(), last: 0 };
  const done = (r) => {
    if (st.inflight.delete(r)) st.last = Date.now();
  };
  page.on("request", (r) => {
    if (match(r)) {
      st.inflight.add(r);
      st.last = Date.now();
    }
  });
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  requestTrackers.set(page, st);
}

// Chờ tới khi không còn request nào (đã đăng ký bằng trackRequests) đang chạy VÀ không có request mới trong `quietMs`.
// Dùng ngay TRƯỚC khi bắt request của thao tác kế tiếp (page.waitForRequest): request thừa của thao tác trước (Search đôi khi gửi
// 2 request giống nhau, server chậm thì request thứ 2 về muộn) sẽ không bị bắt nhầm thành request của thao tác mới.
async function waitRequestsQuiet(page, { quietMs = 600, timeout = 30000 } = {}) {
  const st = requestTrackers.get(page);
  if (!st) throw new Error("Chưa gọi trackRequests(page, match) trước khi tải trang");
  await expect
    .poll(() => st.inflight.size === 0 && Date.now() - st.last >= quietMs, {
      message: `API của bảng vẫn còn request đang chạy sau ${timeout / 1000}s`,
      intervals: [100],
      timeout,
    })
    .toBe(true);
}

// Dùng trong page.route thay cho route.continue() với API bị backend GIỚI HẠN số lần gọi (vd POST log trên dev: 15 lần / 60 giây).
// Gặp RATE_LIMIT_EXCEEDED thì chờ đúng thời gian server yêu cầu (header Retry-After) rồi gửi lại; app chỉ thấy API trả lời chậm.
// Nếu để app nhận RATE_LIMIT_EXCEEDED thì bảng trống và app tự chặn nút Search ~10 giây -> test fail oan.
// Quá maxWaitMs thì trả nguyên lỗi về cho app để test báo lỗi thật. maxWaitMs phải nhỏ hơn timeout của app (90 giây / request).
async function continueWithinRateLimit(route, { maxWaitMs = 80000 } = {}) {
  const deadline = Date.now() + maxWaitMs;
  try {
    for (;;) {
      const response = await route.fetch({ timeout: 90000 }); // mặc định 30 giây, server chậm sẽ làm test fail oan
      const json = await response.json().catch(() => null);
      const waitMs = (Number(response.headers()["retry-after"]) || 10) * 1000;
      if (json?.messageCode !== "RATE_LIMIT_EXCEEDED" || Date.now() + waitMs > deadline) return await route.fulfill({ response });
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  } catch (e) {
    // Test đã kết thúc / trang đã đóng trong lúc đang chờ: không phải lỗi
    if (!/closed|test ended|disposed/i.test(e.message)) throw e;
  }
}

// Menu "..." của dòng: các mục BẮT BUỘC (required) phải có đủ và đúng thứ tự. Mục mới KHÔNG làm test fail, chỉ được ghi chú vào
// kết quả test (annotation "mục menu mới") để biết giao diện vừa thêm mục. Chỉ gọi bên trong test (dùng test.info()).
function checkMenuItems(items, required, message) {
  expect(items.filter((t) => required.includes(t)), message).toEqual(required);
  const extra = items.filter((t) => !required.includes(t));
  if (extra.length) test.info().annotations.push({ type: "mục menu mới", description: extra.join(", ") });
}

module.exports = {
  filterEl,
  resetBtn,
  dialog,
  bodyOf,
  ORIGIN,
  openDropdown,
  selectedCount,
  waitTableIdle,
  settle,
  waitTableIdleScoped,
  settleScoped,
  trackRequests,
  waitRequestsQuiet,
  continueWithinRateLimit,
  checkMenuItems,
};
