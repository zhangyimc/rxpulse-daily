# RxPulse Daily — AI in Pharma, Healthcare & Medicine Audio Briefing

一个**零成本、无需绑定信用卡**的每日 AI 医药广播工具（Web App / PWA + Podcast RSS）：
- **新闻来源**：每日自动抓取公开 RSS（Google News 医药/医疗 AI、npj Digital Medicine、Fierce Biotech/Pharma/Healthcare、STAT News、Nature Biotechnology）。
- **AI 脚本 + 语音合成**：调用 **Google Gemini API 免费额度**（文本汇总生成播客稿 + 原生 Gemini TTS 语音合成，无需额外购买 TTS 服务）。
- **双版本每日播报 + 15 天滚动归档**：每天同时生成 **Quick Briefing（~5 分钟，NPR News Now 风格）** 与 **Deep Dive（~15 分钟，NPR Up First 风格）** 两个音频版本，服务器与网页自动只保留最近 **15 天**音频与记录（`48kbps` 语音压缩，节省存储空间）。
- **托管与手机收听**：托管在 **Firebase Hosting（Spark 免费计划）**，支持电脑浏览器、手机 Safari/Chrome **添加到主屏幕（PWA）**，锁屏/AirPods 控制播放，也支持导出 `/feed.xml`（Quick Briefing）或 `/feed-deep.xml`（Deep Dive）到 Apple Podcasts / Pocket Casts。
- **零外部 npm 依赖**：纯 Node.js ESM（Node >= 20）编写，开箱即跑。

---

## 1. 本地预览与生成测试（Local Setup）

### 1.1 启动本地预览网站（已内置一条演示播客）
```bash
cd /Users/yzhan181/Documents/Antigravity/rxpulse-daily
npm run preview
```
打开浏览器访问 `http://127.0.0.1:4173`（支持桌面与手机响应式布局；演示条目会用浏览器自带语音朗读）。

### 1.2 离线跑通完整生成流程（Mock 模式）
```bash
npm run generate:mock
```
这会用内置测试新闻和合成音频演练完整的 `generate.mjs` 流水线（建议只用临时输出目录或测完后还原 `public/`）。

### 1.3 用免费 Gemini API Key 生成真实今日广播
1. 前往 [Google AI Studio](https://aistudio.google.com/apikey) 免费创建一个 `GEMINI_API_KEY`（无需绑卡）。
2. 复制环境变量文件并填入 Key：
   ```bash
   cp .env.example .env
   # 编辑 .env，填入 GEMINI_API_KEY=...
   ```
3. 先只抓取+生成文稿（不写文件，方便查看效果）：
   ```bash
   npm run generate:dry
   ```
4. 正式生成今日广播 + 音频：
   ```bash
   npm run generate
   ```
   然后运行 `npm run preview` 即可在网页里听到真实 Gemini 语音播报。

### 1.4 运行自动化测试
```bash
npm test
```

---

## 2. 部署到 Firebase Hosting（免费 Spark 计划，免绑卡）

1. 在 [Firebase Console](https://console.firebase.google.com/) 新建一个项目（保持默认的 **Spark 免费计划**，不用开 Blaze）。
2. 复制 `.firebaserc.example` 为 `.firebaserc`，把里面的 `your-firebase-project-id` 改成你的 Firebase Project ID：
   ```bash
   cp .firebaserc.example .firebaserc
   ```
3. 登录并手动部署一次验证：
   ```bash
   npx firebase-tools login
   npm run deploy
   ```
   部署完成后会得到 `https://<your-project-id>.web.app` 网址，手机和电脑都可以直接打开收听。

---

## 3. 配置 GitHub Actions 每天自动抓取 + 播报 + 部署

由于 Firebase 免费 Spark 计划不支持云端定时 Cloud Functions，本项目用 **GitHub Actions 免费定时任务**（`.github/workflows/daily-broadcast.yml`）每天北京时间晚 19:00（UTC 11:00 / 美东早 6:00）自动跑一次，再把新生成的静态文件部署到 Firebase Hosting。

1. 把本项目推送到一个 GitHub 仓库（公开或私有仓库均可）。
2. 在本地项目根目录运行下面命令，自动生成 Firebase 部署所需的 Service Account Secret：
   ```bash
   npx firebase-tools init hosting:github
   ```
   或者手动在 Google Cloud / Firebase Console 导出 Hosting Admin Service Account JSON。
3. 在 GitHub 仓库 **Settings → Secrets and variables → Actions** 中配置：
   - **Secrets**:
     - `GEMINI_API_KEY`: 你的 Google AI Studio API Key
     - `FIREBASE_SERVICE_ACCOUNT`: Firebase Service Account JSON 全文
   - **Variables**:
     - `FIREBASE_PROJECT_ID`: 你的 Firebase Project ID
     - `SITE_URL`: `https://<your-project-id>.web.app`（用于生成正确的 `/feed.xml` 音频链接）
4. 打开 GitHub 仓库的 **Actions** 页面，选中 **Daily RxPulse Briefing**，点 **Run workflow** 即可立即手动触发一次线上生成与发布。

---

## 4. 在手机上像 App 一样收听

- **iPhone (Safari)**：打开你的 `https://<your-project-id>.web.app` → 点击底部分享按钮 → 选择 **“添加到主屏幕” (Add to Home Screen)** → 之后就像独立 App 一样启动，支持锁屏与 AirPods 暂停/快进控制。
- **Android (Chrome)**：打开网址后点击菜单中的 **“安装应用” (Install app)** 或顶部 `Install App` 按钮。
- **Podcast 客户端**：在右侧 **Briefing Archive** 点击 `Quick Briefing RSS` 或 `Deep Dive RSS` 复制对应版本的 Podcast RSS（Quick Briefing 版为 `https://<your-project-id>.web.app/feed.xml`，Deep Dive 版为 `https://<your-project-id>.web.app/feed-deep.xml`），添加到 Apple Podcasts、Overcast 或 Pocket Casts 即可自动同步每日更新（仅保留最近 15 天）。
