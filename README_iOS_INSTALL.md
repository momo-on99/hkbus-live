# 香港巴士到站（HK Bus Live）iOS 免 App Store 安裝版使用說明

本版本為 **HK Bus Live v1.3.2 iOS 網頁應用程式（PWA）**，無需 App Store、無需 Mac、無需每 7 天重新簽章，**永久有效**。
所有香港巴士（九巴／龍運／城巴／嶼巴）與地政總署官方地圖 API 均已實測支援瀏覽器直接存取（免 API Key、免後端伺服器）。

---

## 第一步：部署到免費 HTTPS 靜態網站（只需一次，約 1 分鐘）

由於 iOS Safari 需要透過 `https://` 網址才能啟用定位（GPS）、離線快取與主畫面安裝，推薦以下任一種**完全免費**的方法：

### 方法 A：Netlify Drop（最簡單，免寫程式、10 秒完成）
1. 打開 [https://app.netlify.com/drop](https://app.netlify.com/drop)（可免費註冊帳號以永久保留網址）。
2. 解壓 `HKBusLive-ios-pwa-v1.3.2.zip`，將整個資料夾（內含 `index.html`）直接拖曳進網頁虛線框。
3. 上傳完成後會取得一組專屬 `https://xxxx.netlify.app` 網址，即可分享給任何 iPhone 使用。

### 方法 B：Cloudflare Pages（全球高速、不限流量）
1. 登入 Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → **Upload assets**。
2. 直接上傳 `HKBusLive-ios-pwa-v1.3.2.zip`，部署後即獲得 `https://xxxx.pages.dev` 網址。

### 方法 C：GitHub Pages
1. 建立免費 GitHub Repo 並上傳解壓後的全部檔案（`index.html` 位於根目錄）。
2. 到 Repo **Settings → Pages** 選擇 `main` 分支根目錄 → Save，即可取得 `https://<帳號>.github.io/<repo>/`。

---

## 第二步：在 iPhone 上安裝（免 App Store）

1. 使用 iPhone **Safari**（必須用 Safari，不可用 Chrome 或 LINE 內建瀏覽器）開啟上述 HTTPS 網址。
2. 點擊畫面底部的 **「分享」圖示**（方框向上箭頭）。
3. 往下滑動並選擇 **「加入主畫面」（Add to Home Screen）**。
4. 確認名稱為「**香港巴士到站**」，點擊右上角 **「新增」（Add）**。
5. 返回主畫面即可看到專屬雙層巴士圖示！點開後為**無網址列全螢幕原生體驗**，自動跟隨 iPhone 淺色／深色模式。

---

## 第三步：定位權限設定（附近車站功能）

- 首次點「附近」分頁並按「取得目前位置」時，請選擇 **「使用 App 期間允許」**。
- 若誤按拒絕，可到 iPhone **「設定 → 隱私權與安全性 → 定位服務 → Safari 網站」** 重新改為「使用 App 期間」。

---

## 注意事項

- iOS PWA 與 Android App 的收藏清單各自獨立儲存在本機（iOS 使用 IndexedDB）。
- 若日後有新版 PWA 更新，只要重新上傳覆蓋同一個網址，iPhone 主畫面 App 開啟時會自動更新，**不需要重新加入主畫面**，原本收藏路線也會保留。
