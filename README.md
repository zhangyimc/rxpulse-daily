# RxPulse Daily — AI in Pharma, Healthcare & Medicine Audio Briefing

A zero-cost Web App (PWA) and dual Podcast RSS pipeline that delivers a fresh morning audio briefing covering breakthroughs in artificial intelligence across pharmaceuticals, drug discovery, clinical trials, healthcare operations, and clinical medicine.

## Key Features

- **24-Hour Morning News Curation**: Fetches curated public RSS/Atom feeds (Google News Pharma & Healthcare AI queries with `+when:1d`, *npj Digital Medicine*, *STAT News*, *Fierce Biotech/Pharma/Healthcare*, and *Nature Biotechnology*), filtering for stories published within the past 24 hours (widening gracefully to 48h/168h only on sparse news days).
- **Dual-Edition AI Briefings via Google Gemini Free Tier**:
  - **Quick Briefing**: Concise NPR *News Now*-style morning summary generated with Gemini structured JSON and synthesized with Gemini TTS.
  - **Deep Dive**: Extended NPR *Up First*-style analysis using the same voice profile, automatically backfilled if a transient error skips Deep Dive on the initial run.
- **Rolling 15-Day Archive & Dual RSS Feeds**: Keeps the latest 15 days of `48kbps` MP3 audio (`public/episodes/`), JSON metadata (`public/data/episodes.json`), and subscribable feeds (`/feed.xml` for Quick Briefing, `/feed-deep.xml` for Deep Dive).
- **Mobile PWA & Desktop Player**: Hosted on Firebase Hosting (free Spark plan) with dark Obsidian Mica and light Daylight Refraction themes, interactive waveform scrubber, floating mini-player, lock-screen Media Session controls, and zero external npm runtime dependencies (Node >= 20 ESM).

---

## 1. Local Development & Testing

### Preview the Web App Locally

```bash
npm run preview
```

Opens at `http://127.0.0.1:4173` with HTTP `206` byte-range audio seeking support.

### Run Offline Mock Pipeline

```bash
npm run generate:mock
```

Generates mock Quick Briefing and Deep Dive episodes using local tone synthesis (`ffmpeg` / `afconvert`). Recommended with `--out-dir=/tmp/rxpulse-preview` so `public/` stays clean.

### Generate Live Briefing Locally

1. Create a free `GEMINI_API_KEY` in [Google AI Studio](https://aistudio.google.com/apikey).
2. Configure environment variables:

```bash
cp .env.example .env
# Add GEMINI_API_KEY=...
```

3. Preview generated scripts without writing files, or run full generation:

```bash
npm run generate:dry
npm run generate
```

### Run Automated Tests

```bash
npm test
```

---

## 2. Deployment & Cloud Automation

- **Firebase Hosting (Spark Free Plan)**: Deploy static assets in `public/` with `npx firebase-tools deploy --only hosting`.
- **GitHub Actions (`.github/workflows/daily-broadcast.yml`)**: Runs `node scripts/generate.mjs`, commits updated audio/feeds to `main`, and deploys to Firebase Hosting using `GEMINI_API_KEY`, `FIREBASE_SERVICE_ACCOUNT`, `FIREBASE_PROJECT_ID`, and `SITE_URL`.
- **Daily Cloud Schedule**: Triggered every morning between `4:00–5:00 AM` and `5:00–6:00 AM` (`America/New_York`) via **Google Apps Script** calling GitHub's `workflow_dispatch` API, so episodes publish before 6:00 AM Eastern with an automatic idempotent backup pass.

---

## 3. Listening on Mobile & Podcast Apps

- **iPhone (Safari)**: Open your live `https://<project-id>.web.app` link -> tap **Share** -> **Add to Home Screen** for standalone app playback with lock-screen and AirPods controls.
- **Android (Chrome)**: Open the site -> tap **Install App** in the header or browser menu.
- **Podcast Clients**: Tap **Quick Briefing RSS** (`/feed.xml`) or **Deep Dive RSS** (`/feed-deep.xml`) in the **Episode Archive** panel to copy the feed URL into Apple Podcasts, Overcast, or Pocket Casts.
