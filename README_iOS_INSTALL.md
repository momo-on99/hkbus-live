# 香港巴士到站（HK Bus Live）iOS 免 App Store 安裝版使用說明（v1.4.4-ios）

本版本為 **HK Bus Live `v1.4.4-ios`（Build 11）iOS 網頁應用程式（PWA）**，與 Android `v1.4.4` 全面對齊功能與資料品質；無需 App Store、無需 Mac、無需每 7 天重新簽章，**永久有效**。

線上永久網址：**https://momo-on99.github.io/hkbus-live/**

---

## v1.4.4-ios 重大升級與修復

- **三巴官方單線通告全面內嵌 App 內顯示**：
  - 九巴／龍運：即時向官方 `getAnnounce` 擷取（含 HTML 即時事件內文與 PDF／網頁按鈕）。
  - 城巴與新大嶼山巴士：由 GitHub Actions 每 30 分鐘自動同步（`data/operator-notices.json`，完整 TLS 驗證），**在 iOS PWA 內直接列出城巴（如 A21 全部 6 則）與嶼巴（如 B2／B2P 臨時調整服務時間）官方通告**，不再受限於瀏覽器 CORS。
- **修復「路線消息」按鈕偶發吞點擊**：改為固定按鈕 DOM（簽章比對），並將 1 秒倒數改為局部 DOM 更新，不再整塊重繪 `innerHTML`。
- **修復搜尋框雙重清除圖示**：隱藏瀏覽器內建 `::-webkit-search-cancel-button`，僅保留單一清除 `×`。
- **支援同路線雙向獨立收藏**：`upsertPinnedCard()` 配對條件加入方向（`bound`），可同時釘選同一路線去程與回程。
- **切換語言即時更新嶼巴分支名稱**：於嶼巴路線詳情頁切換繁／EN 時立即重新擷取 ETA。

---

## 在 iPhone 上安裝（免 App Store）

1. 使用 iPhone **Safari**（勿用 LINE / WhatsApp 內建瀏覽器或 Chrome）開啟 [https://momo-on99.github.io/hkbus-live/](https://momo-on99.github.io/hkbus-live/)。
2. 點擊畫面底部的 **「分享」圖示** → **「加入主畫面」** → 右上角 **「新增」**。
3. 先前已安裝舊版的使用者，重新開啟桌面圖示即會自動同步至 `v1.4.4-ios`，既有收藏路線完整保留。
