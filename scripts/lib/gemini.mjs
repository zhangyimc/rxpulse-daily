const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

const TEXT_MODEL_FALLBACKS = [
  'gemini-3.5-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-2.5-flash',
];
const TTS_MODEL_FALLBACKS = [
  'gemini-3.8-flash-tts',
  'gemini-3.8-flash-lite-tts',
  'gemini-3.1-flash-tts-preview',
  'gemini-2.5-flash-preview-tts',
  'gemini-2.5-flash-tts',
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function buildModelCandidates(primaryModel, fallbacks) {
  return [...new Set([primaryModel, ...fallbacks].filter(Boolean))];
}

async function discoverModels({ apiKey, fetchImpl = fetch, kind = 'text' }) {
  try {
    const res = await fetchImpl(`${GEMINI_BASE_URL}/models?pageSize=100`, {
      method: 'GET',
      headers: { 'x-goog-api-key': apiKey },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    const names = (data.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter(Boolean);

    const filtered =
      kind === 'tts'
        ? names.filter((n) => /tts/i.test(n))
        : names.filter((n) => /gemini-.*flash/i.test(n) && !/tts|image|audio|embedding|live/i.test(n));

    return filtered.sort((a, b) => b.localeCompare(a));
  } catch {
    return [];
  }
}

function isTimeoutError(err) {
  if (!err) return false;
  return (
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    /aborted due to timeout|timed?\s*out/i.test(String(err.message || ''))
  );
}

async function fetchWithRetry(
  url,
  options,
  { fetchImpl = fetch, maxRetries = 4, baseDelayMs = 2000, timeoutMs = 0 } = {}
) {
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const attemptOptions =
        timeoutMs > 0 && !options?.signal
          ? { ...options, signal: AbortSignal.timeout(timeoutMs) }
          : options;
      const response = await fetchImpl(url, attemptOptions);
      if (response.ok) {
        return response;
      }

      const errorText = await response.text().catch(() => '');
      const isZeroQuota = response.status === 429 && /limit:\s*0/i.test(errorText);
      const retryable = (response.status === 429 && !isZeroQuota) || response.status >= 500;
      if (!retryable || attempt === maxRetries) {
        const err = new Error(`Gemini API HTTP ${response.status}: ${errorText.slice(0, 400)}`);
        err.status = response.status;
        err.retryable = retryable;
        throw err;
      }

      const retryAfterHeader = response.headers?.get?.('retry-after');
      const retryAfterSec = retryAfterHeader ? Number.parseFloat(retryAfterHeader) : Number.NaN;
      const bodyRetryMatch = errorText.match(/retry in\s+([\d.]+)s/i);
      const bodyRetrySec = bodyRetryMatch ? Number.parseFloat(bodyRetryMatch[1]) : Number.NaN;
      const hintedMs = Number.isFinite(retryAfterSec)
        ? retryAfterSec * 1000 + 1000
        : Number.isFinite(bodyRetrySec)
          ? bodyRetrySec * 1000 + 1000
          : 0;
      const floorMs = response.status === 429 ? 15000 : baseDelayMs;
      const waitMs = Math.max(hintedMs, floorMs, baseDelayMs * 2 ** attempt);

      console.warn(`[gemini] HTTP ${response.status}, retrying in ${Math.round(waitMs)}ms...`);
      await sleep(waitMs);
    } catch (err) {
      lastError = err;
      const timedOut = isTimeoutError(err);
      if (err.retryable === false || (timedOut && attempt >= 1) || attempt === maxRetries) break;
      const waitMs = baseDelayMs * 2 ** attempt;
      console.warn(`[gemini] Request error (${err.message}), retrying in ${waitMs}ms...`);
      await sleep(waitMs);
    }
  }
  throw lastError;
}

/**
 * Format an ISO YYYY-MM-DD string into an unambiguous weekday + full date.
 * Uses UTC noon to avoid timezone boundary rollover.
 * @param {string} dateStr
 * @returns {string}
 */
export function formatBroadcastDate(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) {
    return String(dateStr || '');
  }
  const d = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return dateStr;
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(d);
}

const EPISODE_TITLE_DATE_PAREN_RE =
  /\s*\((?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,?\s+)?(?:\d{4}-\d{2}-\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s*\d{4})?)\)\s*$/i;
