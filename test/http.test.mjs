import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

test('invite, concurrent replies, late join, retry and database recovery over HTTP',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'hangout-test-'));
  let proc,base;
  async function boot(){
    proc=spawn(process.execPath,['server.mjs'],{cwd:new URL('../',import.meta.url),env:{...process.env,MEET_DB:join(dir,'test.db'),PORT:'0',HOST:'127.0.0.1'},stdio:['ignore','pipe','inherit']});
    const lines=createInterface({input:proc.stdout});
    const [line]=await Promise.race([once(lines,'line'),once(proc,'exit').then(()=>{throw Error('server exited');})]);
    base=line.split(' ')[1].replace('localhost','127.0.0.1');
  }
  async function stop(){if(proc?.exitCode===null && !proc.signalCode){const stopped=once(proc,'exit');proc.kill();await stopped;}}
  const key=()=>randomBytes(16).toString('hex');
  async function req(path,token,data){
    const res=await fetch(base+'/api/g'+path,{method:data?'POST':'GET',headers:{Authorization:'Bearer '+token},body:data?JSON.stringify(data):undefined});
    return {code:res.status,body:await res.json()};
  }
  try{
    await boot();
    const health=await fetch(base+'/api/health');
    assert.equal(health.status,200);
    assert.deepEqual(await health.json(),{ok:true});
    const host=key(),a=key(),b=key(),future=new Date().getUTCFullYear()+1;
    const form={title:'火鍋',place:'公館',name:'Brad',quorum:2,slots:[future+'-05-01T18:00',future+'-05-02T18:00']};
    const created=await req('',host,form);const id=created.body.id;
    assert.ok(id);assert.equal((await req('',host,form)).body.id,id);
    const openPage=await fetch(base+'/g/'+id);
    assert.equal(openPage.status,200);
    const openHtml=await openPage.text();
    assert.match(openHtml,/Brad 揪團：火鍋（2 人成團）/);
    assert.match(openHtml,/最快差 1 人就成團/);

    const assetRes=await fetch(base+'/style.css');
    assert.equal(assetRes.status,200);
    const etag=assetRes.headers.get('etag');
    assert.ok(etag);
    assert.equal((await fetch(base+'/style.css',{headers:{'If-None-Match':etag}})).status,304);

    const sseAbort=new AbortController();
    const sseRes=await fetch(base+'/api/g/'+id+'/events',{signal:sseAbort.signal});
    assert.equal(sseRes.status,200);
    const reader=sseRes.body.getReader();
    const decoder=new TextDecoder();
    const nextUpdate=(async()=>{
      let buf='';
      while(true){
        const {value,done}=await reader.read();
        if(done) return '';
        buf+=decoder.decode(value,{stream:true});
        if(buf.includes('data: update')) return 'data: update';
      }
    })();

    const replies=await Promise.all([req('/'+id+'/vote',a,{name:'小安',picks:[0]}),req('/'+id+'/vote',b,{name:'小晴',picks:[1]})]);
    assert.deepEqual(replies.map(r=>r.code).sort(),[200,409]);
    assert.equal(await nextUpdate,'data: update');
    sseAbort.abort();

    const before=(await req('/'+id,host)).body;
    assert.equal(before.attending.length,2);assert.equal(before.isHost,true);
    await req('/'+id+'/update',host,{place:'詹記麻辣火鍋'});
    const confirmedHtml=await (await fetch(base+'/g/'+id)).text();
    assert.match(confirmedHtml,/約好了！火鍋/);
    assert.match(confirmedHtml,/詹記麻辣火鍋/);
    await req('/'+id+'/attend',key(),{name:'小美',attending:true});
    await stop();await boot();
    const after=(await req('/'+id,host)).body;
    assert.equal(after.winner,before.winner);assert.equal(after.attending.length,3);

    // Admin routes are disabled (404) when ADMIN_TOKEN is not configured
    assert.equal((await fetch(base+'/admin')).status,404);
    assert.equal((await fetch(base+'/api/admin/overview')).status,404);
  }finally{await stop();rmSync(dir,{recursive:true,force:true});}
});

