# 香港巴士到站（HK Bus Live）iOS 免 App Store 安裝版使用說明（v1.4.3-ios）

本版本為 **HK Bus Live `v1.4.3-ios`（Build 10）iOS 網頁應用程式（PWA）**，與 Android `v1.4.3` 全面對齊功能與資料品質；無需 App Store、無需 Mac、無需每 7 天重新簽章，**永久有效**。

線上永久網址：**https://momo-on99.github.io/hkbus-live/**

---

## v1.4.3-ios 新增功能總覽

- **官方單線路線消息（改路／改站／即時交通）**：九巴／龍運已直接內嵌官方 `getAnnounce` 通告（含即時事件內文與 PDF／網頁按鈕），並整合運輸署特別交通消息與 180 天內有效之交通通告；城巴與嶼巴因瀏覽器 CORS 限制，提供一鍵開啟官方路線通告頁按鈕。
- **首次開啟空白主頁**：不再預設塞入示範路線，使用者可自行搜尋並釘選常用車站（升級覆蓋安裝保留既有收藏）。
- **設定分頁**：繁體中文／English 語言切換、咖啡色／海藍色／經典藍主題配色（跟隨系統淺／深色）、版本資訊及一鍵強制同步全部路線資料。
- **附近合併與去重**：自動合併 35 m 內或 150 m 內同名跨公司車站，並去重重複路線班次。
- **三巴全量資料品質對齊**：濾除城巴幽靈方向、展開 51 條循環線時間表與折線、90 條聯營線雙邊 ETA 合併、全程／分段／假日票價與 NLB 輪椅圖示、龍運橙色識別與特別班 `#N` 徽章、跨午夜時間表「翌日」顯示、城巴統一顯示「預計班次」。
- **即時刷新體驗**：每次開啟／返回 App 自動強制更新到站時間；Service Worker 改採 Network-First，聯網開啟主畫面圖示立即取得最新版本。

---

## 在 iPhone 上安裝（免 App Store）

1. 使用 iPhone **Safari**（勿用 LINE / WhatsApp 內建瀏覽器或 Chrome）開啟 [https://momo-on99.github.io/hkbus-live/](https://momo-on99.github.io/hkbus-live/)。
2. 點擊畫面底部的 **「分享」圖示**（方框向上箭頭）。
3. 選擇 **「加入主畫面」（Add to Home Screen）** → 按右上角 **「新增」**。
4. 回到桌面點選專屬圖示即可全螢幕使用；若先前已安裝舊版，重新開啟即自動同步更新，收藏路線全數保留。

---

## 自行部署（備用：Netlify / Cloudflare Pages / GitHub Pages）

- 檔案位置：`Google Drive / Bus app / App file / HKBusLive-ios-pwa-v1.4.3.zip`（已排除 `tests/`，解壓後直接上傳即可，根目錄含 `index.html`）。
- 必須使用 `https://` 網址才能啟用 GPS 定位與離線快取。
