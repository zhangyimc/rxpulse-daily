const STORAGE_KEYS = {
  theme: 'rxpulse_theme_v1',
  rate: 'rxpulse_rate_v1',
  progress: 'rxpulse_progress_v1',
  edition: 'rxpulse_edition_v1',
};

function getInitialPreferredEdition() {
  try {
    const param = new URLSearchParams(window.location.search).get('edition');
    if (param === 'deep' || param === 'quick') return param;
    const saved = localStorage.getItem(STORAGE_KEYS.edition);
    if (saved === 'deep' || saved === 'quick') return saved;
  } catch {
    // Ignore storage/URL errors
  }
  return 'quick';
}

const state = {
  episodes: [],
  currentEpisode: null,
  preferredEdition: getInitialPreferredEdition(),
  activeEdition: 'quick',
  isPlaying: false,
  playerInView: true,
  waveformBars: [],
  rate: Number.parseFloat(localStorage.getItem(STORAGE_KEYS.rate) || '1') || 1,
  deferredInstallPrompt: null,
  speech: {
    active: false,
    paused: false,
    segments: [],
    segmentIndex: 0,
    timerId: null,
    elapsedApprox: 0,
  },
};

const els = {
  themeColorMeta: document.getElementById('themeColorMeta'),
  launchSplash: document.getElementById('launchSplash'),
  themeToggleBtn: document.getElementById('themeToggleBtn'),
  themeIcon: document.getElementById('themeIcon'),
  installBtn: document.getElementById('installBtn'),
  playerCard: document.querySelector('.player-card'),
  episodeDateBadge: document.getElementById('episodeDateBadge'),
  audioModeBadge: document.getElementById('audioModeBadge'),
  episodeTitle: document.getElementById('episodeTitle'),
  episodeSummary: document.getElementById('episodeSummary'),
  editionSwitch: document.querySelector('.edition-switch'),
  editionPill: document.getElementById('editionPill'),
  editionQuickBtn: document.getElementById('editionQuickBtn'),
  editionDeepBtn: document.getElementById('editionDeepBtn'),
  quickDurationTag: document.getElementById('quickDurationTag'),
  deepDurationTag: document.getElementById('deepDurationTag'),
  demoBanner: document.getElementById('demoBanner'),
  waveformBars: document.getElementById('waveformBars'),
  seekSlider: document.getElementById('seekSlider'),
  elapsedTime: document.getElementById('elapsedTime'),
  durationTime: document.getElementById('durationTime'),
  skipBackBtn: document.getElementById('skipBackBtn'),
  playPauseBtn: document.getElementById('playPauseBtn'),
  playPauseIcon: document.getElementById('playPauseIcon'),
  playPauseLabel: document.getElementById('playPauseLabel'),
  skipForwardBtn: document.getElementById('skipForwardBtn'),
  speedPills: document.getElementById('speedPills'),
  audioEl: document.getElementById('audioEl'),
  tabBar: document.querySelector('.tab-bar'),
  tabPill: document.getElementById('tabPill'),
  tabStories: document.getElementById('tabStories'),
  tabTranscript: document.getElementById('tabTranscript'),
  storyCount: document.getElementById('storyCount'),
  storiesPanel: document.getElementById('storiesPanel'),
  transcriptPanel: document.getElementById('transcriptPanel'),
  archiveCount: document.getElementById('archiveCount'),
  archiveList: document.getElementById('archiveList'),
  miniPlayer: document.getElementById('miniPlayer'),
  miniProgressFill: document.getElementById('miniProgressFill'),
  miniJumpBtn: document.getElementById('miniJumpBtn'),
  miniTitle: document.getElementById('miniTitle'),
  miniMeta: document.getElementById('miniMeta'),
  miniBackBtn: document.getElementById('miniBackBtn'),
  miniPlayBtn: document.getElementById('miniPlayBtn'),
  miniPlayIcon: document.getElementById('miniPlayIcon'),
  miniFwdBtn: document.getElementById('miniFwdBtn'),
  toast: document.getElementById('toast'),
};

const ICONS = {
  sun: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>',
  moon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
  play: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1.2"/><rect x="14" y="4" width="4" height="16" rx="1.2"/></svg>',
  externalArrow: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 11L11 5M6 5h5v5"/></svg>',
};

const REDUCED_MOTION_QUERY = window.matchMedia?.('(prefers-reduced-motion: reduce)');
let pillStretchTimer = null;

function prefersReducedMotion() {
  return Boolean(REDUCED_MOTION_QUERY?.matches);
}

