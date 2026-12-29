install extention:
https://chromewebstore.google.com/detail/playwright-crx/jambeljnbnfbkcpnoiaedcabbgmnnlcd

npm cache clean --force

npm install --save-dev @playwright/test --legacy-peer-deps

npx playwright install

npx playwright test --ui

Test nhanh
npx playwright test --workers=4 --project=setup --project=chromium

// Chạy test theo nhóm màn hình (UI) - chỉ chạy nhóm vừa sửa, nhanh hơn chạy full (~1 giờ)
// Server dev quá tải khi chạy nhiều worker song song nên các script dùng --workers=4.
npm run test:ui:admin // tests/admin*\*
npm run test:ui:game // tests/game*_
npm run test:ui:report // tests/report\__
npm run test:ui:house // tests/house*\*
npm run test:ui:master-agent // tests/master_agent*_
npm run test:ui:agent // tests/agent\__
npm run test:ui:dashboard // dashboard
npm run test:ui:other // player, download_history, user, user_menu
npm run test:ui // full (tất cả nhóm trên)
// Chạy 1 file: npm run test:ui -- tests/report_alert.spec.js

// Chạy tiếp lượt đang dở: mất phiên đăng nhập giữa chừng thì lượt chạy tự dừng (Ctrl+C cũng được).
// Copy session.txt mới (có dòng region), Ctrl+S, đóng tab BO, rồi chạy tiếp đúng các test chưa chạy:
npm run continue
// Báo cáo của mỗi lần chạy tiếp: test-results/phan-2/failures.md, phan-3... Code: tests/helpers/continue-reporter.js

// Báo cáo test lỗi cho QA: sau mỗi lần chạy, mở test-results/failures.md

// authentication:
Login to https://dev-bo.royaledge.io/
F12, copy all Local storage and past to file: playwright/.auth/session.txt

// API tests (tests/api) - test cho AlizeGames.BO.API (D:\Net\bo_backend\AlizeGames.BO.API)
// Cấu hình tài khoản/base URL trong .env: API_BASE_URL, API_LOGIN_CODE, API_USERNAME, API_PASSWORD

npm run test:api
//Chạy 1 file
npm run test:api -- tests/api/denomination.spec.js
//chạy 1 api
npm run test:api -- tests/api/denomination.spec.js -g "lists denominations grouped by currency for a game sub category"

// Xem report:
npx playwright show-report