const EPISODE_TITLE_DATE_SUFFIX_RE =
  /\s*(?:[-–—:|,]+|\b(?:on|for|of)\b)\s*(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,?\s+)?(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s*\d{4})?|\d{4}-\d{2}-\d{2})\s*$/i;

/**
 * Strip trailing broadcast dates (e.g. "on December 16, 2026" or "(2026-12-09)")
 * from an episode headline while preserving the core title.
 * @param {string} rawTitle
 * @returns {string}
 */
export function sanitizeEpisodeTitle(rawTitle) {
  let title = String(rawTitle || '').replace(/\s+/g, ' ').trim();
  if (!title) return '';
  let prev;
  do {
    prev = title;
    title = title
      .replace(EPISODE_TITLE_DATE_PAREN_RE, '')
      .replace(EPISODE_TITLE_DATE_SUFFIX_RE, '')
      .replace(/[\s\-–—:|,]+$/, '')
      .trim();
  } while (title && title !== prev);
  return title || String(rawTitle || '').trim();
}

/**
 * Generate a structured daily briefing JSON + radio script from RSS articles.
 * @param {object} params
 * @returns {Promise<{ title: string, summary: string, highlights: Array<object>, script: string }>}
 */
function formatArticlesForPrompt(articles) {
  return articles
    .map(
      (a, idx) =>
        `[${idx + 1}] Title: ${a.title}\nSource: ${a.source}\nCategory: ${a.category}\nPublished: ${a.publishedAt || 'Recent'}\nURL: ${a.url}\nSummary: ${a.summary || 'N/A'}`
    )
    .join('\n\n');
}

async function requestGeminiStructuredJson({
  apiKey,
  body,
  model = 'gemini-3.5-flash-lite',
  fetchImpl = fetch,
  timeoutMs = 60000,
  retryDelayMs = 2000,
}) {
  const candidates = buildModelCandidates(model, TEXT_MODEL_FALLBACKS);
  let discovered = false;
  let res;
  for (let idx = 0; idx < candidates.length; idx += 1) {
    const candidate = candidates[idx];
    const url = `${GEMINI_BASE_URL}/models/${encodeURIComponent(candidate)}:generateContent`;
    try {
      res = await fetchWithRetry(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify(body),
        },
        { fetchImpl, baseDelayMs: retryDelayMs, timeoutMs }
      );
      break;
    } catch (err) {
      if (err.status === 404 || err.status === 429 || err.status >= 500 || isTimeoutError(err)) {
        if (idx === candidates.length - 1 && !discovered) {
          discovered = true;
          const extra = (await discoverModels({ apiKey, fetchImpl, kind: 'text' })).filter(
            (m) => !candidates.includes(m)
          );
          if (extra.length > 0) {
            console.warn(`[gemini] Discovered text candidate models: ${extra.join(', ')}`);
            candidates.push(...extra);
          }
        }
        if (idx < candidates.length - 1) {
          const reason = err.status ? `returned ${err.status}` : `timed out (${err.message})`;
          console.warn(
            `[gemini] Text model "${candidate}" ${reason}, falling back to "${candidates[idx + 1]}".`
          );
          continue;
        }
      }
      throw err;
    }
  }

  const json = await res.json();
  const rawText = json?.candidates?.[0]?.content?.parts
    ?.map((p) => p.text || '')
    .join('')
    .trim();

  if (!rawText) {
    throw new Error('Gemini returned an empty response when generating the briefing script.');
  }

  return JSON.parse(rawText);
}

