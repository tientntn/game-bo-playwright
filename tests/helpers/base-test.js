// `test` dùng cho mọi spec UI, thay cho `test` của @playwright/test:
//   const { test, expect } = require("./helpers/base-test");
//
// Giống hệt `test` gốc, chỉ thêm phần tự gia hạn phiên đăng nhập dùng chung cho mọi worker (xem session-renew.js).
// Spec dùng `test` gốc vẫn chạy được, nhưng khi token hết hạn (khoảng 1 giờ) sẽ làm hỏng phiên của các spec khác.
const { test: base, expect } = require("@playwright/test");
const { renewIfExpired, renewInPage, renewDone, expiredSince, EXPIRED_NOTE } = require("./session-renew");
const { readSessionEntries, readTokens } = require("./session");

const TOKEN_KEYS = /-(ctoken|rtoken)$/;

const test = base.extend({
  // Mọi context, kể cả context spec tự mở bằng browser.newContext(), đều gia hạn qua session-renew.js
  browser: [
    async ({ browser }, use) => {
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (options) => {
        const context = await newContext(options);
        await renewInPage(context);
        return context;
      };
      await use(browser);
      await renewDone();
    },
    { scope: "worker" },
  ],

  // storageState được tạo 1 lần khi nạp file, nên trước mỗi test phải đưa token mới nhất trong session.txt vào
  _freshSession: [
    async ({ storageState, userAgent }, use, testInfo) => {
      const stored = (typeof storageState === "object" && storageState?.origins?.flatMap((o) => o.localStorage)) || [];
      const tokens = stored.filter(({ name }) => TOKEN_KEYS.test(name));
      if (tokens.length) {
        await renewIfExpired(userAgent);
        const latest = new Map(readSessionEntries().map(({ name, value }) => [name, value]));
        for (const entry of tokens) entry.value = latest.get(entry.name) ?? entry.value;
      }
      const startedAt = Date.now();
      const token = tokens.length ? readTokens()?.token : null;
      await use();
      if (testInfo.status !== testInfo.expectedStatus && expiredSince(token, startedAt)) testInfo.annotations.push({ type: EXPIRED_NOTE });
    },
    { auto: true, timeout: 110_000 }, // thời gian chờ gia hạn không tính vào timeout của test
  ],
});

module.exports = { test, expect };
