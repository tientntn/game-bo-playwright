// Mất phiên đăng nhập giữa chừng thì DỪNG lượt chạy ngay (không để hàng trăm test đỏ oan), nhớ các test chưa chạy, rồi chạy tiếp bằng:
//   npm run continue          (thêm tham số Playwright: npm run continue -- --workers=2)
//
// Test bị đẩy về /login chưa chắc là mất phiên: server lỗi tạm thời đúng lúc gia hạn thì mọi worker cùng bị. Vì vậy trước khi dừng phải hỏi server
// (sessionStatus trong session-renew.js); phiên còn tốt thì chạy tiếp.
// Test đỏ đúng lúc token hết hạn (ghi chú EXPIRED_NOTE) cũng có thể là đỏ oan: không tính là lỗi mà để npm run continue chạy lại.
//
// Phần còn lại gồm: test chưa chạy, test bị ngắt, test đỏ vì mất phiên. Nhóm serial (tạo -> sửa -> xoá dữ liệu QA) đang dở thì chạy lại cả
// nhóm vì các bước phụ thuộc nhau. Bấm Ctrl+C giữa chừng cũng chạy tiếp được. Chỉ áp dụng cho test UI (project "chromium").
//
// Danh sách nằm ở .continue.txt (tự tạo, tự cập nhật sau mỗi lượt, tự xoá khi hết - không cần sửa tay).
// Báo cáo và ảnh của mọi phần nằm chung trong test-results/: failures.md gộp lỗi của mọi phần (failures-reporter.js), ảnh của phần trước không
// bị xoá (xem outputDir trong playwright.config.js). Thời gian từng test: timings.json (phần 1), timings-2.json, timings-3.json...
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { readSessionEntries, readTokens } = require("./session");
const { sessionStatus, EXPIRED_NOTE } = require("./session-renew");

const PROJECT = "chromium";
const LIST_FILE = path.resolve(process.cwd(), ".continue.txt");
const RESULTS_DIR = path.resolve(process.cwd(), "test-results");
const TMP_DIR = path.join(RESULTS_DIR, ".continue-tmp"); // outputDir của tiến trình chính khi chạy tiếp (playwright.config.js)
const SESSION_FILE = path.resolve(process.cwd(), "playwright/.auth/session.txt");
const SESSION_LOST = /Bị chuyển về \/login/; // lỗi mà hàm mở màn hình của mọi spec báo khi phiên không còn dùng được
const STOP_AFTER = 2; // 2 test khác nhau cùng báo thì mới kiểm tra phiên
const DETECT_MS = 20_000; // từ lúc mất phiên tới lúc test đầu tiên báo lỗi: test đỏ trong khoảng này cũng chạy lại
const MAX_SESSION_MIN = 55; // token sống khoảng 1 giờ (chỉ dùng khi không tự gia hạn được phiên, xem session-renew.js)

const time = (ms) => new Date(ms).toLocaleTimeString("vi-VN");
const isExpiredMidTest = (result) => (result.annotations || []).some((a) => a.type === EXPIRED_NOTE);
const isSessionLost = (result) => isExpiredMidTest(result) || (result.errors || []).some((e) => SESSION_LOST.test(e.message || ""));
const endOf = (result) => +new Date(result.startTime) + result.duration;
const projectOf = (test) => test.titlePath()[1];

// Lần gần nhất server xác nhận phiên còn tốt: test bắt đầu trước lúc đó mà bị đẩy về /login thì không tính là mất phiên
let aliveAt = 0;
const startedAfterAlive = (result) => +new Date(result.startTime) > aliveAt;
// Đỏ oan như vậy thì để npm run continue chạy lại. Đang là lượt chạy tiếp mà vẫn bị đẩy về /login (không phải do token hết hạn) thì coi là lỗi
// thật, để không chạy lại mãi
const isFalseAlarm = (result) => isExpiredMidTest(result) || (!process.env.CONTINUE_RUN && isSessionLost(result) && !startedAfterAlive(result));
// Lần kiểm tra đang chạy; các reporter phải chờ xong rồi mới gọi unfinished()
let checking = null;
const sessionChecked = () => checking;
// Tên đầy đủ của test, đúng định dạng 1 dòng của --test-list: "[chromium] › tests/x.spec.js › describe › tên test"
const testId = (config, test) =>
  [`[${projectOf(test)}]`, path.relative(config.rootDir, test.location.file).replace(/\\/g, "/"), ...test.titlePath().slice(3)].join(" › ");

// Nhóm serial ngoài cùng chứa test (_parallelMode là thuộc tính nội bộ của Playwright, không có API công khai tương đương)
function serialGroup(test) {
  let group = null;
  for (let s = test.parent; s; s = s.parent) if (s._parallelMode === "serial") group = s;
  return group;
}

