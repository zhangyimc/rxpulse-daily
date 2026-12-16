/**
 * Curated public RSS/Atom feeds covering AI in pharmaceuticals, biotech,
 * healthcare, and clinical medicine.
 */
export const FEEDS = [
  {
    name: 'Google News — AI Pharma & Drug Discovery',
    url: 'https://news.google.com/rss/search?q=(%22artificial+intelligence%22+OR+%22AI%22+OR+%22machine+learning%22)+(pharma+OR+%22drug+discovery%22+OR+biotech+OR+%22clinical+trial%22)+when:1d&hl=en-US&gl=US&ceid=US:en',
    category: 'Pharma & Drug Discovery',
    preFiltered: true,
  },
  {
    name: 'Google News — AI Healthcare & Medicine',
    url: 'https://news.google.com/rss/search?q=(%22artificial+intelligence%22+OR+%22AI%22+OR+%22generative+AI%22)+(healthcare+OR+medicine+OR+FDA+OR+diagnostics+OR+hospital)+when:1d&hl=en-US&gl=US&ceid=US:en',
    category: 'Healthcare & Clinical AI',
    preFiltered: true,
  },
  {
    name: 'npj Digital Medicine',
    url: 'https://www.nature.com/npjdigitalmed.rss',
    category: 'Medical AI Research',
    preFiltered: true,
  },
  {
    name: 'Fierce Biotech',
    url: 'https://www.fiercebiotech.com/rss/xml',
    category: 'Biotech & R&D',
    preFiltered: false,
  },
  {
    name: 'Fierce Pharma',
    url: 'https://www.fiercepharma.com/rss/xml',
    category: 'Pharma & Policy',
    preFiltered: false,
  },
  {
    name: 'Fierce Healthcare',
    url: 'https://www.fiercehealthcare.com/rss/xml',
    category: 'Healthcare Systems',
    preFiltered: false,
  },
  {
    name: 'STAT News',
    url: 'https://www.statnews.com/feed/',
    category: 'Medicine & Biotech',
    preFiltered: false,
  },
  {
    name: 'Nature Biotechnology',
    url: 'https://www.nature.com/nbt.rss',
    category: 'Biotech Research',
    preFiltered: false,
  },
];