test('legacy DB migration, PUBLIC_ORIGIN theme OG image, recent lookup, and admin dashboard APIs',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'hangout-admin-test-'));
  const dbFile=join(dir,'legacy.db');
  // Seed a legacy 3-column database without created_at / updated_at
  {
    const legacyDb=new DatabaseSync(dbFile);
    legacyDb.exec('CREATE TABLE gatherings (id TEXT PRIMARY KEY, creation TEXT UNIQUE, content TEXT NOT NULL)');
    const past=Date.parse('2024-05-01T19:00:00+08:00');
    legacyDb.prepare('INSERT INTO gatherings VALUES (?,?,?)').run(
      '0011223344556677',
      'legacy-owner-hash',
      JSON.stringify({
        title:'舊版過期聚餐',place:'信義區',quorum:3,times:[past,past+86400000],
        deadline:past,owner:'legacy-owner-hash',status:'open',winner:null,
        members:[{key:'legacy-owner-hash',name:'老主揪',picks:[0,1],attending:false}]
      })
    );
    legacyDb.close();
  }

  let proc,base;
  async function boot(){
    const env={...process.env,MEET_DB:dbFile,PORT:'0',HOST:'127.0.0.1',PUBLIC_ORIGIN:'https://hangout.example.tw/',ADMIN_TOKEN:'super-secret-token'};
    proc=spawn(process.execPath,['server.mjs'],{cwd:new URL('../',import.meta.url),env,stdio:['ignore','pipe','inherit']});
    const lines=createInterface({input:proc.stdout});
    const [line]=await Promise.race([once(lines,'line'),once(proc,'exit').then(()=>{throw Error('server exited');})]);
    base=line.split(' ')[1].replace('localhost','127.0.0.1');
  }
  async function stop(){if(proc?.exitCode===null && !proc.signalCode){const stopped=once(proc,'exit');proc.kill();await stopped;}}
  const key=()=>randomBytes(16).toString('hex');
  async function req(path,token,data){
    const res=await fetch(base+'/api/g'+path,{method:data?'POST':'GET',headers:{Authorization:'Bearer '+token},body:data?JSON.stringify(data):undefined});
    return {code:res.status,body:await res.json()};
  }

  try{
    await boot();
    const host=key(),guest=key(),future=new Date().getUTCFullYear()+1;
    const created=await req('',host,{
      title:'週六下午茶聊近況',place:'赤峰街咖啡',note:'每人預算 450 https://example.com/menu',
      name:'Brad',quorum:3,slots:[future+'-06-10T14:30',future+'-06-11T14:30']
    });
    const cafeId=created.body.id;

    // Verify PUBLIC_ORIGIN + auto-inferred cafe theme og:image + note in og:description
    const inviteRes=await fetch(base+'/g/'+cafeId);
    assert.equal(inviteRes.headers.get('x-robots-tag'),'noindex');
    const html=await inviteRes.text();
    assert.match(html,/https:\/\/hangout\.example\.tw\/cafe\.jpg/);
    assert.match(html,/每人預算 450/);
    assert.match(html,/<meta name="robots" content="noindex">/);
    assert.doesNotMatch(html,/application\/ld\+json|home-only|__[A-Z]+__/);

    // Public home: indexable, canonical, readable rules, and FAQ markup that matches the visible answers
    const homeRes=await fetch(base+'/');
    assert.equal(homeRes.status,200);
    assert.equal(homeRes.headers.get('x-robots-tag'),null);
    const homeHtml=await homeRes.text();
    assert.match(homeHtml,/<meta name="robots" content="index,follow/);
    assert.match(homeHtml,/<link rel="canonical" href="https:\/\/hangout\.example\.tw\/">/);
    assert.doesNotMatch(homeHtml,/home-only|__[A-Z]+__/);
    const ld=JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(homeHtml)[1]);
    assert.ok(ld['@graph'].some(node=>node['@type']==='WebApplication'));
    for(const item of ld['@graph'].find(node=>node['@type']==='FAQPage').mainEntity){
      assert.ok(homeHtml.includes('<summary>'+item.name+'</summary><p>'+item.acceptedAnswer.text+'</p>'),item.name);
    }
    assert.match(await (await fetch(base+'/robots.txt')).text(),/Sitemap: https:\/\/hangout\.example\.tw\/sitemap\.xml/);
    const sitemap=await (await fetch(base+'/sitemap.xml')).text();
    assert.match(sitemap,/<loc>https:\/\/hangout\.example\.tw\/<\/loc>/);
    assert.match(sitemap,/<loc>https:\/\/hangout\.example\.tw\/guide<\/loc><lastmod>\d{4}-\d\d-\d\d<\/lastmod>/);
    assert.doesNotMatch(sitemap,/\/g\//);
    assert.equal(ld['@graph'].find(node=>node['@type']==='WebSite').name,'下次就約這天');
    assert.match(homeHtml,/og:image" content="https:\/\/hangout\.example\.tw\/og\.jpg"/);

    // Public guide: indexable, reachable from home, carries the same anonymous counter
    const guideRes=await fetch(base+'/guide');
    assert.equal(guideRes.status,200);
    assert.equal(guideRes.headers.get('x-robots-tag'),null);
    const guideHtml=await guideRes.text();
    assert.match(guideHtml,/<link rel="canonical" href="https:\/\/hangout\.example\.tw\/guide">/);
    assert.match(guideHtml,/匿名統計說明[\s\S]*ops\/event/);
    assert.doesNotMatch(guideHtml,/__[A-Z]+__/);
    assert.ok(homeHtml.includes('href="/guide"'));

    // HEAD answers like GET; unknown pages lead back home without being indexed
    for(const path of ['/','/guide','/robots.txt','/og.jpg','/g/'+cafeId]) assert.equal((await fetch(base+path,{method:'HEAD'})).status,200,path);
    assert.equal((await fetch(base+'/favicon.ico')).headers.get('content-type'),'image/x-icon');
    assert.match(await (await fetch(base+'/indexnow.txt')).text(),/^[a-f0-9]{32}$/);
    const missing=await fetch(base+'/nope');
    assert.equal(missing.status,404);
    assert.match(await missing.text(),/name="robots" content="noindex"/);
    assert.match(await (await fetch(base+'/llms.txt')).text(),/2～5 個/);
    assert.equal((await fetch(base+'/admin')).headers.get('x-robots-tag'),'noindex, nofollow');

    // Host updates title, note, and switches theme to games
    const updated=await req('/'+cafeId+'/update',host,{title:'改約桌遊下午茶',place:'中山桌遊店',note:'包廂已訂位',theme:'games'});
    assert.equal(updated.code,200);
    assert.equal(updated.body.title,'改約桌遊下午茶');
    assert.equal(updated.body.note,'包廂已訂位');
    assert.equal(updated.body.theme,'games');
    const updatedHtml=await (await fetch(base+'/g/'+cafeId)).text();
    assert.match(updatedHtml,/https:\/\/hangout\.example\.tw\/games\.jpg/);

    // Guest votes & /api/recent returns role and progress accurately
    await req('/'+cafeId+'/vote',guest,{name:'小安',picks:[0]});
    const recentRes=await fetch(base+'/api/recent',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({items:[{id:cafeId,token:host},{id:'0011223344556677',token:''},{id:'ffffffffffffffff',token:''}]})
    });
    assert.equal(recentRes.status,200);
    const recent=await recentRes.json();
    assert.equal(recent.items.length,2);
    assert.equal(recent.items[0].isHost,true);
    assert.equal(recent.items[0].theme,'games');
    assert.equal(recent.items[0].gap,1);
    assert.equal(recent.items[1].status,'expired');

    // Admin auth: unauthenticated -> 401, wrong password -> 401, missing CSRF -> 403
    assert.equal((await fetch(base+'/admin')).status,200);
    assert.equal((await fetch(base+'/api/admin/overview')).status,401);
    assert.equal((await fetch(base+'/api/admin/login',{method:'POST',body:JSON.stringify({token:'super-secret-token'})})).status,403);
    const badLogin=await fetch(base+'/api/admin/login',{method:'POST',headers:{'X-Admin-CSRF':'1'},body:JSON.stringify({token:'wrong'})});
    assert.equal(badLogin.status,401);

    const okLogin=await fetch(base+'/api/admin/login',{method:'POST',headers:{'X-Admin-CSRF':'1'},body:JSON.stringify({token:'super-secret-token'})});
    assert.equal(okLogin.status,200);
    const cookie=(okLogin.headers.get('set-cookie')||'').split(';')[0];
    assert.match(cookie,/^nh_admin=/);
    const adminHeaders={Cookie:cookie,'X-Admin-CSRF':'1'};

    // Admin overview & search/filter
    const overview=await (await fetch(base+'/api/admin/overview',{headers:adminHeaders})).json();
    assert.equal(overview.total,2);
    assert.equal(overview.byStatus.open,1);
    assert.equal(overview.byStatus.expired,1);

    const searchList=await (await fetch(base+'/api/admin/gatherings?status=open&q=小安',{headers:adminHeaders})).json();
    assert.equal(searchList.total,1);
    assert.equal(searchList.items[0].id,cafeId);

    const detail=await (await fetch(base+'/api/admin/gatherings/'+cafeId,{headers:adminHeaders})).json();
    assert.equal(detail.note,'包廂已訂位');
    assert.equal(detail.members.length,2);

    // Admin SQLite backup via VACUUM INTO produces a valid readable SQLite DB
    const backupRes=await fetch(base+'/api/admin/backup',{headers:adminHeaders});
    assert.equal(backupRes.status,200);
    const backupPath=join(dir,'downloaded-backup.db');
    writeFileSync(backupPath,Buffer.from(await backupRes.arrayBuffer()));
    const backupDb=new DatabaseSync(backupPath,{readOnly:true});
    assert.equal(backupDb.prepare('SELECT COUNT(*) AS c FROM gatherings').get().c,2);
    backupDb.close();

    // Admin batch cleanup preview & execution cleans old expired gathering without touching active open gathering
    const dryCleanup=await (await fetch(base+'/api/admin/cleanup',{
      method:'POST',headers:adminHeaders,body:JSON.stringify({days:30,dryRun:true})
    })).json();
    assert.equal(dryCleanup.count,1);
    assert.equal(dryCleanup.sample[0].id,'0011223344556677');

    const execCleanup=await (await fetch(base+'/api/admin/cleanup',{
      method:'POST',headers:adminHeaders,body:JSON.stringify({days:30,dryRun:false})
    })).json();
    assert.equal(execCleanup.deletedCount,1);
    assert.equal((await fetch(base+'/api/g/0011223344556677')).status,404);

    // Admin single item deletion
    const delRes=await fetch(base+'/api/admin/gatherings/'+cafeId,{method:'DELETE',headers:adminHeaders});
    assert.equal(delRes.status,200);
    assert.equal((await fetch(base+'/api/g/'+cafeId)).status,404);
  }finally{await stop();rmSync(dir,{recursive:true,force:true});}
});