export async function generateBriefingScript({
  apiKey,
  articles,
  dateStr,
  model = 'gemini-3.5-flash-lite',
  fetchImpl = fetch,
  retryDelayMs = 2000,
  timeoutMs = 90000,
}) {
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is required for live script generation.');
  }
  if (!Array.isArray(articles) || articles.length === 0) {
    throw new Error('No articles provided to generateBriefingScript.');
  }

  const formattedArticles = formatArticlesForPrompt(articles);

  const formattedDate = formatBroadcastDate(dateStr);

  const prompt = `You are writing a natural single-host spoken broadcast script for "RxPulse Daily", an English-language morning audio briefing on Artificial Intelligence in Pharmaceuticals, Biotech, Healthcare, and Clinical Medicine.

Date of broadcast: ${formattedDate} (ISO: ${dateStr})

Below are candidate news stories published within the past 24 hours gathered from public feeds:
${formattedArticles}

Instructions:
1. Select the 4 to 6 most impactful, non-redundant stories specifically about AI in pharma, drug discovery, clinical trials, diagnostics, hospital operations, medical devices, or health policy.
2. Produce a valid JSON object matching the schema:
   - "title": Crisp episode headline (max 80 characters) summarizing the top themes. Do NOT include any date, day of the week, month, or year (e.g., no "on December 16, 2026" or "for Dec 16") — the app already displays the episode date separately.
   - "summary": 2 to 3 concise sentences summarizing the day's overarching theme.
   - "highlights": Array of 4 to 6 objects, each copying the exact "url" and "source" from the candidate list, with a clean "title", concise "category" (e.g., "Drug Discovery", "Clinical AI", "Regulatory & FDA", "Diagnostics", "Health Systems"), and a 1-2 sentence "takeaway" explaining why it matters.
   - "script": A complete single-host radio briefing script of roughly 550 to 750 words:
     * Start with a warm, crisp morning greeting naming RxPulse Daily and the exact date (${formattedDate}) — use that exact day of the week and date.
     * Write in natural spoken American English — like a seasoned NPR "Up First" or "Morning Edition" host talking directly to one listener. Use natural contractions ("we're", "it's", "that's", "here's"), varied sentence lengths, and conversational transitions ("Turning to...", "What makes this interesting is...", "Meanwhile..."), avoiding stiff press-release phrasing.
     * Cover each selected highlight with clear narrative flow and plain-English "why it matters" insights.
     * End with a clean, warm sign-off inviting listeners back tomorrow.
     * Format as short, natural paragraphs separated by blank lines (\\n\\n) — one paragraph per story or transition — for clean vocal pacing and transcript readability.
     * STRICT RULES FOR SCRIPT: Plain spoken prose only. NO markdown, NO asterisks, NO bullet points, NO headings, NO sound-effect tags, and NO spoken URLs or "https://". NEVER introduce the speaker with job titles, roles, or credentials (do NOT say "senior medical technology editor", "your host and...", etc.) — simply greet listeners warmly with RxPulse Daily and the exact date, and sign off cleanly without self-referential titles. Ground every claim strictly in the provided articles — do not invent trial numbers, funding figures, or quotes not present in the source list.`;

  const body = {
    contents: [
      {
        role: 'user',
        parts: [{ text: prompt }],
      },
    ],
    generationConfig: {
      temperature: 0.4,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        required: ['title', 'summary', 'highlights', 'script'],
        properties: {
          title: { type: 'STRING' },
          summary: { type: 'STRING' },
          highlights: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              required: ['title', 'source', 'url', 'category', 'takeaway'],
              properties: {
                title: { type: 'STRING' },
                source: { type: 'STRING' },
                url: { type: 'STRING' },
                category: { type: 'STRING' },
                takeaway: { type: 'STRING' },
              },
            },
          },
          script: { type: 'STRING' },
        },
      },
    },
  };

  const parsed = await requestGeminiStructuredJson({
    apiKey,
    body,
    model,
    fetchImpl,
    timeoutMs,
    retryDelayMs,
  });
  if (!parsed.title || !parsed.script || !Array.isArray(parsed.highlights)) {
    throw new Error('Gemini JSON response missing required briefing fields.');
  }

  parsed.title = sanitizeEpisodeTitle(parsed.title) || parsed.title.trim();

  return parsed;
}

/**
 * Generate the longer ~15-minute Deep Dive script ("NPR Up First" style)
 * expanding on today's curated stories and candidate feed context.
 * @param {object} params
 * @returns {Promise<{ deepScript: string }>}
 */