// Phần chưa xong của 1 lượt chạy:
//   lostAt  lúc mất phiên (null nếu không mất phiên)
//   broken  Set test bị ngắt / chưa kịp chạy lại / đỏ vì mất phiên hoặc đỏ đúng lúc token hết hạn -> chưa chắc là lỗi thật, failures.md bỏ qua
//   todo    Set test phải chạy tiếp = broken + chưa chạy + cả nhóm serial đang dở
//   groups  nhóm serial đang dở (có thể còn sót dữ liệu QA)
function unfinished(suite) {
  const tests = suite.allTests().filter((t) => projectOf(t) === PROJECT);
  const empty = { lostAt: null, broken: new Set(), todo: new Set(), groups: new Set() };
  if (!tests.some((t) => t.results.length)) return empty; // playwright test --list
  const lost = tests.flatMap((t) => t.results.filter((r) => isSessionLost(r) && startedAfterAlive(r)).slice(0, 1)).map(endOf);
  const lostAt = lost.length >= STOP_AFTER ? Math.min(...lost) : null;

  const broken = new Set(
    tests.filter((t) => {
      const r = t.results.at(-1);
      if (!r || r.status === "passed" || r.status === "skipped") return false;
      // Đỏ rồi lượt chạy bị dừng trước khi kịp chạy lại (retries): chưa biết là lỗi thật hay chập chờn
      if (r.status !== t.expectedStatus && r.retry < t.retries) return true;
      return r.status === "interrupted" || isFalseAlarm(r) || (lostAt !== null && endOf(r) >= lostAt - DETECT_MS);
    }),
  );
  const todo = new Set([...broken, ...tests.filter((t) => !t.results.length)]);
  const groups = new Set();
  for (const group of new Set([...todo].map(serialGroup).filter(Boolean))) {
    const all = group.allTests();
    if (all.some((t) => t.results.some((r) => r.status !== "skipped"))) groups.add(group);
    all.forEach((t) => todo.add(t));
  }
  return { lostAt, broken, todo, groups };
}

// .continue.txt = 1 dòng "# {json}" (Playwright bỏ qua dòng bắt đầu bằng #) + mỗi test 1 dòng theo định dạng của --test-list
function load() {
  try {
    const [head, ...lines] = fs.readFileSync(LIST_FILE, "utf8").split("\n");
    return { ...JSON.parse(head.slice(1)), tests: lines.filter(Boolean) };
  } catch {
    return { lostAt: null, tests: [] };
  }
}

// Danh sách test còn phải chạy sau lượt này = danh sách cũ bớt các test vừa chạy + phần chưa xong của lượt này.
// Lượt chạy tiếp TOÀN BỘ danh sách thì bỏ hẳn danh sách cũ (để test đã đổi tên / xoá không nằm lại mãi).
function remaining(config, suite) {
  const ran = new Set(suite.allTests().map((t) => testId(config, t)));
  const old = process.env.CONTINUE_RUN === "all" ? [] : load().tests.filter((l) => !ran.has(l));
  return [...new Set([...old, ...[...unfinished(suite).todo].map((t) => testId(config, t))])];
}

class ContinueReporter {
  onBegin(config, suite) {
    this.config = config;
    this.suite = suite;
    this.lost = new Set();
    this.passed = true; // có test pass kể từ lần kiểm tra phiên gần nhất
    this.needLogin = true;
  }

  onTestEnd(test, result) {
    if (this.stopped || projectOf(test) !== PROJECT || !startedAfterAlive(result)) return;
    if (result.status === "passed") this.passed = true;
    if (!isSessionLost(result)) return;
    this.lost.add(test.id);
    if (this.lost.size >= STOP_AFTER) checking ??= this.checkSession().finally(() => (checking = null));
  }

  async checkSession() {
    const status = readTokens() ? await sessionStatus() : "dead"; // không đọc được token thì không hỏi được: coi là mất phiên như trước
    // Phiên tốt mà không test nào vào được (vd session.txt thiếu dòng region): chạy tiếp cũng chỉ đỏ thêm
    if (status === "alive" && this.passed) {
      console.log(`\n⚠ ${this.lost.size} test đỏ vì token hết hạn hoặc bị đẩy về /login, nhưng phiên đăng nhập vẫn tốt - chạy tiếp.`);
      aliveAt = Date.now();
      this.lost.clear();
      this.passed = false;
      return;
    }
    this.stopped = true;
    this.needLogin = status === "dead";
    const reason = { dead: "Mất phiên đăng nhập", alive: "Mọi test đều bị đẩy về /login dù phiên vẫn tốt", unknown: "Không vào được BO, server không trả lời" }[status];
    console.log(`\n⚠ ${reason} - dừng lượt chạy.`);
    if (!this.ended) process.emit("SIGINT"); // như bấm Ctrl+C: Playwright dừng gọn và vẫn ghi đủ báo cáo
  }

