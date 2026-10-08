import express from 'express';
import cors from 'cors';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { neon } from '@neondatabase/serverless';

// AniList search cache (in-memory, 5 min TTL)
const anilistSearchCache = new Map();
const ANILIST_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

// Archive.org S3 config (from env or defaults)
const ARCHIVE_ACCESS_KEY = process.env.ARCHIVE_ACCESS_KEY || 'pDDbXRpklF7FuvJd';
const ARCHIVE_SECRET_KEY = process.env.ARCHIVE_SECRET_KEY || 'Yo34DeqWDQb4odqP';
const ARCHIVE_S3_ENDPOINT = 'https://s3.us.archive.org';
const ARCHIVE_BUCKET = 'animex-tomb-raider-king';
const ARCHIVE_KEY = 'animes.json';

// Neon Postgres config (free tier: https://neon.tech)
const NEON_DATABASE_URL = process.env.NEON_DATABASE_URL || '';

// S3 client for Archive.org
const s3Client = new S3Client({
  endpoint: ARCHIVE_S3_ENDPOINT,
  region: 'us-east-1',
  credentials: {
    accessKeyId: ARCHIVE_ACCESS_KEY,
    secretAccessKey: ARCHIVE_SECRET_KEY
  },
  forcePathStyle: true
});

// Neon SQL client (lazy init)
let neonSql = null;
function getNeonSql() {
  if (!neonSql && NEON_DATABASE_URL) {
    neonSql = neon(NEON_DATABASE_URL);
  }
  return neonSql;
}

// Initialize Neon table
async function initNeonTable() {
  const sql = getNeonSql();
  if (!sql) return false;
  try {
    await sql`CREATE TABLE IF NOT EXISTS anime_data (
      id INTEGER PRIMARY KEY DEFAULT 1,
      data JSONB NOT NULL,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    )`;
    return true;
  } catch (e) {
    console.warn('[Neon] Table init failed:', e.message);
    return false;
  }
}

// Load animes - persistent stores FIRST (Neon/Archive.org), local only for dev fallback
async function readAnimes() {
  const isRender = process.env.RENDER === 'true' || process.env.RENDER_SERVICE_NAME;

  // 1. Neon (primary persistent store - real Postgres)
  const sql = getNeonSql();
  if (sql) {
    try {
      const result = await sql`SELECT data FROM anime_data WHERE id = 1`;
      if (result.length > 0 && result[0].data) {
        console.log('[Neon] Loaded animes from Neon (primary)');
        return result[0].data;
      }
    } catch (e) {
      console.warn('[Neon] Read failed:', e.message);
    }
  }

  // 2. Archive.org (persistent, works without DB)
  try {
    const url = `https://archive.org/download/${ARCHIVE_BUCKET}/${ARCHIVE_KEY}`;
    const res = await fetch(url);
    if (res.ok) {
      const body = await res.text();
      if (body.startsWith('[')) {
        console.log('[Archive.org] Loaded animes from Archive.org (primary)');
        return JSON.parse(body);
      }
    }
    throw new Error('Invalid response');
  } catch (e) {
    console.warn('[Archive.org] Read failed:', e.message);
  }

  // 3. Turso if configured
  if (process.env.TURSO_DATABASE_URL && process.env.TURSO_AUTH_TOKEN) {
    try {
      const { createClient } = await import('@libsql/client');
      const client = createClient({
        url: process.env.TURSO_DATABASE_URL,
        authToken: process.env.TURSO_AUTH_TOKEN,
      });
      const result = await client.execute('SELECT data FROM anime_data WHERE id = 1');
      if (result.rows.length > 0) {
        console.log('[Turso] Loaded animes from Turso (fallback)');
        return JSON.parse(result.rows[0].data);
      }
    } catch (e) {
      console.warn('[Turso] Read failed:', e.message);
    }
  }
  
  // 4. Local file LAST (dev only - ephemeral on Render)
  try {
    const local = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (Array.isArray(local) && local.length > 0) {
      console.log('[readAnimes] Loaded', local.length, 'animes from LOCAL (dev fallback)');
      return local;
    }
    console.log('[readAnimes] Local file empty');
  } catch (e) {
    console.warn('[readAnimes] Local read failed:', e.message);
  }

  return [];
}