export async function generateDeepDiveScript({
  apiKey,
  articles,
  briefing,
  dateStr,
  model = 'gemini-3.5-flash-lite',
  fetchImpl = fetch,
  retryDelayMs = 2000,
}) {
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is required for live script generation.');
  }
  if (!Array.isArray(articles) || articles.length === 0) {
    throw new Error('No articles provided to generateDeepDiveScript.');
  }
  if (!briefing || !Array.isArray(briefing.highlights)) {
    throw new Error('Briefing highlights are required to generateDeepDiveScript.');
  }

  const formattedArticles = formatArticlesForPrompt(articles);
  const formattedHighlights = briefing.highlights
    .map(
      (h, idx) =>
        `[${idx + 1}] (${h.category}) ${h.title} — Source: ${h.source}\nTakeaway: ${h.takeaway}`
    )
    .join('\n\n');
  const formattedDate = formatBroadcastDate(dateStr);

  const prompt = `You are writing a natural single-host spoken broadcast script for "RxPulse Daily", producing the extended "Deep Dive Edition" — an in-depth morning audio briefing on Artificial Intelligence in Pharmaceuticals, Biotech, Healthcare, and Clinical Medicine, styled like NPR's "Up First".

Date of broadcast: ${formattedDate} (ISO: ${dateStr})
Episode headline: ${briefing.title}
Episode overview: ${briefing.summary}

Curated story lineup to explore in depth:
${formattedHighlights}

Source articles from today's feed:
${formattedArticles}

Instructions:
Produce a valid JSON object with a single field "deepScript": a complete, engaging single-host broadcast script of roughly 1,500 to 1,850 words at a relaxed conversational pace, organized into clear segments:
1. Opening & Roadmap: Warm morning greeting naming RxPulse Daily Deep Dive and the exact date (${formattedDate}) — use that exact day of the week and date — plus a brief roadmap of the stories ahead.
2. Deep Dives on the Top Stories: Spend rich, thoughtful airtime on the flagship stories in the lineup above. Unpack what actually happened, the scientific, clinical, or operational mechanics behind each development, and why pharma R&D teams, regulators, hospitals, or investors care. Connect dots across stories in broader industry context (FDA expectations, workflow adoption, clinical validation hurdles, capital allocation) without fabricating numbers or facts.
3. Extended Lineup & Rapid-Fire Radar: Cover the remaining curated highlights with clear transitions, then include a brisk "Rapid-Fire Radar" segment rounding up 2 to 3 additional notable stories from the candidate source list above so listeners who want deeper context get complete coverage of the morning's AI-in-medicine landscape.
4. Synthesis & Sign-Off: Write in the same warm, natural spoken American English as the Quick Briefing — like a seasoned NPR "Up First" or "Morning Edition" host talking directly to one listener. Always use natural contractions ("we're", "it's", "that's", "here's", "let's") and varied sentence lengths, explicitly avoiding stiff formal phrasing like "Let us", "It is", or "We will". Close with a concise big-picture takeaway and a warm sign-off inviting listeners back tomorrow.
5. STRICT RULES FOR SCRIPT: Format as short, natural paragraphs separated by blank lines (\\n\\n) — one paragraph per story or transition — for clean vocal pacing and transcript readability. Plain spoken prose only. NO markdown, NO asterisks, NO bullet points, NO headings, NO sound-effect tags, and NO spoken URLs or "https://". NEVER introduce the speaker with job titles, roles, or credentials (do NOT say "senior medical technology editor", "your host and...", etc.) — simply greet listeners warmly with RxPulse Daily and the exact date, and sign off cleanly without self-referential titles. Ground every factual claim strictly in the provided articles and highlights.`;

  const body = {
    contents: [
      {
        role: 'user',
        parts: [{ text: prompt }],
      },
    ],
    generationConfig: {
      temperature: 0.45,
      maxOutputTokens: 8192,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        required: ['deepScript'],
        properties: {
          deepScript: { type: 'STRING' },
        },
      },
    },
  };

  const parsed = await requestGeminiStructuredJson({
    apiKey,
    body,
    model,
    fetchImpl,
    timeoutMs: 120000,
    retryDelayMs,
  });
  if (!parsed.deepScript || typeof parsed.deepScript !== 'string') {
    throw new Error('Gemini JSON response missing deepScript.');
  }

  return parsed;
}

/**
 * Split a long broadcast script into balanced paragraph/sentence chunks under maxChars
 * to minimize voice-reset seams within Gemini TTS free-tier limits.
 * @param {string} script
 * @param {number} [maxChars=4500]
 * @returns {string[]}
 */
