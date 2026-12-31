// Thay đổi hoàn toàn sang dùng require để tránh lỗi SyntaxError: Cannot use import statement outside a module
const { defineConfig, devices } = require("@playwright/test");
const dotenv = require("dotenv");
const fs = require("fs");
const path = require("path");

// Kích hoạt đọc file .env
// quiet: true để tắt dòng "tip" quảng cáo mà dotenv tự in ra console mỗi lần gọi config()
dotenv.config({ path: path.resolve(__dirname, ".env"), quiet: true });

// Phải require SAU dotenv.config vì flags.js đọc process.env ngay khi được nạp
const { RUN_FULL_TESTS } = require("./tests/helpers/flags");

// Lấy domain dự phòng nếu file .env chưa nhận diện được
const boDomain = process.env.BO_DOMAIN || "dev-bo.royaledge.io";

// Base URL của BO API (tests/api) - xem docs tại {API_BASE_URL}/swagger/index.html
// Dùng 127.0.0.1 thay vì "localhost": backend pin session theo IP lúc login
// (xem SessionValidator.cs), còn "localhost" có thể resolve ra IPv4 hoặc IPv6 (::1)
// không nhất quán giữa các process/worker Playwright khác nhau, khiến token bị
// coi là gọi sai IP (UNAUTHORIZED_USER) dù token còn hợp lệ.
const apiBaseURL = process.env.API_BASE_URL || "http://127.0.0.1:5000";

// File này do `npm run login` ghi, hoặc là nguyên khối bạn copy từ DevTools > Application > Local Storage
// (mỗi dòng dạng "TÊN_KEY<TAB>GIÁ_TRỊ", paste y nguyên, không cần format lại)
const sessionDumpPath = path.resolve(__dirname, "playwright/.auth/session.txt");

