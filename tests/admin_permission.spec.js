// Administration > Permissions  (https://dev-bo.royaledge.io/admin/permission)
//
// Chạy (project "chromium"; session nạp từ playwright/.auth/session.txt qua tests/helpers/session.js):
//   npx playwright test tests/admin_permission.spec.js --project=setup --project=chromium
//
// Màn hình danh sách "Permissions": danh sách TOÀN BỘ quyền (permission) của hệ thống (API permission/manage/list, filters.sasEntityId luôn = [1]).
// Mỗi quyền có tên (Name), URL, cờ Public và danh sách "capabilities" (mỗi capability = { category, type, hierarchyMap }):
//   - capability cho biết quyền này thuộc nhóm (category) nào, loại thao tác (type) gì, và cấp (hierarchy 1..4) nào được dùng.
//   - Quyền Public = true KHÔNG có capability; quyền Public = false luôn có >= 1 capability.
//  - Filter: Name ("name", input, không phân biệt hoa thường, khớp 1 phần, tự cắt khoảng trắng đầu/cuối), URL ("url", input),
//    Category ("category", input, tìm trong category của các capability), Type ("types", dropdown chọn NHIỀU: CREATE DELETE EDIT EXECUTE EXPORT IMPORT LIST VIEW,
//    quyền khớp khi có ÍT NHẤT 1 capability thuộc loại đó), Public ("public", dropdown chọn 1: False / True, gửi boolean).
//    Filter rỗng thì KHÔNG gửi key đó lên API. Filter / số dòng / sort được app nhớ ở localStorage
//    (DEV-admin_permission_filter, DEV-admin_permission_page_size, sorter__admin_permission) và nạp lại sau reload.
//  - Bảng 6 cột: ID / Name / URL / Public / Capabilities / Action. ID / Name / URL sort được (sortBy id | name | url); Public, Capabilities, Action không sort.
//    Cột ID đang là mặc định (id desc): click đầu tiên về "không sort" và KHÔNG gọi API, click 2 = asc, click 3 = desc.
//    Name / URL: asc -> desc -> về mặc định (id desc).
//  - Cột Public là tag True / False. Cột Capabilities là nút "N Items" (N = số capability): N = 0 thì nút bị khoá; N >= 1 mở hộp thoại
//    "Capabilities - <tên quyền> (N Items)" gồm bảng # / Category / Type / Roles (Roles là các tag cấp Admin / House / Master Agent / Agent), có phân trang riêng
//    (mặc định 20 / page; 10 / 20 / 50 / 100), đóng bằng nút X (Close) hoặc Esc. Cột Action chỉ có 1 icon Update (/admin/permission/update/{id});
//    KHÔNG có View, xoá, Export, chọn dòng.
//  - Add New -> /admin/permission/create: Permission Name, API Url, Public (True / False). Chọn Public = False thì hiện thêm bảng "Capabilities"
//    (cột Category Permission / Type / Roles / Delete) + nút "Add Capability"; mỗi dòng: Category (ô gõ tự do, gợi ý theo permission/list), Type
//    (List View Create Edit Delete Execute Export Import), Roles (checkbox Admin / House / Master Agent / Agent, bắt buộc >= 1), nút Delete (xoá dòng, không hỏi xác nhận).
//    Public = False bắt buộc có >= 1 capability, 2 dòng cùng Category + Type bị báo "Duplicate capability".
//    Save gọi permission/create {name, url, isPublic, capabilities:[{category, type, hierarchyMap}]} (Public = True thì capabilities = []);
//    thành công thì toast Success và quay về danh sách.
//  - Update: permission/view {id} nạp form giống Create; Save gọi permission/update {id, name, url, isPublic, capabilities}.
//
// AN TOÀN DỮ LIỆU:
//  - Mọi describe trừ cuối là "chỉ đọc": request ghi (permission/create, permission/update) bị chặn ở tầng mạng (route.abort); test kiểm tra payload / thông báo
//    dùng route.fulfill trả response GIẢ (request KHÔNG tới server). afterEach so sánh chính xác request ghi bắt được (watchWrites) với danh sách được phép (allowedWrites).
//    Quyền có sẵn của team chỉ bị thao tác bằng request GIẢ, không bao giờ bị ghi thật. permission/list (gợi ý Category của form) là request ĐỌC.
//  - Describe cuối "CRUD (ghi dữ liệu thật)" được gắn cờ RUN_FULL_TESTS (tests/helpers/flags.js, xem RUN_FULL_TESTS.md):
//    RUN_FULL_TESTS=false (mặc định) -> cả nhóm bị skip, KHÔNG gửi request ghi nào; =true -> mới chạy.
//    Nhóm này chạy tuần tự, CHỈ thao tác trên 1 quyền QA (name "QA_UI_PERM_<timestamp>", capability category "QA_UI_CATEGORY", Public = False, capability VIEW cho Admin):
//      * Màn hình KHÔNG có chức năng xoá quyền (API cũng không có endpoint xoá) -> quyền QA KHÔNG dọn được bằng UI, nên test chỉ TẠO khi chưa có quyền
//        QA_UI_PERM_ nào (tối đa 1 lần trong cả vòng đời), các lần chạy sau dùng lại quyền đó. Mọi test sửa (name / url / capability / Public)
//        đều khôi phục về giá trị gốc trong finally + afterAll.
//      * Không có test "tạo trùng": dữ liệu hiện tại có sẵn quyền trùng tên (server không chặn trùng tên) nên tạo trùng thật sẽ sinh thêm bản ghi rác không xoá được.
//      * afterEach kiểm tra mọi request ghi chỉ nhắm vào quyền QA này (permission/update có id = id quyền QA; permission/create chỉ với name QA_UI_PERM_...).
//  - Không hard-code dữ liệu: quyền / category dùng cho test đều lấy từ response list / permission/list.
const { test, expect } = require("@playwright/test");
const { viewTest, openOrReuse } = require("./helpers/shared-page");
const { filterEl, resetBtn, dialog, bodyOf, ORIGIN, openDropdown, settleScoped: settle } = require("./helpers/ui");
const { buildStorageState } = require("./helpers/session");
const { RUN_FULL_TESTS, SKIP_WRITE_REASON } = require("./helpers/flags");
const { isOtpPolicy, fulfillEmptyOtpPolicy, attachOtp, reserveOtp } = require("./helpers/otp");

const VIEWPORT = { width: 1920, height: 1080 };
test.use({
  viewport: VIEWPORT,
  // Session gọn: chỉ các key đăng nhập, không cookie (token gửi qua header Bearer từ localStorage)
  storageState: buildStorageState(),
});

const URL = "/admin/permission";

// Đúng thứ tự hiển thị
const COLUMNS = ["ID", "Name", "URL", "Public", "Capabilities", "Action"];
const COL = { id: 0, name: 1, url: 2, public: 3, capabilities: 4, action: 5 };
const FILTERS = [
  ["name", "Name"],
  ["url", "URL"],
  ["category", "Category"],
  ["types", "Type"],
  ["public", "Public"],
];
const PAGE_SIZES = ["10 / page", "20 / page", "50 / page", "100 / page", "200 / page"];
const DEFAULT_BODY = {
  page: 1,
  pageSize: 10,
  sortBy: "id",
  sortDirection: "desc",
  filters: { sasEntityId: [1] },
};
const SORTABLE = { ID: "id", Name: "name", URL: "url" };
const TYPE_FILTER_OPTIONS = ["CREATE", "DELETE", "EDIT", "EXECUTE", "EXPORT", "IMPORT", "LIST", "VIEW"];
const TYPE_FORM_OPTIONS = ["List", "View", "Create", "Edit", "Delete", "Execute", "Export", "Import"];
const HIERARCHY = { 1: "Admin", 2: "House", 3: "Master Agent", 4: "Agent" }; // hierarchyMap -> tên cấp (checkbox Roles value 1..4)
const QA_PREFIX = "QA_UI_PERM_"; // name của quyền QA: QA_UI_PERM_<timestamp>
const QA_CATEGORY = "QA_UI_CATEGORY";

// Thông báo của form / toast (đọc từ màn hình thật)
const MSG = {
  name: "Please enter Permission Name",
  url: "Please enter API Url",
  status: "Please select status", // lỗi của ô Public (chưa chọn)
  noCaps: "At least one capability is required", // Public = False nhưng chưa có dòng capability nào
  category: "Please enter category",
  type: "Please select type",
  roles: "Please select at least one role",
  duplicate: "Duplicate capability",
  noEntries: "There are no entries found",
};

// Request đọc dữ liệu - mọi POST tới boapi còn lại coi là GHI (permission/create, permission/update).
// permission/list (gợi ý Category của form) và permission/manage/list đều khớp "/list" nên là request đọc.
const READ = /\/(list|details|download|view)(\?|$)|\/dropdown\/|_dropdown(\?|$)|\/auth\/otp-policy(\?|$)/;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
// Dùng được cho cả Request (waitForRequest) lẫn Response (waitForResponse)
const reqOf = (r) => (typeof r.request === "function" ? r.request() : r);
const post = (r) => reqOf(r).method() === "POST";
const endsWith = (s) => (r) => post(r) && reqOf(r).url().endsWith(s);
const isList = endsWith("/permission/manage/list");
const isPermList = endsWith("/permission/list"); // gợi ý Category cho form Create / Update
const isView = endsWith("/permission/view");
const isCreate = endsWith("/permission/create");
const isUpdate = endsWith("/permission/update");

const exact = (s) => new RegExp(`^\\s*${s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\s*$`);
const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const num = (s) => parseFloat(String(s).replace(/[,%+]/g, ""));
const asc = (a, b) => a - b;
const typeLabel = (t) => t.charAt(0) + t.slice(1).toLowerCase(); // "CREATE" -> "Create" (nhãn trong form / hộp thoại)
const sortedMap = (c) => [...(c.hierarchyMap ?? [])].sort(asc);
const rolesOf = (c) => sortedMap(c).map((h) => HIERARCHY[h]); // tag Roles mong đợi của 1 capability
const capKey = (c) => `${c.category}|${c.type}|${sortedMap(c).join(",")}`; // so sánh capability không phụ thuộc thứ tự
const capKeys = (caps) => (caps ?? []).map(capKey).sort();
const capPlain = (c) => ({ category: c.category, type: c.type, hierarchyMap: c.hierarchyMap });
const itemsText = (n) => `${n} Items`; // nhãn nút ở cột Capabilities
const hasCap = (x, pred) => (x.capabilities ?? []).some(pred);

// Bảng chính (luôn là .ant-table đầu tiên trong DOM; hộp thoại Capabilities được thêm SAU CÙNG)
const table = (page) => page.locator(".ant-table").first();
const rows = (page) => table(page).locator("tbody tr.ant-table-row");
const rowAt = (page, i) => rows(page).nth(i);
const cellAt = (page, i, col) => rowAt(page, i).locator("td").nth(col);
const th = (page, name) => table(page).locator("thead th").filter({ hasText: exact(name) });
const rowOfId = (page, id) => rows(page).filter({ has: page.locator("td:first-child").filter({ hasText: exact(String(id)) }) });
// Icon hành động của 1 dòng (chỉ có 1: Update)
const actionIcon = (row) => row.locator(".column-actions svg").first();
// Nút "N Items" ở cột Capabilities của dòng i
const capBtn = (page, i) => cellAt(page, i, COL.capabilities).locator("button");

const summary = (page) => page.getByText(/^Showing \d+ - \d+ of [\d,]+ records$/);
const searchBtn = (page) => page.getByRole("button", { name: "search Search" });
const addBtn = (page) => page.getByRole("button", { name: /Add New/ });
const breadcrumb = (page) => page.locator("nav.ant-breadcrumb");
const filterToggle = (page) => page.locator(".NextGen-list-layout__filter-control__filter-btn");
const pageSizeSelect = (page) => page.locator(".ant-pagination-options .ant-select").first();
const toasts = (page) => page.locator(".Toastify__toast");
const openOptions = (page) =>
  page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option");
const tooltip = (page, text) => page.locator(".ant-tooltip:not(.ant-tooltip-hidden)").filter({ hasText: exact(text) });
const columnBtn = (page) => page.locator("button.NextGen-popover-manage-column__buton");
const columnPopover = (page) => page.locator(".NextGen-popover-manage-column");

// Hộp thoại Capabilities (role=dialog)
const capDialog = (page) => dialog(page);
const capDialogRows = (page) =>
  capDialog(page)
    .locator("tbody tr.ant-table-row")
    .evaluateAll((trs) =>
      trs.map((tr) => ({
        no: tr.children[0].innerText.trim(),
        category: tr.children[1].innerText.trim(),
        type: tr.children[2].innerText.trim(),
        roles: [...tr.children[3].querySelectorAll(".ant-tag")].map((t) => t.innerText.trim()),
      })),
    );

// Form Create / Update
const saveBtn = (page) => page.getByRole("button", { name: "Save", exact: true });
const cancelBtn = (page) => page.getByRole("button", { name: /Cancel$/ });
const nameInput = (page) => page.locator("#name");
const urlInput = (page) => page.locator("#url");
const publicRadio = (page, value) => page.locator("label.ant-radio-wrapper").filter({ hasText: exact(value ? "True" : "False") });
const formErrors = (page) => page.locator(".ant-form-item-explain-error");
const formLabels = (page) => page.locator("label").filter({ hasText: /^(Permission Name|API Url|Public|Capabilities)$/ });
// Bảng Capabilities của form (chỉ có khi Public = False)
const capTable = (page) => page.locator("form .ant-table");
const capRows = (page) => capTable(page).locator("tbody tr.ant-table-row");
const capRow = (page, i) => capRows(page).nth(i);
const capCategoryInput = (page, i) => capRow(page, i).locator("input[id$=_category]");
const capTypeSelect = (page, i) => capRow(page, i).locator(".ant-select").filter({ has: page.locator("input[id$=_type]") });
const capRoleBox = (page, i, h) => capRow(page, i).locator("label.ant-checkbox-wrapper").filter({ has: page.locator(`input[value="${h}"]`) });
const capDelete = (page, i) => capRow(page, i).locator('button[aria-label="Delete"]');
const addCapBtn = (page) => page.getByRole("button", { name: /Add Capability/ });

