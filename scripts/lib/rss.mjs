import { FEEDS } from './feeds.mjs';

const AI_KEYWORD_REGEX =
  /\b(ai|artificial intelligence|machine learning|deep learning|llm|llms|large language model|large language models|generative ai|foundation model|foundation models|neural network|neural networks|alphafold|agentic|in silico|computational|digital twin|algorithm|algorithms|predictive model|predictive models|protein folding)\b/i;

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid',
  'ref',
  'oc',
]);

/**
 * Decode common named and numeric HTML/XML entities.
 * @param {string} str
 * @returns {string}
 */
export function decodeHtmlEntities(str) {
  if (!str) return '';
  const named = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    '#39': "'",
    nbsp: ' ',
    mdash: '—',
    ndash: '–',
    rsquo: '’',
    lsquo: '‘',
    rdquo: '”',
    ldquo: '“',
    hellip: '…',
  };

  return str.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z0-9]+);/g, (full, entity) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      if (entity === '#39') return "'";
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return named[entity] ?? full;
  });
}

/**
 * Remove CDATA wrappers, HTML tags, and collapse whitespace.
 * @param {string} str
 * @returns {string}
 */
export function stripHtml(str) {
  if (!str) return '';
  const withoutCdata = str.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  const decoded = decodeHtmlEntities(withoutCdata);
  const withoutTags = decoded.replace(/<[^>]*>/g, ' ');
  return decodeHtmlEntities(withoutTags).replace(/\s+/g, ' ').trim();
}

function unwrapCdata(str) {
  if (!str) return '';
  return str.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
}