// Write animes to Neon (primary), Archive.org, Turso, local file
async function writeAnimes(animes) {
  const json = JSON.stringify(animes, null, 2);
  console.log('[writeAnimes] Writing', animes.length, 'animes to persistent stores');
  // Always write local as cache
  fs.writeFileSync(DATA_FILE, json);
  console.log('[writeAnimes] Local file written');
  
  // Write to Neon (primary persistent store)
  const sql = getNeonSql();
  console.log('[writeAnimes] Neon SQL client:', sql ? 'available' : 'NOT available (NEON_DATABASE_URL not set)');
  if (sql) {
    try {
      console.log('[writeAnimes] Attempting Neon write...');
      await sql`INSERT INTO anime_data (id, data) VALUES (1, ${json}) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`;
      console.log('[Neon] animes.json saved');
    } catch (e) {
      console.error('[Neon] Write failed:', e.message);
      console.error('[Neon] Full error:', e);
    }
  } else {
    console.log('[writeAnimes] Skipping Neon - no connection');
  }

  // Write to Turso if configured
  if (process.env.TURSO_DATABASE_URL && process.env.TURSO_AUTH_TOKEN) {
    try {
      const { createClient } = await import('@libsql/client');
      const client = createClient({
        url: process.env.TURSO_DATABASE_URL,
        authToken: process.env.TURSO_AUTH_TOKEN,
      });
      await client.execute({
        sql: 'INSERT OR REPLACE INTO anime_data (id, data, updated_at) VALUES (1, ?, datetime("now"))',
        args: [json]
      });
      console.log('[Turso] animes.json saved');
    } catch (e) {
      console.error('[Turso] Write failed:', e.message);
    }
  }
  
  // Write to Archive.org
  try {
    const cmd = new PutObjectCommand({
      Bucket: ARCHIVE_BUCKET,
      Key: ARCHIVE_KEY,
      Body: json,
      ContentType: 'application/json'
    });
    await s3Client.send(cmd);
    console.log('[Archive.org] animes.json saved');
  } catch (e) {
    console.error('[Archive.org] Write failed:', e.message);
  }
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3007;
const DATA_FILE = path.join(__dirname, 'data/animes.json');
const LOG_FILE = path.join(__dirname, 'data/logins.json');
const UPLOAD_DIR = path.join(__dirname, 'public/uploads');

fs.mkdirSync(UPLOAD_DIR, {recursive:true});
fs.mkdirSync(path.dirname(DATA_FILE), {recursive:true});
if(!fs.existsSync(DATA_FILE)) fs.writeFileSync(DATA_FILE, JSON.stringify([], null, 2));
if(!fs.existsSync(LOG_FILE)) fs.writeFileSync(LOG_FILE, JSON.stringify([], null, 2));

// Initialize Neon table on startup
initNeonTable().then(ok => {
  if (ok) console.log('[Neon] Table initialized');
});

// Initialize: load from Neon (primary) on startup
let animesCache = [];
readAnimes().then(a => { animesCache = a; console.log(`[Init] Loaded ${a.length} animes from persistent store`); }).catch(e => console.error('[Init] Load failed:', e.message));

app.use(cors());
app.use(express.json({limit:'50mb'}));
app.use(express.static(path.join(__dirname,'public')));
app.use('/uploads', (req,res,next)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Disposition','inline');
  res.setHeader('Cache-Control','private, max-age=3600');
  // light anti-hotlink: allow only same-origin referer for mp4 (doesn't block player, blocks direct paste in new tab without referer trick but still plays)
  // not strict — keeps playback working
  next();
}, express.static(UPLOAD_DIR));

const storage = multer.diskStorage({
  destination: (req,file,cb)=>cb(null, UPLOAD_DIR),
  filename: (req,file,cb)=>{
    const ext = path.extname(file.originalname);
    const name = Date.now()+'-'+Math.random().toString(36).slice(2,8)+ext;
    cb(null, name);
  }
});
const upload = multer({storage, limits:{fileSize: 1024*1024*1024}});

function readLogins(){
  try { return JSON.parse(fs.readFileSync(LOG_FILE,'utf8')); } catch(e){ return []; }
}
function writeLogins(a){ fs.writeFileSync(LOG_FILE, JSON.stringify(a,null,2)); }

function parseLangs(v){
  if(!v) return null;
  try {
    const j=JSON.parse(v);
    if(Array.isArray(j)) return j.map(s=>String(s).trim()).filter(Boolean);
  } catch(e){}
  return String(v).split(',').map(s=>s.trim()).filter(Boolean);
}