test('the LINE links open on phones and copy the same message on computers',async t=>{
  const app=readFileSync(new URL('../public/app.mjs',import.meta.url),'utf8');
  for(const [id,message] of [['lineInvite','inviteMessage'],['lineResult','confirmedMessage']]){
    assert.ok(app.includes("$('"+id+"').href=lineShareURL("+message+"(s))"),id);
    assert.ok(app.includes("$('"+id+"').onclick=e=>sendToLine(e,"+message+"(state))"),id);
  }
  const code=[/^const phone=.+$/m,...['sendToLine','flash','copyText'].map(name=>new RegExp('^(async )?function '+name+'\\(.*?^}$','ms'))].map(part=>app.match(part)[0]).join('\n');
  t.mock.timers.enable({apis:['setTimeout']});
  const press=async(userAgent,maxTouchPoints,{times=1,blocked=false}={})=>{
    const copied=[],notes=[],link={textContent:'傳送到 LINE ↗',dataset:{}},manual={hidden:true,focus(){},select(){}};
    const clipboard={writeText:async text=>{if(blocked)throw Error('blocked');copied.push(text);}};
    const send=new Function('navigator','$','notify',code+'\nreturn sendToLine;')({userAgent,maxTouchPoints,clipboard},()=>manual,text=>notes.push(text));
    let stopped=0;
    for(let i=0;i<times;i++) await send({currentTarget:link,preventDefault:()=>stopped++},'邀請');
    const shown=link.textContent;
    t.mock.timers.tick(2200);
    return {stopped,copied,shown,after:link.textContent,manual:manual.hidden?'':manual.value,note:notes.at(-1)};
  };
  const mac='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15';
  const label='傳送到 LINE ↗',untouched={stopped:0,copied:[],shown:label,after:label,manual:'',note:undefined};
  assert.deepEqual(await press('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)',5),untouched);
  assert.deepEqual(await press('Mozilla/5.0 (Linux; Android 10; K)',5),untouched);
  assert.deepEqual(await press(mac,5),untouched,'an iPad calls itself a Macintosh');
  assert.deepEqual(await press(mac,0,{times:2}),{stopped:2,copied:['邀請','邀請'],shown:'已複製，貼到 LINE',after:label,manual:'',note:'已複製，可以貼到 LINE 群組了'});
  assert.deepEqual(await press('Mozilla/5.0 (Windows NT 10.0; Win64; x64)',10,{blocked:true}),{stopped:1,copied:[],shown:label,after:label,manual:'邀請',note:'已選取文字，請按 Ctrl+C（Mac 按 ⌘C）複製後貼到群組'});
});

