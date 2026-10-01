import express from 'express';
import cors from 'cors';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// AniList GraphQL client
const ANILIST_URL = 'https://graphql.anilist.co';

async function anilistQuery(query, variables = {}) {
  const res = await fetch(ANILIST_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ query, variables })
  });
  const data = await res.json();
  if (data.errors) throw new Error(data.errors.map(e => e.message).join('; '));
  return data.data;
}

const SEARCH_ANIME_QUERY = `
  query ($search: String, $page: Int, $perPage: Int) {
    Page(page: $page, perPage: $perPage) {
      pageInfo { total, hasNextPage }
      media(search: $search, type: ANIME, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
        id
        title { romaji english native }
        coverImage { extraLarge large }
        bannerImage
        description
        season
        seasonYear
        episodes
        duration
        format
        genres
        averageScore
        popularity
        studios { nodes { name } }
        airingSchedule(notYetAired: true, perPage: 1) { edges { node { episode, airingAt } } }
        externalLinks { site, url }
      }
    }
  }
`;

const GET_ANIME_QUERY = `
  query ($id: Int) {
    Media(id: $id, type: ANIME) {
      id
      title { romaji english native }
      coverImage { extraLarge large }
      bannerImage
      description
      season
      seasonYear
      episodes
      duration
      format
      genres
      averageScore
      popularity
      studios { nodes { name } }
      airingSchedule { edges { node { episode, airingAt } } }
      externalLinks { site, url }
      characters(perPage: 10, sort: [ROLE, RELEVANCE]) {
        edges {
          node { name { full }, image { large } }
          voiceActors(language: JAPANESE) { name { full }, language, image { large } }
        }
      }
    }
  }
`;

