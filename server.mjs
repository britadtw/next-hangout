import {createServer} from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {mkdirSync,readFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {networkInterfaces} from 'node:os';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {create,change,view,phase,requireThat} from './gathering.mjs';

const root = new URL('./',import.meta.url);
const dbPath = process.env.MEET_DB || fileURLToPath(new URL('data/gatherings.db',root));
if(dbPath !== ':memory:') mkdirSync(dirname(dbPath),{recursive:true});
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS gatherings (id TEXT PRIMARY KEY, creation TEXT UNIQUE, content TEXT NOT NULL)');
const ping = db.prepare('SELECT 1 AS ok');
const insert = db.prepare('INSERT INTO gatherings VALUES (?,?,?)');
const lookup = db.prepare('SELECT content FROM gatherings WHERE id=?');
const byCreation = db.prepare('SELECT id FROM gatherings WHERE creation=?');
const update = db.prepare('UPDATE gatherings SET content=? WHERE id=?');

const files = {'/':'index.html','/style.css':'style.css','/app.mjs':'app.mjs','/hotpot.jpg':'hotpot.jpg','/brad.jpg':'brad.jpg'};
const mime = {html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',mjs:'text/javascript; charset=utf-8',jpg:'image/jpeg'};
const assets = new Map(Object.values(files).map(name=>{
  const buf = readFileSync(new URL('public/'+name,root));
  return [name,{buf,type:mime[name.split('.').pop()],etag:'"'+createHash('sha1').update(buf).digest('hex').slice(0,16)+'"'}];
}));
const htmlTemplate = assets.get('index.html').buf.toString('utf8');
const twDate = new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',month:'numeric',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const escHtml = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const idPattern = /^[a-f0-9]{32}$/;
const localIP = Object.values(networkInterfaces()).flat().find(v=>v.family==='IPv4' && !v.internal)?.address;
const subscribers = new Map();

setInterval(()=>{
  for(const set of subscribers.values()) for(const res of set) res.write(': ping\n\n');
},25000).unref();

function renderInvitePage(id, origin) {
  let title = '下次就約這天 · 朋友揪團';
  let desc = '免登入的朋友聚會日期投票。丟幾個你有空的日子給朋友，人湊齊了，這一攤就約好了。';
  if(id){
    const row = lookup.get(id);
    if(row){
      const g = JSON.parse(row.content);
      const now = Date.now();
      const status = phase(g,now);
      const host = g.members[0].name;
      const place = g.place || '地點待定';
      if(status === 'open'){
        const counts = g.times.map((t,i)=>t>now ? g.members.filter(p=>p.picks.includes(i)).length : 0);
        const gap = Math.max(0,g.quorum - Math.max(0,...counts));
        title = `${host} 揪團：${g.title}（${g.quorum} 人成團）`;
        desc = `${place} · 候選 ${g.times.length} 個時段，最快差 ${gap} 人就成團！點開勾選你有空的時間。`;
      } else if(status === 'confirmed'){
        const attending = g.members.filter(p=>p.attending).map(p=>p.name);
        title = `約好了！${g.title} · ${twDate.format(g.times[g.winner])}`;
        desc = `${place} · 出席 ${attending.length} 人：${attending.join('、')}`;
      } else if(status === 'expired'){
        title = `回覆截止 · ${g.title}（${host} 發起）`;
        desc = `${place} · 等待發起人確認最終日期`;
      } else {
        title = `已結束 · ${g.title}`;
        desc = '這一攤聚會邀約已結束。';
      }
    }
  }
  const safeTitle = escHtml(title);
  const safeDesc = escHtml(desc);
  const safeImg = escHtml(origin + '/hotpot.jpg');
  return htmlTemplate
    .replace('<title>下次就約這天 · 朋友揪團</title>',`<title>${safeTitle}</title>`)
    .replace('content="下次就約這天 · 朋友揪團"',`content="${safeTitle}"`)
    .replace('content="免登入的朋友聚會日期投票。丟幾個你有空的日子給朋友，人湊齊了，這一攤就約好了。"',`content="${safeDesc}"`)
    .replace('content="/hotpot.jpg"',`content="${safeImg}"`);
}

async function body(req) {
  let bytes=0;
  const chunks=[];
  for await(const chunk of req){
    bytes+=chunk.length;
    requireThat(bytes<=8192,'內容太長',413);
    chunks.push(chunk);
  }
  try {
    const value=JSON.parse(Buffer.concat(chunks));
    if(value && typeof value==='object' && !Array.isArray(value)) return value;
  } catch {}
  requireThat(false,'無法讀取表單');
}

const server=createServer(async(req,res)=>{
  const send=(status,type,payload,extra={})=>{
    res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...extra});
    res.end(payload);
  };
  try {
    const path=new URL(req.url,'http://localhost').pathname;
    if(path==='/api/health' && req.method==='GET'){
      ping.get();
      return send(200,'application/json',JSON.stringify({ok:true}));
    }
    const inviteMatch=/^\/g\/([a-f0-9]{16})$/.exec(path);
    if(req.method==='GET' && (inviteMatch || path==='/')){
      const proto=(req.headers['x-forwarded-proto']||'http').split(',')[0].trim();
      const host=req.headers.host||('localhost:'+server.address().port);
      return send(200,mime.html,renderInvitePage(inviteMatch?.[1],proto+'://'+host));
    }
    if(req.method==='GET' && Object.hasOwn(files,path)){
      const asset=assets.get(files[path]);
      if(req.headers['if-none-match']===asset.etag){
        res.writeHead(304,{'ETag':asset.etag,'Cache-Control':'public, max-age=60, must-revalidate'});
        return res.end();
      }
      return send(200,asset.type,asset.buf,{'ETag':asset.etag,'Cache-Control':'public, max-age=60, must-revalidate'});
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
    let result;
    db.exec('BEGIN '+(write?'IMMEDIATE':'DEFERRED'));
    try {
      if(!id){
        const existing=byCreation.get(key);
        if(existing) result=existing;
        else {
          const fresh=randomBytes(8).toString('hex');
          insert.run(fresh,key,JSON.stringify(create(data,key,now)));
          result={id:fresh};
        }
      } else {
        const row=lookup.get(id);
        requireThat(row,'找不到邀約，請確認連結',404);
        const gathering=JSON.parse(row.content);
        if(write){
          change(gathering,action,data,key,now);
          update.run(JSON.stringify(gathering),id);
        }
        result=view(gathering,key,now);
        if(localIP && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) result.lanOrigin='http://'+localIP+':'+server.address().port;
      }
      db.exec('COMMIT');
    } catch(e){db.exec('ROLLBACK');throw e;}
    if(write && id){
      const set=subscribers.get(id);
      if(set) for(const client of set) client.write('data: update\n\n');
    }
    send(200,'application/json',JSON.stringify(result));
  } catch(e){
    if(!e.status) console.error(e);
    send(e.status||500,'application/json',JSON.stringify({error:e.status?e.message:'暫時無法處理，請稍後再試'}));
  }
});
server.listen(Number(process.env.PORT||3226),process.env.HOST||'0.0.0.0',()=>{
  console.log('Local http://localhost:'+server.address().port);
  if(localIP) console.log('LAN http://'+localIP+':'+server.address().port);
});
