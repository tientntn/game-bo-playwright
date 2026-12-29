// Reporter tự viết: gom mọi test FAIL của lần chạy vào 1 file Markdown dễ đọc cho QA: test-results/failures.md
//
// Khác error-context.md (mỗi test 1 file, kèm cây ARIA dài, viết cho AI), file này:
//   - Gom theo LOẠI lỗi để QA biết cần làm gì: lỗi app đã biết / sai kết quả (nghi bug) / timeout / mạng rớt.
//   - Mỗi lỗi có: màn hình, test kiểm tra gì, kết quả mong đợi vs thực tế, CÁC BƯỚC đã thực hiện (tự dịch từ log của
//     Playwright), ảnh chụp lúc fail, và lệnh chạy lại đúng test đó.
//
// Chạy tiếp bằng npm run continue: test-results/failures.md gộp lỗi của mọi phần (test chạy lại thì lấy kết quả mới nhất);
// lỗi của riêng lần chạy đó ở test-results/phan-N/failures.md. Dữ liệu để gộp nằm trong test-results/failures.json.
//
// Cấu hình trong playwright.config.js:  reporter: [..., ["./tests/helpers/failures-reporter.js"]]
const fs = require("fs");
const path = require("path");
const { unfinished, remaining, testId } = require("./continue-reporter");

const OUTPUT = process.env.FAILURES_OUTPUT || path.resolve(process.cwd(), "test-results", "failures.md"); // FAILURES_OUTPUT: chỉ để thử định dạng mà không ghi đè báo cáo thật
const MAIN = path.resolve(process.cwd(), "test-results", "failures.md"); // báo cáo gộp của mọi lần chạy tiếp
const MAX_STEPS = 18; // số bước gần nhất (trước chỗ lỗi) hiển thị cho mỗi test