function dismissLaunchSplash() {
  const splash = els.launchSplash;
  if (!splash || splash.dataset.dismissed === '1') return;
  splash.dataset.dismissed = '1';
  splash.classList.add('is-gone');
  setTimeout(() => {
    splash.remove();
  }, 300);
}

function syncSegmentPill(container, pill, activeBtn, { stretch = false } = {}) {
  if (!container || !pill || !activeBtn) return;
  const width = activeBtn.offsetWidth;
  if (!width) return;
  container.classList.add('has-pill');
  pill.style.setProperty('--pill-w', `${width}px`);
  pill.style.setProperty('--pill-x', `${activeBtn.offsetLeft}px`);
  if (stretch && !prefersReducedMotion()) {
    pill.classList.add('is-stretching');
    clearTimeout(pillStretchTimer);
    pillStretchTimer = setTimeout(() => {
      pill.classList.remove('is-stretching');
    }, 180);
  }
}

function syncAllSegmentPills({ stretchEdition = false, stretchTab = false } = {}) {
  const activeEditionBtn =
    state.activeEdition === 'deep' ? els.editionDeepBtn : els.editionQuickBtn;
  syncSegmentPill(els.editionSwitch, els.editionPill, activeEditionBtn, {
    stretch: stretchEdition,
  });
  const activeTabBtn = els.tabTranscript?.classList.contains('active')
    ? els.tabTranscript
    : els.tabStories;
  syncSegmentPill(els.tabBar, els.tabPill, activeTabBtn, { stretch: stretchTab });
}

function burstEmeraldSparkles(anchorEl) {
  if (!anchorEl || prefersReducedMotion()) return;
  const rect = anchorEl.getBoundingClientRect?.();
  if (!rect || (!rect.width && !rect.height)) return;
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  for (let i = 0; i < 7; i += 1) {
    const dot = document.createElement('span');
    dot.className = 'sparkle-particle';
    const angle = (Math.PI * 2 * i) / 7 + (i % 2 ? 0.22 : -0.18);
    const dist = 16 + (i % 3) * 10;
    dot.style.left = `${cx}px`;
    dot.style.top = `${cy}px`;
    dot.style.setProperty('--dx', `${Math.round(Math.cos(angle) * dist)}px`);
    dot.style.setProperty('--dy', `${Math.round(Math.sin(angle) * dist)}px`);
    document.body.appendChild(dot);
    setTimeout(() => dot.remove(), 380);
  }
  try {
    navigator.vibrate?.(10);
  } catch {
    // Ignore unsupported vibration calls
  }
}

function runEditorialSwap(targets, applyFn) {
  const nodes = targets.filter(Boolean);
  if (!state.currentEpisode || prefersReducedMotion() || nodes.length === 0) {
    applyFn();
    return;
  }
  for (const el of nodes) {
    el.classList.remove('editorial-swap-in');
    el.classList.add('editorial-swap-out');
  }
  setTimeout(() => {
    applyFn();
    for (const el of nodes) {
      el.classList.remove('editorial-swap-out');
      void el.offsetWidth;
      el.classList.add('editorial-swap-in');
    }
  }, 55);
}

function trackEvent(eventName, params = {}) {
  try {
    if (typeof window.gtag === 'function') {
      window.gtag('event', eventName, params);
    }
  } catch {
    // Ignore analytics errors (e.g. blocked by ad-blocker)
  }
}

function formatEpisodeDate(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return '';
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return dateStr;
  const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(d.getTime())) return dateStr;
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(d);
}

const TITLE_DATE_PAREN_RE =
  /\s*\((?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,?\s+)?(?:\d{4}-\d{2}-\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s*\d{4})?)\)\s*$/i;
const TITLE_DATE_SUFFIX_RE =
  /\s*(?:[-–—:|,]+|\b(?:on|for|of)\b)\s*(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,?\s+)?(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s*\d{4})?|\d{4}-\d{2}-\d{2})\s*$/i;

function cleanEpisodeTitle(rawTitle) {
  let title = String(rawTitle || '').replace(/\s+/g, ' ').trim();
  if (!title) return '';
  let prev;
  do {
    prev = title;
    title = title
      .replace(TITLE_DATE_PAREN_RE, '')
      .replace(TITLE_DATE_SUFFIX_RE, '')
      .replace(/[\s\-–—:|,]+$/, '')
      .trim();
  } while (title && title !== prev);
  return title || String(rawTitle || '').trim();
}

function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.remove('hidden');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 2600);
}

function hasDeepEdition(ep) {
  return Boolean(ep && (ep.deepAudioUrl || ep.deepScript));
}

