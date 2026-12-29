// `viewTest`: các test CHỈ XEM trong cùng nhóm dùng chung 1 trang đã mở sẵn, không phải khởi động lại app ở mỗi test (~2 giây).
//
// Cách dùng trong spec:
//   const { viewTest, openOrReuse } = require("./helpers/shared-page");
//   test.beforeEach(async ({ page }) => { await openOrReuse(page, openPage); });  // thay cho await openPage(page)
//   test.describe("Hiển thị mặc định", () => {
//     test.describe.configure({ mode: "default" });          // bắt buộc: chạy lần lượt trong 1 worker (config bật fullyParallel)
//     viewTest("Có tiêu đề", async ({ page }) => {...});     // dùng chung trang
//     test("Test cần trang mới", async ({ page }) => {...}); // vẫn có trang riêng như thường
//   });
//
// Phải dùng `test` (trang riêng) khi test: tải lại trang, bắt request lúc mở màn hình, chuyển sang màn hình khác, đổi filter / sort /
// phân trang, lưu cấu hình cột, ghi dữ liệu hoặc dùng response giả.
//
// Sau mỗi viewTest, trang được đóng popover rồi so với lúc mới mở (readView). Khác (vd còn cột bị ẩn) hoặc test fail thì đóng hẳn
// trang, test sau nhận trang + phiên mới, nên test không ảnh hưởng nhau và fail không lây.
// Tắt để quay về mỗi test 1 trang: SHARED_PAGE=false trong .env.
const { test: base } = require("@playwright/test");

const SHARED_PAGE = !/^(0|false)$/i.test(String(process.env.SHARED_PAGE ?? "").trim());
// Trang không ai dùng quá thời gian này thì tự đóng: để mở lâu app sẽ tự logout và huỷ phiên của mọi test khác
const IDLE_CLOSE_MS = 15_000;

// Trang dùng chung của worker. Để ở biến module, không dùng fixture scope "worker": fixture đó làm Playwright tách viewTest và test
// ra 2 worker khác nhau (phải mở lại trình duyệt).
const shared = { page: null, key: null, timer: null };
const opened = new WeakMap(); // trang dùng chung đã mở xong -> { result, view, timeout }

async function closeShared() {
  clearTimeout(shared.timer);
  const { page } = shared;
  shared.page = null;
  await page?.context().close();
}

// Những gì nhìn thấy được mà một test có thể làm đổi
const readView = (page) =>
  page.evaluate(() => {
    const shown = (el) => el.getClientRects().length > 0;
    const texts = (css) => [...document.querySelectorAll(css)].filter(shown).map((el) => el.innerText.trim());
    const count = (css) => document.querySelectorAll(css).length;
    return JSON.stringify({
      url: location.href,
      columns: texts(".ant-table-thead th"),
      sort: [...document.querySelectorAll(".ant-table-thead th[aria-sort]")].map((el) => el.innerText.trim() + el.getAttribute("aria-sort")),
      filters: texts(".NextGen-filter-element"),
      inputs: [...document.querySelectorAll(".NextGen-filter-bar input, .NextGen-filter-element input")].map((el) => (shown(el) ? el.value : null)),
      paging: texts(".ant-pagination-item-active, .ant-pagination-options"),
      tabs: texts('[role="tab"][aria-selected="true"]'),
      selected: count(".ant-table-row-selected"),
      expanded: count(".ant-table-row-expand-icon-expanded"),
      open: count(
        ".ant-popover-open, .ant-select-open, .ant-modal-wrap:not([style*='display: none']), .ant-picker-dropdown:not(.ant-picker-dropdown-hidden), .Toastify__toast",
      ),
    });
  });

// Đóng popover / tooltip, cuộn về đầu. Trả về true nếu trang giống hệt lúc mới mở.
async function backToFirstView(page) {
  const first = opened.get(page);
  if (!first) return false; // chưa mở xong màn hình
  // Nhận biết popover đang mở bằng class ở nút, không dùng isVisible: lúc hiệu ứng mở vừa bắt đầu popover có kích thước 0
  for (let n = await page.locator(".ant-popover-open").count(); n > 0; n--) {
    await page.locator(".ant-popover-open").first().click({ timeout: 2000 });
  }
  await page.mouse.move(0, 0);
  await page.waitForFunction(
    () =>
      !document.querySelector(
        ".ant-popover:not(.ant-popover-hidden), .ant-tooltip:not(.ant-tooltip-hidden), .ant-table-wrapper .ant-spin-spinning",
      ),
    null,
    { timeout: 3000 },
  );
  await page.evaluate(() => {
    document.activeElement?.blur();
    for (const el of [document.scrollingElement, ...document.querySelectorAll(".ant-table-content, .ant-table-body")]) el?.scrollTo(0, 0);
  });
  return (await readView(page)) === first.view;
}

const viewTest = !SHARED_PAGE
  ? base
  : base.extend({
      page: async ({ browser, baseURL, storageState, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch }, use, testInfo) => {
        clearTimeout(shared.timer);
        const options = { baseURL, storageState, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch };
        const key = testInfo.file + JSON.stringify(options); // mỗi file 1 trang riêng
        if (shared.page && (shared.key !== key || shared.page.isClosed())) await closeShared();
        if (!shared.page) {
          shared.page = await (await browser.newContext(options)).newPage();
          shared.key = key;
        }
        const { page } = shared;
        await use(page);

        const failed = testInfo.status !== testInfo.expectedStatus && testInfo.status !== "skipped";
        if (failed || !(await backToFirstView(page).catch(() => false))) await closeShared();
        else shared.timer = setTimeout(() => closeShared().catch(() => {}), IDLE_CLOSE_MS).unref();
      },
    });

// Mở màn hình bằng open(page). Với viewTest: trang đã mở sẵn từ test trước thì dùng luôn và trả lại kết quả của lần mở đó.
async function openOrReuse(page, open) {
  const first = opened.get(page);
  if (first) {
    base.setTimeout(Math.max(base.info().timeout, first.timeout)); // open() thường nới timeout của test
    return first.result;
  }
  const result = await open(page);
  if (page === shared.page) opened.set(page, { result, view: await readView(page), timeout: base.info().timeout });
  return result;
}

module.exports = { viewTest, openOrReuse };