// seed if empty
async function seedIfEmpty() {
  try {
    const animes = await readAnimes();
    if (animes.length === 0) {
      const seed = [
        {id:'1', title:'Demon Slayer: Hashira Training', genre:'Action • Fantasy', desc:'Tanjiro and the Hashira begin intense training for the final battle.', cover:'https://images.unsplash.com/photo-1578662996442-48f60103fc96?w=600&q=80', banner:'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=1200&q=80', rating:'9.1', year:'2024', languages:['Japanese','English'], episodes:[{num:1,title:'To Defeat Muzan', duration:'24:10', thumb:'https://images.unsplash.com/photo-1534447677768-be436bb09401?w=400&q=80'},{num:2,title:'Water Hashira Giyu', duration:'23:45', thumb:'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=400&q=80'}]},
        {id:'2', title:'Jujutsu Kaisen S2', genre:'Action • Supernatural', desc:'Gojo\'s past and the Shibuya Incident unfold.', cover:'https://images.unsplash.com/photo-1612036782180-6f0b6cd846fe?w=600&q=80', banner:'https://images.unsplash.com/photo-1601850494422-3cf14624b519?w=1200&q=80', rating:'9.3', year:'2023', languages:['Japanese','English','Hindi'], episodes:[{num:1,title:'Hidden Inventory', duration:'24:00', thumb:'https://images.unsplash.com/photo-1612036782180-6f0b6cd846fe?w=400&q=80'}]},
        {id:'3', title:'Attack on Titan: The Final', genre:'Action • Drama', desc:'Eren\'s rumbling threatens the world.', cover:'https://images.unsplash.com/photo-1608346128025-1896b97a6fa7?w=600&q=80', banner:'https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=1200&q=80', rating:'9.4', year:'2023', languages:['Japanese','English'], episodes:[{num:1,title:'The Dawn', duration:'25:12', thumb:'https://images.unsplash.com/photo-1581833971358-2c8b550f87b3?w=400&q=80'}]},
        {id:'4', title:'One Piece: Egghead', genre:'Adventure • Fantasy', desc:'Straw Hats arrive at the futuristic Egghead Island.', cover:'https://images.unsplash.com/photo-1541560052-77ec1bbc09f7?w=600&q=80', banner:'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=1200&q=80', rating:'9.0', year:'2024', languages:['Japanese','English'], episodes:[{num:1,title:'Egghead Arrival', duration:'24:30', thumb:'https://images.unsplash.com/photo-1541560052-77ec1bbc09f7?w=400&q=80'}]},
        {id:'5', title:'Solo Leveling', genre:'Action • Isekai', desc:'The weakest hunter becomes the strongest.', cover:'https://images.unsplash.com/photo-1511512578047-dfb367046420?w=600&q=80', banner:'https://images.unsplash.com/photo-1534447677768-be436bb09401?w=1200&q=80', rating:'8.9', year:'2024', languages:['Japanese','English','Hindi'], episodes:[{num:1,title:'I\'m E Rank', duration:'23:50', thumb:'https://images.unsplash.com/photo-1511512578047-dfb367046420?w=400&q=80'}]},
        {id:'6', title:'Frieren: Beyond Journey', genre:'Adventure • Fantasy', desc:"An elf mage reflects after the hero's journey ends.", cover:'https://images.unsplash.com/photo-1578662996442-48f60103fc96?w=600&q=80', banner:'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=1200&q=80', rating:'9.2', year:'2023', languages:['Japanese','English'], episodes:[{num:1,title:"The Journey's End", duration:'24:20', thumb:'https://images.unsplash.com/photo-1578662996442-48f60103fc96?w=400&q=80'}]},
      ];
      await writeAnimes(seed);
      console.log('[Seed] Seeded database with initial anime');
    } else {
      // migrate old records to add views + trending
      const animeArray = Array.isArray(animes) ? animes : [];
      let changed = false;
      const migrated = animeArray.map(a => {
        let c = false;
        if(!a.languages || !Array.isArray(a.languages) || !a.languages.length){ a = {...a, languages:['Japanese','English']}; c = true; }
        if(a.views===undefined){ a = {...a, views: 0}; c = true; }
        if(a.trending===undefined){ a = {...a, trending: false}; c = true; }
        if(c){ changed = true; return a; }
        return a;
      });
      if(changed) {
        await writeAnimes(migrated);
        console.log('[Migration] Migrated records with views/trending');
      }
    }
  } catch (e) {
    console.error('[Seed/Migration] Failed:', e.message);
  }
}

seedIfEmpty();

// — views / trending —
app.get('/api/animes', async (req,res)=>{
  try {
    let list = await readAnimes();
    const sort=req.query.sort;
    if(sort==='trending'){
      list=[...list].sort((a,b)=> (b.trending?1:0)-(a.trending?1:0) || (b.views||0)-(a.views||0));
    }
    res.json(list);
  } catch (e) {
    res.status(500).json({error: e.message});
  }
});

// increment view count (called when a user opens the detail or plays an episode)
app.post('/api/animes/:id/view', async (req,res)=>{
  try {
    let arr=await readAnimes();
    const idx=arr.findIndex(x=>x.id===req.params.id);
    if(idx===-1) return res.status(404).json({error:'not found'});
    arr[idx].views = (arr[idx].views||0)+1;
    await writeAnimes(arr);
    res.json({id: arr[idx].id, views: arr[idx].views});
  } catch (e) {
    res.status(500).json({error: e.message});
  }
});

app.get('/api/animes/:id', async (req,res)=>{
  try {
    const a = await readAnimes().then(list => list.find(x=>x.id===req.params.id));
    if(!a) return res.status(404).json({error:'not found'});
    res.json(a);
  } catch (e) {
    res.status(500).json({error: e.message});
  }
});

