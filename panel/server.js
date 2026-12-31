// Trang điều khiển test trên trình duyệt, thay cho gõ lệnh trong terminal:
//   npm run start        (hoặc bấm đúp panel.cmd ở thư mục gốc)
//
// Trình duyệt không tự chạy được lệnh trên máy, nên cần server nhỏ này: trang index.html bấm nút -> server chạy đúng lệnh npm tương ứng
// (npm run login / test:... / continue) -> output và kết quả từng test được đẩy ngược về trang ngay khi có.
// Kết quả từng test đọc từ test-results/live.jsonl do tests/helpers/live-reporter.js ghi.
//
// Chỉ máy này vào được (127.0.0.1), chỉ chạy được các lệnh trong danh sách, và từ chối request do trang web khác gửi tới.
// Đổi cổng: PANEL_PORT trong .env (mặc định 4600).
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const dotenv = require("dotenv");
const { readTokens, tokenExpiry } = require("../tests/helpers/session");

const ROOT = path.resolve(__dirname, "..");
const RESULTS_DIR = path.join(ROOT, "test-results");
const LIVE_FILE = path.join(RESULTS_DIR, "live.jsonl");
const CONTINUE_FILE = path.join(ROOT, ".continue.txt");
const STOP_FILE = path.join(os.tmpdir(), `bo-panel-stop-${process.pid}`);
const LOGO = fs.readFileSync(path.join(__dirname, "logo.ico"));
const MAX_LOG = 2_000_000; // số ký tự output giữ lại để hiện khi mở lại trang

// Biến môi trường truyền cho lệnh npm: giữ như lúc mở panel, KHÔNG gồm .env, để lệnh tự đọc .env mới nhất
const shellEnv = { ...process.env };
let envKeys = [];
function loadEnv() {
  try {
    const env = dotenv.parse(fs.readFileSync(path.join(ROOT, ".env")));
    for (const key of envKeys) delete process.env[key]; // dòng vừa bị xoá khỏi .env
    envKeys = Object.keys(env);
    Object.assign(process.env, env, shellEnv);
  } catch {
    // chưa có .env
  }
}
loadEnv();
const PORT = Number(process.env.PANEL_PORT) || 4600;
const URL_ROOT = `http://127.0.0.1:${PORT}`;
const HOSTS = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];

// ----- Các lệnh chạy được -----
const LABELS = {
  "test:ui": "Tất cả màn hình",
  "test:ui:admin": "Administration",
  "test:ui:game": "Game",
  "test:ui:report": "Report",
  "test:ui:house": "House",
  "test:ui:master-agent": "Master Agent",
  "test:ui:agent": "Agent",
  "test:ui:dashboard": "Dashboard",
  "test:ui:other": "Player, Download History, User",
  "test:api": "Tất cả API",
};

function listTargets() {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const groups = Object.keys(scripts).filter((name) => name.startsWith("test:"));
  const optionOf = (name, option) => new RegExp(`--${option}=(?!setup)(\\w+)`).exec(scripts[name])?.[1];
  const options = (name) => ({ workers: Number(optionOf(name, "workers")), project: optionOf(name, "project") });
  const files = fs.readdirSync(path.join(ROOT, "tests"), { recursive: true }).map((f) => `tests/${f.replace(/\\/g, "/")}`).filter((f) => f.endsWith(".spec.js")).sort();
  return [
    ...groups.map((name) => ({ value: name, label: LABELS[name] || name, api: name.startsWith("test:api"), ...options(name), args: [name] })),
    ...files.map((file) => {
      const api = file.startsWith("tests/api/");
      const name = api ? "test:api" : "test:ui";
      return { value: file, label: file.replace(/^tests\/(api\/)?/, ""), api, file: true, ...options(name), args: [name, "--", file] };
    }),
  ];
}

function npmArgs(action, target) {
  if (action === "login" || action === "continue") return ["run", action];
  const found = action === "run" && listTargets().find((t) => t.value === target);
  if (!found) throw new Error("Không có lệnh này.");
  return ["run", ...found.args];
}

// ----- Thông tin hiện trên trang -----
// Nơi test chạy vào, cùng giá trị mặc định với playwright.config.js
const readSite = () => ({ domain: process.env.BO_DOMAIN || "dev-bo.royaledge.io", apiUrl: process.env.API_BASE_URL || "http://127.0.0.1:5000" });

function readInfo() {
  loadEnv();
  let left = 0;
  let sessionUntil = null;
  try {
    left = fs.readFileSync(CONTINUE_FILE, "utf8").split("\n").filter((l) => l.trim() && !l.startsWith("#")).length;
  } catch {
    // không có lượt chạy nào đang dở
  }
  try {
    const tokens = readTokens();
    if (tokens) sessionUntil = tokenExpiry(tokens.refreshToken);
  } catch {
    // không đọc được hạn của phiên
  }
  return { left, sessionUntil, site: readSite(), full: /^(1|true)$/i.test(String(process.env.RUN_FULL_TESTS ?? "").trim()) }; // cùng quy tắc với tests/helpers/flags.js
}

