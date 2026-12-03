// E-ink feed: fetch every tier, dedupe + cluster the same story across
// sources (same logic as the main app), render one high-contrast
// chronological column. A feed selector narrows to one section (default
// All). No timers, no animations — rendered once per load/selection.

const TIERS = ['national', 'state', 'local', 'opinion', 'israel', 'foreign'];
const FEEDS = [
  { id: 'all',      label: 'All' },
  { id: 'national', label: 'National' },
  { id: 'state',    label: 'NY State' },
  { id: 'local',    label: 'Hudson Valley' },
  { id: 'opinion',  label: 'Opinion' },
  { id: 'israel',   label: 'Israel' },
  { id: 'foreign',  label: 'Foreign' },
];
const MAX_ITEMS = 200;
const SUMMARIES_KEY = 'news.eink.summaries';
const FEED_KEY = 'news.eink.feed';

// --- source colors (ported from app.js), kept subtle for color e-ink ---
const SOURCE_COLORS = {
  'NYT':                  { bg: '#544F4F', text: '#FFFFFF' },
  'New Yorker':           { bg: '#FFFFFF', text: '#000000' },
  'Axios':                { bg: '#4F69DB', text: '#FFFFFF' },
  'TPM':                  { bg: '#961515', text: '#FFFFFF' },
  'Politico':             { bg: '#d71920', text: '#FFFFFF' },
  'Times Union':          { bg: '#53bce3', text: '#000000' },
  'Hudson Valley One':    { bg: '#ff6600', text: '#FFFFFF' },
  'Mid Hudson News':      { bg: '#96D982', text: '#000000' },
  'City & State':         { bg: '#005aab', text: '#FFCABA' },
  'NY State of Politics': { bg: '#9C14C9', text: '#FFFFFF' },
  'The Atlantic':         { bg: '#FFFFFF', text: '#e7131a' },
  'Daily Freeman':        { bg: '#fafafa', text: '#000000' },
  'Times of Israel':      { bg: '#0e4f97', text: '#FFFFFF' },
  'The Forward':          { bg: '#da9e0a', text: '#FFFFFF' },
  'Tablet':               { bg: '#E24B02', text: '#FFFFFF' },
  'NYT World':            { bg: '#544F4F', text: '#FFFFFF' },
  'WSJ World':            { bg: '#FFE6BD', text: '#000000' },
  'Jonah Goldberg':       { bg: '#f4efeb', text: '#d1221f' },
  'Boiling Frogs':        { bg: '#f4efeb', text: '#d1221f' },
  'Jamelle Bouie':        { bg: '#544F4F', text: '#FFFFFF' },
  'David French':         { bg: '#544F4F', text: '#FFFFFF' },
  'NYT Sunday Opinion':   { bg: '#544F4F', text: '#FFFFFF' },
  'The Browser':          { bg: '#FFF1DB', text: '#6B4B07' },
  'Jonathan V. Last':     { bg: '#000000', text: '#d0021b' },
  'Strength in Numbers':  { bg: '#121D64', text: '#FFFFFF' },
};

function pickTextColor(hex) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 >= 128 ? '#000' : '#fff';
}

function hashSourceColor(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  const r = 0x80 + (Math.abs(h)       % 0x60);
  const g = 0x80 + (Math.abs(h >> 8)  % 0x60);
  const b = 0x80 + (Math.abs(h >> 16) % 0x60);
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}

function sourceChip(name) {
  const span = document.createElement('span');
  span.className = 'chip';
  span.textContent = name;
  const curated = SOURCE_COLORS[name];
  const bg = curated?.bg || hashSourceColor(name);
  span.style.background = bg;
  span.style.color = curated?.text || pickTextColor(bg);
  return span;
}

// --- cross-source story clustering (ported from app.js) ---
const CLUSTER_SIMILARITY = 0.6;
const CLUSTER_TIME_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;
const CLUSTER_STOPWORDS = new Set(
  ('the a an of in on to for and or but at by with as is are was were be been from ' +
   'that this it its he she his her they their them you your we our us new says said ' +
   'report over after before amid into out about how why what when who will would')
    .split(' '),
);