test('one ad on the canonical guide address and nowhere else',async()=>{
  const adCode=/home-ad|adsbygoogle|googlesyndication|data-ad-|ca-pub-|關閉個人化廣告/;
  const dir=mkdtempSync(join(tmpdir(),'hangout-ad-'));
  async function run(slot,work){
    const proc=spawn(process.execPath,['server.mjs'],{cwd:new URL('../',import.meta.url),env:{...process.env,MEET_DB:join(dir,'test.db'),PORT:'0',HOST:'127.0.0.1',PUBLIC_ORIGIN:'https://hangout.example.tw',ADMIN_TOKEN:'super-secret-token',AD_SLOT:slot},stdio:['ignore','pipe','inherit']});
    try{
      const [line]=await Promise.race([once(createInterface({input:proc.stdout}),'line'),once(proc,'exit').then(()=>{throw Error('server exited');})]);
      const base=line.split(' ')[1].replace('localhost','127.0.0.1');
      await work(async path=>(await fetch(base+path)).text(),base);
    } finally { if(proc.exitCode===null){const stopped=once(proc,'exit');proc.kill();await stopped;} }
  }
  try{
    await run('1234567890',async(read,base)=>{
      const html=await read('/guide');
      assert.equal(html.match(/<ins class="adsbygoogle"/g).length,1);
      assert.ok(html.includes('data-ad-client="ca-pub-4436419368682749" data-ad-slot="1234567890"'));
      assert.ok(html.includes('<aside class="home-ad" data-at="https://hangout.example.tw/guide" hidden><small>廣告</small>'));
      assert.ok(html.indexOf('可以直接貼的邀約訊息')<html.indexOf('<aside class="home-ad"') && html.indexOf('<aside class="home-ad"')<html.indexOf('<h2>常見問題'));
      assert.ok(html.includes('policies.google.com/technologies/partner-sites') && html.includes('myadcenter.google.com'));
      assert.doesNotMatch(html,/__[A-Z]+__|<!--\/?ad-->/);
      assert.equal((await fetch(base+'/home-ad.js')).headers.get('content-type'),'text/javascript; charset=utf-8');
      const host=randomBytes(16).toString('hex'),year=new Date().getUTCFullYear()+1;
      const made=await (await fetch(base+'/api/g',{method:'POST',headers:{Authorization:'Bearer '+host},body:JSON.stringify({title:'火鍋',place:'公館',name:'Brad',quorum:2,slots:[year+'-05-01T18:00',year+'-05-02T18:00']})})).json();
      assert.ok(made.id);
      for(const path of ['/guide?a=1','/','/?create','/g/'+made.id,'/admin','/nope']) assert.doesNotMatch(await read(path),adCode,path);
    });
    for(const slot of ['','12"><script>']) await run(slot,async read=>assert.doesNotMatch(await read('/guide'),adCode));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
