import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';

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
  }finally{await stop();rmSync(dir,{recursive:true,force:true});}
});