// multer / upload errors -> JSON (prevents <!DOCTYPE> crash)
app.use((err, req, res, next)=>{
  if(err && err.code==='LIMIT_FILE_SIZE'){
    const maxMB = Math.round((err.limit|| (1024*1024*1024)) / (1024*1024));
    return res.status(413).json({error:`File too large — max ${maxMB} MB per file. Compress first: ffmpeg -i input.mp4 -vcodec libx264 -crf 28 -preset fast output.mp4`});
  }
  if(err && err instanceof multer.MulterError){
    return res.status(400).json({error: err.message});
  }
  if(err){
    console.error('Server error:', err.message);
    return res.status(500).json({error: err.message || 'Server error'});
  }
  next();
});
// AniList GraphQL queries
const SEARCH_ANIME_QUERY = `
  query ($search: String, $page: Int, $perPage: Int) {
    Page (page: $page, perPage: $perPage) {
      media (search: $search, type: ANIME, sort: [SEARCH_MATCH]) {
        id
        title {
          romaji
          english
          native
        }
        description
        coverImage {
          large
          medium
        }
        bannerImage
        genres
        averageScore
        startDate {
          year
        }
        episodes
        duration
        status
        averageScore
        meanScore
        nextAiringEpisode {
          airingAt
          timeUntilAiring
          episode
        }
        streamingEpisodes {
          title
          url
          thumbnail
          site
        }
        externalLinks {
          url
          site
        }
        source
        format
        season
        seasonYear
        tags {
          name
          rank
        }
      }
    }
  }
`;

const GET_ANIME_QUERY = `
  query ($id: Int) {
    Media (id: $id, type: ANIME) {
      id
      title {
        romaji
        english
        native
      }
      description
      coverImage {
        large
        medium
      }
      bannerImage
      genres
      averageScore
      startDate {
        year
      }
      episodes
      duration
      status
      nextAiringEpisode {
        airingAt
        timeUntilAiring
        episode
      }
      streamingEpisodes {
        title
        url
        thumbnail
        site
      }
      externalLinks {
        url
        site
      }
      source
      format
      season
      seasonYear
      tags {
        name
        rank
      }
    }
  }
`;

// Function to query AniList GraphQL API
async function anilistQuery(query, variables) {
  const response = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    },
    body: JSON.stringify({
      query,
      variables
    })
  });
  const json = await response.json();
  if (json.errors) {
    throw new Error(json.errors.map(e => e.message).join('\n'));
  }
  return json.data;
}

// Map AniList media object to local anime object
function mapAniListToLocal(media) {
  if (!media) return null;

  const title = media.title.english || media.title.romaji || media.title.native || 'Unknown';
  const desc = media.description ? media.description.replace(/<[^>]*>/g, '').substring(0, 200) : 'No description';
  const cover = media.coverImage?.large || media.coverImage?.medium || '';
  const banner = media.bannerImage || '';
  const rating = (media.averageScore / 10).toFixed(1); // Convert from 0-100 to 0-10
  const year = media.startDate?.year || '2024';
  const genres = media.genres?.join(' • ') || '';
  const languages = ['Japanese', 'English']; // Default, could be inferred from externalLinks or streamingEpisodes
  const episodes = [];
  if (media.streamingEpisodes && media.streamingEpisodes.length) {
    media.streamingEpisodes.forEach((ep, index) => {
      episodes.push({
        num: index + 1,
        title: ep.title || `Episode ${index + 1}`,
        duration: media.duration ? `${Math.floor(media.duration / 60)}:${media.duration % 60}` : '24:00',
        thumb: ep.thumbnail || cover,
        video: ep.url || '' // This would need to be handled differently for actual streaming
      });
    });
  } else if (media.episodes) {
    for (let i = 0; i < media.episodes; i++) {
      episodes.push({
        num: i + 1,
        title: `Episode ${i + 1}`,
        duration: media.duration ? `${Math.floor(media.duration / 60)}:${media.duration % 60}` : '24:00',
        thumb: cover,
        video: '' // No direct video URL from AniList; admin would need to upload
      });
    }
  }

  return {
    id: media.id.toString(),
    title,
    genre: genres,
    desc,
    rating,
    year,
    cover,
    banner,
    languages,
    episodes,
    views: 0,
    trending: false,
    anilistId: media.id,
    anilistData: media // Store full AniList data for syncing
  };
}
// --- AniList Integration ---

