const STORAGE_KEYS = {
  theme: 'rxpulse_theme_v1',
  rate: 'rxpulse_rate_v1',
  progress: 'rxpulse_progress_v1',
};

const state = {
  episodes: [],
  currentEpisode: null,
  isPlaying: false,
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
  themeToggleBtn: document.getElementById('themeToggleBtn'),
  themeIcon: document.getElementById('themeIcon'),
  installBtn: document.getElementById('installBtn'),
  copyRssBtn: document.getElementById('copyRssBtn'),
  episodeDateBadge: document.getElementById('episodeDateBadge'),
  audioModeBadge: document.getElementById('audioModeBadge'),
  episodeTitle: document.getElementById('episodeTitle'),
  episodeSummary: document.getElementById('episodeSummary'),
  demoBanner: document.getElementById('demoBanner'),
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
  tabStories: document.getElementById('tabStories'),
  tabTranscript: document.getElementById('tabTranscript'),
  storyCount: document.getElementById('storyCount'),
  storiesPanel: document.getElementById('storiesPanel'),
  transcriptPanel: document.getElementById('transcriptPanel'),
  archiveCount: document.getElementById('archiveCount'),
  archiveList: document.getElementById('archiveList'),
  toast: document.getElementById('toast'),
};

function trackEvent(eventName, params = {}) {
  try {
    if (typeof window.gtag === 'function') {
      window.gtag('event', eventName, params);
    }
  } catch {
    // Ignore analytics errors (e.g. blocked by ad-blocker)
  }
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

function loadProgressMap() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.progress) || '{}');
  } catch {
    return {};
  }
}

function saveEpisodeProgress(id, seconds, duration) {
  if (!id || !Number.isFinite(seconds)) return;
  const map = loadProgressMap();
  map[id] = {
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
  els.themeIcon.textContent = chosen === 'light' ? '☾' : '☀';
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', chosen === 'light' ? '#f4f7fb' : '#0b1220');
  }
  localStorage.setItem(STORAGE_KEYS.theme, chosen);
}

function updatePlayButton(playing) {
  state.isPlaying = playing;
  els.playPauseIcon.textContent = playing ? '❚❚' : '▶';
  els.playPauseLabel.textContent = playing ? 'Pause' : 'Play Briefing';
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
    stopSpeechFallback();
    updatePlayButton(false);
    state.speech.elapsedApprox = ep?.durationSeconds || 0;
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
  stopSpeechFallback();

  const segments = ep.script
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  state.speech.segments = segments;
  state.speech.active = true;
  state.speech.paused = false;

  const totalDur = ep.durationSeconds || Math.max(60, segments.length * 35);
  state.speech.elapsedApprox = Math.round((startFromIndex / Math.max(1, segments.length)) * totalDur);

  clearInterval(state.speech.timerId);
  state.speech.timerId = setInterval(() => {
    if (state.speech.active && !state.speech.paused) {
      state.speech.elapsedApprox = Math.min(totalDur, state.speech.elapsedApprox + state.rate);
      els.seekSlider.max = String(totalDur);
      els.seekSlider.value = String(Math.floor(state.speech.elapsedApprox));
      els.elapsedTime.textContent = formatTime(state.speech.elapsedApprox);
      saveEpisodeProgress(ep.id, state.speech.elapsedApprox, totalDur);
    }
  }, 1000);

  updatePlayButton(true);
  trackEvent('play_briefing', {
    episode_id: ep.id,
    episode_title: ep.title,
    audio_mode: 'browser_voice',
  });
  speakSegmentAt(startFromIndex);
}

function setupMediaSession(ep) {
  if (!('mediaSession' in navigator) || !ep) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: ep.title,
    artist: 'RxPulse Daily',
    album: `AI in Pharma & Medicine · ${ep.date}`,
    artwork: [{ src: '/icons/icon.svg', sizes: '512x512', type: 'image/svg+xml' }],
  });

  navigator.mediaSession.setActionHandler('play', () => togglePlayback(true));
  navigator.mediaSession.setActionHandler('pause', () => togglePlayback(false));
  navigator.mediaSession.setActionHandler('seekbackward', () => seekBy(-15));
  navigator.mediaSession.setActionHandler('seekforward', () => seekBy(30));
  navigator.mediaSession.setActionHandler('seekto', (details) => {
    if (ep.audioUrl && Number.isFinite(details.seekTime)) {
      els.audioEl.currentTime = details.seekTime;
    }
  });
}

