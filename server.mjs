import {createServer} from 'node:http';
import {randomBytes,createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {mkdirSync,readFileSync,statSync,rmSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {networkInterfaces,tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {createQuota,visitorOf} from './limits.mjs';
import {create,change,view,phase,requireThat,THEMES,inferTheme} from './gathering.mjs';

const root = new URL('./',import.meta.url);
const dbPath = process.env.MEET_DB || fileURLToPath(new URL('data/gatherings.db',root));
if(dbPath !== ':memory:') mkdirSync(dirname(dbPath),{recursive:true});
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS gatherings (id TEXT PRIMARY KEY, creation TEXT UNIQUE, content TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0)');
// secure_delete zeroes freed space in the database file; the write-ahead log still holds old copies
// of every changed page until it is checkpointed and truncated.
const eraseOldPages = () => db.exec('PRAGMA wal_checkpoint(TRUNCATE)');

const cols = new Set(db.prepare('PRAGMA table_info(gatherings)').all().map(c=>c.name));
if(!cols.has('created_at')) db.exec('ALTER TABLE gatherings ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0');
if(!cols.has('updated_at')) db.exec('ALTER TABLE gatherings ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0');
db.exec('CREATE INDEX IF NOT EXISTS idx_gatherings_created_at ON gatherings(created_at DESC); CREATE INDEX IF NOT EXISTS idx_gatherings_updated_at ON gatherings(updated_at DESC);');

const legacyRows = db.prepare('SELECT id, content FROM gatherings WHERE created_at = 0').all();
if(legacyRows.length){
  const backfill = db.prepare('UPDATE gatherings SET created_at=?, updated_at=? WHERE id=?');
  const bootNow = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    for(const row of legacyRows){
      let ts = bootNow;
      try {
        const g = JSON.parse(row.content);
        const times = [...(g.times||[]), g.deadline].filter(Number.isFinite);
        if(times.length) ts = Math.min(bootNow, Math.min(...times));
      } catch {}
      backfill.run(ts, ts, row.id);
    }
    db.exec('COMMIT');
  } catch(e){db.exec('ROLLBACK');throw e;}
}
// A run that stopped without closing the database leaves its write-ahead log behind.
eraseOldPages();

const ping = db.prepare('SELECT 1 AS ok');
const insert = db.prepare('INSERT INTO gatherings (id, creation, content, created_at, updated_at) VALUES (?,?,?,?,?)');
const lookup = db.prepare('SELECT content, created_at, updated_at FROM gatherings WHERE id=?');
const byCreation = db.prepare('SELECT id FROM gatherings WHERE creation=?');
const update = db.prepare('UPDATE gatherings SET content=?, updated_at=? WHERE id=?');
const listAll = db.prepare('SELECT id, content, created_at, updated_at FROM gatherings ORDER BY created_at DESC, rowid DESC');
const deleteById = db.prepare('DELETE FROM gatherings WHERE id=?');

const themeImages = {
  food:'/hotpot.jpg',
  cafe:'/cafe.jpg',
  drinks:'/drinks.jpg',
  games:'/games.jpg',
  outdoors:'/outdoors.jpg'
};
const files = {
  '/':'index.html',
  '/style.css':'style.css',
  '/app.mjs':'app.mjs',
  '/home-ad.js':'home-ad.js',
  '/hotpot.jpg':'hotpot.jpg',
  '/cafe.jpg':'cafe.jpg',
  '/drinks.jpg':'drinks.jpg',
  '/games.jpg':'games.jpg',
  '/outdoors.jpg':'outdoors.jpg',
  ...Object.fromEntries(Object.values(themeImages).flatMap(path=>['.webp','-s.webp'].map(end=>path.replace('.jpg',end))).map(path=>[path,path.slice(1)])),
  '/brad.jpg':'brad.jpg',
  '/og.jpg':'og.jpg',
  '/icon-192.png':'icon-192.png',
  '/favicon.ico':'favicon.ico',
  '/indexnow.txt':'indexnow.txt'
};
// Indexable pages and the day their copy last changed. Update the date when the text changes.
const pages = {'/':'2026-12-24','/guide':'2026-12-25'};
const adminFiles = {'/admin':'admin.html','/admin.mjs':'admin.mjs'};
const mime = {html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',mjs:'text/javascript; charset=utf-8',js:'text/javascript; charset=utf-8',jpg:'image/jpeg',webp:'image/webp',png:'image/png',ico:'image/x-icon',txt:'text/plain; charset=utf-8'};
function loadAsset(name){
  const buf = readFileSync(new URL('public/'+name,root));
  return {buf,type:mime[name.split('.').pop()],etag:'"'+createHash('sha1').update(buf).digest('hex').slice(0,16)+'"'};
}
const assets = new Map([...Object.values(files),...Object.values(adminFiles)].map(name=>[name,loadAsset(name)]));
const htmlTemplate = assets.get('index.html').buf.toString('utf8');
// The guide reuses the home page's anonymous counter and its notice, so there is one copy to maintain.
const guideTemplate = readFileSync(new URL('public/guide.html',root),'utf8')
  .replace('__STATS__',()=>/<!-- brad-stats -->[\s\S]*<!-- end-stats -->/.exec(htmlTemplate)[0]);
// One AdSense unit, on the public guide only. Without a unit number no ad markup is sent at all.
const adSlot = /^\d{6,}$/.test(process.env.AD_SLOT||'') ? process.env.AD_SLOT : '';
const guideWithAd = guideTemplate.replace(/<!--\/?ad-->/g,'').replace('__SLOT__',adSlot);
const guidePlain = guideTemplate.replace(/<!--ad-->[\s\S]*?<!--\/ad-->/g,'');
const notFound = '<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>找不到這個頁面｜下次就約這天</title><link rel="stylesheet" href="/style.css"><main class="guide"><h1>找不到這個頁面</h1><p>連結可能打錯了。</p><p><a class="primary" href="/">回首頁</a></p></main></html>';
const twDate = new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',month:'numeric',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const escHtml = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const idPattern = /^[a-f0-9]{32}$/;
const gidPattern = /^[a-f0-9]{16}$/;
const localIP = Object.values(networkInterfaces()).flat().find(v=>v.family==='IPv4' && !v.internal)?.address;
const publicOrigin = (process.env.PUBLIC_ORIGIN||'').trim().replace(/\/+$/,'');
const adminToken = (process.env.ADMIN_TOKEN||'').trim();
const adminTokenDigest = adminToken ? createHash('sha256').update(adminToken).digest() : null;
const adminSecret = adminToken ? createHash('sha256').update(randomBytes(32)).update(adminToken).digest() : null;
const loginFailures = new Map();
const allFailures = {count:0,resetAt:0}; // 換很多位址猜密碼時，全部加起來也有上限
// 上限遠高於一般聚會，用來擋住有人灌資料。
const createQuotaFor = createQuota(60,3600000);
const writeQuotaFor = createQuota(600,600000);
const subscribers = new Map();

setInterval(()=>{
  for(const set of subscribers.values()) for(const res of set) res.write(': ping\n\n');
  const cur = Date.now();
  for(const [ip,entry] of loginFailures) if(entry.resetAt <= cur) loginFailures.delete(ip);
},25000).unref();

function resolveTheme(g){
  return THEMES.includes(g.theme) ? g.theme : inferTheme(g.title, g.place);
}

function resolveOrigin(req){
  if(publicOrigin) return publicOrigin;
  const proto=(req.headers['x-forwarded-proto']||'http').split(',')[0].trim();
  const host=req.headers.host||('localhost:'+server.address().port);
  return proto+'://'+host;
}

function renderInvitePage(id, origin, creating) {
  let title = '下次就約這天｜免登入聚會約時間，人數到了自動成團';
  let desc = '免費、免登入的朋友聚會約時間工具。排 2～5 個候選時段、設定成團人數，朋友用同一條連結勾選有空的日子，第一個湊滿人的時段自動定案。';
  let imgPath = '/hotpot.jpg';
  if(id){
    const row = lookup.get(id);
    if(row){
      const g = JSON.parse(row.content);
      const now = Date.now();
      const status = phase(g,now);
      const host = g.members[0].name;
      const place = g.place || '地點待定';
      const noteSnippet = g.note ? ` · ${g.note.replace(/\s+/g,' ').slice(0,42)}` : '';
      imgPath = themeImages[resolveTheme(g)] || '/hotpot.jpg';
      if(status === 'open'){
        const counts = g.times.map((t,i)=>t>now ? g.members.filter(p=>p.picks.includes(i)).length : 0);
        const gap = Math.max(0,g.quorum - Math.max(0,...counts));
        title = `${host} 揪團：${g.title}（${g.quorum} 人成團）`;
        desc = `${place} · 候選 ${g.times.length} 個時段，最快差 ${gap} 人就成團！點開勾選你有空的時間${noteSnippet}`;
      } else if(status === 'confirmed'){
        const attending = g.members.filter(p=>p.attending).map(p=>p.name);
        title = `約好了！${g.title} · ${twDate.format(g.times[g.winner])}`;
        desc = `${place} · 出席 ${attending.length} 人：${attending.join('、')}${noteSnippet}`;
      } else if(status === 'expired'){
        title = `回覆截止 · ${g.title}（${host} 發起）`;
        desc = `${place} · 等待發起人確認最終日期${noteSnippet}`;
      } else {
        title = `已結束 · ${g.title}`;
        desc = '這一攤聚會邀約已結束。';
      }
    }
  }
  const home = !id;
  if(home) imgPath = '/og.jpg';
  let page = home ? htmlTemplate.replace(/<!--\/?home-only-->/g,'') : htmlTemplate.replace(/<!--home-only-->[\s\S]*?<!--\/home-only-->/g,'');
  // app.mjs draws these two pages itself. Leaving the home page in would download its big picture for nothing.
  if(id || creating) page = page.replace(/(<main id="main">)[\s\S]*?(<\/main>)/,(_,open,close)=>open+'<section class="inner"><p>'+(id?'正在讀取邀約…':'正在準備邀約單…')+'</p></section>'+close);
  // Invitations are private to whoever holds the link; only the home page is meant for search.
  return page
    .replaceAll('__TITLE__',()=>escHtml(title))
    .replaceAll('__DESC__',()=>escHtml(desc))
    .replaceAll('__IMAGE__',()=>escHtml(origin + imgPath))
    .replaceAll('__ROBOTS__',home ? 'index,follow,max-image-preview:large' : 'noindex')
    .replaceAll('__URL__',()=>escHtml(origin + (home ? '/' : '/g/' + id)))
    .replaceAll('__ORIGIN__',()=>escHtml(origin));
}

function publicText(path, origin) {
  if(path==='/robots.txt') return ['text/plain; charset=utf-8',`User-agent: *
Allow: /
Disallow: /admin
Disallow: /api/

Sitemap: ${origin}/sitemap.xml
`];
  if(path==='/sitemap.xml') return ['application/xml; charset=utf-8',`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${Object.entries(pages).map(([page,day])=>`  <url><loc>${origin}${page}</loc><lastmod>${day}</lastmod></url>`).join('\n')}
</urlset>
`];
  if(path==='/llms.txt') return ['text/plain; charset=utf-8',`# 下次就約這天

> 免費、免登入的朋友聚會約時間工具。發起人排出 2～5 個候選時段並設定成團人數，朋友用同一條連結勾選有空的日子，第一個湊滿人的時段自動定案。

## 重點

- 候選時段：2～5 個；成團門檻：2～99 人；發起人自動算進每個時段。
- 成團規則：送出回覆時結算，第一個達到門檻且尚未過期的時段定案；同時達標以發起人排的順序為準。
- 未達門檻：發起人可用現有人數定案、延後回覆期限或結束邀約。
- 成團後：未回覆者可追加出席，出席者可退出，定案日期不變；可加入行事曆、傳到 LINE。
- 使用方式：免註冊、免安裝，把連結貼到 LINE 群組即可回覆。
- 時區：所有時間以台灣時間（UTC+8）顯示。
- 隱私：邀約頁只給持有連結的人，不提供搜尋引擎收錄。
- 費用：免費。語言：繁體中文（台灣）。

## 頁面

- [首頁](${origin}/): 介紹、成團範例、常見問題
- [聚會約時間教學](${origin}/guide): 四種約時間方法比較、五個原則、成團人數建議、邀約訊息範本
- [開一攤](${origin}/?create): 建立新的聚會邀約

## 作者

- [Brad 又做了個東西](https://portaly.cc/bradmakeitagain): 作者的作品總覽
`];
  return null;
}

async function body(req, limit = 8192) {
  let bytes=0;
  const chunks=[];
  for await(const chunk of req){
    bytes+=chunk.length;
    requireThat(bytes<=limit,'內容太長',413);
    chunks.push(chunk);
  }
  try {
    const value=JSON.parse(Buffer.concat(chunks));
    if(value && typeof value==='object' && !Array.isArray(value)) return value;
  } catch {}
  requireThat(false,'無法讀取表單');
}

function parseCookies(header=''){
  const out={};
  for(const part of header.split(';')){
    const idx=part.indexOf('=');
    if(idx>0) out[part.slice(0,idx).trim()]=part.slice(idx+1).trim();
  }
  return out;
}

function signAdminSession(exp){
  const sig = createHmac('sha256',adminSecret).update(String(exp)).digest('hex');
  return `${exp}.${sig}`;
}

function isAdminAuthenticated(req){
  if(!adminToken) return false;
  const raw = parseCookies(req.headers.cookie||'').nh_admin;
  if(!raw) return false;
  const [expStr,sigHex] = raw.split('.');
  const exp = Number(expStr);
  if(!Number.isFinite(exp) || exp <= Date.now() || typeof sigHex !== 'string' || !/^[a-f0-9]{64}$/.test(sigHex)) return false;
  const expected = createHmac('sha256',adminSecret).update(expStr).digest();
  const actual = Buffer.from(sigHex,'hex');
  return expected.length === actual.length && timingSafeEqual(expected,actual);
}

function requireAdmin(req, mutating = false){
  requireThat(isAdminAuthenticated(req),'請先登入管理後台',401);
  if(mutating) requireThat(req.headers['x-admin-csrf']==='1','缺少安全驗證標頭',403);
}

function dbFileBytes(){
  if(dbPath === ':memory:') return 0;
  let total = 0;
  for(const suffix of ['','-wal','-shm']){
    try { total += statSync(dbPath+suffix).size; } catch {}
  }
  return total;
}

function summarizeRow(row, now){
  const g = JSON.parse(row.content);
  const status = phase(g,now);
  const counts = g.times.map((_,i)=>g.members.filter(p=>p.picks.includes(i)).length);
  const attendingCount = g.members.filter(p=>p.attending).length;
  return {
    id:row.id,
    title:g.title,
    place:g.place,
    note:g.note??'',
    theme:resolveTheme(g),
    status,
    quorum:g.quorum,
    host:g.members[0]?.name||'',
    memberCount:g.members.length,
    attendingCount,
    bestCount:Math.max(0,...counts),
    winnerTime:g.winner!==null ? g.times[g.winner] : null,
    deadline:g.deadline,
    latestSlot:Math.max(0,...g.times),
    createdAt:row.created_at,
    updatedAt:row.updated_at,
    g
  };
}

function dropSubscribers(id){
  const set = subscribers.get(id);
  if(!set) return;
  for(const client of set){
    try { client.write('data: deleted\n\n'); client.end(); } catch {}
  }
  subscribers.delete(id);
}

const server=createServer(async(req,res)=>{
  const send=(status,type,payload,extra={})=>{
    res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...extra});
    res.end(payload);
  };
  try {
    const reqUrl=new URL(req.url,'http://localhost');
    const path=reqUrl.pathname;
    // Link checkers and crawlers send HEAD; Node leaves the body out of the reply.
    if(req.method==='HEAD' && !path.startsWith('/api/')) req.method='GET';
    if(path==='/api/health' && req.method==='GET'){
      ping.get();
      return send(200,'application/json',JSON.stringify({ok:true}));
    }
    if(path==='/admin' || path==='/admin.mjs' || path.startsWith('/api/admin')){
      requireThat(adminToken,'找不到頁面',404);
      if(req.method==='GET' && Object.hasOwn(adminFiles,path)){
        const asset=assets.get(adminFiles[path]);
        return send(200,asset.type,asset.buf,{'X-Robots-Tag':'noindex, nofollow'});
      }
      if(path==='/api/admin/session' && req.method==='GET'){
        return send(200,'application/json',JSON.stringify({authenticated:isAdminAuthenticated(req)}));
      }
      if(path==='/api/admin/login' && req.method==='POST'){
        requireThat(req.headers['x-admin-csrf']==='1','缺少安全驗證標頭',403);
        const data = await body(req);
        // 從這裡到記下失敗次數之間沒有等待，同時送來的請求也會一個一個算。
        const ip = visitorOf(req);
        const now = Date.now();
        if(allFailures.resetAt <= now) Object.assign(allFailures,{count:0,resetAt:now+600000});
        const fail = loginFailures.get(ip);
        if((fail && fail.resetAt > now && fail.count >= 5) || allFailures.count >= 100){
          requireThat(false,'登入嘗試次數過多，請 10 分鐘後再試',429);
        }
        const candidate = typeof data.token === 'string' ? data.token.trim() : '';
        const candidateDigest = createHash('sha256').update(candidate).digest();
        if(!candidate || !timingSafeEqual(candidateDigest,adminTokenDigest)){
          const nextCount = (fail && fail.resetAt > now ? fail.count : 0) + 1;
          allFailures.count++;
          loginFailures.set(ip,{count:nextCount,resetAt:now+600000});
          requireThat(false,'管理密碼錯誤',401);
        }
        loginFailures.delete(ip);
        const exp = now + 12 * 3600000;
        const proto = (req.headers['x-forwarded-proto']||'').split(',')[0].trim();
        const secure = proto === 'https' ? '; Secure' : '';
        const cookie = `nh_admin=${signAdminSession(exp)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure}`;
        return send(200,'application/json',JSON.stringify({ok:true}),{'Set-Cookie':cookie});
      }
      if(path==='/api/admin/logout' && req.method==='POST'){
        requireThat(req.headers['x-admin-csrf']==='1','缺少安全驗證標頭',403);
        return send(200,'application/json',JSON.stringify({ok:true}),{'Set-Cookie':'nh_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'});
      }
      if(path==='/api/admin/overview' && req.method==='GET'){
        requireAdmin(req);
        const now = Date.now();
        const rows = listAll.all();
        const taipeiDayStart = Math.floor((now + 8 * 3600000) / 86400000) * 86400000 - 8 * 3600000;
        const weekAgo = now - 7 * 86400000;
        const byStatus = {open:0,confirmed:0,expired:0,closed:0};
        let todayCount = 0, weekCount = 0, totalMembers = 0, confirmedAttendees = 0;
        for(const row of rows){
          const item = summarizeRow(row,now);
          byStatus[item.status] = (byStatus[item.status]||0) + 1;
          if(row.created_at >= taipeiDayStart) todayCount++;
          if(row.created_at >= weekAgo) weekCount++;
          totalMembers += item.memberCount;
          if(item.status === 'confirmed') confirmedAttendees += item.attendingCount;
        }
        let sseConnections = 0;
        for(const set of subscribers.values()) sseConnections += set.size;
        const total = rows.length;
        return send(200,'application/json',JSON.stringify({
          now,
          total,
          todayCount,
          weekCount,
          byStatus,
          confirmRate:total ? Math.round((byStatus.confirmed / total) * 1000) / 10 : 0,
          totalMembers,
          avgConfirmedSize:byStatus.confirmed ? Math.round((confirmedAttendees / byStatus.confirmed) * 10) / 10 : 0,
          sseConnections,
          dbBytes:dbFileBytes()
        }));
      }
      if(path==='/api/admin/gatherings' && req.method==='GET'){
        requireAdmin(req);
        const now = Date.now();
        const statusFilter = reqUrl.searchParams.get('status') || 'all';
        const q = (reqUrl.searchParams.get('q') || '').trim().toLowerCase();
        const page = Math.max(1, Number.parseInt(reqUrl.searchParams.get('page')||'1',10) || 1);
        const limit = Math.min(100, Math.max(1, Number.parseInt(reqUrl.searchParams.get('limit')||'20',10) || 20));
        const filtered = [];
        for(const row of listAll.all()){
          const item = summarizeRow(row,now);
          if(statusFilter !== 'all' && item.status !== statusFilter) continue;
          if(q){
            const hay = [item.id,item.title,item.place,item.note,item.host,...item.g.members.map(m=>m.name)].join(' ').toLowerCase();
            if(!hay.includes(q)) continue;
          }
          const {g,...publicItem} = item;
          filtered.push(publicItem);
        }
        const start = (page - 1) * limit;
        return send(200,'application/json',JSON.stringify({
          now,
          total:filtered.length,
          page,
          limit,
          items:filtered.slice(start,start+limit)
        }));
      }
      const adminItemMatch = /^\/api\/admin\/gatherings\/([a-f0-9]{16})$/.exec(path);
      if(adminItemMatch && req.method==='GET'){
        requireAdmin(req);
        const gid = adminItemMatch[1];
        const row = lookup.get(gid);
        requireThat(row,'找不到該筆聚會',404);
        const now = Date.now();
        const item = summarizeRow({id:gid,...row},now);
        const {g,...summary} = item;
        return send(200,'application/json',JSON.stringify({
          ...summary,
          winner:g.winner,
          sseSubscribers:subscribers.get(gid)?.size || 0,
          slots:g.times.map((time,i)=>({time,names:g.members.filter(p=>p.picks.includes(i)).map(p=>p.name)})),
          attending:g.members.filter(p=>p.attending).map(p=>p.name),
          unavailable:g.members.filter(p=>p.picks.length===0 && !p.attending).map(p=>p.name),
          members:g.members.map((m,i)=>({name:m.name,isHost:i===0 || m.key===g.owner,picks:m.picks,attending:m.attending}))
        }));
      }
      if(adminItemMatch && req.method==='DELETE'){
        requireAdmin(req,true);
        const gid = adminItemMatch[1];
        db.exec('BEGIN IMMEDIATE');
        try {
          const info = deleteById.run(gid);
          requireThat(info.changes > 0,'找不到該筆聚會',404);
          db.exec('COMMIT');
        } catch(e){db.exec('ROLLBACK');throw e;}
        eraseOldPages();
        dropSubscribers(gid);
        return send(200,'application/json',JSON.stringify({ok:true,deleted:gid}));
      }
      if(path==='/api/admin/cleanup' && req.method==='POST'){
        requireAdmin(req,true);
        const data = await body(req);
        const days = Number(data.days ?? 30);
        requireThat(Number.isInteger(days) && days >= 0 && days <= 3650,'天數範圍需為 0～3650 天');
        const includeConfirmed = Boolean(data.includeConfirmed);
        const dryRun = data.dryRun !== false;
        const now = Date.now();
        const cutoff = now - days * 86400000;
        const matched = [];
        for(const row of listAll.all()){
          const item = summarizeRow(row,now);
          const eligibleStatus = item.status === 'closed' || item.status === 'expired' || (includeConfirmed && item.status === 'confirmed' && item.winnerTime !== null && item.winnerTime <= now);
          if(!eligibleStatus) continue;
          const lastActivity = Math.max(item.updatedAt, item.latestSlot);
          if(lastActivity <= cutoff){
            const {g,...summary} = item;
            matched.push(summary);
          }
        }
        if(dryRun){
          return send(200,'application/json',JSON.stringify({dryRun:true,count:matched.length,sample:matched.slice(0,10)}));
        }
        db.exec('BEGIN IMMEDIATE');
        try {
          for(const item of matched) deleteById.run(item.id);
          db.exec('COMMIT');
        } catch(e){db.exec('ROLLBACK');throw e;}
        eraseOldPages();
        for(const item of matched) dropSubscribers(item.id);
        return send(200,'application/json',JSON.stringify({dryRun:false,deletedCount:matched.length}));
      }
      if(path==='/api/admin/backup' && req.method==='GET'){
        requireAdmin(req);
        const tmpFile = join(tmpdir(),'hangout-backup-'+randomBytes(8).toString('hex')+'.db');
        try {
          db.exec("VACUUM INTO '"+tmpFile.replace(/'/g,"''")+"'");
          const buf = readFileSync(tmpFile);
          const stamp = new Date(Date.now()+8*3600000).toISOString().slice(0,16).replace(/[-:T]/g,'');
          return send(200,'application/octet-stream',buf,{
            'Content-Disposition':`attachment; filename="next-hangout-${stamp}.db"`
          });
        } finally {
          rmSync(tmpFile,{force:true});
        }
      }
      requireThat(false,'找不到頁面',404);
    }

    const inviteMatch=/^\/g\/([a-f0-9]{16})$/.exec(path);
    if(req.method==='GET' && (inviteMatch || path==='/')){
      return send(200,mime.html,renderInvitePage(inviteMatch?.[1],resolveOrigin(req),reqUrl.searchParams.has('create')),inviteMatch ? {'X-Robots-Tag':'noindex'} : {});
    }
    // Any query string means the plain page, so ads only ever appear on the one canonical address.
    if(req.method==='GET' && path==='/guide') return send(200,mime.html,(adSlot && req.url==='/guide' ? guideWithAd : guidePlain).replaceAll('__ORIGIN__',()=>escHtml(resolveOrigin(req))));
    const textFile = req.method==='GET' ? publicText(path,resolveOrigin(req)) : null;
    if(textFile) return send(200,textFile[0],textFile[1],{'Cache-Control':'public, max-age=3600'});
    if(req.method==='GET' && Object.hasOwn(files,path)){
      const asset=assets.get(files[path]);
      if(req.headers['if-none-match']===asset.etag){
        res.writeHead(304,{'ETag':asset.etag,'Cache-Control':'public, max-age=60, must-revalidate'});
        return res.end();
      }
      const cache=asset.type.startsWith('image/') ? 'public, max-age=86400' : 'public, max-age=60, must-revalidate';
      return send(200,asset.type,asset.buf,{'ETag':asset.etag,'Cache-Control':cache});
    }
    if(req.method==='GET' && !path.startsWith('/api/')) return send(404,mime.html,notFound);
    if(path==='/api/recent' && req.method==='POST'){
      const data = await body(req,16384);
      const rawItems = Array.isArray(data.items) ? data.items.slice(0,20) : [];
      const now = Date.now();
      const items = [];
      const seen = new Set();
      for(const entry of rawItems){
        if(!entry || typeof entry !== 'object') continue;
        const gid = typeof entry.id === 'string' ? entry.id : '';
        if(!gidPattern.test(gid) || seen.has(gid)) continue;
        seen.add(gid);
        const row = lookup.get(gid);
        if(!row) continue;
        const g = JSON.parse(row.content);
        const token = typeof entry.token === 'string' ? entry.token : '';
        const key = idPattern.test(token) ? createHash('sha256').update(token).digest('hex') : '';
        const status = phase(g,now);
        const me = key ? g.members.find(p=>p.key===key) : null;
        const counts = g.times.map((t,i)=>t>now ? g.members.filter(p=>p.picks.includes(i)).length : 0);
        items.push({
          id:gid,
          title:g.title,
          place:g.place,
          theme:resolveTheme(g),
          status,
          quorum:g.quorum,
          host:g.members[0]?.name||'',
          isHost:Boolean(key && g.owner===key),
          replied:Boolean(me),
          attending:Boolean(me?.attending),
          attendingCount:g.members.filter(p=>p.attending).length,
          gap:Math.max(0,g.quorum - Math.max(0,...counts)),
          winnerTime:g.winner!==null ? g.times[g.winner] : null,
          deadline:g.deadline,
          updatedAt:row.updated_at
        });
      }
      return send(200,'application/json',JSON.stringify({now,items}));
    }
    const sseMatch=/^\/api\/g\/([a-f0-9]{16})\/events$/.exec(path);
    if(sseMatch && req.method==='GET'){
      const gid=sseMatch[1];
      requireThat(lookup.get(gid),'找不到邀約，請確認連結',404);
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});
      res.write(': ok\n\n');
      let set=subscribers.get(gid);
      if(!set){set=new Set();subscribers.set(gid,set);}
      set.add(res);
      req.on('close',()=>{set.delete(res);if(!set.size)subscribers.delete(gid);});
      return;
    }
    const match=/^\/api\/g(?:\/([a-f0-9]{16})(?:\/(vote|attend|extend|close|confirm|update))?)?$/.exec(path);
    requireThat(match,'找不到頁面',404);
    const [,id,action]=match;
    const credential=(req.headers.authorization||'').replace(/^Bearer /,'');
    const key=idPattern.test(credential)?createHash('sha256').update(credential).digest('hex'):'';
    const write=req.method==='POST';
    requireThat(write ? !id || action : req.method==='GET' && id && !action,'不支援的操作',405);
    if(write) requireThat(key,'無法辨認這台裝置',401);
    const data=write?await body(req):{};
    const now=Date.now();
    if(write) requireThat(writeQuotaFor(visitorOf(req),1,now),'這個網路送出太多次了，請十分鐘後再試',429);
    let result;
    db.exec('BEGIN '+(write?'IMMEDIATE':'DEFERRED'));
    try {
      if(!id){
        const existing=byCreation.get(key);
        if(existing) result=existing;
        else {
          requireThat(createQuotaFor(visitorOf(req),1,now),'這個網路一小時內開了太多攤，請晚點再試',429);
          const fresh=randomBytes(8).toString('hex');
          insert.run(fresh,key,JSON.stringify(create(data,key,now)),now,now);
          result={id:fresh};
        }
      } else {
        const row=lookup.get(id);
        requireThat(row,'找不到邀約，請確認連結',404);
        const gathering=JSON.parse(row.content);
        if(write){
          change(gathering,action,data,key,now);
          update.run(JSON.stringify(gathering),now,id);
        }
        result=view(gathering,key,now);
        if(localIP && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) result.lanOrigin='http://'+localIP+':'+server.address().port;
      }
      db.exec('COMMIT');
    } catch(e){db.exec('ROLLBACK');throw e;}
    if(write && id){
      // Renames and edits replace earlier text, which must not linger in old pages.
      eraseOldPages();
      const set=subscribers.get(id);
      if(set) for(const client of set) client.write('data: update\n\n');
    }
    send(200,'application/json',JSON.stringify(result));
  } catch(e){
    if(!e.status) console.error(e);
    send(e.status||500,'application/json',JSON.stringify({error:e.status?e.message:'暫時無法處理，請稍後再試'}));
  }
});

function shutdown(){
  for(const set of subscribers.values()){
    for(const client of set){ try { client.end(); } catch {} }
  }
  subscribers.clear();
  server.close(()=>{
    try { db.close(); } catch {}
    process.exit(0);
  });
  setTimeout(()=>process.exit(0),1500).unref();
}
process.on('SIGTERM',shutdown);
process.on('SIGINT',shutdown);

server.listen(Number(process.env.PORT||3226),process.env.HOST||'0.0.0.0',()=>{
  console.log('Local http://localhost:'+server.address().port);
  if(localIP) console.log('LAN http://'+localIP+':'+server.address().port);
});