// Mở màn hình và chờ lần load đầu tiên (default filter) xong
async function openPage(page) {
  test.setTimeout(Math.max(test.info().timeout, 90000)); // không hạ timeout đã nới ở các test CRUD khi openPage được gọi lại giữa test
  const firstLoad = page.waitForResponse(isList, { timeout: 60000 });
  firstLoad.catch(() => {}); // tránh unhandled rejection khi test kết thúc sớm
  await page.goto(URL);
  // Session hết hạn -> app chuyển về /login và không bao giờ gọi API: báo lỗi rõ ràng thay vì chờ timeout
  const redirectedToLogin = page
    .waitForURL(/\/login/, { timeout: 20000 })
    .then(() => true)
    .catch(() => false);
  if (await Promise.race([firstLoad.then(() => false), redirectedToLogin])) {
    throw new Error(
      "Bị chuyển về /login: session trong playwright/.auth/session.txt đã hết hạn (backend chỉ cho 1 session/tài khoản - đăng nhập ở nơi khác sẽ làm session này mất hiệu lực; token chỉ sống khoảng 1 giờ). Copy lại localStorage từ DevTools.",
    );
  }
  await firstLoad;
  await settle(page);
  await expect(page.locator(".NextGen-filter-bar")).toBeVisible();
}

// Bấm Search, trả về { body, status, json }. Lấy response từ chính request vừa gửi.
async function search(page) {
  const [req] = await Promise.all([page.waitForRequest(isList), searchBtn(page).click()]);
  const res = await req.response();
  const json = await res.json();
  await settle(page);
  return { body: bodyOf(req), status: res.status(), json };
}

// Thực hiện 1 hành động làm bảng gọi lại API (đổi trang, sort...) rồi trả về { body, json }
async function reloadFull(page, action) {
  const [req] = await Promise.all([page.waitForRequest(isList), action()]);
  const res = await req.response();
  const json = await res.json();
  await settle(page);
  return { body: bodyOf(req), json };
}
const reloadBy = async (page, action) => (await reloadFull(page, action)).body;

// Đổi sang 200 dòng / trang (để lấy nhiều quyền hơn cho các test cần dữ liệu đặc biệt). Trả về { body, json }
async function loadAll(page) {
  await pageSizeSelect(page).click();
  return reloadFull(page, () => openOptions(page).filter({ hasText: "200 / page" }).click());
}

// Bấm Reset và gom MỌI request list gửi đi cho tới khi mạng yên; trả về danh sách body (request cuối = trạng thái bảng cuối cùng).
// Lưu ý: Reset CHỈ gọi lại API khi filter / sort đang áp dụng khác mặc định.
async function resetBodies(page) {
  const bodies = [];
  const onRequest = (r) => {
    if (isList(r)) bodies.push(bodyOf(r));
  };
  page.on("request", onRequest);
  try {
    // Filter đang là mặc định thì Reset không gọi API -> chờ ngắn rồi đi tiếp (không treo tới hết timeout)
    const first = page.waitForRequest(isList, { timeout: 5000 }).catch(() => null);
    await resetBtn(page).click();
    await first;
    await settle(page);
  } finally {
    page.off("request", onRequest);
  }
  return bodies;
}

const headers = async (page) => (await table(page).locator("thead th").allInnerTexts()).map((t) => t.trim());
const totalOf = async (page) => num((await summary(page).innerText()).match(/of ([\d,]+) records/)[1]);

// Lấy toàn bộ giá trị của 1 cột (theo tên header) ở trang hiện tại
async function columnValues(page, name) {
  await expect.poll(() => headers(page), { message: `Không thấy cột "${name}"` }).toContain(name);
  const idx = (await headers(page)).indexOf(name);
  return rows(page).evaluateAll((trs, i) => trs.map((tr) => tr.children[i].innerText.replace(/\s+/g, " ").trim()), idx);
}

// Toàn bộ ô của bảng ở trang hiện tại: [{ cells: [text...], publicClass, capDisabled }]
const tableMatrix = (page) =>
  rows(page).evaluateAll((trs) =>
    trs.map((tr) => ({
      cells: [...tr.children].map((td) => td.innerText.replace(/\s+/g, " ").trim()),
      publicClass: tr.children[3]?.querySelector(".ant-tag")?.className ?? "",
      capDisabled: tr.children[4]?.querySelector("button")?.disabled ?? null,
    })),
  );

// Chọn option (theo text) của filter dạng dropdown (Type: chọn nhiều, Public: chọn 1) rồi đóng dropdown.
async function selectOption(page, id, text) {
  await openDropdown(page, id);
  await openOptions(page).filter({ hasText: exact(text) }).first().click();
  // Dropdown chọn nhiều không tự đóng và Esc cũng không đóng được -> click ra ngoài
  await breadcrumb(page).click();
  await expect(openOptions(page)).toHaveCount(0);
}

// Gõ vào filter dạng input (Name / URL / Category): input bị ẩn cho tới khi click label
async function typeFilter(page, id, value) {
  await filterEl(page, id).locator("label").first().click();
  await filterEl(page, id).locator("input").fill(value);
}

// Giá trị đang chọn (chip) của 1 filter dropdown
const selectedTitles = (page, id) =>
  filterEl(page, id)
    .locator(".ant-select-selection-item[title]")
    .evaluateAll((els) => els.map((e) => e.getAttribute("title")));

// Ghi lại mọi request POST KHÔNG phải đọc dữ liệu (url + body đã bỏ traceId)
function watchWrites(page) {
  const writes = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /boapi/.test(r.url()) && !READ.test(r.url())) {
      writes.push({ url: r.url().replace(/^.*\/v1\//, ""), body: bodyOf(r) });
    }
  });
  return writes;
}

// Lớp bảo hiểm: chặn không cho request ghi dữ liệu thật tới server (request vẫn được watchWrites ghi nhận)
async function blockWrites(page) {
  await page.route(/boapi/, (route) => {
    const r = route.request();
    if (isOtpPolicy(r)) return fulfillEmptyOtpPolicy(route);
    if (r.method() === "POST" && !READ.test(r.url())) return route.abort();
    return route.continue();
  });
}

// Dùng cho test kiểm tra payload / thông báo: request ghi vẫn KHÔNG tới server, được trả về response GIẢ
// (route đăng ký sau được ưu tiên hơn route chặn ở beforeEach)
async function mockWrites(page, response) {
  await page.route(/boapi/, (route) => {
    const r = route.request();
    if (isOtpPolicy(r)) return fulfillEmptyOtpPolicy(route);
    if (r.method() === "POST" && !READ.test(r.url())) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true" },
        body: JSON.stringify(response),
      });
    }
    return route.continue();
  });
}
const MOCK_OK = { status: "success", messageCode: "SUCCESS", message: "OK", data: {} };

// --- Hộp thoại Capabilities ---
async function openCaps(page, i) {
  await capBtn(page, i).click();
  await expect(capDialog(page)).toBeVisible();
}

async function closeCaps(page) {
  await capDialog(page).getByRole("button", { name: "Close" }).click();
  await expect(capDialog(page)).toHaveCount(0);
}

// Dòng hộp thoại mong đợi của 1 danh sách capability: "category|Type|Admin,House" (không phụ thuộc thứ tự dòng)
const expectedDialogKeys = (caps) => caps.map((c) => `${c.category}|${typeLabel(c.type)}|${rolesOf(c).join(",")}`).sort();
const actualDialogKeys = async (page) => (await capDialogRows(page)).map((r) => `${r.category}|${r.type}|${r.roles.join(",")}`).sort();

// --- Form Create / Update ---
// Từ danh sách vào form Create (bấm Add New)
async function openCreate(page) {
  await addBtn(page).click();
  await expect(page).toHaveURL(/\/admin\/permission\/create$/);
  await expect(breadcrumb(page)).toContainText("Create Permissions");
  await expect(nameInput(page)).toBeVisible();
}

// Đọc các dòng capability đang hiển thị trong form: [{ category, type (IN HOA), hierarchyMap }]
async function readFormCaps(page) {
  const n = await capRows(page).count();
  const out = [];
  for (let i = 0; i < n; i++) {
    const category = await capCategoryInput(page, i).inputValue();
    const type = norm(await capTypeSelect(page, i).locator(".ant-select-selection-item").innerText().catch(() => "")).toUpperCase();
    const hierarchyMap = [];
    for (const h of [1, 2, 3, 4]) if (await capRoleBox(page, i, h).locator("input").isChecked()) hierarchyMap.push(h);
    out.push({ category, type, hierarchyMap });
  }
  return out;
}

// Từ danh sách vào màn hình Update của dòng i. Trả về permission/view response (data)
async function openUpdate(page, i) {
  // Lưu ý: sau khi vừa Save form Update (cùng phiên SPA) rồi mở lại Update, app có thể KHÔNG gọi lại permission/view -> không chờ vô hạn
  const viewRes = page.waitForResponse(isView, { timeout: 8000 }).catch(() => null);
  await actionIcon(rowAt(page, i)).click();
  await expect(page).toHaveURL(/\/admin\/permission\/update\/\d+$/);
  const res = await viewRes;
  await expect(breadcrumb(page)).toContainText("Update Permissions");
  if (res) {
    const data = (await res.json()).data;
    await expect(nameInput(page)).toHaveValue(data.name);
    await expect(capRows(page)).toHaveCount(data.isPublic ? 0 : data.capabilities.length);
    return data;
  }
  await expect(nameInput(page)).not.toHaveValue("");
  const isPublic = await publicRadio(page, true).locator("input").isChecked();
  return {
    id: Number(page.url().match(/(\d+)$/)[1]),
    name: await nameInput(page).inputValue(),
    url: await urlInput(page).inputValue(),
    isPublic,
    capabilities: isPublic ? [] : await readFormCaps(page),
  };
}

// Chọn Type của dòng capability i trong form (theo nhãn, vd "Edit")
async function pickCapType(page, i, label) {
  await capTypeSelect(page, i).click();
  await openOptions(page).filter({ hasText: exact(label) }).first().click();
  await expect(openOptions(page)).toHaveCount(0);
}

// Điền dòng capability i (dòng đã được thêm bằng "Add Capability"). type là giá trị IN HOA (EDIT...), hierarchyMap = mảng cấp (1..4)
async function fillCapRow(page, i, { category, type, hierarchyMap }) {
  await capCategoryInput(page, i).fill(category);
  // Ô Category là ô gõ tự do có gợi ý: click sang ô Name để đóng danh sách gợi ý (giá trị gõ vẫn được giữ)
  await nameInput(page).click();
  await expect(openOptions(page)).toHaveCount(0);
  await pickCapType(page, i, typeLabel(type));
  for (const h of hierarchyMap) await capRoleBox(page, i, h).click();
}