// Search AniList (with in-memory cache)
app.get('/api/anilist/search', async (req, res) => {
  console.log('[DEBUG] AniList search hit:', req.query, req.path);
  const { q, page = 1, perPage = 10 } = req.query;
  if (!q) return res.status(400).json({ error: 'Query required' });
  
  const cacheKey = `${q}:${page}:${perPage}`;
  const cached = anilistSearchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < ANILIST_CACHE_TTL) {
    console.log('[CACHE] Serving from cache:', cacheKey);
    return res.json(cached.data);
  }
  
  try {
    const data = await anilistQuery(SEARCH_ANIME_QUERY, { search: q, page: parseInt(page), perPage: parseInt(perPage) });
    const results = data.Page.media.map(mapAniListToLocal);
    anilistSearchCache.set(cacheKey, { data: results, ts: Date.now() });
    res.json(results);
  } catch (e) {
    // Handle AniList rate limiting
    const msg = e.message || '';
    if (msg.includes('Too Many Requests') || msg.includes('rate limit') || msg.includes('429')) {
      // Try to serve stale cache if available
      if (cached) {
        console.log('[CACHE] Serving stale cache due to rate limit:', cacheKey);
        return res.json(cached.data);
      }
      return res.status(429).json({ error: 'AniList API rate limit reached. Please wait a moment and try again.' });
    }
    res.status(500).json({ error: e.message });
  }
});

// Get AniList details by ID (with cache)
app.get('/api/anilist/:id', async (req, res) => {
  const id = req.params.id;
  const cacheKey = `detail:${id}`;
  const cached = anilistSearchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < ANILIST_CACHE_TTL) {
    console.log('[CACHE] Serving detail from cache:', cacheKey);
    return res.json(cached.data);
  }
  
  try {
    const data = await anilistQuery(GET_ANIME_QUERY, { id: parseInt(id) });
    if (!data.Media) return res.status(404).json({ error: 'Not found' });
    const result = mapAniListToLocal(data.Media);
    anilistSearchCache.set(cacheKey, { data: result, ts: Date.now() });
    res.json(result);
  } catch (e) {
    const msg = e.message || '';
    if (msg.includes('Too Many Requests') || msg.includes('rate limit') || msg.includes('429')) {
      if (cached) {
        console.log('[CACHE] Serving stale detail cache due to rate limit:', cacheKey);
        return res.json(cached.data);
      }
      return res.status(429).json({ error: 'AniList API rate limit reached. Please wait a moment and try again.' });
    }
    res.status(500).json({ error: e.message });
  }
});

// Import from AniList -> create local entry (with cache)
app.post('/api/anilist/import', async (req, res) => {
  const { anilistId } = req.body;
  if (!anilistId) return res.status(400).json({ error: 'anilistId required' });
  
  const cacheKey = `detail:${anilistId}`;
  const cached = anilistSearchCache.get(cacheKey);
  
  try {
    // Try to use cached detail first
    let anime;
    if (cached && Date.now() - cached.ts < ANILIST_CACHE_TTL) {
      console.log('[CACHE] Importing from cached detail:', cacheKey);
      anime = cached.data;
    } else {
      const data = await anilistQuery(GET_ANIME_QUERY, { id: parseInt(anilistId) });
      if (!data.Media) return res.status(404).json({ error: 'Not found' });
      anime = mapAniListToLocal(data.Media);
      anilistSearchCache.set(cacheKey, { data: anime, ts: Date.now() });
    }
    
    const animes = await readAnimes();
    // Check if already imported
    const existing = animes.find(a => a.anilistId === parseInt(anilistId));
    if (existing) return res.status(409).json({ error: 'Already imported', anime: existing });
    animes.unshift(anime);
    await writeAnimes(animes);
    res.json(anime);
  } catch (e) {
    const msg = e.message || '';
    if (msg.includes('Too Many Requests') || msg.includes('rate limit') || msg.includes('429')) {
      if (cached) {
        console.log('[CACHE] Importing from stale cache due to rate limit:', cacheKey);
        const anime = cached.data;
        const animes = await readAnimes();
        const existing = animes.find(a => a.anilistId === parseInt(anilistId));
        if (existing) return res.status(409).json({ error: 'Already imported', anime: existing });
        animes.unshift(anime);
        await writeAnimes(animes);
        return res.json(anime);
      }
      return res.status(429).json({ error: 'AniList API rate limit reached. Please wait a moment and try again.' });
    }
    res.status(500).json({ error: e.message });
  }
});

