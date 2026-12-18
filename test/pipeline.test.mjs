import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  computePcmDurationSeconds,
  concatPcmWithSilence,
  encodeAudioFile,
  levelPcmChunks,
  pcmToWavBuffer,
} from '../scripts/lib/audio.mjs';
import {
  extractPcmFromInlineData,
  formatBroadcastDate,
  generateBriefingScript,
  generateDeepDiveScript,
  sanitizeEpisodeTitle,
  splitScriptForTts,
  synthesizeSpeechChunks,
} from '../scripts/lib/gemini.mjs';
import { generatePodcastRss } from '../scripts/lib/podcast-rss.mjs';
import { dedupeArticles, fetchDailyNews, isAiPharmaRelevant, parseFeedXml } from '../scripts/lib/rss.mjs';
import { pruneOldAudioFiles, upsertEpisode } from '../scripts/lib/storage.mjs';
import {
  findEpisodeNeedingDeepBackfill,
  getEasternDateString,
  shouldSkipExistingEpisode,
} from '../scripts/generate.mjs';
import { createPreviewServer } from '../scripts/preview.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

test('RSS 2.0 & Atom parsing, AI relevance filter, and deduplication', () => {
  const rssXml = `<?xml version="1.0"?>
  <rss version="2.0"><channel>
    <item>
      <title><![CDATA[AI Drug Discovery &amp; Oncology Trial Update - Fierce Biotech]]></title>
      <link>https://example.com/story1?utm_source=rss&amp;utm_medium=feed</link>
      <pubDate>Wed, 09 Dec 2026 09:00:00 GMT</pubDate>
      <description><![CDATA[<p>Machine learning speeds up lead design.</p>]]></description>
      <source>Fierce Biotech</source>
    </item>
    <item>
      <title>Quarterly Dividend Announced</title>
      <link>https://example.com/dividend</link>
      <pubDate>Wed, 09 Dec 2026 08:00:00 GMT</pubDate>
      <description>Routine financial report with no tech news.</description>
    </item>
  </channel></rss>`;

  const atomXml = `<?xml version="1.0"?>
  <feed xmlns="http://www.w3.org/2005/Atom">
    <entry>
      <title>AI Drug Discovery &amp; Oncology Trial Update - STAT</title>
      <link rel="alternate" href="https://example.com/story1" />
      <updated>2026-12-09T09:10:00Z</updated>
      <summary>Duplicate story via Atom feed.</summary>
    </entry>
    <entry>
      <title>Clinical Generative AI Guidelines Released</title>
      <link rel="alternate" href="https://example.com/story2" />
      <published>2026-12-09T10:00:00Z</published>
      <summary>Hospital safety rules for large language models.</summary>
    </entry>
  </feed>`;

  const rssItems = parseFeedXml(rssXml, { name: 'Fierce', preFiltered: false });
  assert.equal(rssItems.length, 2);
  assert.equal(rssItems[0].title, 'AI Drug Discovery & Oncology Trial Update - Fierce Biotech');
  assert.equal(rssItems[0].summary, 'Machine learning speeds up lead design.');

  const atomItems = parseFeedXml(atomXml, { name: 'AtomFeed', preFiltered: false });
  assert.equal(atomItems.length, 2);
  assert.equal(atomItems[0].url, 'https://example.com/story1');

  const combined = [...rssItems, ...atomItems];
  const relevant = combined.filter((a) => isAiPharmaRelevant(a));
  assert.equal(relevant.length, 3);

  const deduped = dedupeArticles(relevant);
  assert.equal(deduped.length, 2);
});