  async onEnd() {
    this.ended = true;
    await sessionChecked();
    const all = this.suite.allTests().filter((t) => projectOf(t) === PROJECT);
    if (!all.some((t) => t.results.length)) return;
    const { lostAt, todo, groups } = unfinished(this.suite);
    const tests = remaining(this.config, this.suite);

    if (!tests.length) {
      fs.rmSync(LIST_FILE, { force: true });
      if (process.env.CONTINUE_RUN) console.log("\n✔ Đã chạy hết phần còn lại. Báo cáo lỗi của mọi phần: test-results/failures.md");
      return;
    }
    const head = { lostAt: lostAt ?? load().lostAt, workers: this.config.workers };
    fs.writeFileSync(LIST_FILE, `# ${JSON.stringify(head)}\n${tests.join("\n")}\n`);
    if (!todo.size) return;

    const falseAlarms = all.filter((t) => t.results.length && t.results.at(-1).status !== "passed" && isFalseAlarm(t.results.at(-1))).length;
    const out = ["", lostAt ? `⚠ Các test bị đẩy về /login từ ${time(lostAt)}.` : falseAlarms ? `⚠ ${falseAlarms} test đỏ đúng lúc token hết hạn, chưa tính là lỗi.` : "⚠ Lượt chạy bị dừng giữa chừng."];
    out.push(`  Xong ${all.length - todo.size}/${all.length} test, còn ${tests.length} test chưa chạy hoặc phải chạy lại.`);
    if (groups.size) {
      out.push("  Nhóm ghi dữ liệu đang chạy dở, kiểm tra dữ liệu QA còn sót trên BO:");
      for (const g of groups) out.push(`    - ${g.titlePath().slice(3).filter(Boolean).join(" > ")}`);
    }
    out.push(`  Chạy tiếp: ${lostAt && this.needLogin ? "npm run login, rồi " : ""}npm run continue`);
    console.log(out.join("\n"));
  }

  printsToStdio() {
    return false;
  }
}

// Số thứ tự của lần chạy tiếp này: phần đầu ghi timings.json, các lần chạy tiếp ghi timings-2.json, timings-3.json...
function nextPart() {
  const files = fs.existsSync(RESULTS_DIR) ? fs.readdirSync(RESULTS_DIR) : [];
  return Math.max(1, ...files.map((f) => +(/^timings-(\d+)\.json$/.exec(f)?.[1] ?? 1))) + 1;
}

// Phiên có dùng được để chạy tiếp không; trả về lý do nếu không
async function sessionProblem(lostAt) {
  if (!fs.existsSync(SESSION_FILE)) return "chưa có playwright/.auth/session.txt.";
  if (!readSessionEntries(SESSION_FILE).some((e) => e.name === "region")) return "session.txt thiếu dòng region.";
  if (readTokens()) return (await sessionStatus()) === "dead" ? "phiên trong session.txt không còn dùng được." : null;
  // Không đọc được token (chưa có BO_APP_KEY): chỉ đoán được theo lúc lưu file
  const saved = fs.statSync(SESSION_FILE).mtimeMs;
  if (lostAt && saved < lostAt) return `session.txt lưu lúc ${time(saved)}, trước khi mất phiên (${time(lostAt)}).`;
  if (Date.now() - saved > MAX_SESSION_MIN * 60_000) return `session.txt lưu lúc ${time(saved)}, đã quá ${MAX_SESSION_MIN} phút (phiên chỉ sống khoảng 1 giờ).`;
  return null;
}

// npm run continue
async function main() {
  require("dotenv").config({ quiet: true });
  const { lostAt, workers, tests } = load();
  if (!tests.length) return console.log("Không có lượt chạy nào đang dở.");
  const problem = await sessionProblem(lostAt);
  if (problem) {
    console.error(`Chưa chạy tiếp được: ${problem}\nĐăng nhập lại: npm run login, rồi chạy lại: npm run continue`);
    process.exitCode = 1;
    return;
  }
  const part = nextPart();
  // Chạy từ bản sao vì .continue.txt được cập nhật / xoá khi lượt này kết thúc
  const list = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pw-continue-")), "list.txt");
  fs.copyFileSync(LIST_FILE, list);
  console.log(`Chạy tiếp ${tests.length} test (phần ${part}), báo cáo gộp vào test-results/failures.md`);
  const args = ["test", `--test-list=${list}`, `--project=${PROJECT}`];
  if (workers) args.push(`--workers=${workers}`);
  const { status } = spawnSync(process.execPath, [require.resolve("@playwright/test/cli"), ...args, ...process.argv.slice(2)], {
    stdio: "inherit",
    env: {
      ...process.env,
      CONTINUE_RUN: process.argv.length > 2 ? "some" : "all", // có tham số thêm thì có thể chỉ chạy 1 phần danh sách
      PLAYWRIGHT_JSON_OUTPUT_FILE: path.join(RESULTS_DIR, `timings-${part}.json`),
    },
  });
  for (const dir of [path.dirname(list), TMP_DIR]) fs.rmSync(dir, { recursive: true, force: true });
  process.exitCode = status ?? 1;
}

module.exports = ContinueReporter;
Object.assign(module.exports, { unfinished, remaining, testId, sessionChecked });

if (require.main === module) main();