function mapAniListToLocal(media) {
  const title = media.title.english || media.title.romaji || media.title.native;
  const desc = media.description ? media.description.replace(/<[^>]+>/g, '').slice(0, 500) : 'No description';
  const genres = media.genres ? media.genres.join(' • ') : 'Action';
  const year = media.seasonYear ? String(media.seasonYear) : '2024';
  const rating = media.averageScore ? (media.averageScore / 10).toFixed(1) : '8.5';
  const cover = media.coverImage?.extraLarge || media.coverImage?.large || 'https://images.unsplash.com/photo-1578662996442-48f60103fc96?w=600&q=80';
  const banner = media.bannerImage || cover;
  
  // Build episode list from airing schedule or total count
  let episodes = [];
  if (media.airingSchedule?.edges?.length) {
    episodes = media.airingSchedule.edges.map(e => ({
      num: e.node.episode,
      title: `Episode ${e.node.episode}`,
      duration: '24:00',
      airDate: new Date(e.node.airingAt * 1000).toISOString().split('T')[0],
      video: ''
    }));
  } else if (media.episodes) {
    // Fallback: create placeholder episodes
    const epCount = Math.min(media.episodes, 50);
    episodes = Array.from({length: epCount}, (_, i) => ({
      num: i + 1,
      title: `Episode ${i + 1}`,
      duration: '24:00',
      video: ''
    }));
  } else {
    episodes = [{num: 1, title: 'Episode 1', duration: '24:00', video: ''}];
  }
  
  // Determine seasons from format/episodes
  let seasonCount = 1;
  if (media.format === 'TV' && media.episodes > 13) seasonCount = 2;
  if (media.format === 'TV' && media.episodes > 26) seasonCount = 3;
  if (media.format === 'TV' && media.episodes > 50) seasonCount = 4;
  
  // Assign season numbers to episodes
  episodes = episodes.map((ep, i) => ({
    ...ep,
    season: Math.min(Math.floor(i / 12) + 1, seasonCount)
  }));
  
  return {
    id: Date.now().toString(), // local ID
    anilistId: media.id,
    title,
    genre: genres,
    desc,
    rating,
    year,
    cover,
    banner,
    languages: ['Japanese', 'English'],
    episodes,
    views: 0,
    trending: false,
    anilistData: {
      format: media.format,
      studios: media.studios?.nodes?.map(s => s.name) || [],
      externalLinks: media.externalLinks || [],
      popularity: media.popularity
    }
  };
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

function readAnimes(){
  try { return JSON.parse(fs.readFileSync(DATA_FILE,'utf8')); } catch(e){ return []; }
}
function writeAnimes(a){ fs.writeFileSync(DATA_FILE, JSON.stringify(a,null,2)); }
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
if(readAnimes().length===0){
  const seed = [
    {id:'1', title:'Demon Slayer: Hashira Training', genre:'Action • Fantasy', desc:'Tanjiro and the Hashira begin intense training for the final battle.', cover:'https://images.unsplash.com/photo-1578662996442-48f60103fc96?w=600&q=80', banner:'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=1200&q=80', rating:'9.1', year:'2024', languages:['Japanese','English'], episodes:[{num:1,title:'To Defeat Muzan', duration:'24:10', thumb:'https://images.unsplash.com/photo-1534447677768-be436bb09401?w=400&q=80'},{num:2,title:'Water Hashira Giyu', duration:'23:45', thumb:'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=400&q=80'}]},
    {id:'2', title:'Jujutsu Kaisen S2', genre:'Action • Supernatural', desc:'Gojo\'s past and the Shibuya Incident unfold.', cover:'https://images.unsplash.com/photo-1612036782180-6f0b6cd846fe?w=600&q=80', banner:'https://images.unsplash.com/photo-1601850494422-3cf14624b519?w=1200&q=80', rating:'9.3', year:'2023', languages:['Japanese','English','Hindi'], episodes:[{num:1,title:'Hidden Inventory', duration:'24:00', thumb:'https://images.unsplash.com/photo-1612036782180-6f0b6cd846fe?w=400&q=80'}]},
    {id:'3', title:'Attack on Titan: The Final', genre:'Action • Drama', desc:'Eren\'s rumbling threatens the world.', cover:'https://images.unsplash.com/photo-1608346128025-1896b97a6fa7?w=600&q=80', banner:'https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=1200&q=80', rating:'9.4', year:'2023', languages:['Japanese','English'], episodes:[{num:1,title:'The Dawn', duration:'25:12', thumb:'https://images.unsplash.com/photo-1581833971358-2c8b550f87b3?w=400&q=80'}]},
    {id:'4', title:'One Piece: Egghead', genre:'Adventure • Fantasy', desc:'Straw Hats arrive at the futuristic Egghead Island.', cover:'https://images.unsplash.com/photo-1541560052-77ec1bbc09f7?w=600&q=80', banner:'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=1200&q=80', rating:'9.0', year:'2024', languages:['Japanese','English'], episodes:[{num:1,title:'Egghead Arrival', duration:'24:30', thumb:'https://images.unsplash.com/photo-1541560052-77ec1bbc09f7?w=400&q=80'}]},
    {id:'5', title:'Solo Leveling', genre:'Action • Isekai', desc:'The weakest hunter becomes the strongest.', cover:'https://images.unsplash.com/photo-1511512578047-dfb367046420?w=600&q=80', banner:'https://images.unsplash.com/photo-1534447677768-be436bb09401?w=1200&q=80', rating:'8.9', year:'2024', languages:['Japanese','English','Hindi'], episodes:[{num:1,title:'I\'m E Rank', duration:'23:50', thumb:'https://images.unsplash.com/photo-1511512578047-dfb367046420?w=400&q=80'}]},
    {id:'6', title:'Frieren: Beyond Journey', genre:'Adventure • Fantasy', desc:"An elf mage reflects after the hero's journey ends.", cover:'https://images.unsplash.com/photo-1578662996442-48f60103fc96?w=600&q=80', banner:'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=1200&q=80', rating:'9.2', year:'2023', languages:['Japanese','English'], episodes:[{num:1,title:"The Journey's End", duration:'24:20', thumb:'https://images.unsplash.com/photo-1578662996442-48f60103fc96?w=400&q=80'}]},
  ];
  writeAnimes(seed);
} else {
  // migrate old records to add views + trending
  let arr=readAnimes(); let changed=false;
  arr=arr.map(a=>{
    let c=false;
    if(!a.languages || !Array.isArray(a.languages) || !a.languages.length){ a={...a, languages:['Japanese','English']}; c=true; }
    if(a.views===undefined){ a={...a, views: 0}; c=true; }
    if(a.trending===undefined){ a={...a, trending: false}; c=true; }
    if(c){ changed=true; return a; }
    return a;
  });
  if(changed) writeAnimes(arr);
}

// — views / trending —
app.get('/api/animes', (req,res)=>{
  let list=readAnimes();
  const sort=req.query.sort;
  if(sort==='trending'){
    list=[...list].sort((a,b)=> (b.trending?1:0)-(a.trending?1:0) || (b.views||0)-(a.views||0));
  }
  res.json(list);
});

// increment view count (called when a user opens the detail or plays an episode)
app.post('/api/animes/:id/view', (req,res)=>{
  let arr=readAnimes();
  const idx=arr.findIndex(x=>x.id===req.params.id);
  if(idx===-1) return res.status(404).json({error:'not found'});
  arr[idx].views = (arr[idx].views||0)+1;
  writeAnimes(arr);
  res.json({id: arr[idx].id, views: arr[idx].views});
});

app.get('/api/animes/:id', (req,res)=>{
  const a = readAnimes().find(x=>x.id===req.params.id);
  if(!a) return res.status(404).json({error:'not found'});
  res.json(a);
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
// --- AniList Integration ---
// Search AniList
app.get('/api/anilist/search', async (req, res) => {
  console.log('[DEBUG] AniList search hit:', req.query, req.path);
  const { q, page = 1, perPage = 10 } = req.query;
  if (!q) return res.status(400).json({ error: 'Query required' });
  try {
    const data = await anilistQuery(SEARCH_ANIME_QUERY, { search: q, page: parseInt(page), perPage: parseInt(perPage) });
    res.json(data.Page.media.map(mapAniListToLocal));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Get AniList details by ID
app.get('/api/anilist/:id', async (req, res) => {
  try {
    const data = await anilistQuery(GET_ANIME_QUERY, { id: parseInt(req.params.id) });
    if (!data.Media) return res.status(404).json({ error: 'Not found' });
    res.json(mapAniListToLocal(data.Media));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Import from AniList -> create local entry
app.post('/api/anilist/import', async (req, res) => {
  const { anilistId } = req.body;
  if (!anilistId) return res.status(400).json({ error: 'anilistId required' });
  try {
    const data = await anilistQuery(GET_ANIME_QUERY, { id: parseInt(anilistId) });
    if (!data.Media) return res.status(404).json({ error: 'Not found' });
    const anime = mapAniListToLocal(data.Media);
    const animes = readAnimes();
    // Check if already imported
    const existing = animes.find(a => a.anilistId === data.Media.id);
    if (existing) return res.status(409).json({ error: 'Already imported', anime: existing });
    animes.unshift(anime);
    writeAnimes(animes);
    res.json(anime);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Sync episode airing schedule
app.post('/api/anilist/sync/:localId', async (req, res) => {
  try {
    const animes = readAnimes();
    const idx = animes.findIndex(a => a.id === req.params.localId);
    if (idx === -1) return res.status(404).json({ error: 'Not found locally' });
    const localAnime = animes[idx];
    if (!localAnime.anilistId) return res.status(400).json({ error: 'Not imported from AniList' });
    
    const data = await anilistQuery(GET_ANIME_QUERY, { id: localAnime.anilistId });
    if (!data.Media) return res.status(404).json({ error: 'Not found on AniList' });
    const mapped = mapAniListToLocal(data.Media);
    animes[idx].episodes = mapped.episodes;
    animes[idx].anilistData = mapped.anilistData;
    writeAnimes(animes);
    res.json(animes[idx]);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// upload anime (admin) — now supports mp4 video uploads per episode
app.post('/api/animes', upload.any(), (req,res)=>{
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
  const animes = readAnimes();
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
  writeAnimes(animes);
  res.json(item);
});

app.delete('/api/animes/:id', (req,res)=>{
  let a = readAnimes();
  a = a.filter(x=>x.id!==req.params.id);
  writeAnimes(a);
  res.json({ok:true});
});

// edit anime (admin)
app.put('/api/animes/:id', upload.any(), (req,res)=>{
  const animes = readAnimes();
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

app.use((req,res,next)=>{
  if(req.path.startsWith('/api/')) return res.status(404).json({error:'not found: '+req.originalUrl});
  next();
});



app.listen(PORT, '0.0.0.0', ()=>console.log(`ANIME STREAM on http://localhost:${PORT} — storage: local disk`));
