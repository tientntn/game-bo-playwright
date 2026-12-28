// OTP khi ghi dữ liệu (2FA Verification) - dùng cho các test KHÔNG ghi dữ liệu thật.
//
// Mỗi lần tải trang, app gọi POST auth/otp-policy để lấy danh sách API cần nhập OTP (role/create, house/update-status, user/create, download, ...).
// Bấm Save / Confirm của 1 API trong danh sách thì app mở hộp thoại "2FA Verification" TRƯỚC khi gửi request -> test kiểm tra payload / thông báo
// bằng response GIẢ sẽ kẹt ở hộp thoại này.
// Cách xử lý: trong các route đã chặn / giả lập request ghi (blockWrites, mockWrites), trả về response thật của server nhưng danh sách API để TRỐNG.
//
// KHÔNG phải cách vượt OTP: server vẫn tự kiểm tra OTP. Vì vậy nhóm test ghi dữ liệu thật (RUN_FULL_TESTS=true) và Export (POST download)
// trên môi trường đã bật OTP vẫn cần nhập OTP thật.
//
//   await page.route(/boapi/, (route) => {
//     const r = route.request();
//     if (isOtpPolicy(r)) return fulfillEmptyOtpPolicy(route);
//     ...
const isOtpPolicy = (r) => r.method() === "POST" && /\/auth\/otp-policy(\?|$)/.test(r.url());

async function fulfillEmptyOtpPolicy(route) {
  try {
    const response = await route.fetch();
    const json = await response.json().catch(() => null);
    if (!json?.data?.endpoints) return await route.fulfill({ response });
    // Giữ nguyên version: app so version này với header của các response khác, lệch thì tải lại danh sách
    return await route.fulfill({ response, json: { ...json, data: { ...json.data, endpoints: [] } } });
  } catch (e) {
    // Test đã kết thúc / trang đã đóng trong lúc đang gọi: không phải lỗi
    if (!/closed|test ended|disposed/i.test(e.message)) throw e;
  }
}

module.exports = { isOtpPolicy, fulfillEmptyOtpPolicy };