const stripAnsi = (s) => String(s || "").replace(/\u001b\[[0-9;]*m/g, "");
const rel = (p) => path.relative(process.cwd(), p).replace(/\\/g, "/");

// ---------------------------------------------------------------------------
// Phân loại lỗi
// ---------------------------------------------------------------------------
const CATEGORIES = {
  known: {
    title: "Lỗi app đã biết (chờ dev sửa)",
    note: "Test được viết để FAIL cho tới khi app sửa (có chú thích \"LỖI ỨNG DỤNG\" trong spec). Không cần điều tra thêm, chỉ cần báo / theo dõi bug.",
  },
  assertion: {
    title: "Sai kết quả - cần xem (nghi bug hoặc test cần cập nhật)",
    note: "Màn hình trả về khác với mong đợi. Làm theo \"Các bước\" bên dưới trên BO để tự kiểm tra: nếu BO đúng thì sửa test, nếu BO sai thì là bug.",
  },
  timeout: {
    title: "Timeout - server hoặc trang phản hồi chậm",
    note: "Thường do server dev quá tải (nhất là khi chạy nhiều worker) chứ chưa chắc là bug. Chạy lại đúng test bằng lệnh bên dưới; nếu chạy riêng vẫn fail thì kiểm tra thủ công bằng các bước.",
  },
  network: {
    title: "Mạng / môi trường (rớt mạng, đổi mạng, không phân giải được domain)",
    note: "Không phải lỗi test. Kiểm tra mạng / VPN rồi chạy lại.",
  },
};

function classify(test, result, error) {
  const msg = stripAnsi(error && (error.message || error.value) || "");
  if (/ERR_NAME_NOT_RESOLVED|ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION|ERR_ABORTED|ERR_TIMED_OUT|ERR_PROXY/i.test(msg)) {
    return "network";
  }
  if (hasKnownBugMarker(test)) return "known";
  if (/Timeout \d+ms exceeded|Test timeout of \d+ms exceeded|waitForResponse|waitForRequest/i.test(msg) && !/expect\(/.test(msg.split("\n")[0])) {
    return "timeout";
  }
  // TypeError kiểu "Cannot read properties of undefined (reading 'list')": response không về -> dữ liệu rỗng
  if (/Cannot read properties of undefined/.test(msg)) return "timeout";
  return "assertion";
}

// Đọc (có cache) các dòng của 1 file spec; không đọc được thì trả về mảng rỗng
const sourceCache = new Map();
function fileLines(file) {
  try {
    if (!sourceCache.has(file)) sourceCache.set(file, fs.readFileSync(file, "utf8").split(/\r?\n/));
    return sourceCache.get(file);
  } catch {
    return [];
  }
}

// Test được đánh dấu lỗi app đã biết bằng comment "LỖI ỨNG DỤNG" ngay phía trên test (tối đa ~8 dòng)
function hasKnownBugMarker(test) {
  const from = Math.max(0, test.location.line - 9);
  return fileLines(test.location.file).slice(from, test.location.line).some((l) => /LỖI ỨNG DỤNG ĐÃ XÁC NHẬN|LỖI ỨNG DỤNG \(/.test(l));
}

// URL đầy đủ của màn hình, lấy từ dòng comment đầu spec: "// Administration > Audit Logs  (https://dev-bo.../admin/audit-logs)"
// Domain thực tế của lần chạy (playwright.config.js: use.baseURL = https://BO_DOMAIN/), không phải domain ghi trong comment đầu spec (vd dev-bo)
function baseUrlOf(test) {
  try {
    const base = test.parent.project().use.baseURL;
    if (base) return base;
  } catch {
    /* không đọc được project */
  }
  return process.env.BO_DOMAIN ? `https://${process.env.BO_DOMAIN}/` : null;
}

function specUrl(test) {
  for (const l of fileLines(test.location.file).slice(0, 4)) {
    const m = l.match(/\((https?:\/\/[^)\s]+)\)/);
    if (m) return m[1];
  }
  return null;
}

// Tên cột bị so sánh sai, đoán từ dòng code bị lỗi: expect(c[COL.module], at) -> "Module"
function columnOf(error) {
  const loc = error && error.location;
  const line = loc ? fileLines(loc.file)[loc.line - 1] : null;
  const m = line && line.match(/\bCOL\.(\w+)/);
  if (!m) return null;
  return /^[a-z]{1,3}$/.test(m[1]) ? m[1].toUpperCase() : fieldName(m[1]); // ip -> IP, maxPayout -> Max Payout
}

// ---------------------------------------------------------------------------
// Dịch log của Playwright thành các bước người không biết lập trình đọc được
// Ví dụ: "Bấm vào ô lọc "House"" / "Chọn "Royal Edge House" trong danh sách đang mở" / "Bấm nút "Search""
// ---------------------------------------------------------------------------
// houseIds -> House ; masterAgentIds -> Master Agent ; gameCategoryId -> Game Category
function fieldName(id) {
  return id
    .replace(/_/g, " ")
    .replace(/Ids?$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());
}

// Tên nút Ant Design hay có tên icon đứng trước: "search Search" -> "Search", "close Reset" -> "Reset"
const cleanButtonName = (n) => n.replace(/^[a-z-]+ (?=[A-Z])/, "").trim();

// Lấy chữ trong .filter({ hasText: ... }) / has-text của chuỗi locator
function textOf(r) {
  let m = r.match(/hasText: \/\^\\s\*(.*?)\\s\*\$\/\w*/) || r.match(/hasText: '([^']*)'/) || r.match(/hasText: "([^"]*)"/);
  if (m) return m[1];
  m = r.match(/getByText\('([^']*)'/);
  return m ? m[1] : null;
}

// Mô tả "cái gì" bằng tiếng Việt từ chuỗi locator; trả về { vi, known }
function describeTarget(raw) {
  const r = String(raw);
  const text = textOf(r);
  const which = /\.first\(\)\s*$/.test(r) ? " đầu tiên" : /\.last\(\)\s*$/.test(r) ? " cuối cùng" : "";
  let m;

  if ((m = r.match(/getByRole\('(\w+)', \{ name: (?:'([^']*)'|\/(.*?)\/\w*)/))) {
    const role = { button: "nút", link: "link", checkbox: "ô tích", tab: "tab", menuitem: "mục menu", columnheader: "tiêu đề cột", textbox: "ô nhập", combobox: "ô chọn", row: "dòng", dialog: "hộp thoại" }[m[1]] || m[1];
    return { vi: `${role} "${cleanButtonName(m[2] ?? m[3])}"`, known: true };
  }
  if ((m = r.match(/getByPlaceholder\('([^']*)'/))) return { vi: `ô nhập "${m[1]}"`, known: true };
  if ((m = r.match(/getByLabel\('([^']*)'/))) return { vi: `ô "${m[1]}"`, known: true };
  // Ô nhập tìm theo id ở cuối chuỗi: ...locator('#list_0_value')
  if ((m = r.match(/locator\('#(\w+)'\)(?:\.(?:first|last)\(\))?\s*$/))) return { vi: `ô "${fieldName(m[1])}"`, known: true };
  if ((m = r.match(/has: (?:page\.)?locator\('#(\w+)'\)/))) return { vi: `ô lọc "${fieldName(m[1])}"`, known: true };
  if (/\.ant-select-item-option/.test(r)) return { vi: text ? `mục "${text}" trong danh sách đang mở` : `một mục${which} trong danh sách đang mở`, known: true };
  if (/\.ant-select-dropdown/.test(r)) return { vi: "danh sách thả xuống", known: true };
  if (/ant-pagination-next/.test(r)) return { vi: 'nút phân trang "trang sau"', known: true };
  if (/ant-pagination-prev/.test(r)) return { vi: 'nút phân trang "trang trước"', known: true };
  if (/ant-pagination-options/.test(r)) return { vi: 'ô chọn "số dòng / trang"', known: true };
  if (/ant-pagination-item-active/.test(r)) return { vi: "số trang đang chọn", known: true };
  if (/ant-pagination-item/.test(r)) return { vi: `số trang${text ? ` "${text}"` : ""}`, known: true };
  if (/manage-column__bu/.test(r)) return { vi: 'nút "Manage Columns" (chọn cột hiển thị)', known: true };
  if (/manage-column__list__items/.test(r)) return { vi: text ? `cột "${text}" trong hộp Manage Columns` : "một cột trong hộp Manage Columns", known: true };
  if (/manage-column/.test(r)) return { vi: "hộp Manage Columns", known: true };
  if (/create-btn/.test(r)) return { vi: 'nút tạo mới (Create / Add)', known: true };
  if (/label-form-title/.test(r)) return { vi: "tiêu đề màn hình", known: true };
  if (/NextGen-filter-element|NextGen-filter-dropdown/.test(r)) return { vi: "một ô lọc", known: true };
  if (/NextGen-modal/.test(r)) return { vi: /modal-title/.test(r) ? "tiêu đề hộp thoại" : "hộp thoại", known: true };
  if (/ant-modal-close/.test(r)) return { vi: "nút (x) đóng hộp thoại", known: true };
  if (/ant-modal-title/.test(r)) return { vi: "tiêu đề hộp thoại", known: true };
  if (/ant-modal/.test(r)) return { vi: "hộp thoại", known: true };
  if (/thead th|ant-table-thead/.test(r)) return { vi: text ? `tiêu đề cột "${text}"` : "tiêu đề cột", known: true };
  if (/ant-table-tbody|tbody tr|ant-table-row/.test(r)) return { vi: `dòng${which} trong bảng${text ? ` có chữ "${text}"` : ""}`, known: true };
  if (/Toastify/.test(r)) return { vi: `thông báo (toast)${text ? ` có chữ "${text}"` : ""}`, known: true };
  if (/ant-tooltip/.test(r)) return { vi: `tooltip${text ? ` có chữ "${text}"` : ""}`, known: true };
  if (/ant-popover/.test(r)) return { vi: "hộp popover", known: true };
  if (/ant-tag/.test(r)) return { vi: "nhãn (tag)", known: true };
  if (/ant-spin/.test(r)) return { vi: "biểu tượng đang tải", known: true };
  if ((m = r.match(/locator\('#(\w+)'\)/))) return { vi: `ô "${fieldName(m[1])}"`, known: true };
  if (text) return { vi: `chữ "${text}"`, known: true };
  // Không nhận ra: giữ selector rút gọn trong ngoặc để dev tra
  const sel = r.length > 70 ? r.slice(0, 67) + "..." : r;
  return { vi: `một phần tử trên trang (${sel})`, known: false };
}

// Bước "mở màn hình" (khớp với text do humanizeStep tạo ra)
const NAV = /^Truy cập màn hình `/;

// Giá trị nhập dài (vd test nhập 256 ký tự) thì rút gọn nhưng vẫn cho biết độ dài
const shortValue = (v) => (v.length > 40 ? `"${v.slice(0, 40)}…" (${v.length} ký tự)` : `"${v}"`);

// Các bước thuần kỹ thuật, QA không cần thấy
function isNoise(t) {
  return (
    /^(Before Hooks|After Hooks|Worker Cleanup|Fixture|Attach|Create context|Create page|Launch browser|Close context|Evaluate|Wait for event|Request ghi dữ liệu)/i.test(t) ||
    /Expect "poll/i.test(t) ||
    /ant-spin|NextGen-filter-bar|breadcrumb|networkidle|load state|Wait for (?:navigation|URL)/i.test(t)
  );
}

// Trả về chuỗi tiếng Việt cho 1 step, hoặc null nếu step không đáng hiển thị
function humanizeStep(step) {
  const t = stripAnsi(step.title || "").trim();
  if (!t) return null;
  if (step.category === "hook" || step.category === "fixture") return null;
  if (isNoise(t)) return null;

  let m;
  if ((m = t.match(/^(?:Navigate to|page\.goto)\s+"?([^"]+)"?/i))) return `Truy cập màn hình \`${m[1]}\``;
  if (/^Reload/i.test(t)) return "Tải lại trang (F5)";
  if ((m = t.match(/^Click\s+(.*)/i))) return `Bấm vào ${describeTarget(m[1]).vi}`;
  // Title có thể là: Fill "giá trị" locator(...)  |  Fill "" locator(...) (xoá)  |  Fill "giá trị" (không kèm locator)
  if ((m = t.match(/^Fill\s+"(.*?)"\s+(.*)$/i))) {
    const where = describeTarget(m[2]).vi;
    return m[1] === "" ? `Xoá nội dung ${where}` : `Nhập dữ liệu: ${shortValue(m[1])} vào ${where}`;
  }
  if ((m = t.match(/^Fill\s+"(.*)"\s*$/i))) return m[1] === "" ? "Xoá nội dung ô đang nhập" : `Nhập dữ liệu: ${shortValue(m[1])} vào ô đang chọn`;
  if ((m = t.match(/^Fill\s+(.*)/i))) return `Xoá nội dung ${describeTarget(m[1]).vi}`;
  if ((m = t.match(/^Hover\s+(.*)/i))) return `Rê chuột vào ${describeTarget(m[1]).vi}`;
  if ((m = t.match(/^Press sequentially\s+"(.*?)"/i)) || (m = t.match(/^Type\s+"(.*?)"/i))) return `Gõ "${m[1]}"`;
  if ((m = t.match(/^Press\s+"?(.*?)"?\s*$/i))) return `Nhấn phím ${m[1]}`;
  if ((m = t.match(/^Check\s+(.*)/i))) return `Tích chọn ${describeTarget(m[1]).vi}`;
  if ((m = t.match(/^Uncheck\s+(.*)/i))) return `Bỏ tích ${describeTarget(m[1]).vi}`;
  if ((m = t.match(/^Select\s+(.*)/i))) return `Chọn ${describeTarget(m[1]).vi}`;
  if ((m = t.match(/^Wait for (?:response|request)/i))) return null; // nhiễu: bước kế tiếp đã nói rõ thao tác
  if ((m = t.match(/^Wait for (?:selector|locator)?\s*(.*)/i))) return `Chờ ${describeTarget(m[1]).vi} xuất hiện`;

  if ((m = t.match(/^Expect "(\w+)"(?:\s*(.*))?/))) {
    // Chỉ giữ các kiểm tra QA hiểu được; bước kiểm tra bị lỗi sẽ được thay bằng phần "Lỗi" bên trên
    if (m[1] === "toHaveURL") return "Kiểm tra: đúng địa chỉ màn hình mong đợi";
    // Không biết kiểm tra cái gì (title không kèm locator) thì bỏ: "Kiểm tra: thấy " không giúp QA làm theo được
    const target = m[2] ? describeTarget(m[2]).vi : "";
    if (!target) return null;
    if (m[1] === "toBeVisible") return `Kiểm tra: thấy ${target}`;
    if (m[1] === "toBeHidden") return `Kiểm tra: không còn thấy ${target}`;
    if (m[1] === "toHaveText" || m[1] === "toContainText") return `Kiểm tra: ${target} có đúng chữ mong đợi`;
    if (m[1] === "toBeEnabled") return `Kiểm tra: ${target} bấm được`;
    if (m[1] === "toBeDisabled") return `Kiểm tra: ${target} bị khoá (không bấm được)`;
    return null; // toHaveCount, toEqual, toBe... quá kỹ thuật
  }
  if (step.category === "test.step") return `**${t}**`;
  return null;
}

// Bước kiểm tra (Expect) khác với bước thao tác (bấm, nhập...): QA chỉ làm theo được các bước thao tác
const isCheck = (text) => /^Kiểm tra:/.test(text);

// Duyệt cây step theo thứ tự thời gian. Mỗi phần tử: { text, err, placeholder }
//   err = bước thật (pw:api / expect) có lỗi; placeholder = bước lỗi nhưng không dịch được (vd expect(...).toEqual)
function flattenSteps(steps, out = []) {
  for (const s of steps || []) {
    const text = humanizeStep(s);
    const leaf = s.category === "pw:api" || s.category === "expect"; // bước thật; test.step / hook chỉ là khung bọc
    const err = !!s.error && leaf;
    if (text) out.push({ text, err });
    else if (err) out.push({ text: "Bước kiểm tra này bị lỗi (xem phần \"Lỗi\" ở trên: mong đợi khác thực tế)", err, placeholder: true });
    // bước con của pw:api (log nội bộ) không cần; chỉ đi sâu vào hook / test.step / hàm bọc
    if (s.steps && s.steps.length && !leaf) flattenSteps(s.steps, out);
  }
  return out;
}

function stepsOf(result) {
  const flat = flattenSteps(result.steps);
  // Bước gây fail test là bước lỗi CUỐI CÙNG; các bước lỗi ở giữa là lỗi đã được test bắt lại (catch) nên bỏ qua
  let lastErr = -1;
  flat.forEach((x, i) => { if (x.err) lastErr = i; });
  const kept = [];
  flat.forEach((x, i) => {
    if (lastErr >= 0 && i > lastErr) return; // bỏ các bước dọn dẹp sau chỗ lỗi
    if (x.placeholder && i !== lastErr) return; // bỏ bước lỗi đã bị bắt lại
    const last = kept[kept.length - 1];
    if (last && last.text === x.text) return; // bỏ trùng liên tiếp
    kept.push({ text: x.text, failed: i === lastErr, check: isCheck(x.text) });
  });
  return collapseRepeats(kept).slice(-MAX_STEPS);
}

// Test lặp cùng một cụm thao tác cho từng bản ghi (vd mở từng master agent: "Truy cập màn hình" + "Bấm vào dòng đầu tiên" x8).
// Giữ 1 lần cụm đó rồi ghi chú số lần lặp, thay vì liệt kê lại từng lần. Bước lỗi (cuối cùng) luôn được giữ nguyên.
function collapseRepeats(steps) {
  const out = [];
  let i = 0;
  while (i < steps.length) {
    let done = false;
    for (let k = 1; k <= 4 && !done; k++) {
      let n = 1;
      while (i + (n + 1) * k <= steps.length && sameBlock(steps, i, i + n * k, k)) n++;
      if (n >= 2) {
        out.push(...steps.slice(i, i + k));
        const what = k === 1 ? "bước trên" : `${k} bước trên`;
        out.push({ text: `Lặp lại ${what} thêm ${n - 1} lần (cho các bản ghi tiếp theo)`, failed: false, check: true });
        i += n * k;
        done = true;
      }
    }
    if (!done) out.push(steps[i++]);
  }
  return out;
}

function sameBlock(steps, a, b, k) {
  for (let j = 0; j < k; j++) {
    if (steps[a + j].failed || steps[b + j].failed || steps[a + j].text !== steps[b + j].text) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Trình bày lỗi
// ---------------------------------------------------------------------------
// Câu mô tả tự đặt trong spec, vd expect(x, `dòng 5 (log 18115)`).toBe(...): Playwright ghi câu đó lên đầu message,
// sau đó là dòng trống rồi mới tới "expect(...)". Đây thường là thông tin QA cần nhất (lỗi ở dòng / bản ghi nào).
function customMessage(raw) {
  const m = raw.match(/^(?:Error: )?([\s\S]+?)\n\s*\n\s*expect\(/);
  const msg = m && m[1].trim();
  return msg && msg.length <= 300 && !/^expect\(|^Locator:|^Call log:/m.test(msg) ? msg : null;
}

// Giải thích lỗi bằng tiếng Việt đơn giản cho QA: { summary, detail, expected, actual }
//   detail = câu mô tả tự đặt trong spec (+ tên cột nếu đoán được) để QA biết chỗ nào sai
function explainError(error) {
  const e = explainErrorCore(error);
  const raw = stripAnsi((error && (error.message || error.value)) || "");
  const parts = [customMessage(raw), columnOf(error) && `cột ${columnOf(error)}`].filter(Boolean);
  if (parts.length) e.detail = parts.join(" · ");
  return e;
}

// expect(danhSach).toEqual([]) thất bại: Playwright in diff "- Array []" / "+ Array [ + "mục 1", + "mục 2" ]".
// Trả về các mục nhận được (mỗi mục thường là 1 câu mô tả dòng vi phạm kèm dữ liệu thực tế / mong đợi) để QA đọc từng dòng; null nếu không phải dạng này.
function emptyArrayViolations(raw) {
  if (!/^- Array \[\]\s*$/m.test(raw)) return null;
  const items = [];
  for (const line of raw.split("\n")) {
    const m = line.match(/^\+ {3}(".*"),?\s*$/);
    if (!m) continue;
    try {
      items.push(JSON.parse(m[1]));
    } catch {
      items.push(m[1]);
    }
  }
  return items.length ? items : null;
}

// expect(a).toEqual(b) thất bại với mảng / object: Playwright in diff (dòng "- " = chỉ có ở MONG ĐỢI, "+ " = chỉ có ở THỰC TẾ, dòng không đổi
// là ngữ cảnh, phần còn lại bị lược bớt). Trả về để QA thấy ngay chỗ lệch:
//   { reordered: false, expected: [giá trị chỉ có ở mong đợi], actual: [giá trị chỉ có ở thực tế] }   (vd mong đợi 148, thực tế 146)
//   { reordered: true,  expected: "... A, B ...", actual: "... B, A ..." }                             (cùng giá trị nhưng khác THỨ TỰ)
// null nếu không có diff.
const MAX_DIFF = 15;
function diffValues(raw) {
  const at = raw.search(/^@@ .* @@/m);
  if (at < 0) return null;
  const seqE = []; // chuỗi theo mong đợi: { v, changed }
  const seqA = []; // chuỗi theo thực tế
  for (const line of raw.slice(at).split(String.fromCharCode(10)).slice(1)) {
    const m = line.match(/^([-+ ]) *([^ ].*)$/);
    if (!m) continue;
    const val = m[2].replace(/,$/, "").trim();
    if (/^[\]\[{}()]+$/.test(val) || /^(Array|Object) [\[{]$/.test(val)) continue; // dòng mở / đóng khối, không phải giá trị
    if (m[1] !== "+") seqE.push({ v: val, changed: m[1] === "-" });
    if (m[1] !== "-") seqA.push({ v: val, changed: m[1] === "+" });
  }
  const onlyE = seqE.filter((x) => x.changed).map((x) => x.v);
  const onlyA = seqA.filter((x) => x.changed).map((x) => x.v);
  if (!onlyE.length && !onlyA.length) return null;
  // Cùng tập giá trị, khác thứ tự: hiện đoạn bị đổi chỗ kèm 1 giá trị ngữ cảnh mỗi bên
  if (onlyE.length === onlyA.length && [...onlyE].sort().join("\u0000") === [...onlyA].sort().join("\u0000")) {
    const win = (seq) => {
      const idx = seq.map((x, i) => (x.changed ? i : -1)).filter((i) => i >= 0);
      const from = Math.max(0, idx[0] - 1);
      const to = Math.min(seq.length - 1, idx[idx.length - 1] + 1);
      return `${from > 0 ? "... " : ""}${seq.slice(from, to + 1).map((x) => x.v).join(", ")}${to < seq.length - 1 ? " ..." : ""}`;
    };
    return { reordered: true, expected: win(seqE), actual: win(seqA) };
  }
  const cut = (arr) => (arr.length > MAX_DIFF ? [...arr.slice(0, MAX_DIFF), `... và ${arr.length - MAX_DIFF} giá trị khác`] : arr);
  return { reordered: false, expected: cut(onlyE), actual: cut(onlyA) };
}

function explainErrorCore(error) {
  const raw = stripAnsi((error && (error.message || error.value)) || "");
  const sec = (ms) => `${Math.round(Number(ms) / 1000)} giây`;
  const grab = (re) => {
    const m = raw.match(re);
    return m ? m[1].trim() : null;
  };
  const locatorLine = grab(/Locator:\s+(.+)/) || grab(/waiting for (locator\(.*|getBy.*)/);
  const target = locatorLine ? describeTarget(locatorLine).vi : null;
  const expected = (grab(/Expected(?: string| pattern| value)?:\s*(.+)/) || "").replace(/^not\s+/, "khác ") || null;
  const actual = grab(/Received(?: string| value| array)?:\s*(.+)/);
  let m;

  if (/ERR_NAME_NOT_RESOLVED|ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION|ERR_ABORTED|ERR_TIMED_OUT/.test(raw)) {
    return { summary: "Mất kết nối mạng nên không mở được BO (không phải lỗi của màn hình)." };
  }
  if ((m = raw.match(/Test timeout of (\d+)ms exceeded/))) {
    return { summary: `Test chạy quá ${sec(m[1])} mà chưa xong (server chậm hoặc màn hình tải quá lâu).` };
  }
  if ((m = raw.match(/waitFor(?:Response|Request): Timeout (\d+)ms/))) {
    return { summary: `Màn hình không nhận được phản hồi từ server trong ${sec(m[1])} (server chậm hoặc quá tải).` };
  }
  if ((m = raw.match(/locator\.\w+: Timeout (\d+)ms/))) {
    return { summary: `Không tìm thấy hoặc không thao tác được ${target || "phần tử cần thiết"} trong ${sec(m[1])}.` };
  }
  if (/expect\(locator\)\.toBeVisible\(\) failed/.test(raw)) return { summary: `Không thấy ${target || "phần tử mong đợi"} trên màn hình.` };
  if (/expect\(locator\)\.toBeHidden\(\) failed|not\.toBeVisible\(\) failed/.test(raw)) return { summary: `${target || "Phần tử"} vẫn còn hiển thị (mong đợi đã ẩn).` };
  if (/expect\(locator\)\.(?:not\.)?toHaveCount\(/.test(raw)) return { summary: `Số lượng ${target || "phần tử"} không đúng.`, expected, actual };
  if (/expect\(locator\)\.not\.toBeEmpty\(\) failed/.test(raw)) return { summary: `${target || "Phần tử"} đang trống, mong đợi có nội dung.` };
  if (/expect\(locator\)\.(toHaveText|toContainText|toHaveValue|toHaveAttribute|toHaveClass)\(/.test(raw)) {
    return { summary: `Nội dung của ${target || "phần tử"} không đúng.`, expected, actual };
  }
  if (/expect\(received\)\.\w+\(/.test(raw)) {
    const items = emptyArrayViolations(raw);
    if (items) return { summary: `Có ${items.length} mục vi phạm (danh sách phải rỗng).`, items, expected: "Không có vi phạm nào (danh sách rỗng)." };
    const d = diffValues(raw);
    if (d && d.reordered) {
      return { summary: "Các giá trị giống nhau nhưng khác THỨ TỰ (chỉ hiện đoạn bị đổi chỗ).", actual: d.actual, expected: d.expected };
    }
    if (d) {
      const none = "(không có giá trị nào khác)";
      return {
        summary: "Giá trị thực tế khác giá trị mong đợi (chỉ liệt kê các giá trị KHÁC NHAU; các giá trị còn lại giống nhau).",
        actual: d.actual.length ? d.actual.join(", ") : none,
        expected: d.expected.length ? d.expected.join(", ") : none,
      };
    }
    return { summary: "Giá trị thực tế khác giá trị mong đợi.", expected, actual };
  }
  if (/TypeError|ReferenceError|Cannot read properties|Cannot convert undefined/.test(raw)) {
    return { summary: "Test không đọc được dữ liệu từ màn hình / API (dữ liệu không về hoặc trống). Thường do server chậm, hãy chạy lại." };
  }
  const first = raw.split("\n").find((l) => l.trim()) || "Không rõ lỗi";
  return { summary: first.replace(/^Error:\s*/, "").slice(0, 200) };
}

function screenshotOf(result, baseDir) {
  const a = (result.attachments || []).find((x) => x.name === "screenshot" && x.path);
  return a ? path.relative(baseDir, a.path).replace(/\\/g, "/") : null;
}

// Ảnh chụp riêng cho từng bản ghi sai (tên attachment "evidence: <bản ghi> @ <url>", xem evidenceIfWrong trong persisted.js)
function evidenceOf(result, baseDir) {
  return (result.attachments || [])
    .filter((x) => x.path && /^evidence: /.test(x.name))
    .map((x) => {
      const m = x.name.replace(/^evidence: /, "").match(/^(.*) @ (.*)$/);
      return { label: m ? m[1] : x.name, url: m ? m[2] : "", file: path.relative(baseDir, x.path).replace(/\\/g, "/") };
    });
}

function screenOf(test) {
  // titlePath: ["", "chromium", "file.spec.js", "Describe 1", ..., "Tên test"] -> bỏ 3 phần đầu
  const parts = test.titlePath().filter(Boolean);
  const idx = parts.findIndex((p) => /\.spec\.js$/.test(p));
  const rest = idx >= 0 ? parts.slice(idx + 1) : parts;
  return { screen: rest[0] || "", group: rest.slice(1, -1).join(" > "), name: rest[rest.length - 1] || test.title };
}

const dataFile = (output) => output.replace(/\.md$/, "") + ".json"; // failures.md -> failures.json

function readReport(output) {
  try {
    return JSON.parse(fs.readFileSync(dataFile(output), "utf8"));
  } catch {
    return { minutes: [], failures: [], flaky: [] };
  }
}

// Gộp báo cáo các phần trước (old) với lượt vừa chạy (cur): test có trong ran (id) thì bỏ kết quả cũ
function merge(old, cur, ran) {
  const keep = (f) => !ran.has(f.id);
  return {
    minutes: [...old.minutes, ...cur.minutes],
    failures: [...old.failures.filter(keep), ...cur.failures],
    flaky: [...old.flaky.filter(keep), ...cur.flaky],
  };
}

class FailuresReporter {
  constructor() {
    this.failures = [];
    this.flaky = [];
    this.total = 0;
    this.passed = 0;
    this.skipped = 0;
    this.start = Date.now();
  }

  onBegin(config, suite) {
    this.config = config;
    this.suite = suite;
    this.start = Date.now();
  }

  onTestEnd(test, result) {
    if (result.status === "skipped") return;
    if (result.status === "passed") {
      if (result.retry > 0) this.flaky.push({ test, result }); // fail lần đầu, pass khi chạy lại
      return;
    }
    // Khi có retry chỉ ghi lần chạy cuối của mỗi test, tránh ghi trùng
    if (result.retry < test.retries) return;
    this.failures.push({ test, result });
  }

  onEnd(fullResult) {
    // Lượt chạy bị dừng giữa chừng: test bị ngắt / đỏ vì mất phiên không phải lỗi thật, sẽ chạy lại bằng npm run continue
    const { lostAt, broken, todo } = unfinished(this.suite);
    this.failures = this.failures.filter((f) => !broken.has(f.test));
    for (const f of this.failures) {
      f.error = (f.result.errors && f.result.errors[0]) || f.result.error;
      f.cat = classify(f.test, f.result, f.error);
    }

    try {
      this.write(OUTPUT, this.reportFor(OUTPUT), { lostAt, left: todo.size });
      if (process.env.CONTINUE_RUN) {
        const ran = new Set(this.suite.allTests().filter((t) => t.results.length && !broken.has(t)).map((t) => testId(this.config, t)));
        const report = merge(readReport(MAIN), this.reportFor(MAIN), ran);
        this.write(MAIN, report, { lostAt, left: remaining(this.config, this.suite).length });
        if (report.failures.length) console.log(`\nChi tiết các test lỗi của mọi phần (dễ đọc cho QA): ${rel(MAIN)}`);
      } else if (this.failures.length) console.log(`\nChi tiết các test lỗi (dễ đọc cho QA): ${rel(OUTPUT)}`);
    } catch (e) {
      console.log("Không ghi được failures.md:", e.message);
    }
  }

  // Dữ liệu báo cáo của lượt chạy này; link ảnh tính theo chỗ đặt báo cáo (output)
  reportFor(output) {
    const item = (test) => ({
      id: testId(this.config, test),
      file: rel(test.location.file),
      line: test.location.line,
      api: (test.parent?.project?.()?.name || test.titlePath()[1]) === "api",
    });
    return {
      minutes: [(Date.now() - this.start) / 60000],
      failures: this.failures.map((f) => {
        const L = [];
        this.renderFailure(L, f, path.dirname(output));
        return { ...item(f.test), cat: f.cat, text: L.join("\n") };
      }),
      flaky: this.flaky.map(({ test }) => {
        const { screen, name } = screenOf(test);
        return { ...item(test), text: `${screen} > ${name}` };
      }),
    };
  }

  write(output, report, status) {
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(dataFile(output), JSON.stringify(report));
    fs.writeFileSync(output, this.render(report, status), "utf8");
  }

  // left: số test chưa chạy (lượt bị dừng giữa chừng), lostAt: lúc mất phiên đăng nhập
  render({ minutes, failures, flaky }, { lostAt, left }) {
    const byCat = { known: [], assertion: [], timeout: [], network: [] };
    for (const f of failures) byCat[f.cat].push(f);
    const duration = minutes.reduce((a, b) => a + b, 0).toFixed(1);

    const L = [];
    L.push("# Báo cáo test lỗi");
    L.push("");
    L.push(`Chạy lúc: ${new Date().toLocaleString("vi-VN")} | Thời gian: ${duration} phút${minutes.length > 1 ? ` (gộp ${minutes.length} phần)` : ""} | Kết quả: **${failures.length} test lỗi**${flaky.length ? `, ${flaky.length} test chập chờn (pass sau khi chạy lại)` : ""}`);
    L.push("");
    if (left) {
      const why = lostAt ? `mất phiên đăng nhập lúc ${new Date(lostAt).toLocaleTimeString("vi-VN")}` : "bị ngắt";
      L.push(`> ⚠ **Lượt chạy dừng giữa chừng** (${why}): còn ${left} test chưa chạy, không tính là lỗi. Chạy tiếp: \`npm run continue\`${lostAt ? " (sau khi copy session.txt mới và đóng tab BO)" : ""}.`);
      L.push("");
    }
    if (!failures.length) {
      L.push("Không có test nào lỗi.");
    } else {
      L.push("| Loại | Số test | QA cần làm gì |");
      L.push("|---|---|---|");
      const todo = {
        known: "Chỉ theo dõi bug đã báo dev",
        assertion: "**Kiểm tra thủ công theo các bước** để biết là bug hay test cần sửa",
        timeout: "Chạy lại đúng test; nếu vẫn fail mới kiểm tra thủ công",
        network: "Kiểm tra mạng / VPN rồi chạy lại",
      };
      for (const k of ["assertion", "known", "timeout", "network"]) {
        L.push(`| ${CATEGORIES[k].title} | ${byCat[k].length} | ${todo[k]} |`);
      }
      L.push("");
      L.push("> Cách đọc: mỗi lỗi có **Kiểm tra** (test đang kiểm tra điều gì), **Kết quả** (vì sao không đạt), **Mong đợi**, **Các bước đã thực hiện** (để QA làm lại trên BO) và ảnh lúc lỗi.");
      L.push("> Các bước được dịch tự động từ log nên chỉ là gợi ý; nếu thấy bước nào khó hiểu, hãy làm theo mô tả ở mục \"Kiểm tra\".");
      L.push("");

      for (const k of ["assertion", "known", "timeout", "network"]) {
        if (!byCat[k].length) continue;
        L.push(`## ${CATEGORIES[k].title} (${byCat[k].length})`);
        L.push("");
        L.push(`_${CATEGORIES[k].note}_`);
        L.push("");
        // gom theo file spec cho dễ tìm
        const files = {};
        for (const f of byCat[k]) (files[f.file] ||= []).push(f);
        for (const [file, list] of Object.entries(files)) {
          L.push(`### ${file} (${list.length})`);
          L.push("");
          for (const f of list) L.push(f.text);
        }
      }
    }

    if (flaky.length) {
      L.push("## Test chập chờn (fail lần đầu, pass khi chạy lại)");
      L.push("");
      for (const f of flaky) L.push(`- ${f.file}:${f.line} - ${f.text}`);
      L.push("");
    }

    if (failures.length) this.renderRerun(L, failures, "Chạy lại tất cả test lỗi", "Sau khi chạy xong, file này được tạo lại và chỉ còn các test vẫn lỗi.");
    if (flaky.length) this.renderRerun(L, flaky, "Chạy lại các test chập chờn", "Dùng để kiểm tra xem lỗi có lặp lại không; nếu fail thì chi tiết lỗi sẽ được ghi vào file này.");
    return L.join("\n");
  }

  // Cuối file: lệnh chạy lại TẤT CẢ test lỗi (UI và API dùng script npm khác nhau).
  // Chọn test theo "file:dòng" thay vì -g "tên test" vì tên test có dấu nháy / ngoặc / % làm hỏng lệnh trong shell.
  renderRerun(L, items, title, hint) {
    const groups = { ui: { script: "test:ui", refs: new Set() }, api: { script: "test:api", refs: new Set() } };
    for (const f of items) groups[f.api ? "api" : "ui"].refs.add(`${f.file}:${f.line}`);

    L.push(`## ${title}`);
    L.push("");
    L.push(`Chạy từ thư mục gốc của project. ${hint}`);
    L.push("");
    for (const g of Object.values(groups)) {
      if (!g.refs.size) continue;
      L.push(`**${g.script === "test:api" ? "Test API" : "Test UI"} (${g.refs.size} test):**`);
      L.push("");
      L.push("```");
      // Windows giới hạn ~8000 ký tự cho 1 dòng lệnh: nhiều test quá thì tách thành nhiều lệnh
      let line = "";
      for (const ref of g.refs) {
        const cmd = `npm run ${g.script} --`;
        if (line && line.length + ref.length + 1 > 7000) {
          L.push(line);
          line = "";
        }
        line = line ? `${line} ${ref}` : `${cmd} ${ref}`;
      }
      if (line) L.push(line);
      L.push("```");
      L.push("");
    }
  }

  renderFailure(L, f, baseDir) {
    const { test, result, error } = f;
    const { screen, group, name } = screenOf(test);
    const why = explainError(error);
    const steps = stepsOf(result);
    const urlStep = steps.find((s) => NAV.test(s.text));
    const stepUrl = urlStep ? urlStep.text.match(/`(.*)`/)[1] : null;
    // Ưu tiên URL đầy đủ ghi ở đầu spec (có domain) nếu khớp với đường dẫn test đã mở
    const headerRaw = specUrl(test);
    const base = baseUrlOf(test);
    let header = headerRaw;
    if (headerRaw && base) {
      try {
        const u = new URL(headerRaw);
        header = new URL(u.pathname + u.search, base).href; // giữ đường dẫn của spec, đổi domain theo môi trường đang chạy
      } catch {
        header = headerRaw;
      }
    }
    const url = header && (!stepUrl || header.endsWith(stepUrl)) ? header : stepUrl;
    const open = url ? `Truy cập màn hình \`${url}\`` : `Truy cập màn hình **${screen}**`;

    L.push(`#### ${screen}${group ? " > " + group : ""}`);
    L.push(`**Kiểm tra:** ${name}`);
    L.push("");
    L.push("**Kết quả:**");
    L.push(`- ❌ ${why.summary}`);
    if (why.detail) L.push(`- Lỗi ở: ${why.detail}`);
    if (why.actual) L.push(`- Thực tế: ${why.actual}`);
    if (why.items) {
      L.push("");
      L.push("**Chi tiết từng mục lỗi (dữ liệu thực tế so với mong đợi):**");
      for (const it of why.items.slice(0, 40)) L.push(`- ${it}`);
      if (why.items.length > 40) L.push(`- ... và ${why.items.length - 40} mục khác`);
    }
    L.push("");
    L.push("**Mong đợi:**");
    L.push(why.expected || 'Xem mục "Kiểm tra" ở trên.');
    L.push("");

    // Các bước thao tác (bấm, nhập, chọn...) mới giúp QA làm lại được; chỉ có "Kiểm tra: ..." thì không đủ.
    // Khi không có bước thao tác nào (vd test chỉ so sánh dữ liệu bảng với response API) thì chỉ dẫn bằng lời.
    const actions = steps.filter((s) => !s.failed && !s.check && !NAV.test(s.text));
    // Test so khớp bảng với response API: bước lỗi là 1 phép so sánh dữ liệu, không phải thao tác trên màn hình
    const isApiCompare = /response API/i.test(name);
    const failedText = isApiCompare
      ? `❌ Đối chiếu${why.detail ? ` **${why.detail}**` : " từng dòng"} với response của API (mở DevTools F12 > Network, xem request gửi khi bấm Search): giá trị trên bảng không khớp response.`
      : `❌ Đến bước này thì không đạt${why.detail ? ` (${why.detail})` : ""}`;
    const list = [];
    if (actions.length >= 1) {
      // Bước mở màn hình đầu tiên ghi URL đầy đủ; nếu log không có bước mở màn hình thì thêm vào đầu
      let opened = false;
      for (const s of steps) {
        if (s.failed) list.push(failedText);
        else if (NAV.test(s.text) && !opened) {
          list.push(open);
          opened = true;
        } else list.push(s.text);
      }
      if (!opened) list.unshift(open);
    } else {
      list.push(open);
      if (isApiCompare) {
        list.push("Bấm nút **Search**");
        list.push(failedText);
      } else {
        list.push(`Thực hiện theo mô tả ở mục "Kiểm tra"${why.detail ? ` (chỗ lỗi: **${why.detail}**)` : ""} rồi so sánh với mục "Kết quả"`);
      }
    }
    L.push("**Các bước đã thực hiện (gần nhất):**");
    list.forEach((t, i) => L.push(`${i + 1}. ${t}`));

    const shot = screenshotOf(result, baseDir);
    const evidence = evidenceOf(result, baseDir);
    if (evidence.length) {
      L.push("");
      L.push("**Ảnh màn hình của từng bản ghi sai (chụp ngay lúc đọc bản ghi đó):**");
      for (const e of evidence.slice(0, 10)) L.push(`- ${e.label}${e.url ? ` - ${e.url}` : ""}: [${e.file}](${e.file})`);
      if (evidence.length > 10) L.push(`- ... và ${evidence.length - 10} ảnh khác`);
    }
    if (shot) {
      L.push("");
      L.push(evidence.length ? `**Ảnh lúc test kết thúc (chỉ là trang của bản ghi cuối cùng được mở, không phải bản ghi sai):** [${shot}](${shot})` : `**Ảnh lúc lỗi:** [${shot}](${shot})`);
    }
    L.push("");
  }
}

module.exports = FailuresReporter;
module.exports.explainError = explainError; // để kiểm tra định dạng lỗi mà không cần chạy test
