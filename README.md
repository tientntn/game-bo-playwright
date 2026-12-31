install extention:
https://chromewebstore.google.com/detail/playwright-crx/jambeljnbnfbkcpnoiaedcabbgmnnlcd

npm cache clean --force

npm install --save-dev @playwright/test --legacy-peer-deps

npx playwright install

npx playwright test --ui

// Đăng nhập BO, ghi playwright/.auth/session.txt (không cần copy từ DevTools nữa):
// Chrome mở ra -> nhập tài khoản, bấm Login, qua captcha -> thấy màn nhập mã 2FA thì ĐÓNG cửa sổ -> script tự làm phần còn lại.
// Khi chạy test, token hết hạn (khoảng 1 giờ) được tự gia hạn cho mọi worker. Khoảng 12 giờ, hoặc khi có người đăng nhập cùng tài khoản, thì phải đăng nhập lại.
// Cần trong .env: BO_APP_KEY (VITE_APP_KEY của FE) và BO_OTP_SECRET / API_OTP_SECRET (secret 2FA).
npm run login

Test nhanh
npx playwright test --workers=4 --project=setup --project=chromium

// Chạy test theo nhóm màn hình (UI) - chỉ chạy nhóm vừa sửa, nhanh hơn chạy full (~1 giờ)
// Server dev quá tải khi chạy nhiều worker song song nên các script dùng --workers=4.
npm run test:ui:admin // tests/admin*\*
npm run test:ui:game // tests/game*\_
npm run test:ui:report // tests/report\__
npm run test:ui:house // tests/house*\*
npm run test:ui:master-agent // tests/master_agent*_
npm run test:ui:agent // tests/agent\_\_
npm run test:ui:dashboard // dashboard
npm run test:ui:other // player, download_history, user, user_menu
npm run test:ui // full (tất cả nhóm trên)
// Chạy 1 file: npm run test:ui -- tests/report_alert.spec.js

// Chạy tiếp lượt đang dở (Ctrl+C cũng được). Từ 2 test bị đẩy về /login thì hỏi server xem phiên còn dùng được không:
// - còn dùng được (server lỗi tạm thời lúc gia hạn): lượt chạy tiếp tục.
// - mất phiên: lượt chạy tự dừng, đăng nhập lại (npm run login) rồi chạy tiếp đúng các test chưa chạy.
// Test đỏ đúng lúc token hết hạn chưa tính là lỗi (không có trong failures.md), lệnh này cũng chạy lại các test đó:
npm run continue

// Trang điều khiển trên trình duyệt (http://127.0.0.1:4600), thay cho gõ lệnh: nút Login / Run / Continue / Stop, output terminal, số đạt / lỗi và
// danh sách test lỗi theo thời gian thực. Giữ cửa sổ terminal của lệnh này mở trong lúc dùng. Đổi cổng: PANEL_PORT trong .env.
// Công tắc RUN FULL TESTS bật / tắt cờ này cho lượt chạy đó (mặc định theo .env, không sửa file .env). Chọn "Tất cả API" để chạy npm run test:api.
// Hoặc bấm đúp file panel.cmd ở thư mục gốc, không cần mở terminal trước:
npm run start

// API tests (tests/api) - test cho AlizeGames.BO.API (D:\Net\bo_backend\AlizeGames.BO.API)
// Cấu hình tài khoản/base URL trong .env: API_BASE_URL, API_LOGIN_CODE, API_USERNAME, API_PASSWORD

npm run test:api
//Chạy 1 file
npm run test:api -- tests/api/denomination.spec.js
//chạy 1 api
npm run test:api -- tests/api/denomination.spec.js -g "lists denominations grouped by currency for a game sub category"

// Xem report:
npx playwright show-report