export function splitScriptForTts(script, maxChars = 4500) {
  if (!script || typeof script !== 'string') return [];
  const cleaned = script.replace(/[\u200B-\u200D\uFEFF]/g, '');
  const paragraphs = cleaned
    .split(/\n+/)
    .map((p) => p.replace(/[ \t]{2,}/g, ' ').trim())
    .filter(Boolean);

  if (paragraphs.length === 0) return [];
  const totalLen = paragraphs.reduce((acc, p, idx) => acc + p.length + (idx > 0 ? 2 : 0), 0);
  const chunkCount = totalLen > maxChars ? Math.ceil(totalLen / maxChars) : 1;
  const softTarget =
    chunkCount > 1 ? Math.min(maxChars, Math.ceil(totalLen / chunkCount) + 250) : maxChars;

  const chunks = [];
  let current = '';

  const pushPiece = (piece) => {
    if (!current) {
      current = piece;
    } else if (current.length + 2 + piece.length <= softTarget) {
      current = `${current}\n\n${piece}`;
    } else {
      chunks.push(current);
      current = piece;
    }
  };

  for (const para of paragraphs) {
    if (para.length <= maxChars) {
      pushPiece(para);
      continue;
    }

    const sentences = para.split(/(?<=[.!?])\s+/).filter(Boolean);
    let sentenceBuf = '';
    for (const sentence of sentences) {
      if (sentence.length > maxChars) {
        if (sentenceBuf) {
          pushPiece(sentenceBuf);
          sentenceBuf = '';
        }
        // Fallback word-level wrap if a single sentence is unusually long
        const words = sentence.split(/\s+/);
        let wordBuf = '';
        for (const w of words) {
          if (!wordBuf) {
            wordBuf = w;
          } else if (wordBuf.length + 1 + w.length <= maxChars) {
            wordBuf = `${wordBuf} ${w}`;
          } else {
            pushPiece(wordBuf);
            wordBuf = w;
          }
        }
        if (wordBuf) pushPiece(wordBuf);
      } else if (!sentenceBuf) {
        sentenceBuf = sentence;
      } else if (sentenceBuf.length + 1 + sentence.length <= maxChars) {
        sentenceBuf = `${sentenceBuf} ${sentence}`;
      } else {
        pushPiece(sentenceBuf);
        sentenceBuf = sentence;
      }
    }
    if (sentenceBuf) pushPiece(sentenceBuf);
  }

  if (current) chunks.push(current);
  return chunks;
}

/**
 * Extract raw 16-bit LE mono PCM bytes and sample rate from Gemini inlineData.
 * Strips WAV/RIFF headers if present.
 * @param {{ data: string, mimeType?: string }} inlineData
 * @returns {{ pcm: Buffer, sampleRate: number }}
 */
export function extractPcmFromInlineData(inlineData) {
  if (!inlineData?.data) {
    throw new Error('Missing inlineData.data in TTS response.');
  }

  let sampleRate = 24000;
  const rateMatch = (inlineData.mimeType || '').match(/rate=(\d+)/i);
  if (rateMatch) {
    sampleRate = Number.parseInt(rateMatch[1], 10) || 24000;
  }

  const rawBuffer = Buffer.from(inlineData.data, 'base64');

  // If the model returned a RIFF/WAVE container, extract the raw PCM payload
  if (
    rawBuffer.length >= 44 &&
    rawBuffer.toString('ascii', 0, 4) === 'RIFF' &&
    rawBuffer.toString('ascii', 8, 12) === 'WAVE'
  ) {
    let offset = 12;
    while (offset + 8 <= rawBuffer.length) {
      const chunkId = rawBuffer.toString('ascii', offset, offset + 4);
      const chunkSize = rawBuffer.readUInt32LE(offset + 4);
      if (chunkId === 'fmt ' && offset + 20 <= rawBuffer.length) {
        const wavRate = rawBuffer.readUInt32LE(offset + 12);
        if (wavRate > 0) sampleRate = wavRate;
      }
      if (chunkId === 'data') {
        const start = offset + 8;
        const end = Math.min(start + chunkSize, rawBuffer.length);
        return { pcm: rawBuffer.subarray(start, end), sampleRate };
      }
      offset += 8 + chunkSize + (chunkSize % 2);
    }
    return { pcm: rawBuffer.subarray(44), sampleRate };
  }

  return { pcm: rawBuffer, sampleRate };
}

/**
 * Synthesize speech chunks using Gemini native TTS (`generateContent` with AUDIO modality).
 * @param {object} params
 * @returns {Promise<{ chunks: Buffer[], sampleRate: number, model: string }>}
 */