function getEditionFields(ep, edition = state.activeEdition) {
  if (!ep) {
    return { edition: 'quick', audioUrl: null, durationSeconds: 0, script: '' };
  }
  const resolved = edition === 'deep' && hasDeepEdition(ep) ? 'deep' : 'quick';
  if (resolved === 'deep') {
    return {
      edition: 'deep',
      audioUrl: ep.deepAudioUrl || null,
      durationSeconds: ep.deepDurationSeconds || 0,
      script: ep.deepScript || ep.script || '',
    };
  }
  return {
    edition: 'quick',
    audioUrl: ep.audioUrl || null,
    durationSeconds: ep.durationSeconds || 0,
    script: ep.script || '',
  };
}

function progressKey(episodeId, edition = state.activeEdition) {
  return `${episodeId}:${edition}`;
}

function getSavedProgress(progressMap, episodeId, edition = state.activeEdition) {
  return (
    progressMap[progressKey(episodeId, edition)] ||
    (edition === 'quick' ? progressMap[episodeId] : null)
  );
}

function loadProgressMap() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.progress) || '{}');
  } catch {
    return {};
  }
}

function saveEpisodeProgress(id, seconds, duration, edition = state.activeEdition) {
  if (!id || !Number.isFinite(seconds)) return;
  const map = loadProgressMap();
  map[progressKey(id, edition)] = {
    seconds: Math.floor(seconds),
    duration: Math.floor(duration || 0),
    updatedAt: Date.now(),
  };
  try {
    localStorage.setItem(STORAGE_KEYS.progress, JSON.stringify(map));
  } catch {
    // Ignore quota issues
  }
}

function applyTheme(theme) {
  const chosen = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', chosen);
  if (els.themeIcon) {
    els.themeIcon.innerHTML = chosen === 'light' ? ICONS.moon : ICONS.sun;
  }
  const metaTheme = els.themeColorMeta || document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', chosen === 'light' ? '#e8f0f8' : '#070b12');
  }
  localStorage.setItem(STORAGE_KEYS.theme, chosen);
}