// ----- Đẩy dữ liệu về các trang đang mở (Server-Sent Events) -----
const clients = new Set();
let log = "";
let events = []; // các dòng của live.jsonl
let info = readInfo();

const sse = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const broadcast = (name, data) => clients.forEach((res) => res.write(sse(name, data)));

function addLog(text) {
  log += text;
  if (log.length > MAX_LOG) log = log.slice(log.indexOf("\n", log.length - MAX_LOG * 0.8) + 1);
  broadcast("log", text);
}

function refreshInfo() {
  const latest = readInfo();
  if (JSON.stringify(latest) === JSON.stringify(info)) return;
  info = latest;
  broadcast("info", info);
}

// Đọc phần mới thêm của live.jsonl. File bị xoá / ghi lại từ đầu (Playwright dọn test-results/ khi bắt đầu lượt mới) thì đọc lại từ đầu
let offset = 0;
let fileId = null;
function readLive() {
  const stat = fs.statSync(LIVE_FILE, { throwIfNoEntry: false });
  if (offset && (!stat || stat.size < offset || stat.ino !== fileId)) {
    offset = 0;
    events = [];
    broadcast("live-reset", null);
  }
  if (!stat || stat.size === offset) return;
  fileId = stat.ino;
  const buffer = Buffer.alloc(stat.size - offset);
  const fd = fs.openSync(LIVE_FILE, "r");
  let read;
  try {
    read = fs.readSync(fd, buffer, 0, buffer.length, offset);
  } finally {
    fs.closeSync(fd);
  }
  const end = buffer.lastIndexOf(10, read - 1) + 1; // dòng cuối có thể đang được ghi dở
  if (!end) return;
  offset += end;
  const added = buffer.toString("utf8", 0, end).split("\n").filter(Boolean).map((line) => JSON.parse(line));
  events.push(...added);
  broadcast("live", added);
}
function pollLive() {
  try {
    readLive();
  } catch {
    // file đang bị xoá / ghi, lần sau đọc lại
  }
}

// ----- Chạy lệnh (mỗi lúc chỉ 1 lệnh) -----
let job = null; // { action, command, note, site, startedAt, stopping, endedAt, code }
let child = null;

function npmCli() {
  const found = [process.env.npm_execpath, path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")].find((f) => f && /npm-cli\.js$/.test(f) && fs.existsSync(f));
  if (!found) throw new Error("Không tìm thấy npm cạnh node. Mở panel bằng: npm run start");
  return found;
}

// full: bật / tắt RUN_FULL_TESTS cho riêng lệnh này (biến môi trường được ưu tiên hơn .env, file .env giữ nguyên)
function start(action, target, full) {
  if (child) throw new Error(`Đang chạy ${job.command}, chờ xong hoặc bấm Stop trước.`);
  const args = npmArgs(action, target);
  const cli = npmCli();
  const env = { ...shellEnv, FORCE_COLOR: "1", PANEL_STOP_FILE: STOP_FILE };
  delete env.NO_COLOR;
  // Test API không dùng cờ này
  const usesFull = action === "continue" || (action === "run" && args[1] !== "test:api");
  if (usesFull) env.RUN_FULL_TESTS = String(full === true);
  // panel.cmd có thể được mở khi node không nằm trong PATH
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") || "PATH";
  env[pathKey] = path.dirname(process.execPath) + path.delimiter + (env[pathKey] ?? "");
  fs.rmSync(STOP_FILE, { force: true });
  if (action === "run") {
    // Playwright sắp dọn test-results/: xoá trước để trang không hiện số của lượt cũ trong lúc chờ
    fs.rmSync(LIVE_FILE, { force: true });
    pollLive();
  }

  loadEnv();
  job = { action, site: readSite(), command: `npm ${args.join(" ")}`, note: usesFull ? `RUN_FULL_TESTS=${env.RUN_FULL_TESTS}` : "", startedAt: Date.now() };
  addLog(`${log && !log.endsWith("\n") ? "\n" : ""}\n\u001b[1m> ${job.command}\u001b[0m${job.note && `  (${job.note})`}\n`);
  // Chạy thẳng npm-cli.js bằng node: Node không cho chạy npm.cmd nếu không qua shell
  const running = (child = spawn(process.execPath, [cli, ...args], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] }));
  const finish = (code) => {
    if (child !== running) return;
    child = null;
    fs.rmSync(STOP_FILE, { force: true });
    pollLive();
    job = { ...job, endedAt: Date.now(), code };
    refreshInfo();
    broadcast("job", job);
  };
  for (const stream of [running.stdout, running.stderr]) stream.setEncoding("utf8").on("data", addLog);
  running.on("error", (e) => {
    addLog(`Không chạy được lệnh: ${e.message}\n`);
    finish(1);
  });
  running.on("close", finish);
  running.on("exit", (code) => setTimeout(finish, 3000, code)); // phòng khi tiến trình con còn giữ output nên không có "close"
  broadcast("job", job);
}

function killTree() {
  if (process.platform === "win32") spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill();
}