// Sync episode airing schedule
app.post('/api/anilist/sync/:localId', async (req, res) => {
  try {
    const animes = await readAnimes();
    const idx = animes.findIndex(a => a.id === req.params.localId);
    if (idx === -1) return res.status(404).json({ error: 'Not found locally' });
    const localAnime = animes[idx];
    if (!localAnime.anilistId) return res.status(400).json({ error: 'Not imported from AniList' });
    
    const data = await anilistQuery(GET_ANIME_QUERY, { id: localAnime.anilistId });
    if (!data.Media) return res.status(404).json({ error: 'Not found on AniList' });
    const mapped = mapAniListToLocal(data.Media);
    animes[idx].episodes = mapped.episodes;
    animes[idx].anilistData = mapped.anilistData;
    await writeAnimes(animes);
    res.json(animes[idx]);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Get all related anime (seasons, sequels, prequels) from AniList for multi-season import
app.get('/api/anilist/relations/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const data = await anilistQuery(GET_ANIME_QUERY, { id });
    if (!data.Media) return res.status(404).json({ error: 'Not found' });
    
    const media = data.Media;
    const relations = media.relations?.edges || [];
    const related = relations
      .filter(e => e.relationType === 'SEQUEL' || e.relationType === 'PREQUEL' || e.relationType === 'PARENT' || e.relationType === 'ALTERNATIVE')
      .map(e => e.node)
      .filter(n => n.type === 'ANIME' && n.id !== id);
    
    // Also include the main anime
    const all = [media, ...related].sort((a, b) => (a.startDate?.year || 9999) - (b.startDate?.year || 9999));
    
    const results = all.map(m => ({
      id: m.id,
      title: m.title.english || m.title.romaji || m.title.native,
      year: m.startDate?.year,
      format: m.format,
      episodes: m.episodes,
      status: m.status,
      coverImage: m.coverImage?.large,
      bannerImage: m.bannerImage,
      genres: m.genres,
      averageScore: m.averageScore,
      relationType: m.id === id ? 'MAIN' : relations.find(r => r.node.id === m.id)?.relationType
    }));
    
    res.json(results);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Import multiple seasons from AniList as a single entry with season selector
app.post('/api/anilist/import-multi', async (req, res) => {
  const { anilistIds } = req.body; // array of AniList IDs
  if (!anilistIds || !Array.isArray(anilistIds) || !anilistIds.length) {
    return res.status(400).json({ error: 'anilistIds array required' });
  }
  
  try {
    const animes = await readAnimes();
    const imported = [];
    
    for (const anilistId of anilistIds) {
      const cacheKey = `detail:${anilistId}`;
      const cached = anilistSearchCache.get(cacheKey);
      
      let anime;
      if (cached && Date.now() - cached.ts < ANILIST_CACHE_TTL) {
        anime = cached.data;
      } else {
        const data = await anilistQuery(GET_ANIME_QUERY, { id: parseInt(anilistId) });
        if (!data.Media) continue;
        anime = mapAniListToLocal(data.Media);
        anilistSearchCache.set(cacheKey, { data: anime, ts: Date.now() });
      }
      
      // Check if already imported
      const existing = animes.find(a => a.anilistId === parseInt(anilistId));
      if (existing) {
        imported.push({ anilistId, status: 'skipped', reason: 'Already imported', anime: existing });
        continue;
      }
      
      // Add season info from AniList
      anime.seasonNumber = anilistIds.indexOf(anilistId) + 1;
      animes.unshift(anime);
      imported.push({ anilistId, status: 'imported', anime });
    }
    
    await writeAnimes(animes);
    res.json({ imported, count: imported.filter(i => i.status === 'imported').length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// upload anime (admin) — now supports mp4 video uploads per episode
app.post('/api/animes', upload.any(), async (req,res)=>{
  const {title, genre, desc, rating, year, episodes, languages} = req.body;
  if(!title) return res.status(400).json({error:'title required'});
  let eps = [];
  try { eps = episodes ? JSON.parse(episodes) : []; } catch(e){ eps=[]; }
  // files handling: multer any() gives req.files as array
  const files = Array.isArray(req.files) ? req.files : [];
  const coverFile = files.find(f=>f.fieldname==='cover');
  const bannerFile = files.find(f=>f.fieldname==='banner');
  const loginBannerFile = files.find(f=>f.fieldname==='loginBanner');
  // map episode videos: fieldname like episodeVideo0, episodeVideo_0, episodeVideo-0
  // also support generic 'videos' multi
  const videoMap = {};
  files.forEach(f=>{
    const m = f.fieldname.match(/^episodeVideo[_-]?(\d+)$/);
    if(m) videoMap[parseInt(m[1],10)] = '/uploads/'+f.filename;
    else if(f.fieldname==='videos' || f.fieldname==='video') {
      // collect in order if no index — push sequentially
      const idx = Object.keys(videoMap).length;
      videoMap[idx] = '/uploads/'+f.filename;
    }
    // also handle thumb per episode
    const mt = f.fieldname.match(/^episodeThumb[_-]?(\d+)$/);
    if(mt) {
      const idx = parseInt(mt[1],10);
      if(!eps[idx]) eps[idx] = {num: idx+1};
      eps[idx].thumb = '/uploads/'+f.filename;
    }
  });
  // inject video paths into eps if matched
  Object.keys(videoMap).forEach(k=>{
    const idx = parseInt(k,10);
    if(eps[idx]) eps[idx].video = videoMap[k];
  });
  // also allow direct episodeVideosUrls json fallback? handled via episodes JSON
  const animes = await readAnimes();
  const coverUrl = coverFile ? '/uploads/'+coverFile.filename : (req.body.coverUrl || 'https://images.unsplash.com/photo-1578662996442-48f60103fc96?w=600&q=80');
  const bannerUrl = bannerFile ? '/uploads/'+bannerFile.filename : (req.body.bannerUrl || 'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=1200&q=80');
  const loginBanner = loginBannerFile ? '/uploads/'+loginBannerFile.filename : (req.body.loginBannerUrl || '');
  // normalize episodes
  if(eps.length){
    eps = eps.map((e,i)=>({
      num: e.num || i+1,
      title: e.title || `Episode ${i+1}`,
      duration: e.duration || '24:00',
      thumb: e.thumb || coverUrl,
      video: e.video || ''
    }));
  } else {
    eps = [{num:1,title:'Episode 1', duration:'24:00', thumb: coverUrl, video: ''}];
  }
  const item = {
    id: Date.now().toString(),
    title,
    genre: genre||'Action',
    desc: desc||'No description',
    rating: rating||'8.5',
    year: year||'2024',
    cover: coverUrl,
    banner: bannerUrl,
    loginBanner: loginBanner,
    languages: parseLangs(languages)||['Japanese','English'],
    episodes: eps,
    views: 0,
    trending: false
  };
  animes.unshift(item);
  await writeAnimes(animes);
  res.json(item);
});

app.delete('/api/animes/:id', async (req,res)=>{
  let a = await readAnimes();
  a = a.filter(x=>x.id!==req.params.id);
  await writeAnimes(a);
  res.json({ok:true});
});

// edit anime (admin)
app.put('/api/animes/:id', upload.any(), async (req,res)=>{
  const animes = await readAnimes();
  const idx = animes.findIndex(x=>x.id===req.params.id);
  if(idx===-1) return res.status(404).json({error:'not found'});
  const cur = animes[idx];
  const {title, genre, desc, rating, year, episodes, languages} = req.body;
  let eps = cur.episodes||[];
  if(episodes!==undefined){
    try { eps = episodes ? JSON.parse(episodes) : eps; } catch(e){ return res.status(400).json({error:'episodes JSON invalid'}); }
  }
  const files = Array.isArray(req.files) ? req.files : [];
  const coverFile = files.find(f=>f.fieldname==='cover');
  const bannerFile = files.find(f=>f.fieldname==='banner');
  const loginBannerFile = files.find(f=>f.fieldname==='loginBanner');
  // video/thumb maps — apply onto eps by index, preserve existing if not replaced
  const videoMap = {};
  const thumbMap = {};
  files.forEach(f=>{
    const m = f.fieldname.match(/^episodeVideo[_-]?(\d+)$/);
    if(m) videoMap[parseInt(m[1],10)] = '/uploads/'+f.filename;
    const mt = f.fieldname.match(/^episodeThumb[_-]?(\d+)$/);
    if(mt) thumbMap[parseInt(mt[1],10)] = '/uploads/'+f.filename;
    if(f.fieldname==='videos'||f.fieldname==='video'){
      const k = Object.keys(videoMap).length;
      videoMap[k]='/uploads/'+f.filename;
    }
  });
  // if episodes were passed as JSON, merge video/thumb onto them; else patch existing eps
  if(episodes!==undefined){
    eps = eps.map((e,i)=>({
      num: e.num || i+1,
      title: e.title || `Episode ${i+1}`,
      duration: e.duration || '24:00',
      thumb: thumbMap[i] || e.thumb || cur.cover,
      video: videoMap[i] !== undefined ? videoMap[i] : (e.video || (cur.episodes[i]?.video||''))
    }));
  } else {
    // no episodes JSON — only patch video/thumb on existing rows if files provided
    Object.keys(videoMap).forEach(k=>{
      const i=parseInt(k,10);
      if(eps[i]) eps[i].video = videoMap[k];
    });
    Object.keys(thumbMap).forEach(k=>{
      const i=parseInt(k,10);
      if(eps[i]) eps[i].thumb = thumbMap[k];
    });
  }
  const coverUrl = coverFile ? '/uploads/'+coverFile.filename : (req.body.coverUrl !== undefined ? (req.body.coverUrl || cur.cover) : cur.cover);
  const bannerUrl = bannerFile ? '/uploads/'+bannerFile.filename : (req.body.bannerUrl !== undefined ? (req.body.bannerUrl || cur.banner) : cur.banner);
  const loginBanner = loginBannerFile ? '/uploads/'+loginBannerFile.filename : (req.body.loginBannerUrl !== undefined ? (req.body.loginBannerUrl || '') : (cur.loginBanner||''));
  // ensure thumbs fallback to coverUrl after cover update
  eps = eps.map((e,i)=>({num:e.num||i+1, title:e.title||`Episode ${i+1}`, duration:e.duration||'24:00', thumb:e.thumb||coverUrl, video:e.video||''}));
  const updated = {
    ...cur,
    title: title!==undefined && title!=='' ? title : cur.title,
    genre: genre!==undefined && genre!=='' ? genre : cur.genre,
    desc: desc!==undefined && desc!=='' ? desc : cur.desc,
    rating: rating!==undefined && rating!=='' ? rating : cur.rating,
    year: year!==undefined && year!=='' ? year : cur.year,
    cover: coverUrl,
    banner: bannerUrl,
    loginBanner: loginBanner,
    languages: (languages!==undefined ? (parseLangs(languages)||cur.languages) : cur.languages) || ['Japanese','English'],
    episodes: eps.length? eps : cur.episodes,
    views: req.body.views!==undefined ? Math.max(0, parseInt(req.body.views)||0) : (cur.views||0),
    trending: req.body.trending!==undefined ? (req.body.trending==='true'||req.body.trending===true) : !!(cur.trending)
  };
  animes[idx]=updated;
  writeAnimes(animes);
  res.json(updated);
});

// auth + login history
app.post('/api/login', (req,res)=>{
  const {username, password, role, provider, email, name, picture} = req.body;
  if(!username) return res.status(400).json({error:'missing'});
  try{
    const logs = readLogins();
    logs.unshift({
      id: Date.now().toString(),
      time: new Date().toISOString(),
      username: username || email || name || 'unknown',
      email: email || username || '',
      name: name || username || '',
      role: role||'user',
      provider: provider||'local',
      ip: (req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || '').toString()
    });
    if(logs.length>500) logs.length=500;
    writeLogins(logs);
  }catch(e){}
  res.json({username, role: role||'user', token:'demo-'+Date.now()});
});

app.get('/api/logins', (req,res)=>{
  res.json(readLogins());
});

app.delete('/api/logins', (req,res)=>{
  writeLogins([]);
  res.json({ok:true});
});

// Analytics API endpoints
app.get('/api/analytics/summary', async (req, res) => {
  try {
    const days = parseInt(req.query.days) || 30;
    const animes = await readAnimes();
    const logins = readLogins();
    
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const recentLogins = logins.filter(l => new Date(l.time).getTime() >= cutoff);
    
    // Total views
    const totalViews = animes.reduce((sum, a) => sum + (a.views || 0), 0);
    const totalAnimes = animes.length;
    const totalEpisodes = animes.reduce((sum, a) => sum + (a.episodes?.length || 0), 0);
    const totalUsers = new Set(logins.map(l => l.email || l.username)).size;
    const recentUsers = new Set(recentLogins.map(l => l.email || l.username)).size;
    
    // Top anime by views
    const topAnime = [...animes]
      .sort((a, b) => (b.views || 0) - (a.views || 0))
      .slice(0, 10)
      .map(a => ({ id: a.id, title: a.title, views: a.views || 0, cover: a.cover }));
    
    // Daily views (simulated from login activity)
    const dailyViews = {};
    recentLogins.forEach(l => {
      const day = new Date(l.time).toISOString().split('T')[0];
      dailyViews[day] = (dailyViews[day] || 0) + 1;
    });
    const dailyViewsArray = Object.entries(dailyViews)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, count]) => ({ date, views: count }));
    
    // User activity
    const userActivity = recentLogins.slice(0, 20).map(l => ({
      name: l.name || l.username,
      email: l.email,
      role: l.role,
      provider: l.provider,
      time: l.time,
      ip: l.ip
    }));
    
    // Genre distribution
    const genreCount = {};
    animes.forEach(a => {
      const genres = a.genre?.split(' • ') || [];
      genres.forEach(g => { genreCount[g] = (genreCount[g] || 0) + 1; });
    });
    const genreDistribution = Object.entries(genreCount)
      .sort(([,a], [,b]) => b - a)
      .map(([genre, count]) => ({ genre, count }));
    
    res.json({
      period: days,
      totals: { totalViews, totalAnimes, totalEpisodes, totalUsers, recentUsers },
      topAnime,
      dailyViews: dailyViewsArray,
      userActivity,
      genreDistribution
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Export analytics as CSV
app.get('/api/analytics/export', async (req, res) => {
  try {
    const days = parseInt(req.query.days) || 30;
    const animes = await readAnimes();
    
    const rows = [
      ['Title', 'Genre', 'Year', 'Rating', 'Views', 'Episodes', 'Trending', 'ID']
    ];
    animes.forEach(a => {
      rows.push([
        a.title, a.genre, a.year, a.rating, a.views || 0,
        a.episodes?.length || 0, a.trending ? 'Yes' : 'No', a.id
      ]);
    });
    
    const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="anime-analytics-${new Date().toISOString().split('T')[0]}.csv"`);
    res.send(csv);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.use((req,res,next)=>{
  if(req.path.startsWith('/api/')) return res.status(404).json({error:'not found: '+req.originalUrl});
  next();
});



app.listen(PORT, '0.0.0.0', ()=>console.log(`ANIME STREAM on http://localhost:${PORT} — storage: Neon Postgres + Archive.org`));
// trigger redeploy
