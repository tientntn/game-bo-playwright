// Ghi kết quả từng test NGAY KHI test chạy xong vào test-results/live.jsonl (mỗi dòng 1 sự kiện JSON) để trang điều khiển hiện số đạt / lỗi và
// danh sách lỗi theo thời gian thực (panel/server.js, mở bằng: npm run start). Lượt chạy từ terminal cũng được ghi nên cũng hiện trên trang.
//
//   { t: "begin", continued, ids, ... }  bắt đầu lượt chạy. continued = npm run continue: giữ kết quả các phần trước, như failures.md
//   { t: "start", id, project, at, title } 1 test bắt đầu chạy
//   { t: "test", id, s, ... }            1 test vừa xong 1 lần chạy. s: passed | failed | flaky | skipped | retry (lỗi, sắp chạy lại) | rerun (bị ngắt)
//   { t: "end", rerun: [id] }            hết lượt. rerun = test đã chạy nhưng npm run continue sẽ chạy lại nên chưa tính kết quả
//
// Nút Stop trên trang: server tạo file PANEL_STOP_FILE, reporter thấy thì dừng lượt chạy như bấm Ctrl+C (Windows không gửi được Ctrl+C cho tiến
// trình khác; tắt ngang thì mất failures.md và .continue.txt).
const fs = require("fs");
const path = require("path");
const { sessionChecked, unfinished } = require("./continue-reporter");
const { CATEGORIES, classify, evidenceOf, explainError, screenOf, screenshotOf } = require("./failures-reporter");

const RESULTS_DIR = path.resolve(process.cwd(), "test-results");
const FILE = path.join(RESULTS_DIR, "live.jsonl");
const STOP_FILE = process.env.PANEL_STOP_FILE;
const MAX_TEXT = 600; // cắt bớt giá trị mong đợi / thực tế quá dài, bản đầy đủ có trong failures.md

const relative = (from, file) => path.relative(from, file).replace(/\\/g, "/");
const short = (s) => (s && String(s).length > MAX_TEXT ? `${String(s).slice(0, MAX_TEXT)}…` : s);

function stateOf(test, result) {
  if (result.status === "interrupted") return "rerun";
  const outcome = test.outcome();
  if (outcome === "unexpected") return result.retry < test.retries ? "retry" : "failed";
  return { expected: "passed", flaky: "flaky", skipped: "skipped" }[outcome];
}

// Các request của test API (api-client.js đính kèm). Chỉ lấy endpoint + kết quả: body có thể chứa mật khẩu / token, xem đủ ở output terminal
function apiCallsOf(result) {
  return result.attachments
    .filter((a) => a.name === "api-call" && a.body)
    .map((a) => {
      const { endpoint, status, response } = JSON.parse(a.body.toString("utf8"));
      return { endpoint, status, code: response?.messageCode };
    });
}

function details(test, result) {
  const { screen, group, name } = screenOf(test);
  const error = result.errors?.[0] || result.error;
  const { summary, detail, expected, actual, items } = explainError(error);
  const shot = screenshotOf(result, RESULTS_DIR);
  return {
    name,
    screen: [screen, group].filter(Boolean).join(" > "),
    file: `${relative(process.cwd(), test.location.file)}:${test.location.line}`,
    cat: CATEGORIES[classify(test, result, error)].title,
    error: { summary, detail: short(detail), expected: short(expected), actual: short(actual), items: items?.slice(0, 10).map(short), more: Math.max(0, (items?.length ?? 0) - 10) },
    calls: apiCallsOf(result),
    shots: [...evidenceOf(result, RESULTS_DIR).slice(0, 5), ...(shot ? [{ label: "Ảnh lúc lỗi", file: shot }] : [])].map(({ label, file }) => ({ label, file })),
  };
}

class LiveReporter {
  onBegin(config, suite) {
    this.config = config;
    this.suite = suite;
    if (!STOP_FILE) return;
    const timer = setInterval(() => {
      // emit trả về false khi Playwright chưa sẵn sàng nhận: lần sau thử lại
      if (fs.existsSync(STOP_FILE) && process.emit("SIGINT")) clearInterval(timer);
    }, 500);
    timer.unref();
  }

  // Chỉ bắt đầu ghi khi có test chạy thật (playwright test --list thì không)
  onTestBegin(test) {
    if (!this.begun) this.begin();
    const [, project, , ...title] = test.titlePath();
    const { file, line, column } = test.location;
    this.write({ t: "start", id: test.id, project, at: `${relative(process.cwd(), file)}:${line}:${column}`, title: title.join(" › ") });
  }

  begin() {
    this.begun = true;
    const continued = !!process.env.CONTINUE_RUN;
    const tests = this.suite.allTests();
    this.write({ t: "begin", continued, workers: this.config.workers, project: tests[0].titlePath()[1], ids: tests.map((t) => t.id) }, continued ? "a" : "w");
  }

  onTestEnd(test, result) {
    const s = stateOf(test, result);
    if (s === "retry" && result.status === "skipped") return; // lượt chạy lại không tới được test này: giữ lỗi của lần trước
    const event = { t: "test", id: test.id, s };
    if (["failed", "retry", "flaky"].includes(s)) {
      Object.assign(event, this.detailsOf(test, s === "flaky" ? test.results.find((r) => r.status !== test.expectedStatus) : result));
      // Playwright chỉ ghi trace ở lần chạy lại (trace: "on-first-retry" trong playwright.config.js)
      const trace = result.attachments.find((a) => a.name === "trace" && a.path);
      if (trace) event.trace = relative(RESULTS_DIR, trace.path);
    }
    this.write(event);
  }

  detailsOf(test, result) {
    try {
      return details(test, result);
    } catch (e) {
      return { name: test.title, file: path.basename(test.location.file), error: { summary: `Không đọc được chi tiết lỗi: ${e.message}` } };
    }
  }

  async onEnd() {
    if (!this.begun) return;
    await sessionChecked();
    this.write({ t: "end", rerun: [...unfinished(this.suite).todo].filter((t) => t.results.length).map((t) => t.id) });
  }

  // Không để lỗi ghi file làm hỏng lượt chạy test
  write(event, flag = "a") {
    try {
      fs.mkdirSync(RESULTS_DIR, { recursive: true });
      fs.writeFileSync(FILE, `${JSON.stringify(event)}\n`, { flag });
    } catch (e) {
      if (!this.warned) console.warn(`[live-reporter] Không ghi được test-results/live.jsonl: ${e.message}`);
      this.warned = true;
    }
  }

  printsToStdio() {
    return false;
  }
}

module.exports = LiveReporter;