// Điền form hợp lệ. capabilities chỉ dùng khi isPublic = false: [{ category, type, hierarchyMap }]
async function fillForm(page, { name, url, isPublic, capabilities = [] }) {
  await nameInput(page).fill(name);
  await urlInput(page).fill(url);
  await publicRadio(page, isPublic).click();
  if (isPublic) return;
  for (const [i, c] of capabilities.entries()) {
    await addCapBtn(page).click();
    await expect(capRows(page)).toHaveCount(i + 1);
    await fillCapRow(page, i, c);
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
test.describe("Administration > Permissions", () => {
  let writes;
  let allowedWrites; // request ghi được phép (chỉ các test dùng response giả; request KHÔNG tới server thật)

  test.beforeEach(async ({ page }) => {
    // Bộ lọc, số dòng/trang, sort được app lưu ở localStorage: xoá 1 lần đầu mỗi test để luôn bắt đầu từ mặc định
    // (dùng sessionStorage làm cờ để test "ghi nhớ sau reload" vẫn hoạt động)
    await page.addInitScript(() => {
      if (sessionStorage.getItem("__admin_permission_spec_cleared")) return;
      for (const k of Object.keys(localStorage)) {
        if (/admin_permission_(filter|page_size)$|sorter__admin_permission$/.test(k)) localStorage.removeItem(k);
      }
      sessionStorage.setItem("__admin_permission_spec_cleared", "1");
    });
    writes = watchWrites(page);
    allowedWrites = [];
  });

  // ===== NHÓM CHỈ ĐỌC (không ghi dữ liệu thật) =====
  test.describe("Chỉ đọc (không ghi dữ liệu thật)", () => {
    test.beforeEach(async ({ page }) => {
      await blockWrites(page);
      await openOrReuse(page, openPage);
    });

    // Mọi test không được gửi request ghi nào ngoài danh sách được phép (và request được phép cũng không tới server thật)
    test.afterEach(async () => {
      expect(writes, "Request ghi dữ liệu bắt được phải đúng danh sách được phép").toEqual(allowedWrites);
    });

    // Lấy dữ liệu mẫu từ response list (trang đầu)
    const firstList = async (page) => {
      const { json } = await search(page);
      test.skip(json.data.list.length === 0, "Không có dữ liệu");
      return json.data.list;
    };
    // Quyền có ít nhất 1 capability (Public = False)
    const withCaps = async (page) => {
      const x = (await firstList(page)).find((r) => r.capabilities.length > 0);
      test.skip(!x, "Trang đầu không có quyền nào có capability");
      return x;
    };

    // ===== 1. Hiển thị màn hình =====
    test.describe("Hiển thị mặc định", () => {
      test.describe.configure({ mode: "default" }); // chạy lần lượt để dùng chung 1 trang (xem helpers/shared-page.js)
      viewTest("Có tiêu đề 'Permissions'", async ({ page }) => {
        await expect(breadcrumb(page)).toHaveText("Permissions");
      });

      viewTest("Có đủ 5 filter Name, URL, Category, Type, Public và 2 nút Search/Reset", async ({ page }) => {
        await expect(page.locator(".NextGen-filter-element")).toHaveCount(FILTERS.length);
        for (const [id, label] of FILTERS) await expect(filterEl(page, id), id).toContainText(label);
        await expect(searchBtn(page)).toBeVisible();
        await expect(resetBtn(page)).toBeVisible();
      });

      viewTest("Name / URL / Category là ô nhập chữ; Type chọn nhiều giá trị; Public chọn 1 giá trị", async ({ page }) => {
        for (const id of ["name", "url", "category"]) {
          await expect(filterEl(page, id).locator("input"), id).toHaveCount(1);
          await expect(filterEl(page, id).locator(".ant-select"), id).toHaveCount(0);
        }
        await expect(filterEl(page, "types").locator(".ant-select-multiple")).toHaveCount(1);
        await expect(filterEl(page, "public").locator(".ant-select")).toHaveCount(1);
        await expect(filterEl(page, "public").locator(".ant-select-multiple")).toHaveCount(0);
        await expect(filterEl(page, "public").locator(".ant-select-allow-clear")).toHaveCount(1);
      });

      viewTest("Giá trị filter mặc định: để trống", async ({ page }) => {
        for (const id of ["name", "url", "category"]) await expect(filterEl(page, id).locator("input")).toHaveValue("");
        await expect(page.locator(".NextGen-filter-element .ant-select-selection-item")).toHaveCount(0);
      });

      viewTest("Có nút Add New + Manage Columns; không có Export, checkbox chọn dòng / thao tác hàng loạt", async ({ page }) => {
        await expect(addBtn(page)).toBeVisible();
        await expect(columnBtn(page)).toBeVisible();
        await expect(page.locator("button.NextGen-export-button")).toHaveCount(0);
        await expect(page.locator("button.NextGen-button-more-action__update")).toHaveCount(0);
        await expect(page.locator('.ant-table input[type="checkbox"]')).toHaveCount(0);
      });

      viewTest(`Bảng có đủ ${COLUMNS.length} cột đúng thứ tự (không còn cột Type / Category / Roles riêng)`, async ({ page }) => {
        expect(await headers(page)).toEqual(COLUMNS);
      });

      viewTest("Mặc định: trang 1, 10 dòng, sort id giảm dần, filters chỉ có sasEntityId = [1]", async ({ page }) => {
        const { body, status, json } = await search(page);
        expect(status).toBe(200);
        expect(body).toEqual(DEFAULT_BODY);
        expect(json.status).toBe("success");
        expect(json.data.list.length).toBeLessThanOrEqual(10);
      });

      viewTest("Dòng tóm tắt 'Showing 1 - n of N records' khớp totalCount và số dòng hiển thị", async ({ page }) => {
        const { json } = await search(page);
        test.skip(json.data.list.length === 0, "Không có dữ liệu");
        const shown = Math.min(10, json.data.totalCount);
        await expect(summary(page)).toHaveText(`Showing 1 - ${shown} of ${json.data.totalCount} records`);
        await expect(rows(page)).toHaveCount(shown);
      });

      viewTest("Nút Filter thu gọn / mở rộng thanh filter", async ({ page }) => {
        const bar = page.locator(".NextGen-filter-bar__items");
        await expect(bar).toBeVisible();
        await filterToggle(page).click();
        await expect(bar).toBeHidden();
        await filterToggle(page).click();
        await expect(bar).toBeVisible();
      });
    });

    // ===== 2. Dữ liệu bảng =====
    test.describe("Dữ liệu bảng", () => {
      test("Mỗi dòng khớp response API (ID, Name, URL, Public, số capability ở cột Capabilities)", async ({ page }) => {
        const list = await firstList(page);
        await expect(rows(page)).toHaveCount(list.length);
        const matrix = await tableMatrix(page);
        for (const [i, x] of list.entries()) {
          const at = `dòng ${i + 1} (quyền ${x.id})`;
          const c = matrix[i].cells;
          expect(c[COL.id], at).toBe(String(x.id));
          expect(c[COL.name], at).toBe(norm(x.name));
          expect(c[COL.url], at).toBe(norm(x.url));
          expect(c[COL.public], at).toBe(x.isPublic ? "True" : "False");
          expect(c[COL.capabilities], at).toBe(itemsText(x.capabilities.length));
        }
      });

      test("Mặc định sắp xếp ID giảm dần và ID không trùng nhau", async ({ page }) => {
        const { json } = await search(page);
        test.skip(json.data.list.length < 2, "Không đủ dữ liệu");
        const ids = json.data.list.map((x) => x.id);
        expect(ids).toEqual([...ids].sort((a, b) => b - a));
        expect(new Set(ids).size).toBe(ids.length);
      });

      test("Mỗi quyền có Name, URL không để trống; mỗi capability có Category, Type hợp lệ và >= 1 cấp (hierarchyMap 1..4)", async ({ page }) => {
        const list = await firstList(page);
        for (const x of list) {
          expect(x.name, `name của quyền ${x.id}`).toBeTruthy();
          expect(x.url, `url của quyền ${x.id}`).toBeTruthy();
          expect(typeof x.isPublic, `isPublic của quyền ${x.id}`).toBe("boolean");
          expect(Array.isArray(x.capabilities), `capabilities của quyền ${x.id}`).toBe(true);
          for (const c of x.capabilities) {
            const at = `capability ${c.category}/${c.type} của quyền ${x.id}`;
            expect(c.category, at).toBeTruthy();
            expect(TYPE_FILTER_OPTIONS, at).toContain(c.type);
            expect(c.hierarchyMap.length, `${at}: phải có ít nhất 1 cấp`).toBeGreaterThan(0);
            for (const h of c.hierarchyMap) expect(Object.keys(HIERARCHY), `hierarchyMap của ${at}`).toContain(String(h));
          }
        }
      });

      test("Cột Public là tag True (xanh) / False (đỏ) đúng theo isPublic", async ({ page }) => {
        const list = await firstList(page);
        const matrix = await tableMatrix(page);
        for (const [i, x] of list.entries()) {
          expect(matrix[i].publicClass, `quyền ${x.id}`).toContain(x.isPublic ? "tag-success" : "tag-error");
        }
      });

      test("Quyền Public = True không có capability; quyền Public = False có ít nhất 1 capability (xét 200 quyền đầu)", async ({ page }) => {
        const { json } = await loadAll(page);
        test.skip(json.data.list.length === 0, "Không có dữ liệu");
        const matrix = await tableMatrix(page);
        expect(matrix).toHaveLength(json.data.list.length);
        for (const [i, x] of json.data.list.entries()) {
          if (x.isPublic) expect(x.capabilities, `quyền public ${x.id}`).toEqual([]);
          else expect(x.capabilities.length, `quyền ${x.id} (không public) phải có capability`).toBeGreaterThan(0);
          expect(matrix[i].cells[COL.capabilities], `quyền ${x.id}`).toBe(itemsText(x.capabilities.length));
        }
      });

      test("Nút 'N Items': N = 0 thì bị khoá, N >= 1 bấm được (xét 200 quyền đầu)", async ({ page }) => {
        const { json } = await loadAll(page);
        test.skip(json.data.list.length === 0, "Không có dữ liệu");
        const matrix = await tableMatrix(page);
        for (const [i, x] of json.data.list.entries()) {
          expect(matrix[i].capDisabled, `quyền ${x.id} (${x.capabilities.length} capability)`).toBe(x.capabilities.length === 0);
        }
      });

      test("Mỗi dòng chỉ có 1 icon hành động Update (tooltip 'Update'); không có View / xoá", async ({ page }) => {
        const n = await rows(page).count();
        test.skip(n === 0, "Không có dữ liệu");
        for (let i = 0; i < n; i++) {
          await expect(rowAt(page, i).locator(".column-actions svg"), `dòng ${i + 1}`).toHaveCount(1);
        }
        await actionIcon(rowAt(page, 0)).hover();
        await expect(tooltip(page, "Update")).toBeVisible();
      });
    });

    // ===== 3. Hộp thoại Capabilities =====
    test.describe("Hộp thoại Capabilities (nút 'N Items')", () => {
      // Dòng đầu có capability ở trang hiện tại -> { i, x }
      const pickWithCaps = async (page) => {
        const list = await firstList(page);
        const i = list.findIndex((r) => r.capabilities.length > 0);
        test.skip(i < 0, "Trang đầu không có quyền nào có capability");
        return { i, x: list[i] };
      };

      test("Bấm 'N Items' mở hộp thoại 'Capabilities - <tên quyền> (N Items)' với bảng #, Category, Type, Roles", async ({ page }) => {
        const { i, x } = await pickWithCaps(page);
        await openCaps(page, i);
        await expect
          .poll(async () => norm(await capDialog(page).locator(".ant-modal-title").innerText()))
          .toBe(`Capabilities - ${norm(x.name)} (${x.capabilities.length} Items)`);
        await expect(capDialog(page).locator("thead th")).toHaveText(["#", "Category", "Type", "Roles"]);
        await closeCaps(page);
      });

      test("Nội dung hộp thoại khớp capability trong response (Category, Type dạng 'Edit', Roles theo cấp)", async ({ page }) => {
        const { i, x } = await pickWithCaps(page);
        await openCaps(page, i);
        await expect(capDialog(page).locator("tbody tr.ant-table-row")).toHaveCount(x.capabilities.length);
        // Thứ tự dòng do app tự sắp (không nhất thiết trùng thứ tự response) -> so sánh không phụ thuộc thứ tự
        expect(await actualDialogKeys(page)).toEqual(expectedDialogKeys(x.capabilities));
        const dialogRows = await capDialogRows(page);
        expect(dialogRows.map((r) => r.no)).toEqual(x.capabilities.map((_, n) => String(n + 1)));
        await closeCaps(page);
      });

      test("Quyền có từ 2 capability trở lên: hộp thoại hiển thị đủ từng capability (xét 200 quyền đầu)", async ({ page }) => {
        const { json } = await loadAll(page);
        const i = json.data.list.findIndex((r) => r.capabilities.length >= 2);
        test.skip(i < 0, "Không có quyền nào có từ 2 capability trở lên");
        const x = json.data.list[i];
        await openCaps(page, i);
        await expect(capDialog(page).locator("tbody tr.ant-table-row")).toHaveCount(x.capabilities.length);
        expect(await actualDialogKeys(page)).toEqual(expectedDialogKeys(x.capabilities));
        await expect(capDialog(page).getByText(`1-${x.capabilities.length} of ${x.capabilities.length} items`)).toBeVisible();
        await closeCaps(page);
      });

      test("Phân trang trong hộp thoại: 'Showing 1-N of N items', mặc định 20 / page (10 / 20 / 50 / 100), Previous / Next bị khoá", async ({ page }) => {
        const { i, x } = await pickWithCaps(page);
        const n = x.capabilities.length;
        await openCaps(page, i);
        await expect(capDialog(page).getByText(`1-${n} of ${n} items`)).toBeVisible();
        await expect(capDialog(page).locator(".ant-pagination-options .ant-select")).toContainText("20 / page");
        await expect(capDialog(page).locator(".ant-pagination-prev")).toHaveClass(/ant-pagination-disabled/);
        await expect(capDialog(page).locator(".ant-pagination-next")).toHaveClass(/ant-pagination-disabled/);
        await capDialog(page).locator(".ant-pagination-options .ant-select").click();
        await expect(openOptions(page)).toHaveText(["10 / page", "20 / page", "50 / page", "100 / page"]);
        // Chọn 1 option để đóng dropdown (không dùng Esc vì Esc có thể đóng luôn hộp thoại); dữ liệu hiển thị không đổi
        await openOptions(page).filter({ hasText: "10 / page" }).click();
        await expect(capDialog(page).locator(".ant-pagination-options .ant-select")).toContainText("10 / page");
        await expect(capDialog(page).locator("tbody tr.ant-table-row")).toHaveCount(n);
        await closeCaps(page);
      });

      test("Đóng hộp thoại bằng nút X (Close) hoặc Esc; không gửi request ghi, không đổi bảng", async ({ page }) => {
        const { i } = await pickWithCaps(page);
        const before = await columnValues(page, "ID");
        await openCaps(page, i);
        await closeCaps(page);
        await openCaps(page, i);
        await capDialog(page).locator(".ant-modal-title").click(); // Esc chỉ đóng modal khi modal đang có focus
        await page.keyboard.press("Escape");
        await expect(capDialog(page)).toHaveCount(0);
        expect(await columnValues(page, "ID")).toEqual(before);
      });
    });

    // ===== 4. Search / Filter =====
    test.describe("Search / Filter", () => {
      test("Gõ Name: gửi filters.name và mọi dòng có Name chứa chuỗi đó", async ({ page }) => {
        const x = (await firstList(page))[0];
        const term = x.name.slice(0, 5);
        await typeFilter(page, "name", term);
        const { body, json } = await search(page);
        expect(body.filters).toEqual({ name: term, sasEntityId: [1] });
        expect(json.data.list.map((r) => r.id)).toContain(x.id);
        for (const r of json.data.list) expect(r.name.toLowerCase(), `quyền ${r.id}`).toContain(term.toLowerCase());
        expect(await columnValues(page, "Name")).toEqual(json.data.list.map((r) => norm(r.name)));
      });

      test("Name khớp 1 phần (giữa chuỗi) và không phân biệt hoa thường", async ({ page }) => {
        const x = (await firstList(page))[0];
        test.skip(x.name.length < 8, "Name quá ngắn");
        const term = x.name.slice(3, 8).toLowerCase();
        await typeFilter(page, "name", term);
        const { body, json } = await search(page);
        expect(body.filters.name).toBe(term);
        expect(json.data.list.map((r) => r.id)).toContain(x.id);
        for (const r of json.data.list) expect(r.name.toLowerCase(), `quyền ${r.id}`).toContain(term);
      });

      test("Name có khoảng trắng đầu / cuối: app cắt bỏ trước khi gửi (filters.name không còn khoảng trắng)", async ({ page }) => {
        const x = (await firstList(page))[0];
        const term = x.name.slice(0, 5);
        await typeFilter(page, "name", `  ${term}  `);
        const { body, json } = await search(page);
        expect(body.filters).toEqual({ name: term, sasEntityId: [1] });
        expect(json.data.list.map((r) => r.id)).toContain(x.id);
      });

      test("Gõ URL: gửi filters.url và mọi dòng có URL chứa chuỗi đó", async ({ page }) => {
        const x = (await firstList(page))[0];
        const term = x.url.slice(0, 10);
        await typeFilter(page, "url", term);
        const { body, json } = await search(page);
        expect(body.filters).toEqual({ url: term, sasEntityId: [1] });
        expect(json.data.list.map((r) => r.id)).toContain(x.id);
        for (const r of json.data.list) expect(r.url.toLowerCase(), `quyền ${r.id}`).toContain(term.toLowerCase());
      });

      test("Gõ Category: gửi filters.category (không phân biệt hoa thường) và mọi quyền có ít nhất 1 capability thuộc category chứa chuỗi đó", async ({ page }) => {
        const x = await withCaps(page);
        const term = x.capabilities[0].category.slice(0, 6).toLowerCase();
        await typeFilter(page, "category", term);
        const { body, json } = await search(page);
        expect(body.filters).toEqual({ category: term, sasEntityId: [1] });
        expect(json.data.list.map((r) => r.id)).toContain(x.id);
        for (const r of json.data.list) {
          expect(hasCap(r, (c) => c.category.toLowerCase().includes(term)), `quyền ${r.id}: không có capability nào thuộc category chứa "${term}"`).toBe(true);
        }
      });

      test("Dropdown Type có đủ 8 loại, xếp theo thứ tự chữ cái (không còn BYPASS)", async ({ page }) => {
        await openDropdown(page, "types");
        await expect(openOptions(page)).toHaveText(TYPE_FILTER_OPTIONS);
        await breadcrumb(page).click();
        await expect(openOptions(page)).toHaveCount(0);
      });

      test("Dropdown Public có 2 giá trị False, True", async ({ page }) => {
        await openDropdown(page, "public");
        await expect(openOptions(page)).toHaveText(["False", "True"]);
        await breadcrumb(page).click();
        await expect(openOptions(page)).toHaveCount(0);
      });

      test("Chọn Type = CREATE: gửi filters.types = ['CREATE'] và mọi quyền có ít nhất 1 capability loại CREATE", async ({ page }) => {
        await selectOption(page, "types", "CREATE");
        const { body, json } = await search(page);
        expect(body.filters).toEqual({ types: ["CREATE"], sasEntityId: [1] });
        expect(json.data.totalCount).toBeGreaterThan(0);
        for (const r of json.data.list) expect(hasCap(r, (c) => c.type === "CREATE"), `quyền ${r.id}`).toBe(true);
        expect(await columnValues(page, "Capabilities")).toEqual(json.data.list.map((r) => itemsText(r.capabilities.length)));
      });

      test("Chọn nhiều Type (CREATE + EDIT): gửi cả 2 giá trị, mỗi quyền có capability CREATE hoặc EDIT và nhiều hơn khi chỉ chọn 1", async ({ page }) => {
        await selectOption(page, "types", "CREATE");
        const one = await search(page);
        await selectOption(page, "types", "EDIT");
        const { body, json } = await search(page);
        expect(body.filters).toEqual({ types: ["CREATE", "EDIT"], sasEntityId: [1] });
        expect(await selectedTitles(page, "types")).toEqual(["CREATE", "EDIT"]);
        expect(json.data.totalCount).toBeGreaterThan(one.json.data.totalCount);
        for (const r of json.data.list) expect(hasCap(r, (c) => ["CREATE", "EDIT"].includes(c.type)), `quyền ${r.id}`).toBe(true);
      });

      test("Chọn Public = True: gửi filters.public = true (boolean), mọi dòng là True và có 0 Items", async ({ page }) => {
        await selectOption(page, "public", "True");
        const { body, json } = await search(page);
        expect(body.filters).toEqual({ public: true, sasEntityId: [1] });
        expect(json.data.totalCount).toBeGreaterThan(0);
        for (const r of json.data.list) {
          expect(r.isPublic, `quyền ${r.id}`).toBe(true);
          expect(r.capabilities, `quyền ${r.id}`).toEqual([]);
        }
        expect(await columnValues(page, "Public")).toEqual(json.data.list.map(() => "True"));
        expect(await columnValues(page, "Capabilities")).toEqual(json.data.list.map(() => itemsText(0)));
      });

      test("Chọn Public = False: gửi filters.public = false (boolean), mọi dòng là False và có >= 1 capability", async ({ page }) => {
        await selectOption(page, "public", "False");
        const { body, json } = await search(page);
        expect(body.filters).toEqual({ public: false, sasEntityId: [1] });
        expect(json.data.totalCount).toBeGreaterThan(0);
        for (const r of json.data.list) {
          expect(r.isPublic, `quyền ${r.id}`).toBe(false);
          expect(r.capabilities.length, `quyền ${r.id}`).toBeGreaterThan(0);
        }
        expect(await columnValues(page, "Public")).toEqual(json.data.list.map(() => "False"));
      });

      test("Tổng số bản ghi Public True + Public False = tổng khi không lọc", async ({ page }) => {
        const all = await search(page);
        await selectOption(page, "public", "True");
        const t = await search(page);
        await selectOption(page, "public", "False");
        const f = await search(page);
        expect(t.json.data.totalCount + f.json.data.totalCount).toBe(all.json.data.totalCount);
      });

      test("Xoá Public bằng nút (x): filters không còn key public và bảng về đủ bản ghi", async ({ page }) => {
        const all = await search(page);
        await selectOption(page, "public", "True");
        await search(page);
        await filterEl(page, "public").hover();
        await filterEl(page, "public").locator(".ant-select-clear").click({ force: true });
        const { body, json } = await search(page);
        expect(body.filters).toEqual({ sasEntityId: [1] });
        expect(json.data.totalCount).toBe(all.json.data.totalCount);
      });

      test("Kết hợp Name + Type + Public (AND): request mang đủ 3 filter, mọi dòng thoả cả 3", async ({ page }) => {
        const x = await withCaps(page);
        const type = x.capabilities[0].type;
        const term = x.name.slice(0, 4);
        await typeFilter(page, "name", term);
        await selectOption(page, "types", type);
        await selectOption(page, "public", "False");
        const { body, json } = await search(page);
        expect(body.filters).toEqual({ name: term, types: [type], public: false, sasEntityId: [1] });
        expect(json.data.list.map((r) => r.id)).toContain(x.id);
        for (const r of json.data.list) {
          expect(r.name.toLowerCase(), `quyền ${r.id}`).toContain(term.toLowerCase());
          expect(hasCap(r, (c) => c.type === type), `quyền ${r.id}`).toBe(true);
          expect(r.isPublic, `quyền ${r.id}`).toBe(false);
        }
      });

      test("Kết hợp URL + Category (AND): kết quả là giao của 2 filter", async ({ page }) => {
        const x = await withCaps(page);
        const urlTerm = x.url.slice(0, 8);
        const catTerm = x.capabilities[0].category.slice(0, 5);
        await typeFilter(page, "url", urlTerm);
        await typeFilter(page, "category", catTerm);
        const { body, json } = await search(page);
        expect(body.filters).toEqual({ url: urlTerm, category: catTerm, sasEntityId: [1] });
        expect(json.data.list.map((r) => r.id)).toContain(x.id);
        for (const r of json.data.list) {
          expect(r.url.toLowerCase(), `quyền ${r.id}`).toContain(urlTerm.toLowerCase());
          expect(hasCap(r, (c) => c.category.toLowerCase().includes(catTerm.toLowerCase())), `quyền ${r.id}`).toBe(true);
        }
      });

      test("Filter không có kết quả: hiện 'There are no entries found' và không có dòng nào", async ({ page }) => {
        await typeFilter(page, "name", `ZZ-NO-SUCH-${Date.now()}`);
        const { json } = await search(page);
        expect(json.data.totalCount).toBe(0);
        expect(json.data.list).toEqual([]);
        await expect(page.getByText(MSG.noEntries)).toBeVisible();
        await expect(rows(page)).toHaveCount(0);
      });

      test("Search khi đang ở trang 2 thì quay về trang 1", async ({ page }) => {
        test.skip((await totalOf(page)) <= 10, "Chỉ có 1 trang");
        await reloadBy(page, () => page.locator(".ant-pagination-item-2").click());
        await selectOption(page, "types", "EDIT");
        const { body } = await search(page);
        expect(body).toMatchObject({ page: 1, filters: { types: ["EDIT"] } });
      });
    });

    // ===== 5. Reset =====
    test.describe("Reset", () => {
      test("Reset xoá mọi filter đã nhập / chọn và gửi lại request mặc định", async ({ page }) => {
        const x = await withCaps(page);
        await typeFilter(page, "name", x.name.slice(0, 4));
        await typeFilter(page, "url", x.url.slice(0, 6));
        await typeFilter(page, "category", x.capabilities[0].category.slice(0, 4));
        await selectOption(page, "types", x.capabilities[0].type);
        await selectOption(page, "public", x.isPublic ? "True" : "False");
        await search(page);

        const bodies = await resetBodies(page);
        expect(bodies.at(-1), `các request list sau Reset: ${JSON.stringify(bodies)}`).toEqual(DEFAULT_BODY);
        for (const id of ["name", "url", "category"]) await expect(filterEl(page, id).locator("input")).toHaveValue("");
        await expect(page.locator(".NextGen-filter-element .ant-select-selection-item")).toHaveCount(0);
        const total = (await search(page)).json.data.totalCount; // tổng khi không lọc
        await expect(summary(page)).toHaveText(new RegExp(`of ${total} records$`));
        await expect(rows(page)).toHaveCount(Math.min(10, total));
      });

      test("Reset đưa sort về mặc định (id giảm dần) và gửi lại request mặc định", async ({ page }) => {
        await search(page);
        await reloadBy(page, () => th(page, "Name").click());
        const body = await reloadBy(page, () => resetBtn(page).click());
        expect(body).toEqual(DEFAULT_BODY);
      });

      // HÀNH VI ĐÚNG (đã được user xác nhận): bấm Reset khi đang ở trang 2 thì filter bị xoá nhưng giữ nguyên trang đang xem
      // (request list gửi page=2, thanh phân trang vẫn ở trang 2); còn Search thì về trang 1.
      test("Reset khi đang ở trang 2 (có filter): xoá filter nhưng giữ nguyên trang 2", async ({ page }) => {
        test.skip((await totalOf(page)) <= 10, "Chỉ có 1 trang");
        await selectOption(page, "types", "EDIT");
        const { json } = await search(page);
        test.skip(json.data.totalCount <= 10, "Filter Type = EDIT chỉ có 1 trang");
        await reloadBy(page, () => page.locator(".ant-pagination-item-2").click());
        const bodies = await resetBodies(page);
        expect(bodies.at(-1), `các request list sau Reset: ${JSON.stringify(bodies)}`).toEqual({ ...DEFAULT_BODY, page: 2 });
        await expect(page.locator(".ant-pagination-item-active")).toHaveText("2");
      });
    });

    // ===== 6. Phân trang =====
    test.describe("Phân trang", () => {
      test("Ít bản ghi (1 trang): chỉ có trang 1, Previous / Next đều bị khoá", async ({ page }) => {
        const total = await totalOf(page);
        test.skip(total > 10, "Có nhiều hơn 1 trang");
        await expect(page.locator(".ant-pagination-item")).toHaveCount(1);
        await expect(page.locator(".ant-pagination-item-active")).toHaveText("1");
        await expect(page.locator(".ant-pagination-prev")).toHaveClass(/ant-pagination-disabled/);
        await expect(page.locator(".ant-pagination-next")).toHaveClass(/ant-pagination-disabled/);
      });

      test("Trang 2 gọi API page=2 và dòng tóm tắt đúng (khi có > 10 bản ghi)", async ({ page }) => {
        const total = await totalOf(page);
        test.skip(total <= 10, "Chỉ có 1 trang");
        const { body, json } = await reloadFull(page, () => page.locator(".ant-pagination-item-2").click());
        expect(body).toMatchObject({ page: 2, pageSize: 10 });
        await expect(summary(page)).toHaveText(`Showing 11 - ${Math.min(20, total)} of ${total} records`);
        await expect(rows(page)).toHaveCount(json.data.list.length);
        await expect(page.locator(".ant-pagination-item-active")).toHaveText("2");
      });

      test("Next / Previous chuyển trang 1 <-> 2 và trang 2 không trùng dòng nào của trang 1", async ({ page }) => {
        const total = await totalOf(page);
        test.skip(total <= 10, "Chỉ có 1 trang");
        const p1 = await columnValues(page, "ID");
        const next = await reloadFull(page, () => page.locator(".ant-pagination-next").click());
        expect(next.body).toMatchObject({ page: 2 });
        const p2 = await columnValues(page, "ID");
        expect(p2.filter((id) => p1.includes(id))).toEqual([]);
        const prev = await reloadBy(page, () => page.locator(".ant-pagination-prev button").click());
        expect(prev).toMatchObject({ page: 1 });
        expect(await columnValues(page, "ID")).toEqual(p1);
      });

      test("Trang cuối: gửi đúng số trang, dòng tóm tắt 'Showing x - N of N' và số dòng còn lại", async ({ page }) => {
        const total = await totalOf(page);
        test.skip(total <= 10, "Chỉ có 1 trang");
        const last = Math.ceil(total / 10);
        // Các trang ở giữa bị rút gọn bằng "•••" nhưng trang cuối luôn có nút
        const { body, json } = await reloadFull(page, () => page.locator(`.ant-pagination-item-${last}`).click());
        expect(body).toMatchObject({ page: last, pageSize: 10 });
        const shown = total - (last - 1) * 10;
        expect(json.data.list).toHaveLength(shown);
        await expect(rows(page)).toHaveCount(shown);
        await expect(summary(page)).toHaveText(`Showing ${(last - 1) * 10 + 1} - ${total} of ${total} records`);
        await expect(page.locator(".ant-pagination-next")).toHaveClass(/ant-pagination-disabled/);
      });

      test("Dropdown số dòng / trang có đủ 10/20/50/100/200", async ({ page }) => {
        await pageSizeSelect(page).click();
        await expect(openOptions(page)).toHaveText(PAGE_SIZES);
        await page.keyboard.press("Escape");
      });

      for (const size of [20, 50, 100, 200]) {
        test(`Đổi sang ${size} dòng / trang gửi pageSize=${size} và hiển thị đúng số dòng`, async ({ page }) => {
          const total = await totalOf(page);
          await pageSizeSelect(page).click();
          const { body, json } = await reloadFull(page, () => openOptions(page).filter({ hasText: `${size} / page` }).click());
          expect(body).toMatchObject({ page: 1, pageSize: size });
          const shown = Math.min(size, total);
          expect(json.data.list).toHaveLength(shown);
          await expect(rows(page)).toHaveCount(shown);
          await expect(pageSizeSelect(page)).toContainText(`${size} / page`);
          if (shown > 0) await expect(summary(page)).toHaveText(`Showing 1 - ${shown} of ${total} records`);
        });
      }

      test("Giữ filter đang chọn khi chuyển trang / đổi số dòng", async ({ page }) => {
        await selectOption(page, "types", "EDIT");
        const { json } = await search(page);
        test.skip(json.data.totalCount <= 10, "Filter Type = EDIT chỉ có 1 trang");
        const next = await reloadBy(page, () => page.locator(".ant-pagination-item-2").click());
        expect(next).toMatchObject({ page: 2, filters: { types: ["EDIT"] } });
        await pageSizeSelect(page).click();
        const body = await reloadBy(page, () => openOptions(page).filter({ hasText: "20 / page" }).click());
        expect(body).toMatchObject({ pageSize: 20, filters: { types: ["EDIT"] } });
      });

      test("Giữ sort khi chuyển trang", async ({ page }) => {
        const total = await totalOf(page);
        test.skip(total <= 10, "Chỉ có 1 trang");
        await reloadBy(page, () => th(page, "Name").click());
        const body = await reloadBy(page, () => page.locator(".ant-pagination-item-2").click());
        expect(body).toMatchObject({ page: 2, sortBy: "name", sortDirection: "asc" });
      });
    });

    // ===== 7. Sắp xếp =====
    test.describe("Sắp xếp", () => {
      // Cột ID là sort mặc định (id desc): click 1 = bỏ sort (KHÔNG gọi API), click 2 = asc, click 3 = desc
      test('Sort cột "ID": click 1 không gọi API, click 2 = asc, click 3 = desc', async ({ page }) => {
        await search(page);
        let calls = 0;
        const onRequest = (r) => {
          if (isList(r)) calls++;
        };
        page.on("request", onRequest);
        await th(page, "ID").click();
        await settle(page);
        page.off("request", onRequest);
        expect(calls, "Click đầu tiên vào cột ID (đang sort mặc định) không được gọi API").toBe(0);
        await expect(th(page, "ID")).not.toHaveClass(/ant-table-column-sort/);

        const b2 = await reloadBy(page, () => th(page, "ID").click());
        expect(b2).toMatchObject({ sortBy: "id", sortDirection: "asc", page: 1, pageSize: 10 });
        const b3 = await reloadBy(page, () => th(page, "ID").click());
        expect(b3).toMatchObject({ sortBy: "id", sortDirection: "desc" });
      });

      test('Sort cột "ID" tăng dần: ID trong bảng tăng dần theo response; giảm dần: giảm dần', async ({ page }) => {
        const { json: base } = await search(page);
        test.skip(base.data.list.length < 2, "Không đủ dữ liệu");
        await th(page, "ID").click(); // bỏ sort mặc định (không gọi API)
        await settle(page);
        const up = await reloadFull(page, () => th(page, "ID").click());
        const idsUp = up.json.data.list.map((x) => x.id);
        expect(idsUp).toEqual([...idsUp].sort(asc));
        expect((await columnValues(page, "ID")).map(Number)).toEqual(idsUp);
        const down = await reloadFull(page, () => th(page, "ID").click());
        const idsDown = down.json.data.list.map((x) => x.id);
        expect(idsDown).toEqual([...idsDown].sort((a, b) => b - a));
        expect((await columnValues(page, "ID")).map(Number)).toEqual(idsDown);
      });

      for (const [name, key] of Object.entries(SORTABLE).filter(([n]) => n !== "ID")) {
        test(`Sort cột "${name}": asc -> desc -> về mặc định (id desc)`, async ({ page }) => {
          await search(page);
          const b1 = await reloadBy(page, () => th(page, name).click());
          expect(b1).toMatchObject({ sortBy: key, sortDirection: "asc", page: 1, pageSize: 10 });
          const b2 = await reloadBy(page, () => th(page, name).click());
          expect(b2).toMatchObject({ sortBy: key, sortDirection: "desc" });
          const b3 = await reloadBy(page, () => th(page, name).click());
          expect(b3).toMatchObject({ sortBy: "id", sortDirection: "desc" });
        });

        test(`Sort cột "${name}": bảng hiển thị đúng thứ tự response (asc)`, async ({ page }) => {
          await search(page);
          const { json } = await reloadFull(page, () => th(page, name).click());
          test.skip(json.data.list.length === 0, "Không có dữ liệu");
          // Thứ tự chữ phụ thuộc collation của server nên chỉ kiểm tra bảng hiển thị đúng thứ tự response
          expect(await columnValues(page, name)).toEqual(json.data.list.map((x) => norm(x[key])));
        });
      }

      test("Giữ sort khi tìm kiếm với filter (Search không làm mất sort)", async ({ page }) => {
        await search(page);
        await reloadBy(page, () => th(page, "URL").click());
        await selectOption(page, "types", "EDIT");
        const { body } = await search(page);
        expect(body).toMatchObject({ sortBy: "url", sortDirection: "asc", filters: { types: ["EDIT"] } });
      });

      test("3 cột ID, Name, URL sort được; Public, Capabilities, Action không sort", async ({ page }) => {
        for (const c of COLUMNS) {
          if (c in SORTABLE) await expect(th(page, c), c).toHaveClass(/ant-table-column-has-sorters/);
          else await expect(th(page, c), c).not.toHaveClass(/ant-table-column-has-sorters/);
        }
      });
    });

    // ===== 8. Màn hình Update (không ghi dữ liệu thật) =====
    test.describe("Form Update (không ghi dữ liệu thật)", () => {
      // 1 quyền Public = False (có capability) hoặc 1 quyền Public = True ở trang đầu (chỉ để đọc form / gửi request GIẢ)
      const pick = async (page, isPublic) => {
        const { json } = await search(page);
        const i = json.data.list.findIndex((r) => r.isPublic === isPublic && (isPublic || r.capabilities.length > 0));
        test.skip(i < 0, `Trang đầu không có quyền Public = ${isPublic ? "True" : "False"}`);
        return { i, x: json.data.list[i] };
      };
      // 1 quyền có từ 2 capability trở lên trong 200 quyền đầu (đổi sang 200 dòng / trang)
      const pickMulti = async (page) => {
        const { json } = await loadAll(page);
        const i = json.data.list.findIndex((r) => r.capabilities.length >= 2);
        test.skip(i < 0, "Không có quyền nào có từ 2 capability trở lên");
        return { i, x: json.data.list[i] };
      };

      test("Icon Update của dòng đầu mở /admin/permission/update/{id}, gọi permission/view {id} và điền đúng form", async ({ page }) => {
        const list = await firstList(page);
        const x = list[0];
        const viewReq = page.waitForRequest(isView);
        const data = await openUpdate(page, 0);
        expect(bodyOf(await viewReq)).toEqual({ id: x.id });
        await expect(page).toHaveURL(new RegExp(`/admin/permission/update/${x.id}$`));
        expect(data).toMatchObject({ id: x.id, name: x.name, url: x.url, isPublic: x.isPublic });
        expect(capKeys(data.capabilities)).toEqual(capKeys(x.capabilities));
        await expect(breadcrumb(page)).toHaveText(/Permissions\s*>\s*Update Permissions/);
        await expect(nameInput(page)).toHaveValue(x.name);
        await expect(urlInput(page)).toHaveValue(x.url);
        await expect(publicRadio(page, x.isPublic).locator("input")).toBeChecked();
        await expect(publicRadio(page, !x.isPublic).locator("input")).not.toBeChecked();
        await expect(saveBtn(page)).toBeVisible();
        await expect(cancelBtn(page)).toBeVisible();
      });

      test("Quyền Public = False: hiện bảng Capabilities đúng số dòng, mỗi dòng đúng Category / Type / Roles và có nút Add Capability", async ({ page }) => {
        const { i, x } = await pick(page, false);
        await openUpdate(page, i);
        await expect(formLabels(page)).toHaveText(["Permission Name", "API Url", "Public", "Capabilities"]);
        await expect(capTable(page).locator("thead th")).toHaveText(["Category Permission", "Type", "Roles", "Delete"]);
        await expect(capRows(page)).toHaveCount(x.capabilities.length);
        await expect.poll(async () => capKeys(await readFormCaps(page))).toEqual(capKeys(x.capabilities));
        await expect(addCapBtn(page)).toBeVisible();
        await expect(capDelete(page, 0)).toBeVisible();
      });

      test("Quyền Public = True: không hiện bảng Capabilities; chọn False thì hiện bảng (chưa có dòng) + nút Add Capability; chọn lại True thì ẩn", async ({ page }) => {
        const { i } = await pick(page, true);
        await openUpdate(page, i);
        await expect(capTable(page)).toHaveCount(0);
        await expect(addCapBtn(page)).toHaveCount(0);
        await publicRadio(page, false).click();
        await expect(capTable(page)).toHaveCount(1);
        await expect(capRows(page)).toHaveCount(0);
        await expect(addCapBtn(page)).toBeVisible();
        await publicRadio(page, true).click();
        await expect(capTable(page)).toHaveCount(0);
        await expect(addCapBtn(page)).toHaveCount(0);
      });

      test("Dropdown Type của dòng capability có 8 loại (List, View, Create, Edit, Delete, Execute, Export, Import)", async ({ page }) => {
        const { i } = await pick(page, false);
        await openUpdate(page, i);
        await capTypeSelect(page, 0).click();
        await expect(openOptions(page)).toHaveText(TYPE_FORM_OPTIONS);
        await page.keyboard.press("Escape");
      });

      test("Xoá trống Name / URL rồi Save: báo 2 lỗi bắt buộc và KHÔNG gửi request update", async ({ page }) => {
        await search(page);
        await openUpdate(page, 0);
        await nameInput(page).fill("");
        await urlInput(page).fill("");
        await saveBtn(page).click();
        await expect(formErrors(page)).toHaveText([MSG.name, MSG.url]);
        await expect(page).toHaveURL(/\/admin\/permission\/update\/\d+$/);
      });

      test("Quyền Public = False xoá hết dòng capability rồi Save: báo 'At least one capability is required' và KHÔNG gửi request update", async ({ page }) => {
        const { i, x } = await pick(page, false);
        await openUpdate(page, i);
        for (let n = x.capabilities.length - 1; n >= 0; n--) await capDelete(page, n).click();
        await expect(capRows(page)).toHaveCount(0);
        await expect(capTable(page)).toContainText("No data");
        await saveBtn(page).click();
        await expect(formErrors(page)).toHaveText([MSG.noCaps]);
        await expect(page).toHaveURL(/\/admin\/permission\/update\/\d+$/);
      });

      test("Add Capability ở form Update: thêm dòng trống; Save báo 3 lỗi của dòng (Category, Type, Roles) và KHÔNG gửi request update", async ({ page }) => {
        const { i, x } = await pick(page, false);
        await openUpdate(page, i);
        await addCapBtn(page).click();
        await expect(capRows(page)).toHaveCount(x.capabilities.length + 1);
        await saveBtn(page).click();
        await expect(formErrors(page)).toHaveText([MSG.category, MSG.type, MSG.roles]);
        await expect(page).toHaveURL(/\/admin\/permission\/update\/\d+$/);
      });

      test("Save quyền Public = False (giữ nguyên): gửi permission/update đủ trường + id + capabilities, toast Success, về danh sách (request GIẢ)", async ({ page }) => {
        const { i, x } = await pick(page, false);
        await mockWrites(page, MOCK_OK);
        await openUpdate(page, i);
        const [req] = await Promise.all([page.waitForRequest(isUpdate), saveBtn(page).click()]);
        const body = bodyOf(req);
        allowedWrites = [{ url: "permission/update", body }];
        expect(Object.keys(body).sort()).toEqual(["capabilities", "id", "isPublic", "name", "url"]);
        expect(body).toMatchObject({ id: x.id, name: x.name, url: x.url, isPublic: false });
        expect(capKeys(body.capabilities)).toEqual(capKeys(x.capabilities));
        await expect(toasts(page).filter({ hasText: "Success" })).toBeVisible();
        await expect(page).toHaveURL(/\/admin\/permission$/);
      });

      test("Save quyền Public = True (giữ nguyên): isPublic = true và capabilities rỗng (request GIẢ)", async ({ page }) => {
        const { i, x } = await pick(page, true);
        await mockWrites(page, MOCK_OK);
        await openUpdate(page, i);
        const [req] = await Promise.all([page.waitForRequest(isUpdate), saveBtn(page).click()]);
        const body = bodyOf(req);
        allowedWrites = [{ url: "permission/update", body }];
        expect(body).toEqual({ id: x.id, name: x.name, url: x.url, isPublic: true, capabilities: [] });
        await expect(page).toHaveURL(/\/admin\/permission$/);
      });

      test("Đổi Name / URL rồi Save: payload mang giá trị mới, capabilities giữ nguyên (request GIẢ)", async ({ page }) => {
        const { i, x } = await pick(page, false);
        await mockWrites(page, MOCK_OK);
        await openUpdate(page, i);
        await nameInput(page).fill("QA_UI_FAKE_NAME");
        await urlInput(page).fill("/api/v1/qa-ui/fake");
        const [req] = await Promise.all([page.waitForRequest(isUpdate), saveBtn(page).click()]);
        const body = bodyOf(req);
        allowedWrites = [{ url: "permission/update", body }];
        expect(body).toMatchObject({ id: x.id, name: "QA_UI_FAKE_NAME", url: "/api/v1/qa-ui/fake", isPublic: false });
        expect(capKeys(body.capabilities)).toEqual(capKeys(x.capabilities));
      });

      test("Thêm 1 capability mới (Category tự gõ + Type + Roles) rồi Save: payload có thêm đúng capability đó (request GIẢ)", async ({ page }) => {
        const { i, x } = await pick(page, false);
        await mockWrites(page, MOCK_OK);
        await openUpdate(page, i);
        const added = { category: "QA_UI_FAKE_CATEGORY", type: "EXECUTE", hierarchyMap: [1, 3] };
        await addCapBtn(page).click();
        await expect(capRows(page)).toHaveCount(x.capabilities.length + 1);
        await fillCapRow(page, x.capabilities.length, added);
        const [req] = await Promise.all([page.waitForRequest(isUpdate), saveBtn(page).click()]);
        const body = bodyOf(req);
        allowedWrites = [{ url: "permission/update", body }];
        expect(body).toMatchObject({ id: x.id, isPublic: false });
        expect(capKeys(body.capabilities)).toEqual(capKeys([...x.capabilities, added]));
      });

      test("Xoá 1 dòng capability (quyền có >= 2 capability) rồi Save: payload mất đúng capability đó (request GIẢ)", async ({ page }) => {
        const { i, x } = await pickMulti(page);
        await mockWrites(page, MOCK_OK);
        await openUpdate(page, i);
        // Chờ các ô Category / Type / Roles của mọi dòng được nạp xong rồi mới đọc dòng đầu
        await expect.poll(async () => capKeys(await readFormCaps(page))).toEqual(capKeys(x.capabilities));
        const removed = (await readFormCaps(page))[0];
        await capDelete(page, 0).click();
        await expect(capRows(page)).toHaveCount(x.capabilities.length - 1);
        const [req] = await Promise.all([page.waitForRequest(isUpdate), saveBtn(page).click()]);
        const body = bodyOf(req);
        allowedWrites = [{ url: "permission/update", body }];
        expect(body).toMatchObject({ id: x.id, isPublic: false });
        expect(capKeys(body.capabilities)).toEqual(capKeys(x.capabilities.filter((c) => capKey(c) !== capKey(removed))));
        expect(body.capabilities).toHaveLength(x.capabilities.length - 1);
      });

      test("Đổi Public từ False sang True rồi Save: isPublic = true và capabilities rỗng (request GIẢ)", async ({ page }) => {
        const { i, x } = await pick(page, false);
        await mockWrites(page, MOCK_OK);
        await openUpdate(page, i);
        await publicRadio(page, true).click();
        await expect(capTable(page)).toHaveCount(0);
        const [req] = await Promise.all([page.waitForRequest(isUpdate), saveBtn(page).click()]);
        const body = bodyOf(req);
        allowedWrites = [{ url: "permission/update", body }];
        expect(body).toEqual({ id: x.id, name: x.name, url: x.url, isPublic: true, capabilities: [] });
      });

      test("Cancel ở form Update về danh sách, không gửi request ghi", async ({ page }) => {
        await search(page);
        await openUpdate(page, 0);
        await nameInput(page).fill("QA_UI_FAKE_NAME");
        await cancelBtn(page).click();
        await expect(page).toHaveURL(/\/admin\/permission$/);
        await expect(table(page)).toBeVisible();
      });
    });

    // ===== 9. Form Add New (không ghi dữ liệu thật) =====
    test.describe("Form Add New (không ghi dữ liệu thật)", () => {
      test("Add New mở /admin/permission/create với tiêu đề 'Create Permissions' và đủ 3 ô (Public chưa chọn, chưa có bảng Capabilities)", async ({ page }) => {
        await openCreate(page);
        await expect(breadcrumb(page)).toHaveText(/Permissions\s*>\s*Create Permissions/);
        await expect(formLabels(page)).toHaveText(["Permission Name", "API Url", "Public"]);
        await expect(nameInput(page)).toHaveValue("");
        await expect(nameInput(page)).toHaveAttribute("placeholder", /Enter Name Permission/);
        await expect(urlInput(page)).toHaveValue("");
        await expect(urlInput(page)).toHaveAttribute("placeholder", "Enter the API URL");
        await expect(page.locator("label.ant-radio-wrapper-checked")).toHaveCount(0);
        await expect(capTable(page)).toHaveCount(0);
        await expect(addCapBtn(page)).toHaveCount(0);
        await expect(saveBtn(page)).toBeVisible();
        await expect(cancelBtn(page)).toBeVisible();
      });

      test("Save form trống: báo 3 lỗi bắt buộc (Name, URL, Public) và KHÔNG gửi request create", async ({ page }) => {
        await openCreate(page);
        await saveBtn(page).click();
        await expect(formErrors(page)).toHaveText([MSG.name, MSG.url, MSG.status]);
        await expect(page).toHaveURL(/\/admin\/permission\/create$/);
      });

      test("Name / URL chỉ có khoảng trắng bị coi là trống (báo lỗi bắt buộc) và KHÔNG gửi request create", async ({ page }) => {
        await openCreate(page);
        await nameInput(page).fill("   ");
        await urlInput(page).fill("   ");
        await publicRadio(page, true).click();
        await saveBtn(page).click();
        await expect(formErrors(page)).toHaveText([MSG.name, MSG.url]);
        await expect(page).toHaveURL(/\/admin\/permission\/create$/);
      });

      test("Chọn Public = False hiện bảng Capabilities (Category Permission / Type / Roles / Delete, 'No data') + nút Add Capability; chọn True thì ẩn", async ({ page }) => {
        await openCreate(page);
        await publicRadio(page, false).click();
        await expect(formLabels(page)).toHaveText(["Permission Name", "API Url", "Public", "Capabilities"]);
        await expect(capTable(page)).toHaveCount(1);
        await expect(capTable(page).locator("thead th")).toHaveText(["Category Permission", "Type", "Roles", "Delete"]);
        await expect(capRows(page)).toHaveCount(0);
        await expect(capTable(page)).toContainText("No data");
        await expect(addCapBtn(page)).toBeVisible();
        await publicRadio(page, true).click();
        await expect(capTable(page)).toHaveCount(0);
        await expect(addCapBtn(page)).toHaveCount(0);
      });

      test("Public = False chưa thêm capability nào: Save báo 'At least one capability is required' và KHÔNG gửi request create", async ({ page }) => {
        await openCreate(page);
        await nameInput(page).fill("QA_UI_FAKE");
        await urlInput(page).fill("/api/v1/qa-ui/fake");
        await publicRadio(page, false).click();
        await saveBtn(page).click();
        await expect(formErrors(page)).toHaveText([MSG.noCaps]);
        await expect(page).toHaveURL(/\/admin\/permission\/create$/);
      });

      test("Add Capability thêm 1 dòng trống (placeholder, 4 checkbox Roles chưa tick); Save báo 3 lỗi của dòng và KHÔNG gửi request create", async ({ page }) => {
        await openCreate(page);
        await nameInput(page).fill("QA_UI_FAKE");
        await urlInput(page).fill("/api/v1/qa-ui/fake");
        await publicRadio(page, false).click();
        await addCapBtn(page).click();
        await expect(capRows(page)).toHaveCount(1);
        await expect(capRow(page, 0)).toContainText("Enter Category Permission");
        await expect(capRow(page, 0)).toContainText("Enter type");
        await expect(capRow(page, 0).locator("label.ant-checkbox-wrapper")).toHaveText(Object.values(HIERARCHY));
        await expect(capRow(page, 0).locator("input[type=checkbox]:checked")).toHaveCount(0);
        await saveBtn(page).click();
        await expect(formErrors(page)).toHaveText([MSG.category, MSG.type, MSG.roles]);
        await expect(page).toHaveURL(/\/admin\/permission\/create$/);
      });

      test("Dòng capability chưa tick Roles: Save báo lỗi 'Please select at least one role' và KHÔNG gửi request create", async ({ page }) => {
        await openCreate(page);
        await nameInput(page).fill("QA_UI_FAKE");
        await urlInput(page).fill("/api/v1/qa-ui/fake");
        await publicRadio(page, false).click();
        await addCapBtn(page).click();
        await capCategoryInput(page, 0).fill(QA_CATEGORY);
        await nameInput(page).click();
        await pickCapType(page, 0, "View");
        await saveBtn(page).click();
        await expect(formErrors(page)).toHaveText([MSG.roles]);
        await expect(page).toHaveURL(/\/admin\/permission\/create$/);
      });

      test("Nút Delete xoá dòng capability ngay (không hỏi xác nhận); xoá hết thì về 'No data'", async ({ page }) => {
        await openCreate(page);
        await publicRadio(page, false).click();
        await addCapBtn(page).click();
        await addCapBtn(page).click();
        await expect(capRows(page)).toHaveCount(2);
        await capDelete(page, 1).click();
        await expect(capRows(page)).toHaveCount(1);
        await capDelete(page, 0).click();
        await expect(capRows(page)).toHaveCount(0);
        await expect(capTable(page)).toContainText("No data");
        await expect(page.locator(".ant-popconfirm, .ant-modal-confirm")).toHaveCount(0);
      });

      test("Dropdown Type của dòng capability có 8 loại (List, View, Create, Edit, Delete, Execute, Export, Import)", async ({ page }) => {
        await openCreate(page);
        await publicRadio(page, false).click();
        await addCapBtn(page).click();
        await capTypeSelect(page, 0).click();
        await expect(openOptions(page)).toHaveText(TYPE_FORM_OPTIONS);
        await page.keyboard.press("Escape");
      });

      test("Mở form gọi permission/list {sasEntityHierarchyIds:[1,2,3,4]} (đọc) để nạp gợi ý Category; gõ Category lọc gợi ý không phân biệt hoa thường và chọn gợi ý thì điền vào ô", async ({ page }) => {
        const [res] = await Promise.all([page.waitForResponse(isPermList), openCreate(page)]);
        expect(bodyOf(reqOf(res))).toEqual({ sasEntityHierarchyIds: [1, 2, 3, 4] });
        const categories = Object.keys((await res.json()).data ?? {});
        test.skip(categories.length === 0, "permission/list không trả category nào");
        const category = categories[0];
        await publicRadio(page, false).click();
        await addCapBtn(page).click();
        await capCategoryInput(page, 0).fill(category.toLowerCase());
        await expect(openOptions(page).filter({ hasText: exact(category) })).toHaveCount(1);
        for (const text of await openOptions(page).allInnerTexts()) expect(text.toLowerCase()).toContain(category.toLowerCase());
        await openOptions(page).filter({ hasText: exact(category) }).click();
        await expect(capCategoryInput(page, 0)).toHaveValue(category);
      });

      test("Category cho phép tự gõ giá trị mới (không có trong gợi ý): giá trị được giữ khi rời ô", async ({ page }) => {
        await openCreate(page);
        await publicRadio(page, false).click();
        await addCapBtn(page).click();
        const free = `QA_UI_FREE_CATEGORY_${Date.now()}`;
        await capCategoryInput(page, 0).fill(free);
        await expect(openOptions(page)).toHaveCount(0); // không có gợi ý nào khớp
        await nameInput(page).click();
        await expect(capCategoryInput(page, 0)).toHaveValue(free);
      });

      test("2 dòng capability cùng Category + Type: Save báo 'Duplicate capability' ở cả 2 dòng và KHÔNG gửi request create", async ({ page }) => {
        await openCreate(page);
        await fillForm(page, {
          name: "QA_UI_FAKE_DUP",
          url: "/api/v1/qa-ui/fake-dup",
          isPublic: false,
          capabilities: [
            { category: QA_CATEGORY, type: "EDIT", hierarchyMap: [1] },
            { category: QA_CATEGORY, type: "EDIT", hierarchyMap: [2] },
          ],
        });
        await saveBtn(page).click();
        await expect(formErrors(page)).toHaveText([MSG.duplicate, MSG.duplicate]);
        await expect(page).toHaveURL(/\/admin\/permission\/create$/);
      });

      test("Nhập đủ Name / URL / Public = False + 1 capability: Save gửi permission/create đúng payload, toast Success, về danh sách (request GIẢ)", async ({ page }) => {
        await mockWrites(page, MOCK_OK);
        await openCreate(page);
        await fillForm(page, {
          name: "QA_UI_FAKE_A",
          url: "/api/v1/qa-ui/fake-a",
          isPublic: false,
          capabilities: [{ category: QA_CATEGORY, type: "EDIT", hierarchyMap: [1, 4] }],
        });
        const [req] = await Promise.all([page.waitForRequest(isCreate), saveBtn(page).click()]);
        const body = bodyOf(req);
        allowedWrites = [{ url: "permission/create", body }];
        expect(Object.keys(body).sort()).toEqual(["capabilities", "isPublic", "name", "url"]); // không còn type / category / hierarchyMap ở cấp ngoài
        expect(body).toMatchObject({ name: "QA_UI_FAKE_A", url: "/api/v1/qa-ui/fake-a", isPublic: false });
        expect(body.capabilities).toHaveLength(1);
        expect(body.capabilities[0]).toMatchObject({ category: QA_CATEGORY, type: "EDIT" });
        expect([...body.capabilities[0].hierarchyMap].sort(asc)).toEqual([1, 4]);
        await expect(toasts(page).filter({ hasText: "Success" })).toBeVisible();
        await expect(page).toHaveURL(/\/admin\/permission$/);
      });

      test("Nhiều capability (2 dòng khác Type): payload có đủ 2 capability, mỗi dòng giữ Category / Type / Roles riêng (request GIẢ)", async ({ page }) => {
        await mockWrites(page, MOCK_OK);
        await openCreate(page);
        const caps = [
          { category: QA_CATEGORY, type: "VIEW", hierarchyMap: [1] },
          { category: `${QA_CATEGORY}_2`, type: "LIST", hierarchyMap: [2, 3] },
        ];
        await fillForm(page, { name: "QA_UI_FAKE_M", url: "/api/v1/qa-ui/fake-m", isPublic: false, capabilities: caps });
        const [req] = await Promise.all([page.waitForRequest(isCreate), saveBtn(page).click()]);
        const body = bodyOf(req);
        allowedWrites = [{ url: "permission/create", body }];
        expect(capKeys(body.capabilities)).toEqual(capKeys(caps));
        await expect(page).toHaveURL(/\/admin\/permission$/);
      });

      test("Public = True: payload có capabilities rỗng và không cần nhập capability (request GIẢ)", async ({ page }) => {
        await mockWrites(page, MOCK_OK);
        await openCreate(page);
        await fillForm(page, { name: "QA_UI_FAKE_B", url: "/api/v1/qa-ui/fake-b", isPublic: true });
        const [req] = await Promise.all([page.waitForRequest(isCreate), saveBtn(page).click()]);
        const body = bodyOf(req);
        allowedWrites = [{ url: "permission/create", body }];
        expect(body).toEqual({ name: "QA_UI_FAKE_B", url: "/api/v1/qa-ui/fake-b", isPublic: true, capabilities: [] });
        await expect(page).toHaveURL(/\/admin\/permission$/);
      });

      test("Type được gửi lên dạng IN HOA (chọn Export -> EXPORT) (request GIẢ)", async ({ page }) => {
        await mockWrites(page, MOCK_OK);
        await openCreate(page);
        await fillForm(page, {
          name: "QA_UI_FAKE_C",
          url: "/api/v1/qa-ui/fake-c",
          isPublic: false,
          capabilities: [{ category: QA_CATEGORY, type: "EXPORT", hierarchyMap: [2] }],
        });
        const [req] = await Promise.all([page.waitForRequest(isCreate), saveBtn(page).click()]);
        const body = bodyOf(req);
        allowedWrites = [{ url: "permission/create", body }];
        expect(body.capabilities.map((c) => c.type)).toEqual(["EXPORT"]);
      });

      test("Server báo lỗi khi tạo (response GIẢ): toast Error, ở lại form, dữ liệu đã nhập (kể cả dòng capability) còn nguyên", async ({ page }) => {
        await mockWrites(page, { status: "fail", messageCode: "PERMISSION_EXIST", message: "PERMISSION_EXIST" });
        await openCreate(page);
        await fillForm(page, {
          name: "QA_UI_FAKE_D",
          url: "/api/v1/qa-ui/fake-d",
          isPublic: false,
          capabilities: [{ category: QA_CATEGORY, type: "LIST", hierarchyMap: [3] }],
        });
        const [req] = await Promise.all([page.waitForRequest(isCreate), saveBtn(page).click()]);
        allowedWrites = [{ url: "permission/create", body: bodyOf(req) }];
        await expect(toasts(page).filter({ hasText: "Error" })).toBeVisible();
        await expect(page).toHaveURL(/\/admin\/permission\/create$/);
        await expect(nameInput(page)).toHaveValue("QA_UI_FAKE_D");
        await expect(capRows(page)).toHaveCount(1);
        await expect(capCategoryInput(page, 0)).toHaveValue(QA_CATEGORY);
      });

      test("Cancel ở form Create về danh sách, không gửi request ghi", async ({ page }) => {
        await openCreate(page);
        await nameInput(page).fill("QA_UI_FAKE_E");
        await cancelBtn(page).click();
        await expect(page).toHaveURL(/\/admin\/permission$/);
        await expect(table(page)).toBeVisible();
      });
    });

    // ===== 10. Manage Columns =====
    test.describe("Manage Columns", () => {
      test.describe.configure({ mode: "default" }); // chạy lần lượt để dùng chung 1 trang (xem helpers/shared-page.js)
      // hasText dạng RegExp khớp CHÍNH XÁC tên cột
      const item = (page, name) =>
        columnPopover(page).locator(".NextGen-popover-manage-column__list__items", { hasText: exact(name) });

      viewTest("Popover liệt kê đủ cột, tất cả đang được chọn", async ({ page }) => {
        await columnBtn(page).click();
        const names = await columnPopover(page).locator(".NextGen-popover-manage-column__list__items").allInnerTexts();
        expect(names.map((n) => n.trim())).toEqual(COLUMNS);
        await expect(columnPopover(page).locator("input[type=checkbox]:checked")).toHaveCount(COLUMNS.length);
      });

      viewTest("Tooltip của nút Manage Columns", async ({ page }) => {
        await columnBtn(page).hover();
        await expect(tooltip(page, "Manage Columns")).toBeVisible();
      });

      viewTest("Bỏ chọn 1 cột -> cột ẩn khỏi bảng, chọn lại -> hiện lại", async ({ page }) => {
        await columnBtn(page).click();
        await item(page, "Capabilities").locator("label").click();
        expect(await headers(page)).not.toContain("Capabilities");
        expect(await headers(page)).toHaveLength(COLUMNS.length - 1);

        await item(page, "Capabilities").locator("label").click();
        expect(await headers(page)).toEqual(COLUMNS);
      });

      viewTest("Dữ liệu các cột còn lại vẫn hiển thị đúng khi ẩn bớt cột", async ({ page }) => {
        test.skip((await rows(page).count()) === 0, "Không có dữ liệu");
        const names = await columnValues(page, "Name");
        const urls = await columnValues(page, "URL");
        await columnBtn(page).click();
        await item(page, "Capabilities").locator("label").click();
        expect(await columnValues(page, "Name")).toEqual(names);
        expect(await columnValues(page, "URL")).toEqual(urls);
        expect(await headers(page)).not.toContain("Capabilities");
      });

      // Cần trang riêng nên không dùng viewTest
      test("Cấu hình cột không được lưu: tải lại trang thì hiện đủ cột", async ({ page }) => {
        await columnBtn(page).click();
        await item(page, "Capabilities").locator("label").click();
        expect(await headers(page)).not.toContain("Capabilities");
        await openPage(page); // reload
        expect(await headers(page)).toEqual(COLUMNS);
      });
    });

    // ===== 11. Ghi nhớ filter / sort =====
    test.describe("Ghi nhớ filter", () => {
      test("Filter và số dòng / trang được ghi nhớ sau khi reload trang", async ({ page }) => {
        const x = await withCaps(page);
        const term = x.name.slice(0, 5);
        const type = x.capabilities[0].type;
        await typeFilter(page, "name", term);
        await selectOption(page, "types", type);
        await search(page);
        await pageSizeSelect(page).click();
        await reloadBy(page, () => openOptions(page).filter({ hasText: "20 / page" }).click());

        const [req] = await Promise.all([page.waitForRequest(isList), openPage(page)]); // reload
        expect(bodyOf(req)).toMatchObject({ pageSize: 20, filters: { name: term, types: [type] } });
        await expect(filterEl(page, "name").locator("input")).toHaveValue(term);
        expect(await selectedTitles(page, "types")).toEqual([type]);
        await expect(pageSizeSelect(page)).toContainText("20 / page");
      });

      test("Sort được ghi nhớ sau khi reload trang (sorter__admin_permission)", async ({ page }) => {
        await search(page);
        await reloadBy(page, () => th(page, "Name").click());
        const [req] = await Promise.all([page.waitForRequest(isList), openPage(page)]); // reload
        expect(bodyOf(req)).toMatchObject({ sortBy: "name", sortDirection: "asc" });
        await expect(th(page, "Name")).toHaveAttribute("aria-sort", "ascending");
      });

      test("Sau Reset rồi reload: filter và sort không còn được ghi nhớ", async ({ page }) => {
        const x = await withCaps(page);
        await selectOption(page, "public", x.isPublic ? "True" : "False");
        await search(page);
        await reloadBy(page, () => th(page, "Name").click());
        await reloadBy(page, () => resetBtn(page).click());

        const [req] = await Promise.all([page.waitForRequest(isList), openPage(page)]); // reload
        expect(bodyOf(req)).toEqual(DEFAULT_BODY);
        await expect(page.locator(".NextGen-filter-element .ant-select-selection-item")).toHaveCount(0);
        await expect(th(page, "Name")).not.toHaveAttribute("aria-sort", /ascending|descending/);
      });
    });
  });

  // ===== NHÓM CRUD (GHI DỮ LIỆU THẬT trên quyền QA) =====
  test.describe("CRUD (ghi dữ liệu thật trên quyền QA, luôn khôi phục lại)", () => {
    test.skip(!RUN_FULL_TESTS, SKIP_WRITE_REASON);
    test.describe.configure({ mode: "serial" });

    // Các API ghi thật của nhóm này. API nào môi trường yêu cầu OTP thì reserveOtp giữ 1 mã trước khi bấm; không yêu cầu thì không làm gì
    const OTP_WRITES = ["permission/create", "permission/update"];

    // Quyền QA gốc: { id, name, url, isPublic, capabilities: [{ category, type, hierarchyMap }] }
    // (name QA_UI_PERM_<ts>, Public = False, 1 capability VIEW của QA_UI_CATEGORY cho Admin)
    let qa;
    const QA_CAPS = [{ category: QA_CATEGORY, type: "VIEW", hierarchyMap: [1] }];
    const toQa = (x) => ({ id: x.id, name: x.name, url: x.url, isPublic: x.isPublic, capabilities: x.capabilities.map(capPlain) });

    // Lọc danh sách theo Name của quyền QA (bỏ qua bước gõ nếu filter đã được app ghi nhớ) rồi Search. Trả về { body, json }
    async function filterQa(page, name) {
      if ((await filterEl(page, "name").locator("input").inputValue().catch(() => "")) !== name) await typeFilter(page, "name", name);
      return search(page);
    }

    // Tìm quyền QA (QA_UI_PERM_<số>) trong danh sách. Trả về null nếu chưa có
    async function findQa(page) {
      const { json } = await filterQa(page, QA_PREFIX);
      const x = json.data.list.find((r) => new RegExp(`^${QA_PREFIX}\\d+$`).test(r.name));
      return x ? toQa(x) : null;
    }

    // Vị trí dòng của quyền QA (theo id) trong bảng hiện tại
    const qaRowIndex = (page) =>
      rows(page).evaluateAll((trs, id) => trs.findIndex((tr) => tr.children[0].innerText.trim() === String(id)), qa.id);

    // Mở lại danh sách (reload), lọc theo quyền QA (theo name hiện tại) và mở màn hình Update. Trả về permission/view (data)
    async function openQaUpdate(page, name = qa.name) {
      await openPage(page);
      await filterQa(page, name);
      const i = await qaRowIndex(page);
      expect(i, `Không thấy quyền QA ${qa.id} trong danh sách`).toBeGreaterThanOrEqual(0);
      return openUpdate(page, i);
    }

    // Lưu form Update và kiểm tra request / response permission/update. Chỉ gửi lên đúng quyền QA
    async function saveUpdate(page, fields) {
      await reserveOtp(page, "permission/update");
      const [req, res] = await Promise.all([page.waitForRequest(isUpdate), page.waitForResponse(isUpdate), saveBtn(page).click()]);
      const body = bodyOf(req);
      expect(body).toMatchObject({ id: qa.id, ...fields });
      const json = await res.json();
      expect(json.status, JSON.stringify(json)).toBe("success");
      await expect(page).toHaveURL(/\/admin\/permission$/);
      return body;
    }

    // Tìm quyền QA theo id (kể cả khi đang bị đổi tên giữa chừng: tên luôn giữ tiền tố QA_UI_PERM_)
    async function findQaById(page) {
      await typeFilter(page, "name", QA_PREFIX);
      const { json } = await search(page);
      const x = json.data.list.find((r) => r.id === qa.id);
      if (!x) await resetBodies(page).catch(() => {});
      return x ? toQa(x) : null;
    }

    // Đưa quyền QA về giá trị gốc (nếu bị đổi). Dùng trong finally / afterAll; chỉ ghi lên đúng quyền QA
    async function restoreQa(page) {
      await openPage(page);
      const cur = await findQaById(page);
      if (!cur) return;
      const sameCaps = JSON.stringify(capKeys(cur.capabilities)) === JSON.stringify(capKeys(qa.capabilities));
      if (cur.name === qa.name && cur.url === qa.url && cur.isPublic === qa.isPublic && sameCaps) return;
      await openQaUpdate(page, cur.name);
      await nameInput(page).fill(qa.name);
      await urlInput(page).fill(qa.url);
      if (cur.isPublic !== qa.isPublic) await publicRadio(page, qa.isPublic).click();
      if (!qa.isPublic && !sameCaps) {
        // Xoá hết dòng hiện có rồi nhập lại đúng các capability gốc
        while ((await capRows(page).count()) > 0) await capDelete(page, 0).click();
        for (const [i, c] of qa.capabilities.entries()) {
          await addCapBtn(page).click();
          await expect(capRows(page)).toHaveCount(i + 1);
          await fillCapRow(page, i, c);
        }
      }
      await saveUpdate(page, { name: qa.name, url: qa.url, isPublic: qa.isPublic });
    }

    test.afterAll(async ({ browser }) => {
      test.setTimeout(120000);
      if (!qa) return;
      const ctx = await browser.newContext({ storageState: buildStorageState(), viewport: VIEWPORT });
      const page = await ctx.newPage();
      try {
        await attachOtp(page, OTP_WRITES);
        await page.addInitScript(() => {
          for (const k of Object.keys(localStorage)) if (/admin_permission_(filter|page_size)$|sorter__admin_permission$/.test(k)) localStorage.removeItem(k);
        });
        await restoreQa(page);
      } finally {
        await ctx.close();
      }
    });

    test.beforeEach(async ({ page }) => {
      await attachOtp(page, OTP_WRITES);
      await openPage(page);
      // Test CRUD gồm nhiều lần tải trang + khôi phục quyền QA trong finally -> cần timeout dài hơn mặc định
      test.setTimeout(240000);
    });

    // Mọi request ghi của nhóm này chỉ được nhắm vào quyền QA (không bao giờ sửa quyền có sẵn của team)
    test.afterEach(async () => {
      for (const w of writes) {
        expect(["permission/update", "permission/create"], "URL ghi không nằm trong danh sách").toContain(w.url);
        if (w.url === "permission/update") expect(w.body.id, "permission/update phải nhắm đúng quyền QA").toBe(qa.id);
        if (w.url === "permission/create") {
          expect(w.body.name, "permission/create chỉ dùng name QA_UI_PERM_...").toMatch(new RegExp(`^${QA_PREFIX}\\d+$`));
          for (const c of w.body.capabilities) expect(c.category, "permission/create chỉ dùng category QA").toBe(QA_CATEGORY);
        }
      }
    });

    test("Tạo quyền QA (chỉ khi CHƯA có quyền QA_UI_PERM_ nào - quyền không xoá được bằng UI): Save gửi permission/create, về danh sách, dòng mới có đủ giá trị và hộp thoại Capabilities đúng", async ({ page }) => {
      qa = await findQa(page);
      test.skip(!!qa, `Đã có quyền QA ${qa?.name} (do lần chạy trước tạo) - không tạo thêm vì màn hình không có chức năng xoá`);

      await resetBodies(page);
      await openCreate(page);
      const name = `${QA_PREFIX}${Date.now()}`;
      const url = `/api/v1/qa-ui/${Date.now()}`;
      await fillForm(page, { name, url, isPublic: false, capabilities: QA_CAPS });
      await reserveOtp(page, "permission/create");
      const [req, res] = await Promise.all([page.waitForRequest(isCreate), page.waitForResponse(isCreate), saveBtn(page).click()]);
      expect(bodyOf(req)).toEqual({ name, url, isPublic: false, capabilities: QA_CAPS });
      const json = await res.json();
      expect(json.status, JSON.stringify(json)).toBe("success");
      await expect(page).toHaveURL(/\/admin\/permission$/);
      await expect(toasts(page).filter({ hasText: "Success" })).toBeVisible();
      await settle(page);

      // Quyền mới có ID lớn nhất -> ở đầu danh sách mặc định (id desc)
      const row = rows(page).filter({ hasText: name });
      await expect(row).toHaveCount(1);
      await expect(row.locator("td").nth(COL.url)).toHaveText(url);
      await expect(row.locator("td").nth(COL.public)).toHaveText("False");
      await expect(row.locator("td").nth(COL.capabilities)).toHaveText(itemsText(1));
      await openCaps(page, await rows(page).evaluateAll((trs, n) => trs.findIndex((tr) => tr.innerText.includes(n)), name));
      expect(await capDialogRows(page)).toEqual([{ no: "1", category: QA_CATEGORY, type: "View", roles: ["Admin"] }]);
      await closeCaps(page);
      qa = await findQa(page);
      expect(qa, "Không tìm thấy quyền QA vừa tạo qua filter Name").not.toBeNull();
      expect(qa.name).toBe(name);
    });

    test("Tìm được quyền QA bằng filter Name / Category / URL / Type và form Update hiển thị đúng giá trị", async ({ page }) => {
      qa = qa ?? (await findQa(page));
      test.skip(!qa, "Chưa có quyền QA");
      test.skip(!qa.capabilities.length, "Quyền QA không có capability");
      const cap = qa.capabilities[0];
      await resetBodies(page);
      for (const [id, term] of [["category", cap.category], ["url", qa.url]]) {
        await typeFilter(page, id, term);
        const { json } = await search(page);
        expect(json.data.list.map((r) => r.id), id).toContain(qa.id);
        await resetBodies(page);
      }
      await selectOption(page, "types", cap.type);
      await typeFilter(page, "name", qa.name);
      const { json } = await search(page);
      expect(json.data.list.map((r) => r.id), `Type = ${cap.type} + Name`).toContain(qa.id);
      await resetBodies(page);

      const data = await openQaUpdate(page);
      expect(data).toMatchObject({ id: qa.id, name: qa.name, url: qa.url, isPublic: false });
      expect(capKeys(data.capabilities)).toEqual(capKeys(qa.capabilities));
      await expect.poll(async () => capKeys(await readFormCaps(page))).toEqual(capKeys(qa.capabilities));
    });

    test("Sửa Name / URL: Save gửi permission/update, toast Success, về danh sách, dòng đổi giá trị; rồi khôi phục", async ({ page }) => {
      test.skip(!qa, "Chưa có quyền QA");
      const edited = { name: `${qa.name}_E`, url: `${qa.url}/e` };
      try {
        await openQaUpdate(page);
        await nameInput(page).fill(edited.name);
        await urlInput(page).fill(edited.url);
        const body = await saveUpdate(page, { ...edited, isPublic: false });
        expect(capKeys(body.capabilities)).toEqual(capKeys(qa.capabilities));
        await expect(toasts(page).filter({ hasText: "Success" })).toBeVisible();

        await settle(page);
        await resetBodies(page);
        await typeFilter(page, "name", edited.name);
        const { json } = await search(page);
        expect(json.data.list[0]).toMatchObject({ id: qa.id, ...edited });
        await expect(cellAt(page, 0, COL.name)).toHaveText(edited.name);
        await expect(cellAt(page, 0, COL.url)).toHaveText(edited.url);
        // Mở lại form Update: hiển thị giá trị mới
        const data = await openUpdate(page, 0);
        expect(data).toMatchObject(edited);
      } finally {
        await restoreQa(page);
      }
      await openPage(page);
      await resetBodies(page).catch(() => {});
      const { json } = await filterQa(page, qa.name);
      expect(json.data.list.find((r) => r.id === qa.id)).toMatchObject({ name: qa.name, url: qa.url });
    });

    test("Thêm capability thứ 2 (Edit, House + Agent): Save, cột Capabilities thành '2 Items', hộp thoại hiện đủ 2 dòng; rồi xoá lại (khôi phục)", async ({ page }) => {
      test.skip(!qa, "Chưa có quyền QA");
      // Chọn Type chưa có trong category QA của quyền (tránh báo "Duplicate capability")
      const addedType = ["EDIT", "LIST", "DELETE"].find((t) => !qa.capabilities.some((c) => c.category === QA_CATEGORY && c.type === t));
      const added = { category: QA_CATEGORY, type: addedType, hierarchyMap: [2, 4] };
      try {
        await openQaUpdate(page);
        await addCapBtn(page).click();
        await expect(capRows(page)).toHaveCount(qa.capabilities.length + 1);
        await fillCapRow(page, qa.capabilities.length, added);
        const body = await saveUpdate(page, { name: qa.name, isPublic: false });
        expect(capKeys(body.capabilities)).toEqual(capKeys([...qa.capabilities, added]));
        await settle(page);

        const { json } = await filterQa(page, qa.name);
        const cur = json.data.list.find((r) => r.id === qa.id);
        expect(capKeys(cur.capabilities)).toEqual(capKeys([...qa.capabilities, added]));
        await expect(rowOfId(page, qa.id).locator("td").nth(COL.capabilities)).toHaveText(itemsText(2));
        await openCaps(page, await qaRowIndex(page));
        expect(await actualDialogKeys(page)).toEqual(expectedDialogKeys([...qa.capabilities, added]));
        await closeCaps(page);
      } finally {
        await restoreQa(page);
      }
      await filterQa(page, qa.name);
      await expect(rowOfId(page, qa.id).locator("td").nth(COL.capabilities)).toHaveText(itemsText(qa.capabilities.length));
    });

    test("Đổi Type / Roles của capability gốc: Save rồi hộp thoại đổi theo; khôi phục giá trị gốc", async ({ page }) => {
      test.skip(!qa, "Chưa có quyền QA");
      test.skip(qa.capabilities.length !== 1, "Chỉ chạy khi quyền QA có đúng 1 capability (đổi Type không gây trùng dòng khác)");
      const base = qa.capabilities[0];
      const newType = base.type === "LIST" ? "VIEW" : "LIST";
      const extraRole = [3, 4, 2].find((h) => !base.hierarchyMap.includes(h)); // cấp được tick thêm
      test.skip(!extraRole, "Capability gốc đã có đủ các cấp");
      const changed = { category: base.category, type: newType, hierarchyMap: [...base.hierarchyMap, extraRole] };
      try {
        await openQaUpdate(page);
        await pickCapType(page, 0, typeLabel(newType));
        await capRoleBox(page, 0, extraRole).click();
        const body = await saveUpdate(page, { name: qa.name, isPublic: false });
        expect(capKeys(body.capabilities)).toEqual(capKeys([changed]));
        await settle(page);
        await filterQa(page, qa.name);
        await openCaps(page, await qaRowIndex(page));
        expect(await actualDialogKeys(page)).toEqual(expectedDialogKeys([changed]));
        await closeCaps(page);
      } finally {
        await restoreQa(page);
      }
    });

    test("Đổi Public thành True: Save, dòng có Public = True và '0 Items' (nút bị khoá); rồi trả về False + capability gốc (khôi phục)", async ({ page }) => {
      test.skip(!qa, "Chưa có quyền QA");
      try {
        await openQaUpdate(page);
        await publicRadio(page, true).click();
        await expect(capTable(page)).toHaveCount(0);
        const body = await saveUpdate(page, { name: qa.name, isPublic: true });
        expect(body.capabilities, "Quyền Public không được kèm capability").toEqual([]);
        await settle(page);
        const { json } = await filterQa(page, qa.name);
        expect(json.data.list.find((r) => r.id === qa.id)).toMatchObject({ isPublic: true, capabilities: [] });
        await expect(rowOfId(page, qa.id).locator("td").nth(COL.public)).toHaveText("True");
        await expect(rowOfId(page, qa.id).locator("td").nth(COL.capabilities)).toHaveText(itemsText(0));
        await expect(rowOfId(page, qa.id).locator("td").nth(COL.capabilities).locator("button")).toBeDisabled();
      } finally {
        await restoreQa(page);
      }
      await filterQa(page, qa.name);
      await expect(rowOfId(page, qa.id).locator("td").nth(COL.public)).toHaveText("False");
      await expect(rowOfId(page, qa.id).locator("td").nth(COL.capabilities)).toHaveText(itemsText(qa.capabilities.length));
    });
  });
});