test('fetchDailyNews prioritizes past 24h stories and widens to 48h only when sparse', async () => {
  const nowMs = Date.parse('2026-12-16T09:45:00Z');
  const buildRss = (entries) => `<?xml version="1.0"?>
    <rss version="2.0"><channel>
      ${entries
        .map(
          (e) => `<item>
            <title>${e.title}</title>
            <link>https://example.com/${e.slug}</link>
            <pubDate>${new Date(nowMs - e.ageHours * 3600 * 1000).toUTCString()}</pubDate>
            <description>AI clinical trial update.</description>
          </item>`
        )
        .join('')}
    </channel></rss>`;

  const busyXml = buildRss([
    { title: 'AI Trial Story 1', slug: 's1', ageHours: 2 },
    { title: 'AI Trial Story 2', slug: 's2', ageHours: 6 },
    { title: 'AI Trial Story 3', slug: 's3', ageHours: 12 },
    { title: 'AI Trial Story 4', slug: 's4', ageHours: 18 },
    { title: 'AI Trial Story 5', slug: 's5', ageHours: 23 },
    { title: 'AI Trial Story Old 30h', slug: 's-old', ageHours: 30 },
  ]);

  const primaryRes = await fetchDailyNews({
    feeds: [{ name: 'MockFeed', url: 'https://example.com/busy.xml', preFiltered: true }],
    nowMs,
    fetchImpl: async () => new Response(busyXml, { status: 200 }),
  });

  assert.equal(primaryRes.stats.usedFallbackWindow, false);
  assert.equal(primaryRes.stats.effectiveWindowHours, 24);
  assert.equal(primaryRes.articles.length, 5);
  assert.ok(primaryRes.articles.every((a) => a.title !== 'AI Trial Story Old 30h'));

  const quietXml = buildRss([
    { title: 'AI Fresh Story 1', slug: 'q1', ageHours: 4 },
    { title: 'AI Fresh Story 2', slug: 'q2', ageHours: 14 },
    { title: 'AI 36h Story 3', slug: 'q3', ageHours: 32 },
    { title: 'AI 36h Story 4', slug: 'q4', ageHours: 38 },
    { title: 'AI 36h Story 5', slug: 'q5', ageHours: 44 },
    { title: 'AI Too Old 100h', slug: 'q-old', ageHours: 100 },
  ]);

  const fallbackRes = await fetchDailyNews({
    feeds: [{ name: 'MockFeed', url: 'https://example.com/quiet.xml', preFiltered: true }],
    nowMs,
    fetchImpl: async () => new Response(quietXml, { status: 200 }),
  });

  assert.equal(fallbackRes.stats.usedFallbackWindow, true);
  assert.equal(fallbackRes.stats.effectiveWindowHours, 48);
  assert.equal(fallbackRes.articles.length, 5);
  assert.ok(fallbackRes.articles.every((a) => a.title !== 'AI Too Old 100h'));
});