function titleTokens(title) {
  const set = new Set();
  for (const w of String(title || '')
    .toLowerCase()
    .replace(/[‘’'`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')) {
    if (w.length > 2 && !CLUSTER_STOPWORDS.has(w)) set.add(w);
  }
  return set;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let inter = 0;
  for (const t of small) if (large.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

function itemTime(item) {
  if (!item.pubDate) return NaN;
  const t = new Date(item.pubDate).getTime();
  return Number.isFinite(t) ? t : NaN;
}

function clusterItems(items) {
  const tokens = items.map(it => titleTokens(it.title));
  const times = items.map(itemTime);
  const tokenIndex = new Map();
  const clusters = [];

  for (let i = 0; i < items.length; i++) {
    const tk = tokens[i];
    const candidates = new Set();
    for (const tok of tk) {
      const bucket = tokenIndex.get(tok);
      if (bucket) for (const c of bucket) candidates.add(c);
    }
    let best = -1;
    let bestScore = CLUSTER_SIMILARITY;
    for (const c of candidates) {
      const cl = clusters[c];
      if (Number.isFinite(cl.repTime) && Number.isFinite(times[i]) &&
          cl.repTime - times[i] > CLUSTER_TIME_WINDOW_MS) continue;
      const score = jaccard(tk, cl.repTokens);
      if (score >= bestScore) { bestScore = score; best = c; }
    }
    let cIdx;
    if (best >= 0) {
      clusters[best].members.push(i);
      cIdx = best;
    } else {
      cIdx = clusters.length;
      clusters.push({ members: [i], repTokens: tk, repTime: times[i] });
    }
    for (const tok of tk) {
      let bucket = tokenIndex.get(tok);
      if (!bucket) tokenIndex.set(tok, bucket = new Set());
      bucket.add(cIdx);
    }
  }
  return clusters.map(cl => cl.members.map(i => items[i]));
}

async function loadTier(tier) {
  try {
    const res = await fetch(`./data/${tier}.json`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch {
    return null;
  }
}

function aggregate(tiersData) {
  const items = [];
  const seen = new Set();
  let latest = null;
  for (const d of tiersData) {
    if (!d) continue;
    if (d.fetched) {
      const t = new Date(d.fetched).getTime();
      if (Number.isFinite(t) && (latest === null || t > latest)) latest = t;
    }
    for (const it of d.items || []) {
      if (it.link) {
        if (seen.has(it.link)) continue;
        seen.add(it.link);
      }
      items.push(it);
    }
  }
  items.sort((a, b) => (b.pubDate || '').localeCompare(a.pubDate || ''));
  const clustered = clusterItems(items).map(group => {
    const primary = group[0];
    if (group.length === 1) return primary;
    const extra = [];
    const seenSrc = new Set([primary.source]);
    for (let k = 1; k < group.length; k++) {
      const s = group[k].source;
      if (s && !seenSrc.has(s)) { seenSrc.add(s); extra.push(s); }
    }
    return extra.length ? { ...primary, clusterSources: extra } : primary;
  });
  return { items: clustered.slice(0, MAX_ITEMS), latest };
}

// --- date helpers (computed once per render; no live timers on e-ink) ---

const BUCKET_LABELS = {
  today: 'Today',
  yesterday: 'Yesterday',
  week: 'Earlier this week',
  older: 'Older',
  undated: 'Undated',
};

function bucketOf(pubDate) {
  if (!pubDate) return 'undated';
  const d = new Date(pubDate);
  if (!Number.isFinite(d.getTime())) return 'undated';
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = d.getTime();
  if (t >= today) return 'today';
  if (t >= today - 86_400_000) return 'yesterday';
  if (t >= today - 7 * 86_400_000) return 'week';
  return 'older';
}

function timeLabel(pubDate) {
  if (!pubDate) return '';
  const d = new Date(pubDate);
  if (!Number.isFinite(d.getTime())) return '';
  const sec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (sec < 3600) return `${Math.max(1, Math.floor(sec / 60))}m ago`;
  const hr = Math.floor(sec / 3600);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d ago`;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function safeUrl(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : '';
  } catch {
    return '';
  }
}

// --- rendering ---

const feedEl = document.getElementById('feed');
const updatedEl = document.getElementById('updated');

let loaded = [];                 // tier data aligned to TIERS
let currentFeed = FEEDS.some(f => f.id === localStorage.getItem(FEED_KEY))
  ? localStorage.getItem(FEED_KEY) : 'all';

function renderCard(item) {
  const href = safeUrl(item.link);
  const a = document.createElement('a');
  a.className = 'item';
  a.href = href || '#';
  if (href) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }

  const h = document.createElement('div');
  h.className = 'headline';
  h.textContent = item.title || '(untitled)';
  a.appendChild(h);

  const meta = document.createElement('div');
  meta.className = 'meta';
  if (item.source) meta.appendChild(sourceChip(item.source));
  if (item.clusterSources && item.clusterSources.length) {
    const also = document.createElement('span');
    also.className = 'also';
    also.textContent = '+ ' + item.clusterSources.join(', ');
    meta.appendChild(also);
  }
  const ago = timeLabel(item.pubDate);
  if (ago) {
    const t = document.createElement('span');
    t.className = 'time';
    t.textContent = ago;
    meta.appendChild(t);
  }
  a.appendChild(meta);

  if (item.description) {
    const p = document.createElement('div');
    p.className = 'desc';
    p.textContent = item.description;
    a.appendChild(p);
  }
  return a;
}

function datasetForFeed() {
  if (currentFeed === 'all') return loaded;
  const idx = TIERS.indexOf(currentFeed);
  return idx >= 0 ? [loaded[idx]] : loaded;
}

function render() {
  const agg = aggregate(datasetForFeed());
  feedEl.innerHTML = '';
  if (!agg.items.length) {
    feedEl.innerHTML = '<p class="status">No items.</p>';
  } else {
    const frag = document.createDocumentFragment();
    let lastBucket = null;
    for (const item of agg.items) {
      const bucket = bucketOf(item.pubDate);
      if (bucket !== lastBucket) {
        const div = document.createElement('div');
        div.className = 'day-divider';
        div.textContent = BUCKET_LABELS[bucket];
        frag.appendChild(div);
        lastBucket = bucket;
      }
      frag.appendChild(renderCard(item));
    }
    feedEl.appendChild(frag);
  }

  if (agg.latest) {
    const d = new Date(agg.latest);
    const date = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    updatedEl.textContent = `Updated ${date} · ${time}`;
  } else {
    updatedEl.textContent = '';
  }
}

async function load() {
  const btn = document.getElementById('refresh');
  btn.disabled = true;
  feedEl.innerHTML = '<p class="status">Loading…</p>';
  loaded = await Promise.all(TIERS.map(loadTier));
  render();
  btn.disabled = false;
}

// --- controls ---

const feedsNav = document.getElementById('feeds');
function buildFeedButtons() {
  feedsNav.innerHTML = '';
  for (const f of FEEDS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = f.label;
    btn.setAttribute('aria-pressed', String(f.id === currentFeed));
    btn.addEventListener('click', () => {
      if (currentFeed === f.id) return;
      currentFeed = f.id;
      localStorage.setItem(FEED_KEY, currentFeed);
      for (const b of feedsNav.children) b.setAttribute('aria-pressed', 'false');
      btn.setAttribute('aria-pressed', 'true');
      if (loaded.length) render();
      window.scrollTo(0, 0);
    });
    feedsNav.appendChild(btn);
  }
}
buildFeedButtons();

document.getElementById('refresh').addEventListener('click', load);

const summariesBtn = document.getElementById('summaries-toggle');
function applySummaries(on) {
  document.body.classList.toggle('no-summaries', !on);
  summariesBtn.textContent = on ? 'Summaries: on' : 'Summaries: off';
  summariesBtn.setAttribute('aria-pressed', String(on));
}
let summariesOn = localStorage.getItem(SUMMARIES_KEY) !== '0';
applySummaries(summariesOn);
summariesBtn.addEventListener('click', () => {
  summariesOn = !summariesOn;
  localStorage.setItem(SUMMARIES_KEY, summariesOn ? '1' : '0');
  applySummaries(summariesOn);
});

load();
