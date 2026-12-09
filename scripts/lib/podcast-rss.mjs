function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(seconds || 0));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Generate an Apple Podcasts-compatible RSS 2.0 XML feed for episodes with audio.
 * @param {object} params
 * @returns {string}
 */
export function generatePodcastRss({
  episodes = [],
  siteUrl = 'https://rxpulse-daily.web.app',
  title = 'RxPulse Daily — AI in Pharma & Medicine',
  description = 'Daily morning audio briefing on artificial intelligence breakthroughs across pharmaceuticals, drug discovery, clinical trials, and healthcare.',
  language = 'en-us',
}) {
  const cleanSiteUrl = siteUrl.replace(/\/+$/, '');
  const audioEpisodes = episodes.filter((ep) => ep.audioUrl);
  const lastBuildDate =
    audioEpisodes[0]?.publishedAt || episodes[0]?.publishedAt || new Date().toISOString();

  const itemsXml = audioEpisodes
    .map((ep) => {
      const audioPath = ep.audioUrl.startsWith('/') ? ep.audioUrl : `/${ep.audioUrl}`;
      const enclosureUrl = `${cleanSiteUrl}${audioPath}`;
      const pubDate = new Date(ep.publishedAt || `${ep.date}T11:00:00Z`).toUTCString();
      const lengthBytes = Number.isFinite(ep.audioSizeBytes) ? ep.audioSizeBytes : 0;
      const mimeType = ep.audioMimeType || 'audio/mpeg';

      return `    <item>
      <title>${escapeXml(ep.title)}</title>
      <description>${escapeXml(ep.summary)}</description>
      <link>${escapeXml(`${cleanSiteUrl}/?ep=${encodeURIComponent(ep.id)}`)}</link>
      <guid isPermaLink="false">${escapeXml(`rxpulse-daily-${ep.id}`)}</guid>
      <pubDate>${escapeXml(pubDate)}</pubDate>
      <enclosure url="${escapeXml(enclosureUrl)}" length="${lengthBytes}" type="${escapeXml(mimeType)}" />
      <itunes:duration>${escapeXml(formatDuration(ep.durationSeconds))}</itunes:duration>
      <itunes:summary>${escapeXml(ep.summary)}</itunes:summary>
      <itunes:explicit>false</itunes:explicit>
    </item>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(title)}</title>
    <link>${escapeXml(cleanSiteUrl)}</link>
    <atom:link href="${escapeXml(`${cleanSiteUrl}/feed.xml`)}" rel="self" type="application/rss+xml" />
    <description>${escapeXml(description)}</description>
    <language>${escapeXml(language)}</language>
    <lastBuildDate>${escapeXml(new Date(lastBuildDate).toUTCString())}</lastBuildDate>
    <itunes:author>RxPulse Daily</itunes:author>
    <itunes:summary>${escapeXml(description)}</itunes:summary>
    <itunes:category text="Science" />
    <itunes:category text="Technology" />
    <itunes:explicit>false</itunes:explicit>
    <itunes:image href="${escapeXml(`${cleanSiteUrl}/icons/icon.svg`)}" />
${itemsXml}
  </channel>
</rss>
`;
}