test('PCM concatenation, WAV header validation, duration, and local audio encoding', async () => {
  const sampleRate = 24000;
  const chunk1 = Buffer.alloc(sampleRate * 2 * 0.5, 1); // 0.5s
  const chunk2 = Buffer.alloc(sampleRate * 2 * 0.5, 2); // 0.5s
  const combined = concatPcmWithSilence([chunk1, chunk2], sampleRate, 0.5);

  // Expected total duration: 0.5 + 0.5 (gap) + 0.5 = 1.5s => 72000 bytes
  assert.equal(combined.length, 72000);
  assert.equal(computePcmDurationSeconds(combined.length, sampleRate), 2);

  const wav = pcmToWavBuffer(combined, sampleRate, 1, 16);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt32LE(24), sampleRate);
  assert.equal(wav.readUInt32LE(40), combined.length);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rxpulse-audio-'));
  try {
    const encoded = await encodeAudioFile({
      pcmBuffer: combined,
      sampleRate,
      outDir: tmpDir,
      baseName: 'test-clip',
    });
    assert.ok(encoded.sizeBytes > 0);
    assert.ok(['audio/mpeg', 'audio/mp4', 'audio/wav'].includes(encoded.mimeType));
    const stat = await fs.stat(path.join(tmpDir, encoded.filename));
    assert.equal(stat.size, encoded.sizeBytes);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('upsertEpisode and pruneOldAudioFiles manage rolling 15-day dual-edition archive', async () => {
  const demo = { id: '2026-12-01', date: '2026-12-01', isDemo: true, audioUrl: null };
  const ep1 = {
    id: '2026-12-08',
    date: '2026-12-08',
    isDemo: false,
    audioUrl: '/episodes/2026-12-08.m4a',
    deepAudioUrl: '/episodes/2026-12-08-deep.m4a',
  };
  const ep2 = {
    id: '2026-12-09',
    date: '2026-12-09',
    isDemo: false,
    audioUrl: '/episodes/2026-12-09.m4a',
    deepAudioUrl: '/episodes/2026-12-09-deep.m4a',
  };
  const ep3 = {
    id: '2026-12-10',
    date: '2026-12-10',
    isDemo: false,
    audioUrl: '/episodes/2026-12-10.m4a',
    deepAudioUrl: '/episodes/2026-12-10-deep.m4a',
  };

  let list = upsertEpisode([demo], ep1, 2);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, '2026-12-08');

  list = upsertEpisode(list, ep2, 2);
  list = upsertEpisode(list, ep3, 2);
  assert.equal(list.length, 2);
  assert.deepEqual(
    list.map((e) => e.id),
    ['2026-12-10', '2026-12-09']
  );

  // Verify default cap is 15 episodes
  let fifteenPlus = [];
  for (let day = 1; day <= 18; day += 1) {
    const id = `2026-12-${String(day).padStart(2, '0')}`;
    fifteenPlus = upsertEpisode(fifteenPlus, { id, date: id, isDemo: false, audioUrl: null });
  }
  assert.equal(fifteenPlus.length, 15);
  assert.equal(fifteenPlus[0].id, '2026-12-18');
  assert.equal(fifteenPlus[14].id, '2026-12-04');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rxpulse-prune-'));
  try {
    await fs.writeFile(path.join(tmpDir, '.gitkeep'), '');
    await fs.writeFile(path.join(tmpDir, '2026-12-08.m4a'), 'old');
    await fs.writeFile(path.join(tmpDir, '2026-12-08-deep.m4a'), 'old-deep');
    await fs.writeFile(path.join(tmpDir, '2026-12-09.m4a'), 'keep');
    await fs.writeFile(path.join(tmpDir, '2026-12-09-deep.m4a'), 'keep-deep');
    await fs.writeFile(path.join(tmpDir, '2026-12-10.m4a'), 'keep');
    await fs.writeFile(path.join(tmpDir, '2026-12-10-deep.m4a'), 'keep-deep');

    const removed = await pruneOldAudioFiles(tmpDir, list);
    assert.deepEqual(removed.sort(), ['2026-12-08-deep.m4a', '2026-12-08.m4a']);
    const remaining = await fs.readdir(tmpDir);
    assert.ok(remaining.includes('.gitkeep'));
    assert.ok(remaining.includes('2026-12-09.m4a'));
    assert.ok(remaining.includes('2026-12-09-deep.m4a'));
    assert.ok(remaining.includes('2026-12-10-deep.m4a'));
    assert.ok(!remaining.includes('2026-12-08.m4a'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('generatePodcastRss emits valid XML for Quick Briefing and Deep Dive editions', () => {
  const episodes = [
    {
      id: '2026-12-09',
      date: '2026-12-09',
      publishedAt: '2026-12-09T11:00:00.000Z',
      title: 'AI & Pharma: "Phase II" Update',
      summary: 'Summary with <tags> & quotes.',
      audioUrl: '/episodes/2026-12-09.m4a',
      audioMimeType: 'audio/mp4',
      audioSizeBytes: 123456,
      durationSeconds: 305,
      deepAudioUrl: '/episodes/2026-12-09-deep.m4a',
      deepAudioMimeType: 'audio/mp4',
      deepAudioSizeBytes: 456789,
      deepDurationSeconds: 905,
    },
    {
      id: '2026-12-08',
      date: '2026-12-08',
      title: 'Text-only episode',
      summary: 'No audio.',
      audioUrl: null,
      deepAudioUrl: null,
    },
  ];

  const xml = generatePodcastRss({
    siteUrl: 'https://demo.web.app/',
    episodes,
  });

  assert.ok(xml.includes('<title>AI &amp; Pharma: &quot;Phase II&quot; Update</title>'));
  assert.ok(xml.includes('url="https://demo.web.app/episodes/2026-12-09.m4a"'));
  assert.ok(xml.includes('length="123456" type="audio/mp4"'));
  assert.ok(xml.includes('<itunes:duration>05:05</itunes:duration>'));
  assert.ok(!xml.includes('Text-only episode'));

  const deepXml = generatePodcastRss({
    siteUrl: 'https://demo.web.app/',
    episodes,
    title: 'RxPulse Daily — Deep Dive',
    audioField: 'deepAudioUrl',
    sizeField: 'deepAudioSizeBytes',
    mimeField: 'deepAudioMimeType',
    durationField: 'deepDurationSeconds',
    feedPath: '/feed-deep.xml',
    guidSuffix: '-deep',
    episodeQuerySuffix: '&edition=deep',
  });

  assert.ok(deepXml.includes('href="https://demo.web.app/feed-deep.xml"'));
  assert.ok(deepXml.includes('url="https://demo.web.app/episodes/2026-12-09-deep.m4a"'));
  assert.ok(deepXml.includes('length="456789" type="audio/mp4"'));
  assert.ok(deepXml.includes('<itunes:duration>15:05</itunes:duration>'));
  assert.ok(deepXml.includes('rxpulse-daily-2026-12-09-deep'));
  assert.ok(deepXml.includes('?ep=2026-12-09&amp;edition=deep'));
});

test('splitScriptForTts and extractPcmFromInlineData handle chunking and WAV stripping', () => {
  const longPara = Array.from({ length: 18 }, (_, i) => `Sentence number ${i + 1} is concise.`).join(
    ' '
  );
  const script = `Intro paragraph.\n\n${longPara}\n\nClosing remarks.`;
  const chunks = splitScriptForTts(script, 250);
  assert.ok(chunks.length >= 3);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 250);
  }

  // Verify default 4500-char ceiling balances 6 x 1250-char paragraphs into 2 equal chunks
  const largeScript = Array.from({ length: 6 }, () => 'A'.repeat(1250)).join('\n\n');
  const defaultChunks = splitScriptForTts(largeScript);
  assert.equal(defaultChunks.length, 2);
  for (const chunk of defaultChunks) {
    assert.ok(chunk.length <= 4500);
  }
  assert.equal(defaultChunks[0].split('\n\n').length, 3);
  assert.equal(defaultChunks[1].split('\n\n').length, 3);

  const rawPcm = Buffer.from([1, 2, 3, 4, 5, 6]);
  const extractedRaw = extractPcmFromInlineData({
    data: rawPcm.toString('base64'),
    mimeType: 'audio/L16;rate=24000',
  });
  assert.equal(extractedRaw.sampleRate, 24000);
  assert.deepEqual(extractedRaw.pcm, rawPcm);

  const wavWrapped = pcmToWavBuffer(rawPcm, 16000, 1, 16);
  const extractedWav = extractPcmFromInlineData({
    data: wavWrapped.toString('base64'),
    mimeType: 'audio/wav',
  });
  assert.equal(extractedWav.sampleRate, 16000);
  assert.deepEqual(extractedWav.pcm, rawPcm);
});

test('synthesizeSpeechChunks falls back to next TTS model on HTTP 404 and sends raw script text', async () => {
  const samplePcm = Buffer.from([10, 20, 30, 40]);
  const calls = [];
  const bodies = [];
  const mockFetch = async (url, init) => {
    calls.push(url);
    bodies.push(JSON.parse(init.body));
    if (calls.length === 1) {
      return new Response(JSON.stringify({ error: { message: 'Model not found' } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  inlineData: {
                    mimeType: 'audio/L16;rate=24000',
                    data: samplePcm.toString('base64'),
                  },
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const result = await synthesizeSpeechChunks({
    apiKey: 'test-key',
    script: 'Hello listeners, welcome to RxPulse Daily.',
    model: 'gemini-3.8-flash-tts',
    voice: 'Sulafat',
    fetchImpl: mockFetch,
    delayMs: 0,
  });

  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes('gemini-3.8-flash-tts'));
  assert.ok(calls[1].includes('gemini-3.8-flash-lite-tts'));
  assert.equal(bodies[0].contents[0].parts[0].text, 'Hello listeners, welcome to RxPulse Daily.');
  assert.equal(result.sampleRate, 24000);
  assert.equal(result.chunks.length, 1);
  assert.equal(result.model, 'gemini-3.8-flash-lite-tts');
  assert.equal(bodies[0].generationConfig.temperature, 0.45);
  assert.deepEqual(result.chunks[0], samplePcm);
});

test('levelPcmChunks matches RMS across quiet and loud segments without clipping', () => {
  const sampleRate = 24000;
  const makeTone = (amp) => {
    const samples = 2400;
    const buf = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i += 1) {
      buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amp), i * 2);
    }
    return buf;
  };
  const quiet = makeTone(2600);
  const loud = makeTone(14000);
  const [leveledQuiet, leveledLoud] = levelPcmChunks([quiet, loud], { sampleRate, fadeMs: 0 });
  assert.equal(leveledQuiet.length, quiet.length);
  assert.equal(leveledLoud.length, loud.length);

  const measure = (buf) => {
    let sumSq = 0;
    let maxAbs = 0;
    const count = buf.length / 2;
    for (let i = 0; i < count; i += 1) {
      const s = buf.readInt16LE(i * 2);
      sumSq += s * s;
      if (Math.abs(s) > maxAbs) maxAbs = Math.abs(s);
    }
    return { rms: Math.sqrt(sumSq / count), maxAbs };
  };

  const qStats = measure(leveledQuiet);
  const lStats = measure(leveledLoud);
  assert.ok(Math.abs(qStats.rms - lStats.rms) < 250);
  assert.ok(qStats.maxAbs <= 31500);
  assert.ok(lStats.maxAbs <= 31500);
});

test('synthesizeSpeechChunks retries without temperature on HTTP 400', async () => {
  const samplePcm = Buffer.from([1, 2, 3, 4]);
  const bodies = [];
  const mockFetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) {
      return new Response(JSON.stringify({ error: { message: 'Unsupported temperature' } }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  inlineData: {
                    mimeType: 'audio/L16;rate=24000',
                    data: samplePcm.toString('base64'),
                  },
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const result = await synthesizeSpeechChunks({
    apiKey: 'test-key',
    script: 'Voice consistency test.',
    model: 'gemini-3.8-flash-tts',
    voice: 'Sulafat',
    fetchImpl: mockFetch,
    delayMs: 0,
  });

  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].generationConfig.temperature, 0.45);
  assert.equal('temperature' in bodies[1].generationConfig, false);
  assert.equal(result.model, 'gemini-3.8-flash-tts');
  assert.deepEqual(result.chunks[0], samplePcm);
});

test('synthesizeSpeechChunks retries a chunk once if finishReason is not STOP', async () => {
  const truncatedPcm = Buffer.from([1, 2, 3, 4]);
  const cleanPcm = Buffer.from([5, 6, 7, 8]);
  let attempts = 0;

  const mockFetch = async () => {
    attempts += 1;
    const isFirst = attempts === 1;
    return new Response(
      JSON.stringify({
        candidates: [
          {
            finishReason: isFirst ? 'OTHER' : 'STOP',
            content: {
              parts: [
                {
                  inlineData: {
                    mimeType: 'audio/L16;rate=24000',
                    data: (isFirst ? truncatedPcm : cleanPcm).toString('base64'),
                  },
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const result = await synthesizeSpeechChunks({
    apiKey: 'test-key',
    script: 'Single clean test paragraph.',
    model: 'gemini-3.8-flash-tts',
    voice: 'Sulafat',
    fetchImpl: mockFetch,
    delayMs: 0,
  });

  assert.equal(attempts, 2);
  assert.equal(result.chunks.length, 1);
  assert.deepEqual(result.chunks[0], cleanPcm);
});

test('getEasternDateString formats US Eastern calendar date across EST/EDT boundaries', () => {
  assert.equal(getEasternDateString(new Date('2026-12-13T01:10:57Z')), '2026-12-12');
  assert.equal(getEasternDateString(new Date('2026-12-13T09:17:00Z')), '2026-12-13');
  assert.equal(getEasternDateString(new Date('2026-07-15T03:30:00Z')), '2026-07-14');
  assert.equal(getEasternDateString(new Date('2026-07-15T04:30:00Z')), '2026-07-15');
});

test('generateBriefingScript creates a fresh AbortSignal per retry and falls back on timeout', async () => {
  const seenUrls = [];
  const seenSignals = [];
  const mockFetch = async (url, init) => {
    seenUrls.push(url);
    seenSignals.push(init?.signal || null);
    assert.ok(init?.signal, 'Expected per-attempt AbortSignal');
    assert.equal(init.signal.aborted, false);
    if (seenUrls.length <= 2) {
      const timeoutErr = new Error('The operation was aborted due to timeout');
      timeoutErr.name = 'TimeoutError';
      throw timeoutErr;
    }
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    title: 'Clinical AI Trials Momentum on December 17, 2026',
                    summary: 'Brief summary of today’s clinical AI news.',
                    highlights: [
                      {
                        title: 'AI Trial Optimization',
                        source: 'STAT News',
                        url: 'https://example.com/trial',
                        category: 'Clinical AI',
                        takeaway: 'Key takeaway.',
                      },
                    ],
                    script: 'Good morning and welcome to RxPulse Daily.',
                  }),
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const result = await generateBriefingScript({
    apiKey: 'test-key',
    articles: [
      {
        title: 'AI Trial Optimization',
        source: 'STAT News',
        category: 'Clinical AI',
        url: 'https://example.com/trial',
        publishedAt: '2026-12-17T08:00:00.000Z',
        summary: 'Summary.',
      },
    ],
    dateStr: '2026-12-17',
    model: 'gemini-3.5-flash-lite',
    fetchImpl: mockFetch,
    retryDelayMs: 0,
    timeoutMs: 90000,
  });

  assert.equal(seenUrls.length, 3);
  assert.notEqual(seenSignals[0], seenSignals[1]);
  assert.ok(seenUrls[0].includes('gemini-3.5-flash-lite'));
  assert.ok(seenUrls[1].includes('gemini-3.5-flash-lite'));
  assert.ok(seenUrls[2].includes('gemini-3.6-flash'));
  assert.equal(result.title, 'Clinical AI Trials Momentum');
});

test('generateDeepDiveScript falls back to next text model on HTTP 503', async () => {
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(url);
    if (calls.length <= 5) {
      return new Response(
        JSON.stringify({
          error: {
            code: 503,
            message: 'This model is currently experiencing high demand.',
            status: 'UNAVAILABLE',
          },
        }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    deepScript: 'Good morning, welcome to the RxPulse Daily Deep Dive.',
                  }),
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const result = await generateDeepDiveScript({
    apiKey: 'test-key',
    articles: [
      {
        title: 'AI Trial Optimization',
        source: 'STAT News',
        category: 'Clinical AI',
        url: 'https://example.com/trial',
        publishedAt: '2026-12-14T09:00:00.000Z',
        summary: 'Summary.',
      },
    ],
    briefing: {
      title: 'Headline',
      summary: 'Overview',
      highlights: [
        {
          title: 'AI Trial Optimization',
          source: 'STAT News',
          category: 'Clinical AI',
          url: 'https://example.com/trial',
          takeaway: 'Key takeaway.',
        },
      ],
    },
    dateStr: '2026-12-14',
    model: 'gemini-3.5-flash-lite',
    fetchImpl: mockFetch,
    retryDelayMs: 0,
  });

  assert.equal(calls.length, 6);
  assert.ok(calls[0].includes('gemini-3.5-flash-lite'));
  assert.ok(calls[5].includes('gemini-3.6-flash'));
  assert.equal(result.deepScript, 'Good morning, welcome to the RxPulse Daily Deep Dive.');
});

test('sanitizeEpisodeTitle strips trailing dates while preserving headlines', () => {
  assert.equal(
    sanitizeEpisodeTitle('RxPulse Daily: Clinical Realities and AI Limits on December 16, 2026'),
    'RxPulse Daily: Clinical Realities and AI Limits'
  );
  assert.equal(
    sanitizeEpisodeTitle('RxPulse Daily: AI in Healthcare and Pharma for December 13, 2026'),
    'RxPulse Daily: AI in Healthcare and Pharma'
  );
  assert.equal(sanitizeEpisodeTitle('AI Drug Optimization (2026-12-09)'), 'AI Drug Optimization');
  assert.equal(
    sanitizeEpisodeTitle('RxPulse Daily: AI Biotech Arms & Hospital Automation'),
    'RxPulse Daily: AI Biotech Arms & Hospital Automation'
  );
});

test('shouldSkipExistingEpisode and findEpisodeNeedingDeepBackfill handle backup runs and --force', () => {
  assert.equal(formatBroadcastDate('2026-12-09'), 'Wednesday, December 9, 2026');
  assert.equal(formatBroadcastDate('2026-12-10'), 'Thursday, December 10, 2026');

  const dualEp = {
    id: '2026-12-10',
    isDemo: false,
    audioUrl: '/episodes/2026-12-10.mp3',
    deepAudioUrl: '/episodes/2026-12-10-deep.mp3',
  };
  const quickOnlyEp = { id: '2026-12-10', isDemo: false, audioUrl: '/episodes/2026-12-10.mp3' };
  const demoEp = {
    id: '2026-12-10',
    isDemo: true,
    audioUrl: '/episodes/2026-12-10.mp3',
    deepAudioUrl: '/episodes/2026-12-10-deep.mp3',
  };
  const textOnlyEp = { id: '2026-12-10', isDemo: false, audioUrl: null };

  assert.equal(shouldSkipExistingEpisode([dualEp], '2026-12-10')?.id, '2026-12-10');
  assert.equal(findEpisodeNeedingDeepBackfill([dualEp], '2026-12-10'), null);

  assert.equal(shouldSkipExistingEpisode([quickOnlyEp], '2026-12-10'), null);
  assert.equal(findEpisodeNeedingDeepBackfill([quickOnlyEp], '2026-12-10')?.id, '2026-12-10');

  assert.equal(
    shouldSkipExistingEpisode([quickOnlyEp], '2026-12-10', { skipDeep: true })?.id,
    '2026-12-10'
  );
  assert.equal(findEpisodeNeedingDeepBackfill([quickOnlyEp], '2026-12-10', { skipDeep: true }), null);

  assert.equal(shouldSkipExistingEpisode([dualEp], '2026-12-10', { force: true }), null);
  assert.equal(findEpisodeNeedingDeepBackfill([quickOnlyEp], '2026-12-10', { force: true }), null);

  assert.equal(shouldSkipExistingEpisode([demoEp], '2026-12-10'), null);
  assert.equal(shouldSkipExistingEpisode([textOnlyEp], '2026-12-10', { skipTts: false }), null);
  assert.equal(
    shouldSkipExistingEpisode([textOnlyEp], '2026-12-10', { skipTts: true, skipDeep: true })?.id,
    '2026-12-10'
  );
});

async function dispatchHttp(server, reqPath, headers = {}) {
  const reqSocket = new PassThrough();
  const resSocket = new PassThrough();
  const req = new http.IncomingMessage(reqSocket);
  req.method = 'GET';
  req.url = reqPath;
  req.headers = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
  );

  const res = new http.ServerResponse(req);
  res.assignSocket(resSocket);

  const chunks = [];
  resSocket.on('data', (chunk) => chunks.push(chunk));

  await new Promise((resolve, reject) => {
    res.on('finish', resolve);
    res.on('error', reject);
    server.emit('request', req, res);
  });

  const raw = Buffer.concat(chunks);
  const headerEnd = raw.indexOf('\r\n\r\n');
  const headerText = headerEnd >= 0 ? raw.subarray(0, headerEnd).toString('utf8') : '';
  const body = headerEnd >= 0 ? raw.subarray(headerEnd + 4) : raw;

  const parsedHeaders = {};
  for (const line of headerText.split('\r\n').slice(1)) {
    const colonIdx = line.indexOf(':');
    if (colonIdx > 0) {
      parsedHeaders[line.slice(0, colonIdx).trim().toLowerCase()] = line
        .slice(colonIdx + 1)
        .trim();
    }
  }

  return {
    status: res.statusCode,
    headers: parsedHeaders,
    body,
    text: () => body.toString('utf8'),
    json: () => JSON.parse(body.toString('utf8')),
  };
}

test('End-to-end mock CLI run and HTTP 206 Range preview server', async () => {
  const tmpPublic = await fs.mkdtemp(path.join(os.tmpdir(), 'rxpulse-e2e-'));
  try {
    await execFileAsync(
      process.execPath,
      [
        path.join(PROJECT_ROOT, 'scripts/generate.mjs'),
        '--mock',
        '--date=2026-12-09',
        `--out-dir=${tmpPublic}`,
      ],
      { cwd: PROJECT_ROOT }
    );

    const manifestRaw = await fs.readFile(path.join(tmpPublic, 'data/episodes.json'), 'utf8');
    const manifest = JSON.parse(manifestRaw);
    assert.equal(manifest.episodes.length, 1);
    const ep = manifest.episodes[0];
    assert.equal(ep.id, '2026-12-09');
    assert.ok(ep.audioUrl?.startsWith('/episodes/2026-12-09.'));
    assert.ok(ep.audioSizeBytes > 0);
    assert.ok(ep.deepAudioUrl?.startsWith('/episodes/2026-12-09-deep.'));
    assert.ok(ep.deepAudioSizeBytes > 0);
    assert.ok(ep.deepScript?.length > 100);

    const feedXml = await fs.readFile(path.join(tmpPublic, 'feed.xml'), 'utf8');
    assert.ok(feedXml.includes(ep.audioUrl));
    const deepFeedXml = await fs.readFile(path.join(tmpPublic, 'feed-deep.xml'), 'utf8');
    assert.ok(deepFeedXml.includes(ep.deepAudioUrl));
    assert.ok(deepFeedXml.includes('?ep=2026-12-09&amp;edition=deep'));

    // Also copy index.html so preview server can serve `/`
    await fs.copyFile(path.join(PROJECT_ROOT, 'public/index.html'), path.join(tmpPublic, 'index.html'));

    const server = createPreviewServer({ publicDir: tmpPublic });

    const homeRes = await dispatchHttp(server, '/');
    assert.equal(homeRes.status, 200);
    assert.ok(homeRes.text().includes('RxPulse Daily'));

    const jsonRes = await dispatchHttp(server, '/data/episodes.json');
    assert.equal(jsonRes.status, 200);
    assert.equal(jsonRes.json().episodes[0].id, '2026-12-09');

    const rangeRes = await dispatchHttp(server, ep.audioUrl, { Range: 'bytes=0-99' });
    assert.equal(rangeRes.status, 206);
    assert.match(String(rangeRes.headers['content-range'] || ''), /^bytes 0-99\/\d+$/);
    assert.equal(rangeRes.body.length, 100);

    // Re-voice existing episode with cache-busting -v2 filename and old audio pruning
    await execFileAsync(
      process.execPath,
      [
        path.join(PROJECT_ROOT, 'scripts/generate.mjs'),
        '--mock',
        '--revoice-dates=2026-12-09',
        `--out-dir=${tmpPublic}`,
      ],
      { cwd: PROJECT_ROOT }
    );

    const revoicedManifest = JSON.parse(
      await fs.readFile(path.join(tmpPublic, 'data/episodes.json'), 'utf8')
    );
    const revoicedEp = revoicedManifest.episodes[0];
    assert.equal(revoicedEp.title, ep.title);
    assert.equal(revoicedEp.script, ep.script);
    assert.equal(revoicedEp.deepScript, ep.deepScript);
    assert.ok(revoicedEp.audioUrl?.startsWith('/episodes/2026-12-09-v2.'));
    assert.ok(revoicedEp.deepAudioUrl?.startsWith('/episodes/2026-12-09-deep-v2.'));

    const episodeFiles = await fs.readdir(path.join(tmpPublic, 'episodes'));
    assert.equal(episodeFiles.length, 2);
    assert.ok(episodeFiles.some((name) => name.startsWith('2026-12-09-v2.')));
    assert.ok(episodeFiles.some((name) => name.startsWith('2026-12-09-deep-v2.')));

    const updatedFeed = await fs.readFile(path.join(tmpPublic, 'feed.xml'), 'utf8');
    assert.ok(updatedFeed.includes(revoicedEp.audioUrl));
    const updatedDeepFeed = await fs.readFile(path.join(tmpPublic, 'feed-deep.xml'), 'utf8');
    assert.ok(updatedDeepFeed.includes(revoicedEp.deepAudioUrl));

    // Backfill Deep Dive automatically when Quick Briefing exists without Deep Dive
    await execFileAsync(
      process.execPath,
      [
        path.join(PROJECT_ROOT, 'scripts/generate.mjs'),
        '--mock',
        '--skip-deep',
        '--date=2026-12-14',
        `--out-dir=${tmpPublic}`,
      ],
      { cwd: PROJECT_ROOT }
    );

    const quickOnlyManifest = JSON.parse(
      await fs.readFile(path.join(tmpPublic, 'data/episodes.json'), 'utf8')
    );
    const dec14QuickOnly = quickOnlyManifest.episodes.find((item) => item.id === '2026-12-14');
    assert.ok(dec14QuickOnly.audioUrl?.startsWith('/episodes/2026-12-14.'));
    assert.equal(dec14QuickOnly.deepAudioUrl, null);
    assert.equal(dec14QuickOnly.deepScript, null);

    await execFileAsync(
      process.execPath,
      [
        path.join(PROJECT_ROOT, 'scripts/generate.mjs'),
        '--mock',
        '--date=2026-12-14',
        `--out-dir=${tmpPublic}`,
      ],
      { cwd: PROJECT_ROOT }
    );

    const backfilledManifest = JSON.parse(
      await fs.readFile(path.join(tmpPublic, 'data/episodes.json'), 'utf8')
    );
    const dec14Backfilled = backfilledManifest.episodes.find((item) => item.id === '2026-12-14');
    assert.equal(dec14Backfilled.audioUrl, dec14QuickOnly.audioUrl);
    assert.equal(dec14Backfilled.script, dec14QuickOnly.script);
    assert.equal(dec14Backfilled.publishedAt, dec14QuickOnly.publishedAt);
    assert.ok(dec14Backfilled.deepAudioUrl?.startsWith('/episodes/2026-12-14-deep.'));
    assert.ok(dec14Backfilled.deepScript?.length > 100);

    const backfilledDeepFeed = await fs.readFile(path.join(tmpPublic, 'feed-deep.xml'), 'utf8');
    assert.ok(backfilledDeepFeed.includes(dec14Backfilled.deepAudioUrl));

    const thirdRun = await execFileAsync(
      process.execPath,
      [
        path.join(PROJECT_ROOT, 'scripts/generate.mjs'),
        '--mock',
        '--date=2026-12-14',
        `--out-dir=${tmpPublic}`,
      ],
      { cwd: PROJECT_ROOT }
    );
    assert.ok(thirdRun.stdout.includes('skipping regeneration'));
  } finally {
    await fs.rm(tmpPublic, { recursive: true, force: true });
  }
});