function loadSessionEntries(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs
    .readFileSync(filePath, "utf-8")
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

const sessionEntries = loadSessionEntries(sessionDumpPath);

// Cookie gửi lên server KHÔNG được quá dài: session.txt có các key cache icon "iconify*"
// (tổng vài KB). Nếu nhét hết vào cookie thì header Cookie vượt ~8KB và server trả lỗi
// 4xx/5xx (vd 500). Token thực tế nằm ở localStorage (gửi qua header Bearer), nên chỉ
// đưa các key nhỏ, cần thiết vào cookie; localStorage vẫn giữ nguyên đầy đủ.
const MAX_COOKIE_VALUE_LENGTH = 600;
const cookieEntries = sessionEntries.filter(
  ({ name, value }) =>
    !/^iconify/i.test(name) && value.length <= MAX_COOKIE_VALUE_LENGTH,
);

// console.log(
//   `🚀 Đã đọc ${sessionEntries.length} key từ session.txt cho domain ${boDomain}`,
// );

module.exports = defineConfig({
  // Chia song song theo TỪNG TEST (mặc định chỉ chia theo file nên file 100+ test chạy tuần tự trong 1 worker).
  // Các nhóm CRUD vẫn tuần tự nhờ test.describe.configure({ mode: "serial" }) trong từng spec.
  // Project "api" bắt buộc --workers=1 (xem script test:api) nên không bị ảnh hưởng.
  fullyParallel: true,
  // Playwright xoá sạch outputDir mỗi khi bắt đầu chạy, không có tuỳ chọn tắt. Việc xoá do tiến trình chính làm, còn ảnh / trace do worker ghi
  // (worker nạp lại file config này và có TEST_WORKER_INDEX), nên khi chạy tiếp (npm run continue) cho tiến trình chính xoá 1 thư mục tạm:
  // ảnh của các phần trước còn nguyên, ảnh mới vẫn vào test-results/. Đừng thêm --output khi chạy tiếp: cờ đó ghi đè dòng này.
  outputDir: process.env.CONTINUE_RUN && !process.env.TEST_WORKER_INDEX ? "test-results/.continue-tmp" : "test-results",
  // Thêm response-reporter.js bên cạnh "list" mặc định - reporter này in ra terminal
  // toàn bộ request/response của các lần gọi apiPost() khi 1 test tests/api/* fail,
  // để dễ kiểm tra lỗi API mà không cần mở HTML report (xem tests/api/helpers/api-client.js).
  // Thêm "json" ghi thời gian từng test vào test-results/timings.json để tìm test / file chậm
  // (xem lệnh tổng hợp trong README, mục "Chạy test theo nhóm").
  reporter: [
    ["list"],
    ["./tests/api/helpers/response-reporter.js"],
    ["json", { outputFile: "test-results/timings.json" }],
    // Gom test lỗi vào test-results/failures.md cho QA đọc (loại lỗi, các bước, ảnh, lệnh chạy lại)
    ["./tests/helpers/failures-reporter.js"],
    // Lưu kết quả mỗi ngày vào test-history/ (không bị ghi đè như test-results/) để đối chiếu giữa các ngày
    ["./tests/helpers/history-reporter.js"],
    // Mất phiên giữa chừng thì dừng ngay và nhớ phần còn lại; đăng nhập lại (npm run login) rồi chạy tiếp bằng: npm run continue
    ["./tests/helpers/continue-reporter.js"],
    // Kết quả từng test theo thời gian thực cho trang điều khiển trên trình duyệt (npm run start). Đặt cuối để .continue.txt đã được cập nhật
    ["./tests/helpers/live-reporter.js"],
  ],
  // expect(...) fail sau 10s (mặc định 5s) - test.setTimeout() trong spec vẫn giữ nguyên cho luồng dài.
  expect: { timeout: 10_000 },
  use: {
    baseURL: `https://${boDomain}/`,
    // Chỉ chụp ảnh khi test fail (không tốn thời gian cho test pass) để đính vào test-results/failures.md
    screenshot: "only-on-failure",
    // Chỉ ghi trace (từng bước + ảnh DOM + request/response) ở lần CHẠY LẠI thứ 1 của test fail, nên cần retries > 0
    // (project chromium bên dưới đã đặt retries: 1). Mở bằng: npx playwright show-trace <test-results/.../trace.zip>
    // Lưu ý: trace chứa cả header request (có token đăng nhập) - không gửi ra ngoài.
    trace: "on-first-retry",
    // Mặc định click/fill/waitFor KHÔNG có giới hạn riêng nên khi locator sai phải chờ hết test timeout (90-240s).
    // Đặt giới hạn để thao tác kẹt fail sau 30s. Lưu ý: actionTimeout cũng là timeout MẶC ĐỊNH của
    // page.waitForResponse / waitForRequest (không truyền { timeout }) nên 15s làm nhiều test chờ API chậm fail oan.
    actionTimeout: 30_000,
    navigationTimeout: 30_000,
  },
  projects: [
    // 1. Dự án chuyên đi đăng nhập (Nếu bạn dùng file setup để xử lý logic khác)
    {
      name: "setup",
      testDir: "./tests",
      testIgnore: /api[\\/]/,
      testMatch: /.*\.setup\.js/,
    },

    // 2. Dự án chạy test UI chính sử dụng session từ playwright/.auth/session.txt
    {
      name: "chromium",
      testDir: "./tests",
      testIgnore: [/.*\.setup\.js/, /api[\\/]/],
      // Test fail được chạy lại 1 lần để phân biệt lỗi chập chờn (pass khi chạy lại -> mục "Test chập chờn" trong
      // test-results/failures.md) với lỗi thật. KHÔNG retry khi RUN_FULL_TESTS=true: nhóm test serial ghi dữ liệu
      // thật sẽ chạy lại từ đầu và tạo thêm bản ghi QA. Cờ --retries trên dòng lệnh vẫn ghi đè giá trị này.
      retries: RUN_FULL_TESTS ? 0 : 1,
      use: {
        ...devices["Desktop Chrome"],
        storageState: {
          cookies: cookieEntries.map(({ name, value }) => ({
            name,
            value,
            domain: boDomain,
            path: "/",
            expires: Math.floor(Date.now() / 1000) + 3600 * 24,
          })),
          origins: [
            {
              origin: `https://${boDomain}`,
              // Bỏ sorter__*, *_filter, *_page_size: cách sắp xếp / filter / số dòng đã lưu của từng màn hình (copy từ DevTools)
              // làm trang không mở với giá trị mặc định (giống DROP_KEYS trong tests/helpers/session.js)
              localStorage: sessionEntries.filter(({ name }) => !/^sorter__|_filter$|_page_size$/i.test(name)),
            },
          ],
        },
      },
      dependencies: ["setup"],
    },

    // 3. Dự án test API - mỗi test tự login riêng (xem tests/api/fixtures.js), KHÔNG dùng
    // chung 1 token vì backend chỉ cho phép 1 session/tài khoản (login mới sẽ huỷ session cũ).
    // Bắt buộc chạy với --workers=1 (xem script "test:api" trong package.json) để tránh
    // 2 test login cùng lúc đè session của nhau.
    {
      name: "api",
      testDir: "./tests/api",
      // Không retry: một số test cố tình giữ FAIL vì lỗi backend đã biết (xem tests/api/KNOWN_ISSUES.md),
      // chạy lại chỉ tốn thời gian.
      retries: 0,
      use: {
        baseURL: apiBaseURL,
      },
    },
  ],
});
