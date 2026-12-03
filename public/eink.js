// E-ink "All" feed: fetch every tier, dedupe + cluster the same story
// across sources (same logic as the main app), render one high-contrast
// chronological column. No timers, no animations — rendered once per load.

const TIERS = ['national', 'state', 'local', 'opinion', 'israel', 'foreign'];
const MAX_ITEMS = 200;
const SUMMARIES_KEY = 'news.eink.summaries';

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
  const src = document.createElement('span');
  src.className = 'src';
  const sources = [item.source, ...(item.clusterSources || [])].filter(Boolean);
  src.textContent = sources.join(' · ');
  meta.appendChild(src);
  const ago = timeLabel(item.pubDate);
  if (ago) meta.appendChild(document.createTextNode('  ·  ' + ago));
  a.appendChild(meta);

  if (item.description) {
    const p = document.createElement('div');
    p.className = 'desc';
    p.textContent = item.description;
    a.appendChild(p);
  }
  return a;
}

function render(agg) {
  feedEl.innerHTML = '';
  if (!agg.items.length) {
    feedEl.innerHTML = '<p class="status">No items.</p>';
    return;
  }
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
  const tiersData = await Promise.all(TIERS.map(loadTier));
  render(aggregate(tiersData));
  btn.disabled = false;
}

// --- controls ---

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