function stop(force) {
  if (!child) return;
  // npm run login không có gì phải lưu: session.txt chỉ được ghi ở bước cuối
  if (force || job.action === "login") killTree();
  else fs.writeFileSync(STOP_FILE, ""); // live-reporter.js thấy file này thì dừng gọn, vẫn ghi đủ báo cáo
  job = { ...job, stopping: job.stopping || Date.now() };
  broadcast("job", job);
}

// ----- HTTP -----
function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(body);
}

async function readBody(req) {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 10_000) throw new Error("Request quá dài.");
  }
  return JSON.parse(text || "{}");
}

// Đường dẫn đầy đủ của 1 file trong test-results/; null nếu nằm ngoài thư mục đó, sai loại, hoặc không còn
function resultFile(name, extension) {
  const file = path.resolve(RESULTS_DIR, String(name));
  return file.startsWith(RESULTS_DIR + path.sep) && path.extname(file) === extension && fs.existsSync(file) ? file : null;
}

// Trang chỉ tải được ảnh. trace.zip có token đăng nhập nên không gửi qua HTTP mà mở bằng cửa sổ Trace Viewer của Playwright
function sendImage(res, name) {
  const file = resultFile(name, ".png");
  if (file) send(res, 200, fs.readFileSync(file), "image/png");
  else send(res, 404, "Không có ảnh này", "text/plain; charset=utf-8");
}

function openTrace(name) {
  const file = resultFile(name, ".zip");
  if (!file) throw new Error("Không còn file trace này, lượt chạy mới hơn đã xoá nó.");
  spawn(process.execPath, [require.resolve("@playwright/test/cli"), "show-trace", file], { cwd: ROOT, env: shellEnv, stdio: "ignore" }).on("error", (e) => addLog(`Không mở được trace: ${e.message}\n`));
}

const server = http.createServer(async (req, res) => {
  try {
    // Host lạ = trang web khác trỏ tên miền về 127.0.0.1; Origin lạ = trang web khác tự gửi lệnh
    if (!HOSTS.includes(req.headers.host)) return send(res, 403, "{}");
    const { pathname } = new URL(req.url, URL_ROOT);
    if (req.method === "POST") {
      if (!HOSTS.some((host) => req.headers.origin === `http://${host}`)) return send(res, 403, "{}");
      const body = await readBody(req);
      if (pathname === "/api/command") start(body.action, body.target, body.full);
      else if (pathname === "/api/stop") stop(body.force === true);
      else if (pathname === "/api/trace") openTrace(body.file);
      else return send(res, 404, "{}");
      return send(res, 200, "{}");
    }
    if (pathname === "/") return send(res, 200, fs.readFileSync(path.join(__dirname, "index.html")), "text/html; charset=utf-8");
    if (pathname === "/logo.ico") return send(res, 200, LOGO, "image/x-icon");
    if (pathname === "/api/ping") return send(res, 200, JSON.stringify({ panel: ROOT }));
    if (pathname.startsWith("/image/")) return sendImage(res, decodeURIComponent(pathname.slice("/image/".length)));
    if (pathname === "/api/stream") {
      pollLive();
      refreshInfo();
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" });
      res.write(sse("hello", { job, log, events, info, targets: listTargets().map(({ args, ...t }) => t) }));
      clients.add(res);
      return req.on("close", () => clients.delete(res));
    }
    send(res, 404, "{}");
  } catch (e) {
    if (res.headersSent) res.end();
    else send(res, 400, JSON.stringify({ error: e.message }));
  }
});

function openBrowser() {
  if (process.argv.includes("--no-open")) return;
  const [command, ...args] = { win32: ["explorer", URL_ROOT], darwin: ["open", URL_ROOT] }[process.platform] || ["xdg-open", URL_ROOT];
  spawn(command, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

server.on("error", async (e) => {
  if (e.code !== "EADDRINUSE") throw e;
  const other = await fetch(`${URL_ROOT}/api/ping`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json()).catch(() => null);
  if (other?.panel === ROOT) {
    console.log(`Panel đang mở sẵn: ${URL_ROOT}`);
    return openBrowser();
  }
  console.error(`Cổng ${PORT} đang được chương trình khác dùng. Đặt PANEL_PORT=<cổng khác> trong .env rồi mở lại.`);
  process.exitCode = 1;
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Trang điều khiển test: ${URL_ROOT}`);
  console.log("Giữ cửa sổ này mở trong lúc dùng. Tắt: Ctrl+C.");
  pollLive();
  setInterval(pollLive, 300);
  setInterval(refreshInfo, 5000);
  openBrowser();
});

// Ctrl+C khi đang chạy test: chờ Playwright ghi xong báo cáo rồi mới tắt. Ctrl+C lần nữa thì tắt ngay
process.on("SIGINT", () => {
  if (!child || job.stopping) {
    if (child) killTree();
    return process.exit();
  }
  console.log("Đang dừng lượt chạy, chờ ghi báo cáo... (Ctrl+C lần nữa để tắt ngay)");
  child.on("close", () => process.exit());
  stop(false);
});