function renderWaveformBars(seedKey = '') {
  if (!els.waveformBars) return;
  const barCount = 48;
  let hash = 2166136261;
  for (let i = 0; i < seedKey.length; i += 1) {
    hash ^= seedKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  els.waveformBars.innerHTML = '';
  state.waveformBars = [];
  for (let i = 0; i < barCount; i += 1) {
    hash ^= (i + 1) * 374761393;
    hash = Math.imul(hash, 668265263);
    const norm = ((hash >>> 0) % 1000) / 1000;
    const envelope = Math.sin(((i + 0.5) / barCount) * Math.PI);
    const heightPct = Math.round(24 + norm * 52 + envelope * 20);
    const bar = document.createElement('span');
    bar.className = 'waveform-bar';
    bar.style.setProperty('--bar-h', `${Math.min(96, heightPct)}%`);
    bar.style.setProperty('--bar-idx', String(i));
    els.waveformBars.appendChild(bar);
    state.waveformBars.push(bar);
  }
}

function updateWaveformProgress(currentSec = 0, durationSec = 0) {
  const safeDur = Math.max(0, durationSec || 0);
  const ratio = safeDur > 0 ? Math.max(0, Math.min(1, currentSec / safeDur)) : 0;
  const total = state.waveformBars.length;
  if (total > 0) {
    const activeIdx = Math.min(total - 1, Math.floor(ratio * total));
    const isScrubbing = ratio > 0 && ratio < 1;
    for (let i = 0; i < total; i += 1) {
      const bar = state.waveformBars[i];
      const dist = Math.abs(i - activeIdx);
      bar.classList.toggle('played', i <= activeIdx && ratio > 0);
      bar.classList.toggle('current', i === activeIdx && isScrubbing);
      bar.classList.toggle('near-1', dist === 1 && isScrubbing);
      bar.classList.toggle('near-2', dist === 2 && isScrubbing);
    }
  }
  if (els.miniProgressFill) {
    els.miniProgressFill.style.width = `${(ratio * 100).toFixed(2)}%`;
  }
  if (els.miniMeta && state.currentEpisode) {
    const edLabel = state.activeEdition === 'deep' ? 'Deep Dive' : 'Quick Briefing';
    els.miniMeta.textContent = `${edLabel} · ${formatTime(currentSec)} / ${formatTime(safeDur)}`;
  }
}

function syncMiniPlayerVisibility() {
  if (!els.miniPlayer) return;
  const show = Boolean(state.currentEpisode) && !state.playerInView;
  els.miniPlayer.classList.toggle('hidden', !show);
}

function updatePlayButton(playing) {
  state.isPlaying = playing;
  if (els.playPauseIcon) {
    els.playPauseIcon.innerHTML = playing ? ICONS.pause : ICONS.play;
  }
  els.playPauseLabel.textContent = playing ? 'Pause' : 'Play Episode';
  els.playerCard?.classList.toggle('is-playing', playing);
  if (els.miniPlayIcon) {
    els.miniPlayIcon.innerHTML = playing ? ICONS.pause : ICONS.play;
  }
  if (els.miniPlayBtn) {
    els.miniPlayBtn.setAttribute('aria-label', playing ? 'Pause episode' : 'Play episode');
  }
  if ('mediaSession' in navigator) {
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  }
}

function applySpeed(rate) {
  state.rate = rate;
  localStorage.setItem(STORAGE_KEYS.rate, String(rate));
  els.audioEl.playbackRate = rate;
  for (const pill of els.speedPills.querySelectorAll('.speed-pill')) {
    const pillRate = Number.parseFloat(pill.dataset.rate);
    pill.classList.toggle('active', Math.abs(pillRate - rate) < 0.01);
  }
}

function stopSpeechFallback() {
  clearInterval(state.speech.timerId);
  state.speech.timerId = null;
  state.speech.active = false;
  state.speech.paused = false;
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

function speakSegmentAt(index) {
  if (!('speechSynthesis' in window)) {
    showToast('Speech synthesis is not supported in this browser.');
    updatePlayButton(false);
    return;
  }

  const ep = state.currentEpisode;
  if (!ep || index >= state.speech.segments.length) {
    const ed = getEditionFields(ep);
    stopSpeechFallback();
    updatePlayButton(false);
    state.speech.elapsedApprox = ed.durationSeconds || 0;
    els.seekSlider.value = String(state.speech.elapsedApprox);
    els.elapsedTime.textContent = formatTime(state.speech.elapsedApprox);
    return;
  }

  state.speech.segmentIndex = index;
  const utter = new SpeechSynthesisUtterance(state.speech.segments[index]);
  utter.lang = 'en-US';
  utter.rate = state.rate;
  utter.onend = () => {
    if (state.speech.active && !state.speech.paused) {
      speakSegmentAt(index + 1);
    }
  };
  utter.onerror = () => {
    stopSpeechFallback();
    updatePlayButton(false);
  };

  window.speechSynthesis.speak(utter);
}

function startSpeechFallback(startFromIndex = 0) {
  const ep = state.currentEpisode;
  if (!ep) return;
  const ed = getEditionFields(ep);
  stopSpeechFallback();

  const segments = ed.script
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  state.speech.segments = segments;
  state.speech.active = true;
  state.speech.paused = false;

  const totalDur = ed.durationSeconds || Math.max(60, segments.length * 35);
  state.speech.elapsedApprox = Math.round((startFromIndex / Math.max(1, segments.length)) * totalDur);

  clearInterval(state.speech.timerId);
  state.speech.timerId = setInterval(() => {
    if (state.speech.active && !state.speech.paused) {
      state.speech.elapsedApprox = Math.min(totalDur, state.speech.elapsedApprox + state.rate);
      els.seekSlider.max = String(totalDur);
      els.seekSlider.value = String(Math.floor(state.speech.elapsedApprox));
      els.elapsedTime.textContent = formatTime(state.speech.elapsedApprox);
      updateWaveformProgress(state.speech.elapsedApprox, totalDur);
      saveEpisodeProgress(ep.id, state.speech.elapsedApprox, totalDur, ed.edition);
    }
  }, 1000);

  updatePlayButton(true);
  trackEvent('play_briefing', {
    episode_id: ep.id,
    episode_title: ep.title,
    edition: ed.edition,
    audio_mode: 'browser_voice',
  });
  speakSegmentAt(startFromIndex);
}

function setupMediaSession(ep) {
  if (!('mediaSession' in navigator) || !ep) return;
  const ed = getEditionFields(ep);
  const editionTag = ed.edition === 'deep' ? 'Deep Dive' : 'Quick Briefing';
  navigator.mediaSession.metadata = new MediaMetadata({
    title: `${cleanEpisodeTitle(ep.title)} · ${editionTag}`,
    artist: 'RxPulse Daily',
    album: `AI in Pharma & Medicine · ${ep.date}`,
    artwork: [{ src: '/icons/icon.svg', sizes: '512x512', type: 'image/svg+xml' }],
  });

  navigator.mediaSession.setActionHandler('play', () => togglePlayback(true));
  navigator.mediaSession.setActionHandler('pause', () => togglePlayback(false));
  navigator.mediaSession.setActionHandler('seekbackward', () => seekBy(-15));
  navigator.mediaSession.setActionHandler('seekforward', () => seekBy(30));
  navigator.mediaSession.setActionHandler('seekto', (details) => {
    if (ed.audioUrl && Number.isFinite(details.seekTime)) {
      els.audioEl.currentTime = details.seekTime;
    }
  });
}

function togglePlayback(forcePlay) {
  const ep = state.currentEpisode;
  if (!ep) return;
  const ed = getEditionFields(ep);
  const shouldPlay = typeof forcePlay === 'boolean' ? forcePlay : !state.isPlaying;

  if (ed.audioUrl) {
    if (shouldPlay) {
      els.audioEl.playbackRate = state.rate;
      els.audioEl.play().catch((err) => showToast(`Playback blocked: ${err.message}`));
    } else {
      els.audioEl.pause();
    }
    return;
  }

  // Fallback: Web Speech API for demo or --skip-tts episodes
  if (shouldPlay) {
    if (state.speech.active && state.speech.paused && 'speechSynthesis' in window) {
      state.speech.paused = false;
      window.speechSynthesis.resume();
      updatePlayButton(true);
    } else {
      startSpeechFallback(state.speech.segmentIndex || 0);
    }
  } else if (state.speech.active && 'speechSynthesis' in window) {
    state.speech.paused = true;
    window.speechSynthesis.pause();
    updatePlayButton(false);
  }
}

function seekBy(deltaSeconds) {
  const ep = state.currentEpisode;
  if (!ep) return;
  const ed = getEditionFields(ep);
  if (ed.audioUrl) {
    const dur = Number.isFinite(els.audioEl.duration) ? els.audioEl.duration : ed.durationSeconds || 0;
    els.audioEl.currentTime = Math.max(0, Math.min(dur, els.audioEl.currentTime + deltaSeconds));
  } else {
    const deltaSegments = deltaSeconds < 0 ? -1 : 1;
    const nextIdx = Math.max(
      0,
      Math.min(state.speech.segments.length - 1, (state.speech.segmentIndex || 0) + deltaSegments)
    );
    if (state.isPlaying) {
      startSpeechFallback(nextIdx);
    }
  }
}

function getCategoryClass(category = '') {
  const lower = String(category).toLowerCase();
  if (lower.includes('regulatory') || lower.includes('fda') || lower.includes('policy')) {
    return 'cat-regulatory';
  }
  if (lower.includes('trial')) return 'cat-trials';
  if (lower.includes('diagnost')) return 'cat-diagnostics';
  if (lower.includes('system') || lower.includes('hospital') || lower.includes('ops')) {
    return 'cat-systems';
  }
  if (lower.includes('clinical') || lower.includes('research') || lower.includes('medical')) {
    return 'cat-clinical';
  }
  return 'cat-drug';
}

function renderHighlights(highlights = []) {
  els.storyCount.textContent = String(highlights.length);
  els.storiesPanel.innerHTML = '';

  highlights.forEach((item, idx) => {
    const card = document.createElement('article');
    card.className = 'story-item';

    const top = document.createElement('div');
    top.className = 'story-top';

    const catWrap = document.createElement('div');
    catWrap.className = 'story-cat-wrap';

    const num = document.createElement('span');
    num.className = 'story-index';
    num.textContent = String(idx + 1).padStart(2, '0');

    const cat = document.createElement('span');
    cat.className = `story-cat ${getCategoryClass(item.category)}`;
    cat.textContent = item.category || 'AI & Medicine';

    catWrap.append(num, cat);

    const source = document.createElement('span');
    source.className = 'story-source';
    source.textContent = item.source || 'News Source';

    top.append(catWrap, source);

    const h3 = document.createElement('h3');
    h3.className = 'story-title';
    const hasValidUrl = typeof item.url === 'string' && /^https?:\/\//i.test(item.url);
    if (hasValidUrl) {
      const link = document.createElement('a');
      link.href = item.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = item.title;
      const ext = document.createElement('span');
      ext.className = 'story-ext-icon';
      ext.setAttribute('aria-hidden', 'true');
      ext.innerHTML = ICONS.externalArrow;
      link.appendChild(ext);
      link.addEventListener('click', () => {
        trackEvent('open_story', {
          episode_id: state.currentEpisode?.id || '',
          story_source: item.source || '',
          story_category: item.category || '',
        });
      });
      h3.appendChild(link);
    } else {
      h3.textContent = item.title || '';
    }

    const takeaway = document.createElement('p');
    takeaway.className = 'story-takeaway';
    takeaway.textContent = item.takeaway || '';

    card.append(top, h3, takeaway);
    els.storiesPanel.appendChild(card);
  });
}

function renderTranscript(script = '') {
  els.transcriptPanel.innerHTML = '';
  const paragraphs = script
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  for (const text of paragraphs) {
    const p = document.createElement('p');
    p.textContent = text;
    els.transcriptPanel.appendChild(p);
  }
}

function renderArchive() {
  const visibleEpisodes = state.episodes.slice(0, 15);
  els.archiveCount.textContent = `${visibleEpisodes.length} episode${visibleEpisodes.length === 1 ? '' : 's'}`;
  els.archiveList.innerHTML = '';

  visibleEpisodes.forEach((ep, idx) => {
    const isActive = state.currentEpisode?.id === ep.id;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `archive-item${isActive ? ' active' : ''}`;
    btn.setAttribute('aria-current', isActive ? 'true' : 'false');

    const top = document.createElement('div');
    top.className = 'archive-item-top';

    const dateSpan = document.createElement('span');
    dateSpan.className = 'archive-item-date';
    dateSpan.append(document.createTextNode(formatEpisodeDate(ep.date)));
    if (idx === 0) {
      const latestTag = document.createElement('span');
      latestTag.className = 'archive-latest-tag';
      latestTag.textContent = 'Latest';
      dateSpan.appendChild(latestTag);
    }

    top.append(dateSpan);

    const titleDiv = document.createElement('div');
    titleDiv.className = 'archive-item-title';
    titleDiv.textContent = cleanEpisodeTitle(ep.title);

    btn.append(top, titleDiv);
    btn.addEventListener('click', () => {
      trackEvent('switch_episode', { episode_id: ep.id });
      selectEpisode(ep.id);
    });
    els.archiveList.appendChild(btn);
  });
}

function updateEditionSwitchUI(ep, activeEdition) {
  const deepAvailable = hasDeepEdition(ep);
  if (els.editionQuickBtn) {
    const isQuick = activeEdition === 'quick';
    els.editionQuickBtn.classList.toggle('active', isQuick);
    els.editionQuickBtn.setAttribute('aria-pressed', String(isQuick));
  }
  if (els.editionDeepBtn) {
    const isDeep = activeEdition === 'deep';
    els.editionDeepBtn.classList.toggle('active', isDeep);
    els.editionDeepBtn.setAttribute('aria-pressed', String(isDeep));
    els.editionDeepBtn.disabled = !deepAvailable;
  }
  if (els.quickDurationTag) {
    els.quickDurationTag.textContent =
      ep?.durationSeconds > 0 ? formatTime(ep.durationSeconds) : 'Short edition';
  }
  if (els.deepDurationTag) {
    els.deepDurationTag.textContent = deepAvailable
      ? ep?.deepDurationSeconds > 0
        ? formatTime(ep.deepDurationSeconds)
        : 'Extended edition'
      : 'Not available';
  }
}

function selectEpisode(episodeId, { autoplay = false, edition = null } = {}) {
  const ep = state.episodes.find((item) => item.id === episodeId) || state.episodes[0];
  if (!ep) return;

  const isInteractiveSwitch = Boolean(state.currentEpisode);
  stopSpeechFallback();
  els.audioEl.pause();
  updatePlayButton(false);

  const desiredEdition = edition || state.preferredEdition;
  const activeEdition = hasDeepEdition(ep) && desiredEdition === 'deep' ? 'deep' : 'quick';
  state.currentEpisode = ep;
  state.activeEdition = activeEdition;

  const ed = getEditionFields(ep, activeEdition);
  updateEditionSwitchUI(ep, activeEdition);
  syncAllSegmentPills({ stretchEdition: isInteractiveSwitch && edition !== null });

  const applyEpisodeDom = () => {
    els.episodeDateBadge.textContent = formatEpisodeDate(ep.date);
    els.audioModeBadge.textContent = 'Browser Voice Preview';
    els.audioModeBadge.classList.toggle('hidden', Boolean(ed.audioUrl));
    els.demoBanner.classList.toggle('hidden', !ep.isDemo);
    els.episodeTitle.textContent = cleanEpisodeTitle(ep.title);
    els.episodeSummary.textContent = ep.summary;

    const progressMap = loadProgressMap();
    const savedSeconds = getSavedProgress(progressMap, ep.id, activeEdition)?.seconds || 0;
    const estDuration = ed.durationSeconds || 0;

    els.seekSlider.max = String(Math.max(1, estDuration));
    els.seekSlider.value = String(Math.min(savedSeconds, estDuration));
    els.elapsedTime.textContent = formatTime(savedSeconds);
    els.durationTime.textContent = formatTime(estDuration);

    renderWaveformBars(`${ep.id}:${activeEdition}`);
    updateWaveformProgress(savedSeconds, estDuration);
    if (els.miniTitle) {
      els.miniTitle.textContent = cleanEpisodeTitle(ep.title);
    }
    syncMiniPlayerVisibility();

    if (ed.audioUrl) {
      els.audioEl.src = ed.audioUrl;
      els.audioEl.currentTime = savedSeconds;
      els.audioEl.playbackRate = state.rate;
    } else {
      els.audioEl.removeAttribute('src');
      els.audioEl.load();
    }

    renderHighlights(ep.highlights);
    renderTranscript(ed.script);
    renderArchive();
    setupMediaSession(ep);
    syncAllSegmentPills();
  };

  if (isInteractiveSwitch) {
    runEditorialSwap(
      [els.episodeTitle, els.episodeSummary, els.storiesPanel, els.transcriptPanel],
      applyEpisodeDom
    );
  } else {
    applyEpisodeDom();
  }

  if (autoplay) {
    togglePlayback(true);
  }
}

function switchEdition(nextEdition) {
  const normalized = nextEdition === 'deep' ? 'deep' : 'quick';
  const ep = state.currentEpisode;
  if (normalized === 'deep' && ep && !hasDeepEdition(ep)) {
    showToast('Deep Dive is available starting with new episodes.');
    return;
  }

  state.preferredEdition = normalized;
  try {
    localStorage.setItem(STORAGE_KEYS.edition, normalized);
  } catch {
    // Ignore storage issues
  }

  trackEvent('switch_edition', {
    episode_id: ep?.id || '',
    edition: normalized,
  });

  if (!ep || normalized === state.activeEdition) return;
  const wasPlaying = state.isPlaying;
  selectEpisode(ep.id, { autoplay: wasPlaying, edition: normalized });
}

function bindEvents() {
  els.themeToggleBtn?.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    applyTheme(current === 'light' ? 'dark' : 'light');
  });

  els.editionQuickBtn?.addEventListener('click', () => switchEdition('quick'));
  els.editionDeepBtn?.addEventListener('click', () => switchEdition('deep'));

  els.playPauseBtn?.addEventListener('click', () => togglePlayback());
  els.skipBackBtn?.addEventListener('click', () => seekBy(-15));
  els.skipForwardBtn?.addEventListener('click', () => seekBy(30));

  els.seekSlider?.addEventListener('input', () => {
    const target = Number.parseFloat(els.seekSlider.value) || 0;
    const ed = getEditionFields(state.currentEpisode);
    const dur = Number.isFinite(els.audioEl.duration) ? els.audioEl.duration : ed.durationSeconds;
    els.elapsedTime.textContent = formatTime(target);
    updateWaveformProgress(target, dur);
    if (ed.audioUrl) {
      els.audioEl.currentTime = target;
    }
  });

  els.miniBackBtn?.addEventListener('click', () => seekBy(-15));
  els.miniPlayBtn?.addEventListener('click', () => togglePlayback());
  els.miniFwdBtn?.addEventListener('click', () => seekBy(30));
  els.miniJumpBtn?.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  if (els.playerCard && 'IntersectionObserver' in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        state.playerInView = entries[0]?.isIntersecting ?? true;
        syncMiniPlayerVisibility();
      },
      { threshold: 0.1 }
    );
    observer.observe(els.playerCard);
  }

  els.speedPills?.addEventListener('click', (event) => {
    const pill = event.target.closest('.speed-pill');
    if (!pill) return;
    const rate = Number.parseFloat(pill.dataset.rate);
    if (Number.isFinite(rate)) {
      applySpeed(rate);
      if (state.speech.active && !state.speech.paused) {
        startSpeechFallback(state.speech.segmentIndex);
      }
    }
  });

  els.audioEl?.addEventListener('play', () => {
    updatePlayButton(true);
    if (state.currentEpisode) {
      trackEvent('play_briefing', {
        episode_id: state.currentEpisode.id,
        episode_title: state.currentEpisode.title,
        edition: state.activeEdition,
        audio_mode: 'studio_audio',
      });
    }
  });
  els.audioEl?.addEventListener('pause', () => updatePlayButton(false));
  els.audioEl?.addEventListener('ended', () => {
    updatePlayButton(false);
    if (state.currentEpisode) {
      trackEvent('complete_briefing', {
        episode_id: state.currentEpisode.id,
        episode_title: state.currentEpisode.title,
        edition: state.activeEdition,
      });
      saveEpisodeProgress(
        state.currentEpisode.id,
        0,
        els.audioEl.duration,
        state.activeEdition
      );
      burstEmeraldSparkles(els.playPauseBtn);
    }
  });
  els.audioEl?.addEventListener('loadedmetadata', () => {
    const dur = els.audioEl.duration;
    if (Number.isFinite(dur) && dur > 0) {
      els.seekSlider.max = String(Math.floor(dur));
      els.durationTime.textContent = formatTime(dur);
      updateWaveformProgress(els.audioEl.currentTime || 0, dur);
    }
  });
  els.audioEl?.addEventListener('timeupdate', () => {
    const cur = els.audioEl.currentTime || 0;
    const ed = getEditionFields(state.currentEpisode);
    const dur = Number.isFinite(els.audioEl.duration) ? els.audioEl.duration : ed.durationSeconds;
    els.seekSlider.value = String(Math.floor(cur));
    els.elapsedTime.textContent = formatTime(cur);
    updateWaveformProgress(cur, dur);
    if (state.currentEpisode) {
      saveEpisodeProgress(state.currentEpisode.id, cur, dur, state.activeEdition);
    }
  });

  els.tabStories?.addEventListener('click', () => {
    els.tabStories.classList.add('active');
    els.tabTranscript?.classList.remove('active');
    els.tabStories.setAttribute('aria-selected', 'true');
    els.tabTranscript?.setAttribute('aria-selected', 'false');
    els.storiesPanel?.classList.remove('hidden');
    els.transcriptPanel?.classList.add('hidden');
    syncAllSegmentPills({ stretchTab: true });
  });

  els.tabTranscript?.addEventListener('click', () => {
    els.tabTranscript.classList.add('active');
    els.tabStories?.classList.remove('active');
    els.tabTranscript.setAttribute('aria-selected', 'true');
    els.tabStories?.setAttribute('aria-selected', 'false');
    els.transcriptPanel?.classList.remove('hidden');
    els.storiesPanel?.classList.add('hidden');
    syncAllSegmentPills({ stretchTab: true });
  });

  window.addEventListener('resize', () => {
    syncAllSegmentPills();
  });

  for (const link of document.querySelectorAll('.rss-copy-link')) {
    link.addEventListener('click', async (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const rssUrl = new URL(link.getAttribute('href') || '/feed.xml', window.location.origin).href;
      const edition = link.dataset.rssEdition || 'quick';
      const label = link.dataset.rssLabel || 'Podcast';
      trackEvent('copy_rss', {
        episode_id: state.currentEpisode?.id || '',
        edition,
      });
      try {
        await navigator.clipboard.writeText(rssUrl);
        burstEmeraldSparkles(link);
        showToast(`Copied ${label} RSS URL to clipboard`);
      } catch {
        showToast(`RSS URL: ${rssUrl}`);
      }
    });
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    state.deferredInstallPrompt = event;
    els.installBtn.classList.remove('hidden');
  });

  els.installBtn?.addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    els.installBtn.classList.add('hidden');
  });
}

async function init() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  applyTheme(localStorage.getItem(STORAGE_KEYS.theme) || 'dark');
  applySpeed(state.rate);
  bindEvents();
  const splashTimer = setTimeout(dismissLaunchSplash, 750);

  document.fonts?.ready?.then(() => {
    syncAllSegmentPills();
  });

  try {
    const res = await fetch('/data/episodes.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.episodes = Array.isArray(data.episodes) ? data.episodes : [];

    if (state.episodes.length === 0) {
      els.episodeTitle.textContent = 'No episodes published yet';
      els.episodeSummary.textContent =
        'Run `npm run generate` locally or trigger the GitHub Actions workflow to generate your first episode.';
      clearTimeout(splashTimer);
      dismissLaunchSplash();
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const requestedId = params.get('ep');
    selectEpisode(requestedId || state.episodes[0].id);
    clearTimeout(splashTimer);
    setTimeout(dismissLaunchSplash, 260);
  } catch (err) {
    els.episodeTitle.textContent = 'Unable to load episodes';
    els.episodeSummary.textContent = err.message;
    clearTimeout(splashTimer);
    dismissLaunchSplash();
  }
}

init();
