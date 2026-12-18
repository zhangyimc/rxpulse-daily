import { realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { concatPcmWithSilence, encodeAudioFile, levelPcmChunks } from './lib/audio.mjs';
import {
  generateBriefingScript,
  generateDeepDiveScript,
  synthesizeSpeechChunks,
} from './lib/gemini.mjs';
import { generatePodcastRss } from './lib/podcast-rss.mjs';
import { fetchDailyNews } from './lib/rss.mjs';
import { loadEpisodes, pruneOldAudioFiles, saveEpisodes, upsertEpisode } from './lib/storage.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

async function loadEnvFile(envPath) {
  try {
    const content = await fs.readFile(envPath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (key && !(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

export function getEasternDateString(
  now = new Date(),
  timeZone = process.env.BRIEFING_TIMEZONE || 'America/New_York'
) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  return `${year}-${month}-${day}`;
}

function parseArgs(argv) {
  const opts = {
    date: getEasternDateString(),
    dryRun: false,
    skipTts: false,
    skipDeep: false,
    force: false,
    mock: false,
    revoiceDates: [],
    outDir: path.join(PROJECT_ROOT, 'public'),
    maxEpisodes: Number.parseInt(process.env.MAX_EPISODES || '15', 10) || 15,
  };

  for (const arg of argv) {
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--skip-tts') opts.skipTts = true;
    else if (arg === '--skip-deep') opts.skipDeep = true;
    else if (arg === '--force') opts.force = true;
    else if (arg === '--mock') opts.mock = true;
    else if (arg.startsWith('--date=')) opts.date = arg.slice('--date='.length);
    else if (arg.startsWith('--revoice-dates=')) {
      opts.revoiceDates = arg
        .slice('--revoice-dates='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg.startsWith('--out-dir=')) {
      opts.outDir = path.resolve(process.cwd(), arg.slice('--out-dir='.length));
    } else if (arg.startsWith('--max-episodes=')) {
      const n = Number.parseInt(arg.slice('--max-episodes='.length), 10);
      if (Number.isFinite(n) && n > 0) opts.maxEpisodes = n;
    }
  }

  return opts;
}

/**
 * Determine whether an episode for `dateStr` already exists (with all requested editions)
 * and regeneration should be skipped.
 * @param {Array<object>} episodes
 * @param {string} dateStr
 * @param {{ force?: boolean, skipTts?: boolean, skipDeep?: boolean }} [options]
 * @returns {object|null}
 */
export function shouldSkipExistingEpisode(
  episodes,
  dateStr,
  { force = false, skipTts = false, skipDeep = false } = {}
) {
  if (force || !Array.isArray(episodes)) return null;
  const match = episodes.find((ep) => {
    if (!ep || ep.id !== dateStr || ep.isDemo) return false;
    const hasQuick = skipTts || Boolean(ep.audioUrl);
    const hasDeep = skipDeep || (skipTts ? Boolean(ep.deepScript) : Boolean(ep.deepAudioUrl));
    return hasQuick && hasDeep;
  });
  return match || null;
}

/**
 * Find an existing episode for `dateStr` that already has Quick Briefing
 * and only needs Deep Dive backfilled.
 * @param {Array<object>} episodes
 * @param {string} dateStr
 * @param {{ force?: boolean, skipTts?: boolean, skipDeep?: boolean }} [options]
 * @returns {object|null}
 */
export function findEpisodeNeedingDeepBackfill(
  episodes,
  dateStr,
  { force = false, skipTts = false, skipDeep = false } = {}
) {
  if (force || skipDeep || !Array.isArray(episodes)) return null;
  const match = episodes.find((ep) => {
    if (!ep || ep.id !== dateStr || ep.isDemo) return false;
    const hasQuick = skipTts || Boolean(ep.audioUrl);
    const hasDeep = skipTts ? Boolean(ep.deepScript) : Boolean(ep.deepAudioUrl);
    return hasQuick && !hasDeep;
  });
  return match || null;
}

async function resolveSiteUrl() {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/+$/, '');
  try {
    const rcRaw = await fs.readFile(path.join(PROJECT_ROOT, '.firebaserc'), 'utf8');
    const rc = JSON.parse(rcRaw);
    const projectId = rc?.projects?.default;
    if (projectId && projectId !== 'your-firebase-project-id') {
      return `https://${projectId}.web.app`;
    }
  } catch {
    // Ignore missing .firebaserc
  }
  return 'https://rxpulse-daily.web.app';
}

function createMockArticles(dateStr) {
  return [
    {
      title: 'Foundation Models Cut Early Small-Molecule Hit Optimization Cycles in Phase-Ready Oncology Pipeline',
      source: 'Fierce Biotech',
      category: 'Drug Discovery',
      url: 'https://www.fiercebiotech.com/',
      publishedAt: `${dateStr}T08:30:00.000Z`,
      summary:
        'Biopharma R&D teams reported combining multimodal structure predictors with automated synthesis loops to narrow lead candidates faster.',
    },
    {
      title: 'FDA Outlines Lifecycle Monitoring Guidance for Adaptive Clinical Decision Support Algorithms',
      source: 'STAT News',
      category: 'Regulatory & FDA',
      url: 'https://www.statnews.com/',
      publishedAt: `${dateStr}T07:45:00.000Z`,
      summary:
        'Regulators detailed post-market drift benchmarks and predetermined change control plans for hospital-deployed machine learning tools.',
    },
    {
      title: 'Multimodal Pathology AI Improves Biomarker Stratification in Retrospective Phase II Trial Analysis',
      source: 'npj Digital Medicine',
      category: 'Clinical AI',
      url: 'https://www.nature.com/npjdigitalmed/',
      publishedAt: `${dateStr}T06:20:00.000Z`,
      summary:
        'Researchers validated whole-slide foundation embeddings paired with genomic panels across multi-center cohorts.',
    },
    {
      title: 'Health Systems Deploy Ambient Clinical Documentation Agents to Curb Physician Charting Fatigue',
      source: 'Fierce Healthcare',
      category: 'Health Systems',
      url: 'https://www.fiercehealthcare.com/',
      publishedAt: `${dateStr}T05:15:00.000Z`,
      summary:
        'Multi-hospital pilots highlighted measurable reductions in after-hours EHR documentation time alongside clinician-in-the-loop audits.',
    },
  ];
}

function createMockBriefing(dateStr, articles) {
  const highlights = articles.map((a) => ({
    title: a.title,
    source: a.source,
    url: a.url,
    category: a.category,
    takeaway: a.summary,
  }));

  const script = [
    `Good morning, and welcome to RxPulse Daily for ${dateStr}. I am your briefing host, bringing you the top developments where artificial intelligence meets pharmaceuticals, clinical trials, and modern medicine.`,
    `Our lead story comes from drug discovery, where R&D teams are pairing molecular foundation models with automated medicinal chemistry loops. Rather than screening millions of compounds sequentially, researchers are iterating on potency, selectivity, and ADME properties in parallel, trimming months from early preclinical candidate selection.`,
    `On the regulatory front, the FDA has clarified expectations for adaptive clinical decision support software. The updated guidance emphasizes continuous real-world performance monitoring and predetermined change control plans, giving health systems and software developers a clearer pathway to update models safely without starting from scratch.`,
    `In clinical research, a new study in npj Digital Medicine shows how multimodal pathology AI can stratify trial participants using routine histology slides alongside genomic signatures. For pharma sponsors, sharper patient enrichment could make Phase II and Phase III oncology trials smaller, faster, and more likely to succeed.`,
    `Finally, across hospital operations, major health systems are expanding ambient clinical documentation pilots. Early operational metrics point to significant drops in after-hours electronic health record charting, while keeping clinicians firmly in review of every signed note.`,
    `That is your RxPulse Daily briefing for ${dateStr}. Check the story cards on screen for full source links, and join us again tomorrow morning.`,
  ].join('\n\n');

  return {
    title: 'AI Drug Optimization, FDA Adaptive Guidance & Pathology Stratification',
    summary:
      'Today’s briefing covers multimodal drug design acceleration, updated FDA lifecycle rules for adaptive clinical AI, digital pathology trial stratification, and ambient charting in hospitals.',
    highlights,
    script,
  };
}

function createMockDeepScript(dateStr, briefing) {
  const storySegments = (briefing.highlights || []).map(
    (h, idx) =>
      `Story ${idx + 1} examines ${h.title}, reported by ${h.source} in the ${h.category} beat. ${h.takeaway} For biopharma R&D leaders and hospital informatics teams, the deeper shift here is how validation standards, data pipelines, and real-world workflows converge when moving from pilot demonstrations to regulated clinical execution.`
  );
  return {
    deepScript: [
      `Good morning, and welcome to the RxPulse Daily Deep Dive for ${dateStr}. Settle in as we go beneath the headlines across AI drug discovery, clinical trial design, regulation, and hospital deployment.`,
      ...storySegments,
      `Pulling today's threads together, the common theme is operational maturity: models are increasingly judged not just by benchmark accuracy, but by reproducibility in clinical and regulatory settings. Thanks for listening to RxPulse Daily, and we'll be back tomorrow morning.`,
    ].join('\n\n'),
  };
}

async function writeAllPodcastFeeds({ episodes, siteUrl, outDir }) {
  const quickRssPath = path.join(outDir, 'feed.xml');
  const deepRssPath = path.join(outDir, 'feed-deep.xml');

  const quickXml = generatePodcastRss({
    episodes,
    siteUrl,
  });
  const deepXml = generatePodcastRss({
    episodes,
    siteUrl,
    title: 'RxPulse Daily — Deep Dive (AI in Pharma & Medicine)',
    description:
      'Extended in-depth morning audio briefing on AI breakthroughs across pharmaceuticals, drug discovery, clinical trials, and healthcare.',
    audioField: 'deepAudioUrl',
    sizeField: 'deepAudioSizeBytes',
    mimeField: 'deepAudioMimeType',
    durationField: 'deepDurationSeconds',
    feedPath: '/feed-deep.xml',
    guidSuffix: '-deep',
    episodeQuerySuffix: '&edition=deep',
  });

  await Promise.all([
    fs.writeFile(quickRssPath, quickXml, 'utf8'),
    fs.writeFile(deepRssPath, deepXml, 'utf8'),
  ]);
  return { quickRssPath, deepRssPath };
}

function createSyntheticTonePcm(sampleRate = 24000, durationSec = 1.6) {
  const totalSamples = Math.round(sampleRate * durationSec);
  const buf = Buffer.alloc(totalSamples * 2);
  for (let i = 0; i < totalSamples; i += 1) {
    const t = i / sampleRate;
    const freq = t < 0.8 ? 440 : 554.37;
    const env = Math.min(1, t * 12) * Math.min(1, (durationSec - t) * 8);
    const sample = Math.round(Math.sin(2 * Math.PI * freq * t) * 0.18 * env * 32767);
    buf.writeInt16LE(sample, i * 2);
  }
  return buf;
}

function nextAudioBaseName(dateStr, currentAudioUrl) {
  const match = String(currentAudioUrl || '').match(/-v(\d+)\.[a-z0-9]+$/i);
  const nextVersion = match ? Number.parseInt(match[1], 10) + 1 : 2;
  return `${dateStr}-v${nextVersion}`;
}

async function synthesizeAndEncodeAudio({
  apiKey,
  script,
  ttsModel,
  ttsVoice,
  episodesDir,
  baseName,
  mock = false,
}) {
  let pcmBuffer;
  let sampleRate = 24000;
  let resolvedTtsModel = ttsModel;

  if (mock) {
    pcmBuffer = createSyntheticTonePcm(sampleRate, 1.6);
  } else {
    const ttsResult = await synthesizeSpeechChunks({
      apiKey,
      script,
      model: ttsModel,
      voice: ttsVoice,
    });
    resolvedTtsModel = ttsResult.model || ttsModel;
    sampleRate = ttsResult.sampleRate;
    const leveledChunks = levelPcmChunks(ttsResult.chunks, { sampleRate });
    pcmBuffer = concatPcmWithSilence(leveledChunks, sampleRate, 0.42);
  }

  const audioMeta = await encodeAudioFile({
    pcmBuffer,
    sampleRate,
    outDir: episodesDir,
    baseName,
  });
  console.log(
    `[rxpulse] Audio encoded: ${audioMeta.filename} (${audioMeta.mimeType}, ${audioMeta.sizeBytes} bytes, ${audioMeta.durationSeconds}s)`
  );
  return { ...audioMeta, ttsModel: resolvedTtsModel };
}

export async function runGenerate(argv = process.argv.slice(2)) {
  await loadEnvFile(path.join(PROJECT_ROOT, '.env'));
  const opts = parseArgs(argv);
  const siteUrl = await resolveSiteUrl();
  const apiKey = process.env.GEMINI_API_KEY || '';
  const textModel = process.env.GEMINI_TEXT_MODEL || 'gemini-3.5-flash-lite';
  const ttsModel = process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-tts';
  const ttsVoice = process.env.GEMINI_TTS_VOICE || 'Sulafat';
  const lookbackHours = Number.parseInt(process.env.LOOKBACK_HOURS || '24', 10) || 24;

  console.log(`[rxpulse] Date: ${opts.date} | OutDir: ${opts.outDir}`);
  if (opts.mock) console.log('[rxpulse] Running in --mock offline mode.');
  if (opts.dryRun) console.log('[rxpulse] Running in --dry-run mode (no files will be written).');

  const episodesDir = path.join(opts.outDir, 'episodes');
  const episodesJsonPath = path.join(opts.outDir, 'data', 'episodes.json');
  const feedXmlPath = path.join(opts.outDir, 'feed.xml');

  if (opts.revoiceDates.length > 0) {
    if (!opts.mock && !apiKey) {
      throw new Error('Missing GEMINI_API_KEY for --revoice-dates.');
    }
    const manifest = await loadEpisodes(episodesJsonPath);
    const activeSiteUrl = manifest.siteUrl || siteUrl;
    const revoicedIds = [];

    for (const targetDate of opts.revoiceDates) {
      const ep = manifest.episodes.find((item) => item && item.id === targetDate);
      if (!ep || !ep.script) {
        console.warn(`[rxpulse] Episode "${targetDate}" not found or has no script; skipping revoice.`);
        continue;
      }

      if (revoicedIds.length > 0 && !opts.mock) {
        console.log('[rxpulse] Waiting 22s between episodes to stay within Gemini TTS 3-RPM free tier...');
        await new Promise((resolve) => setTimeout(resolve, 22000));
      }

      const baseName = nextAudioBaseName(ep.date || targetDate, ep.audioUrl);
      console.log(`[rxpulse] Re-synthesizing clean audio for ${targetDate} -> ${baseName}`);
      const audioMeta = await synthesizeAndEncodeAudio({
        apiKey,
        script: ep.script,
        ttsModel,
        ttsVoice,
        episodesDir,
        baseName,
        mock: opts.mock,
      });

      ep.audioUrl = `/episodes/${audioMeta.filename}`;
      ep.audioMimeType = audioMeta.mimeType;
      ep.audioSizeBytes = audioMeta.sizeBytes;
      ep.durationSeconds = audioMeta.durationSeconds;

      if (ep.deepScript && !opts.skipDeep) {
        if (!opts.mock) {
          console.log(
            '[rxpulse] Waiting 22s before Deep Dive revoice to stay within Gemini TTS 3-RPM free tier...'
          );
          await new Promise((resolve) => setTimeout(resolve, 22000));
        }
        const deepBaseName = nextAudioBaseName(`${ep.date || targetDate}-deep`, ep.deepAudioUrl);
        console.log(`[rxpulse] Re-synthesizing Deep Dive audio for ${targetDate} -> ${deepBaseName}`);
        const deepAudioMeta = await synthesizeAndEncodeAudio({
          apiKey,
          script: ep.deepScript,
          ttsModel,
          ttsVoice,
          episodesDir,
          baseName: deepBaseName,
          mock: opts.mock,
        });
        ep.deepAudioUrl = `/episodes/${deepAudioMeta.filename}`;
        ep.deepAudioMimeType = deepAudioMeta.mimeType;
        ep.deepAudioSizeBytes = deepAudioMeta.sizeBytes;
        ep.deepDurationSeconds = deepAudioMeta.durationSeconds;
      }
      revoicedIds.push(targetDate);
    }

    await saveEpisodes(episodesJsonPath, {
      updatedAt: new Date().toISOString(),
      siteUrl: activeSiteUrl,
      episodes: manifest.episodes,
    });
    const removedAudio = await pruneOldAudioFiles(episodesDir, manifest.episodes);
    if (removedAudio.length > 0) {
      console.log(`[rxpulse] Pruned old audio files: ${removedAudio.join(', ')}`);
    }
    await writeAllPodcastFeeds({
      episodes: manifest.episodes,
      siteUrl: activeSiteUrl,
      outDir: opts.outDir,
    });
    console.log(`[rxpulse] Revoiced ${revoicedIds.length} episode(s): ${revoicedIds.join(', ')}`);
    return { revoiced: revoicedIds };
  }

  if (!opts.dryRun) {
    const existingEarly = await loadEpisodes(episodesJsonPath);
    const alreadyExists = shouldSkipExistingEpisode(existingEarly.episodes, opts.date, {
      force: opts.force,
      skipTts: opts.skipTts,
      skipDeep: opts.skipDeep,
    });
    if (alreadyExists) {
      console.log(
        `[rxpulse] Episode ${opts.date} already exists (${alreadyExists.audioUrl || 'text-only'}); skipping regeneration (pass --force to overwrite).`
      );
      return { skipped: true, episode: alreadyExists };
    }

    const backfillEp = findEpisodeNeedingDeepBackfill(existingEarly.episodes, opts.date, {
      force: opts.force,
      skipTts: opts.skipTts,
      skipDeep: opts.skipDeep,
    });
    if (backfillEp) {
      console.log(
        `[rxpulse] Episode ${opts.date} has Quick Briefing (${backfillEp.audioUrl || 'text-only'}) but is missing Deep Dive; backfilling Deep Dive only.`
      );
      try {
        const briefingForDeep = {
          title: backfillEp.title,
          summary: backfillEp.summary,
          highlights: Array.isArray(backfillEp.highlights) ? backfillEp.highlights : [],
          script: backfillEp.script || '',
        };

        let deepScript =
          typeof backfillEp.deepScript === 'string' && backfillEp.deepScript.trim()
            ? backfillEp.deepScript
            : '';

        if (!deepScript) {
          let deepArticles;
          if (opts.mock) {
            deepArticles = createMockArticles(opts.date);
          } else {
            if (!apiKey) {
              throw new Error(
                'Missing GEMINI_API_KEY. Set it in .env or environment variables, or pass --mock for offline testing.'
              );
            }
            const fetched = await fetchDailyNews({ lookbackHours, maxItems: 25 });
            deepArticles = fetched.articles;
            console.log(
              `[rxpulse] RSS fetched for Deep Dive backfill: ${fetched.stats.selectedCount} selected from ${fetched.stats.succeededFeeds}/${fetched.stats.totalFeeds} feeds (window: ${fetched.stats.effectiveWindowHours || lookbackHours}h).`
            );
            if (deepArticles.length === 0) {
              deepArticles = briefingForDeep.highlights.map((h) => ({
                title: h.title,
                source: h.source,
                category: h.category,
                url: h.url,
                publishedAt: backfillEp.publishedAt || `${opts.date}T09:00:00.000Z`,
                summary: h.takeaway,
              }));
            }
          }

          if (deepArticles.length === 0) {
            throw new Error('No source articles or highlights available for Deep Dive backfill.');
          }

          const deepResult = opts.mock
            ? createMockDeepScript(opts.date, briefingForDeep)
            : await generateDeepDiveScript({
                apiKey,
                articles: deepArticles,
                briefing: briefingForDeep,
                dateStr: opts.date,
                model: textModel,
              });
          deepScript = deepResult.deepScript;
        }

        const deepWordCount = deepScript.split(/\s+/).filter(Boolean).length;
        console.log(`[rxpulse] Deep Dive script ready (~${deepWordCount} words).`);

        let deepAudioMeta = null;
        if (!opts.skipTts) {
          const deepBaseName = backfillEp.deepAudioUrl
            ? nextAudioBaseName(`${opts.date}-deep`, backfillEp.deepAudioUrl)
            : `${opts.date}-deep`;
          deepAudioMeta = await synthesizeAndEncodeAudio({
            apiKey,
            script: deepScript,
            ttsModel,
            ttsVoice,
            episodesDir,
            baseName: deepBaseName,
            mock: opts.mock,
          });
        }

        backfillEp.deepScript = deepScript;
        backfillEp.deepAudioUrl = deepAudioMeta ? `/episodes/${deepAudioMeta.filename}` : null;
        backfillEp.deepAudioMimeType = deepAudioMeta ? deepAudioMeta.mimeType : null;
        backfillEp.deepAudioSizeBytes = deepAudioMeta ? deepAudioMeta.sizeBytes : 0;
        backfillEp.deepDurationSeconds = deepAudioMeta
          ? deepAudioMeta.durationSeconds
          : deepWordCount > 0
            ? Math.round((deepWordCount / 150) * 60)
            : 0;

        await saveEpisodes(episodesJsonPath, {
          updatedAt: new Date().toISOString(),
          siteUrl,
          episodes: existingEarly.episodes,
        });
        const removedAudio = await pruneOldAudioFiles(episodesDir, existingEarly.episodes);
        if (removedAudio.length > 0) {
          console.log(`[rxpulse] Pruned old audio files: ${removedAudio.join(', ')}`);
        }
        const { quickRssPath, deepRssPath } = await writeAllPodcastFeeds({
          episodes: existingEarly.episodes,
          siteUrl,
          outDir: opts.outDir,
        });
        console.log(
          `[rxpulse] Backfilled Deep Dive for ${opts.date} in ${episodesJsonPath}, ${quickRssPath}, and ${deepRssPath}`
        );
        return { backfilledDeep: true, episode: backfillEp, deepAudioMeta };
      } catch (err) {
        console.warn(
          `[rxpulse] Warning: Deep Dive backfill failed (${err.message}); keeping existing Quick Briefing unchanged.`
        );
        return { skipped: true, episode: backfillEp, deepBackfillFailed: true };
      }
    }
  }

  let articles;
  let rssStats;
  if (opts.mock) {
    articles = createMockArticles(opts.date);
    rssStats = { selectedCount: articles.length, totalFeeds: 0, mock: true };
  } else {
    const fetched = await fetchDailyNews({ lookbackHours, maxItems: 25 });
    articles = fetched.articles;
    rssStats = fetched.stats;
    console.log(
      `[rxpulse] RSS fetched: ${rssStats.selectedCount} selected from ${rssStats.succeededFeeds}/${rssStats.totalFeeds} feeds (window: ${rssStats.effectiveWindowHours || lookbackHours}h).`
    );
  }

  if (articles.length === 0) {
    throw new Error('No relevant AI in pharma/healthcare articles found.');
  }

  let briefing;
  if (opts.mock) {
    briefing = createMockBriefing(opts.date, articles);
  } else {
    if (!apiKey) {
      throw new Error(
        'Missing GEMINI_API_KEY. Set it in .env or environment variables, or pass --mock for offline testing.'
      );
    }
    briefing = await generateBriefingScript({
      apiKey,
      articles,
      dateStr: opts.date,
      model: textModel,
    });
  }

  console.log(`[rxpulse] Briefing title: "${briefing.title}" (${briefing.highlights.length} highlights)`);

  let deepBriefing = null;
  if (!opts.skipDeep) {
    try {
      if (opts.mock) {
        deepBriefing = createMockDeepScript(opts.date, briefing);
      } else {
        deepBriefing = await generateDeepDiveScript({
          apiKey,
          articles,
          briefing,
          dateStr: opts.date,
          model: textModel,
        });
      }
      const deepWords = deepBriefing.deepScript.split(/\s+/).filter(Boolean).length;
      console.log(`[rxpulse] Deep Dive script ready (~${deepWords} words).`);
    } catch (err) {
      console.warn(
        `[rxpulse] Warning: Deep Dive script failed (${err.message}); continuing with Quick Briefing only.`
      );
      deepBriefing = null;
    }
  } else {
    console.log('[rxpulse] Skipping Deep Dive generation (--skip-deep).');
  }

  if (opts.dryRun) {
    console.log('\n--- DRY RUN QUICK SCRIPT PREVIEW ---\n');
    console.log(briefing.script);
    if (deepBriefing?.deepScript) {
      console.log('\n--- DRY RUN DEEP DIVE SCRIPT PREVIEW ---\n');
      console.log(deepBriefing.deepScript);
    }
    console.log('\n--- END PREVIEW ---\n');
    return { dryRun: true, briefing, deepBriefing, rssStats };
  }

  const existing = await loadEpisodes(episodesJsonPath);
  const prevEp = existing.episodes.find((ep) => ep && ep.id === opts.date);
  const quickBaseName = prevEp?.audioUrl ? nextAudioBaseName(opts.date, prevEp.audioUrl) : opts.date;
  const deepBaseName = prevEp?.deepAudioUrl
    ? nextAudioBaseName(`${opts.date}-deep`, prevEp.deepAudioUrl)
    : `${opts.date}-deep`;

  let audioMeta = null;
  let deepAudioMeta = null;
  if (!opts.skipTts) {
    audioMeta = await synthesizeAndEncodeAudio({
      apiKey,
      script: briefing.script,
      ttsModel,
      ttsVoice,
      episodesDir,
      baseName: quickBaseName,
      mock: opts.mock,
    });

    if (!opts.skipDeep && deepBriefing?.deepScript) {
      try {
        if (!opts.mock) {
          console.log(
            '[rxpulse] Waiting 22s before Deep Dive TTS to stay within Gemini TTS 3-RPM free tier...'
          );
          await new Promise((resolve) => setTimeout(resolve, 22000));
        }
        deepAudioMeta = await synthesizeAndEncodeAudio({
          apiKey,
          script: deepBriefing.deepScript,
          ttsModel: audioMeta?.ttsModel || ttsModel,
          ttsVoice,
          episodesDir,
          baseName: deepBaseName,
          mock: opts.mock,
        });
      } catch (err) {
        console.warn(
          `[rxpulse] Warning: Deep Dive TTS failed (${err.message}); publishing Quick Briefing without Deep Dive audio.`
        );
        deepAudioMeta = null;
        deepBriefing = null;
      }
    }
  } else {
    console.log('[rxpulse] Skipping TTS audio synthesis (--skip-tts).');
  }

  const wordCount = briefing.script.split(/\s+/).filter(Boolean).length;
  const deepScript = deepBriefing?.deepScript || null;
  const deepWordCount = deepScript ? deepScript.split(/\s+/).filter(Boolean).length : 0;
  const newEpisode = {
    id: opts.date,
    date: opts.date,
    publishedAt: new Date().toISOString(),
    title: briefing.title,
    summary: briefing.summary,
    audioUrl: audioMeta ? `/episodes/${audioMeta.filename}` : null,
    audioMimeType: audioMeta ? audioMeta.mimeType : null,
    audioSizeBytes: audioMeta ? audioMeta.sizeBytes : 0,
    durationSeconds: audioMeta ? audioMeta.durationSeconds : Math.round((wordCount / 150) * 60),
    deepAudioUrl: deepAudioMeta ? `/episodes/${deepAudioMeta.filename}` : null,
    deepAudioMimeType: deepAudioMeta ? deepAudioMeta.mimeType : null,
    deepAudioSizeBytes: deepAudioMeta ? deepAudioMeta.sizeBytes : 0,
    deepDurationSeconds: deepAudioMeta
      ? deepAudioMeta.durationSeconds
      : deepWordCount > 0
        ? Math.round((deepWordCount / 150) * 60)
        : 0,
    highlights: briefing.highlights,
    script: briefing.script,
    deepScript,
    isDemo: false,
  };

  const updatedEpisodes = upsertEpisode(existing.episodes, newEpisode, opts.maxEpisodes);
  const manifestPayload = {
    updatedAt: new Date().toISOString(),
    siteUrl,
    episodes: updatedEpisodes,
  };

  await saveEpisodes(episodesJsonPath, manifestPayload);
  const removedAudio = await pruneOldAudioFiles(episodesDir, updatedEpisodes);
  if (removedAudio.length > 0) {
    console.log(`[rxpulse] Pruned old audio files: ${removedAudio.join(', ')}`);
  }

  const { quickRssPath, deepRssPath } = await writeAllPodcastFeeds({
    episodes: updatedEpisodes,
    siteUrl,
    outDir: opts.outDir,
  });

  console.log(
    `[rxpulse] Updated ${episodesJsonPath} (${updatedEpisodes.length} episode(s)), ${quickRssPath}, and ${deepRssPath}`
  );
  return { episode: newEpisode, episodesCount: updatedEpisodes.length, audioMeta, deepAudioMeta };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  runGenerate().catch((err) => {
    console.error(`[rxpulse] Error: ${err.message}`);
    process.exitCode = 1;
  });
}