export async function synthesizeSpeechChunks({
  apiKey,
  script,
  model = 'gemini-3.8-flash-tts',
  voice = 'Sulafat',
  temperature = undefined,
  fetchImpl = fetch,
  delayMs = 21000,
  retryDelayMs = 2000,
}) {
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is required for Gemini TTS.');
  }

  const textChunks = splitScriptForTts(script);
  if (textChunks.length === 0) {
    throw new Error('Script is empty; cannot synthesize speech.');
  }

  const envTemp = Number.parseFloat(process.env.GEMINI_TTS_TEMPERATURE ?? '');
  const resolvedTemp =
    temperature === null
      ? null
      : Number.isFinite(temperature)
        ? temperature
        : Number.isFinite(envTemp) && envTemp >= 0 && envTemp <= 2
          ? envTemp
          : 0.45;
  let useTemperature = Number.isFinite(resolvedTemp) && resolvedTemp >= 0 && resolvedTemp <= 2;

  const pcmChunks = [];
  let sampleRate = 24000;
  const candidates = buildModelCandidates(model, TTS_MODEL_FALLBACKS);
  let activeModelIndex = 0;
  let discovered = false;

  for (let i = 0; i < textChunks.length; i += 1) {
    if (i > 0 && delayMs > 0) {
      await sleep(delayMs);
    }

    let audioPart = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0 && delayMs > 0) {
        await sleep(delayMs);
      }

      let res;
      while (activeModelIndex < candidates.length) {
        const candidate = candidates[activeModelIndex];
        const url = `${GEMINI_BASE_URL}/models/${encodeURIComponent(candidate)}:generateContent`;
        const generationConfig = {
          responseModalities: ['AUDIO'],
          ...(useTemperature ? { temperature: resolvedTemp } : {}),
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: voice,
              },
            },
          },
        };
        const body = {
          contents: [
            {
              role: 'user',
              parts: [{ text: textChunks[i] }],
            },
          ],
          generationConfig,
        };
        try {
          res = await fetchWithRetry(
            url,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey,
              },
              body: JSON.stringify(body),
            },
            { fetchImpl, baseDelayMs: retryDelayMs, timeoutMs: 150000 }
          );
          break;
        } catch (err) {
          if (err.status === 400 && useTemperature) {
            console.warn(
              `[gemini] TTS model "${candidate}" rejected temperature=${resolvedTemp} (HTTP 400); retrying without temperature.`
            );
            useTemperature = false;
            continue;
          }
          if (
            (err.status === 404 || err.status === 429 || err.status >= 500 || isTimeoutError(err)) &&
            i === 0
          ) {
            if (activeModelIndex === candidates.length - 1 && !discovered) {
              discovered = true;
              const extra = (await discoverModels({ apiKey, fetchImpl, kind: 'tts' })).filter(
                (m) => !candidates.includes(m)
              );
              if (extra.length > 0) {
                console.warn(`[gemini] Discovered TTS candidate models: ${extra.join(', ')}`);
                candidates.push(...extra);
              }
            }
            if (activeModelIndex < candidates.length - 1) {
              const reason = err.status ? `returned ${err.status}` : `timed out (${err.message})`;
              console.warn(
                `[gemini] TTS model "${candidate}" ${reason}, falling back to "${candidates[activeModelIndex + 1]}".`
              );
              activeModelIndex += 1;
              continue;
            }
          }
          throw err;
        }
      }

      const json = await res.json();
      const candidateResp = json?.candidates?.[0];
      const finishReason = candidateResp?.finishReason;
      const parts = candidateResp?.content?.parts || [];
      audioPart = parts.find((p) => p.inlineData?.data) || null;

      if (finishReason && finishReason !== 'STOP' && attempt === 0) {
        console.warn(
          `[gemini] TTS chunk ${i + 1}/${textChunks.length} finished with "${finishReason}", retrying once...`
        );
        continue;
      }
      break;
    }

    if (!audioPart) {
      throw new Error(`Gemini TTS chunk ${i + 1}/${textChunks.length} returned no audio inlineData.`);
    }

    const extracted = extractPcmFromInlineData(audioPart.inlineData);
    sampleRate = extracted.sampleRate;
    pcmChunks.push(extracted.pcm);
  }

  return { chunks: pcmChunks, sampleRate, model: candidates[activeModelIndex] };
}