function extractTagContent(block, tagNames) {
  for (const tag of tagNames) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\/${escaped}>`, 'i');
    const match = block.match(regex);
    if (match && match[1]) {
      return match[1];
    }
  }
  return '';
}

function extractAtomLink(block) {
  const linkTags = [...block.matchAll(/<link\b([^>]*?)(?:\/>|>([\s\S]*?)<\/link>)/gi)];
  let fallbackHref = '';
  for (const match of linkTags) {
    const attrs = match[1] || '';
    const inner = unwrapCdata(match[2] || '');
    const hrefMatch = attrs.match(/href\s*=\s*["']([^"']+)["']/i);
    if (hrefMatch) {
      const href = decodeHtmlEntities(hrefMatch[1].trim());
      const relMatch = attrs.match(/rel\s*=\s*["']([^"']+)["']/i);
      const rel = relMatch ? relMatch[1].toLowerCase() : 'alternate';
      if (rel === 'alternate') {
        return href;
      }
      if (!fallbackHref) fallbackHref = href;
    } else if (inner) {
      return decodeHtmlEntities(inner);
    }
  }
  return fallbackHref;
}

function parseDateMs(dateStr) {
  if (!dateStr) return 0;
  const cleaned = stripHtml(dateStr);
  const parsed = Date.parse(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Parse RSS 2.0 or Atom XML into normalized article objects.
 * @param {string} xml
 * @param {{ name?: string, category?: string, preFiltered?: boolean }} [feedMeta]
 * @returns {Array<object>}
 */
export function parseFeedXml(xml, feedMeta = {}) {
  if (!xml || typeof xml !== 'string') return [];

  const itemBlocks = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map((m) => ({
    type: 'rss',
    body: m[1],
  }));
  const entryBlocks = [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)].map((m) => ({
    type: 'atom',
    body: m[1],
  }));

  const blocks = itemBlocks.length > 0 ? itemBlocks : entryBlocks;
  const articles = [];

  for (const { body } of blocks) {
    const rawTitle = extractTagContent(body, ['title']);
    const title = stripHtml(rawTitle);
    const link = extractAtomLink(body) || stripHtml(extractTagContent(body, ['link', 'guid']));
    const rawSummary = extractTagContent(body, [
      'description',
      'summary',
      'content:encoded',
      'content',
    ]);
    const summary = stripHtml(rawSummary).slice(0, 600);
    const rawDate = extractTagContent(body, ['pubDate', 'published', 'updated', 'dc:date']);
    const publishedMs = parseDateMs(rawDate);
    const publishedAt = publishedMs ? new Date(publishedMs).toISOString() : '';

    const rawSource = extractTagContent(body, ['source']);
    const sourceName = stripHtml(rawSource) || feedMeta.name || 'News Source';

    if (!title || !link) continue;

    articles.push({
      title,
      url: link,
      summary,
      source: sourceName,
      category: feedMeta.category || 'Healthcare & Pharma AI',
      preFiltered: Boolean(feedMeta.preFiltered),
      publishedAt,
      publishedMs,
    });
  }

  return articles;
}

/**
 * Determine whether an article relates to AI/computational methods.
 * @param {{ title?: string, summary?: string, preFiltered?: boolean }} article
 * @returns {boolean}
 */
export function isAiPharmaRelevant(article) {
  if (!article) return false;
  if (article.preFiltered) return true;
  const haystack = `${article.title || ''} ${article.summary || ''}`;
  return AI_KEYWORD_REGEX.test(haystack);
}

function normalizeUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    for (const key of [...parsed.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.hash = '';
    return parsed.toString().replace(/\/$/, '').toLowerCase();
  } catch {
    return (rawUrl || '').trim().toLowerCase();
  }
}

function normalizeTitle(title) {
  return (title || '')
    .toLowerCase()
    .replace(/\s+-\s+[^-]+$/, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Deduplicate articles by canonical URL and normalized title.
 * @param {Array<object>} articles
 * @returns {Array<object>}
 */
export function dedupeArticles(articles) {
  const seenUrls = new Set();
  const seenTitles = new Set();
  const result = [];

  for (const item of articles) {
    const urlKey = normalizeUrl(item.url);
    const titleKey = normalizeTitle(item.title);
    if ((urlKey && seenUrls.has(urlKey)) || (titleKey && seenTitles.has(titleKey))) {
      continue;
    }
    if (urlKey) seenUrls.add(urlKey);
    if (titleKey) seenTitles.add(titleKey);
    result.push(item);
  }

  return result;
}

/**
 * Fetch, filter, deduplicate, and sort recent AI in pharma/healthcare news.
 * @param {object} [options]
 * @returns {Promise<{ articles: Array<object>, stats: object }>}
 */
export async function fetchDailyNews({
  feeds = FEEDS,
  lookbackHours = 24,
  maxItems = 25,
  nowMs = Date.now(),
  fetchImpl = fetch,
} = {}) {
  const results = await Promise.allSettled(
    feeds.map(async (feed) => {
      const res = await fetchImpl(feed.url, {
        headers: {
          'User-Agent': 'RxPulseDaily/1.0 (+https://rxpulse-daily.web.app)',
          Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml',
        },
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${feed.name}`);
      }
      const xml = await res.text();
      return parseFeedXml(xml, feed);
    })
  );

  const allParsed = [];
  let succeededFeeds = 0;
  let failedFeeds = 0;

  results.forEach((outcome, index) => {
    if (outcome.status === 'fulfilled') {
      succeededFeeds += 1;
      allParsed.push(...outcome.value);
    } else {
      failedFeeds += 1;
      console.warn(`[rss] Feed failed (${feeds[index]?.name}): ${outcome.reason?.message || outcome.reason}`);
    }
  });

  const relevant = allParsed.filter((article) => isAiPharmaRelevant(article));
  const deduped = dedupeArticles(relevant).sort((a, b) => b.publishedMs - a.publishedMs);

  const maxFutureMs = nowMs + 6 * 3600 * 1000;
  const primaryCutoff = nowMs - lookbackHours * 3600 * 1000;
  let windowed = deduped.filter(
    (item) => item.publishedMs > 0 && item.publishedMs >= primaryCutoff && item.publishedMs <= maxFutureMs
  );
  let usedFallbackWindow = false;
  let effectiveWindowHours = lookbackHours;

  if (windowed.length < 5) {
    const midHours = Math.max(lookbackHours * 2, 48);
    const midCutoff = nowMs - midHours * 3600 * 1000;
    const midWindowed = deduped.filter(
      (item) => item.publishedMs > 0 && item.publishedMs >= midCutoff && item.publishedMs <= maxFutureMs
    );
    if (midWindowed.length > windowed.length) {
      windowed = midWindowed;
      effectiveWindowHours = midHours;
      usedFallbackWindow = true;
    }
  }

  if (windowed.length < 5) {
    const fallbackHours = Math.max(lookbackHours, 168);
    const fallbackCutoff = nowMs - fallbackHours * 3600 * 1000;
    windowed = deduped.filter(
      (item) => !item.publishedMs || (item.publishedMs >= fallbackCutoff && item.publishedMs <= maxFutureMs)
    );
    effectiveWindowHours = fallbackHours;
    usedFallbackWindow = true;
  }

  const finalArticles = (windowed.length > 0 ? windowed : deduped).slice(0, maxItems);

  return {
    articles: finalArticles,
    stats: {
      totalFeeds: feeds.length,
      succeededFeeds,
      failedFeeds,
      totalParsed: allParsed.length,
      relevantCount: relevant.length,
      dedupedCount: deduped.length,
      selectedCount: finalArticles.length,
      lookbackHours,
      effectiveWindowHours,
      usedFallbackWindow,
    },
  };
}