function togglePlayback(forcePlay) {
  const ep = state.currentEpisode;
  if (!ep) return;
  const shouldPlay = typeof forcePlay === 'boolean' ? forcePlay : !state.isPlaying;

  if (ep.audioUrl) {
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
  if (ep.audioUrl) {
    const dur = Number.isFinite(els.audioEl.duration) ? els.audioEl.duration : ep.durationSeconds || 0;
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

function renderHighlights(highlights = []) {
  els.storyCount.textContent = String(highlights.length);
  els.storiesPanel.innerHTML = '';

  for (const item of highlights) {
    const card = document.createElement('article');
    card.className = 'story-item';

    const top = document.createElement('div');
    top.className = 'story-top';

    const cat = document.createElement('span');
    cat.className = 'story-cat';
    cat.textContent = item.category || 'AI & Medicine';

    const source = document.createElement('span');
    source.className = 'story-source';
    source.textContent = item.source || 'News Source';

    top.append(cat, source);

    const h3 = document.createElement('h3');
    h3.className = 'story-title';
    const link = document.createElement('a');
    link.href = item.url || '#';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = item.title;
    link.addEventListener('click', () => {
      trackEvent('open_story', {
        episode_id: state.currentEpisode?.id || '',
        story_source: item.source || '',
        story_category: item.category || '',
      });
    });
    h3.appendChild(link);

    const takeaway = document.createElement('p');
    takeaway.className = 'story-takeaway';
    takeaway.textContent = item.takeaway || '';

    card.append(top, h3, takeaway);
    els.storiesPanel.appendChild(card);
  }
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
  const progressMap = loadProgressMap();
  els.archiveCount.textContent = `${state.episodes.length} episode${state.episodes.length === 1 ? '' : 's'}`;
  els.archiveList.innerHTML = '';

  for (const ep of state.episodes) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `archive-item${state.currentEpisode?.id === ep.id ? ' active' : ''}`;

    const top = document.createElement('div');
    top.className = 'archive-item-top';

    const dateSpan = document.createElement('span');
    dateSpan.textContent = ep.date;

    const prog = progressMap[ep.id];
    const durLabel = formatTime(ep.durationSeconds || 0);
    const statusSpan = document.createElement('span');
    statusSpan.textContent =
      prog && prog.seconds > 5 ? `${formatTime(prog.seconds)} / ${durLabel}` : durLabel;

    top.append(dateSpan, statusSpan);

    const titleDiv = document.createElement('div');
    titleDiv.className = 'archive-item-title';
    titleDiv.textContent = ep.title;

    btn.append(top, titleDiv);
    btn.addEventListener('click', () => {
      trackEvent('switch_episode', { episode_id: ep.id });
      selectEpisode(ep.id);
    });
    els.archiveList.appendChild(btn);
  }
}

function selectEpisode(episodeId) {
  const ep = state.episodes.find((item) => item.id === episodeId) || state.episodes[0];
  if (!ep) return;

  stopSpeechFallback();
  els.audioEl.pause();
  updatePlayButton(false);

  state.currentEpisode = ep;
  els.episodeDateBadge.textContent = ep.date;
  els.audioModeBadge.textContent = ep.audioUrl ? 'Studio Audio' : 'Browser Voice Preview';
  els.demoBanner.classList.toggle('hidden', !ep.isDemo);
  els.episodeTitle.textContent = ep.title;
  els.episodeSummary.textContent = ep.summary;

  const progressMap = loadProgressMap();
  const savedSeconds = progressMap[ep.id]?.seconds || 0;
  const estDuration = ep.durationSeconds || 0;

  els.seekSlider.max = String(Math.max(1, estDuration));
  els.seekSlider.value = String(Math.min(savedSeconds, estDuration));
  els.elapsedTime.textContent = formatTime(savedSeconds);
  els.durationTime.textContent = formatTime(estDuration);

  if (ep.audioUrl) {
    els.audioEl.src = ep.audioUrl;
    els.audioEl.currentTime = savedSeconds;
    els.audioEl.playbackRate = state.rate;
  } else {
    els.audioEl.removeAttribute('src');
    els.audioEl.load();
  }

  renderHighlights(ep.highlights);
  renderTranscript(ep.script);
  renderArchive();
  setupMediaSession(ep);
}

function bindEvents() {
  els.themeToggleBtn.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    applyTheme(current === 'light' ? 'dark' : 'light');
  });

  els.playPauseBtn.addEventListener('click', () => togglePlayback());
  els.skipBackBtn.addEventListener('click', () => seekBy(-15));
  els.skipForwardBtn.addEventListener('click', () => seekBy(30));

  els.seekSlider.addEventListener('input', () => {
    const target = Number.parseFloat(els.seekSlider.value) || 0;
    els.elapsedTime.textContent = formatTime(target);
    if (state.currentEpisode?.audioUrl) {
      els.audioEl.currentTime = target;
    }
  });

  els.speedPills.addEventListener('click', (event) => {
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

  els.audioEl.addEventListener('play', () => {
    updatePlayButton(true);
    if (state.currentEpisode) {
      trackEvent('play_briefing', {
        episode_id: state.currentEpisode.id,
        episode_title: state.currentEpisode.title,
        audio_mode: 'studio_audio',
      });
    }
  });
  els.audioEl.addEventListener('pause', () => updatePlayButton(false));
  els.audioEl.addEventListener('ended', () => {
    updatePlayButton(false);
    if (state.currentEpisode) {
      trackEvent('complete_briefing', {
        episode_id: state.currentEpisode.id,
        episode_title: state.currentEpisode.title,
      });
      saveEpisodeProgress(state.currentEpisode.id, 0, els.audioEl.duration);
      renderArchive();
    }
  });
  els.audioEl.addEventListener('loadedmetadata', () => {
    const dur = els.audioEl.duration;
    if (Number.isFinite(dur) && dur > 0) {
      els.seekSlider.max = String(Math.floor(dur));
      els.durationTime.textContent = formatTime(dur);
    }
  });
  els.audioEl.addEventListener('timeupdate', () => {
    const cur = els.audioEl.currentTime || 0;
    const dur = Number.isFinite(els.audioEl.duration)
      ? els.audioEl.duration
      : state.currentEpisode?.durationSeconds || 0;
    els.seekSlider.value = String(Math.floor(cur));
    els.elapsedTime.textContent = formatTime(cur);
    if (state.currentEpisode) {
      saveEpisodeProgress(state.currentEpisode.id, cur, dur);
    }
  });

  els.tabStories.addEventListener('click', () => {
    els.tabStories.classList.add('active');
    els.tabTranscript.classList.remove('active');
    els.tabStories.setAttribute('aria-selected', 'true');
    els.tabTranscript.setAttribute('aria-selected', 'false');
    els.storiesPanel.classList.remove('hidden');
    els.transcriptPanel.classList.add('hidden');
  });

  els.tabTranscript.addEventListener('click', () => {
    els.tabTranscript.classList.add('active');
    els.tabStories.classList.remove('active');
    els.tabTranscript.setAttribute('aria-selected', 'true');
    els.tabStories.setAttribute('aria-selected', 'false');
    els.transcriptPanel.classList.remove('hidden');
    els.storiesPanel.classList.add('hidden');
  });

  els.copyRssBtn.addEventListener('click', async () => {
    const rssUrl = `${window.location.origin}/feed.xml`;
    trackEvent('copy_rss', { episode_id: state.currentEpisode?.id || '' });
    try {
      await navigator.clipboard.writeText(rssUrl);
      showToast('Copied Podcast RSS URL to clipboard');
    } catch {
      showToast(`RSS URL: ${rssUrl}`);
    }
  });

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    state.deferredInstallPrompt = event;
    els.installBtn.classList.remove('hidden');
  });

  els.installBtn.addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    els.installBtn.classList.add('hidden');
  });
}

async function init() {
  applyTheme(localStorage.getItem(STORAGE_KEYS.theme) || 'dark');
  applySpeed(state.rate);
  bindEvents();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  try {
    const res = await fetch('/data/episodes.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.episodes = Array.isArray(data.episodes) ? data.episodes : [];

    if (state.episodes.length === 0) {
      els.episodeTitle.textContent = 'No briefings published yet';
      els.episodeSummary.textContent =
        'Run `npm run generate` locally or trigger the GitHub Actions workflow to generate your first episode.';
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const requestedId = params.get('ep');
    selectEpisode(requestedId || state.episodes[0].id);
  } catch (err) {
    els.episodeTitle.textContent = 'Unable to load briefings';
    els.episodeSummary.textContent = err.message;
  }
}

init();
