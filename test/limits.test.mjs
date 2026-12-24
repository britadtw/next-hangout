import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {existsSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {create,change} from '../gathering.mjs';

const future=new Date().getUTCFullYear()+1;
const form={title:'火鍋',name:'Brad',quorum:99,slots:[future+'-05-01T18:00',future+'-05-02T18:00']};
const key=()=>randomBytes(16).toString('hex');

async function boot(t,env={}){
  const proc=spawn(process.execPath,['server.mjs'],{cwd:new URL('../',import.meta.url),env:{...process.env,MEET_DB:':memory:',PORT:'0',HOST:'127.0.0.1',...env},stdio:['ignore','pipe','inherit']});
  t.after(async()=>{const stopped=once(proc,'exit');proc.kill();await stopped;});
  const [line]=await once(createInterface({input:proc.stdout}),'line');
  const base=line.split(' ')[1].replace('localhost','127.0.0.1');
  return async(path,{data,token,ip='203.0.113.1',headers={}}={})=>{
    const res=await fetch(base+path,{method:data?'POST':'GET',headers:{Authorization:'Bearer '+token,'CF-Connecting-IP':ip,...headers},body:data?JSON.stringify(data):undefined});
    return {code:res.status,type:res.headers.get('content-type'),body:await res.text()};
  };
}

test('one network can only open so many gatherings, and retrying the same one is free',async t=>{
  const call=await boot(t);
  const open=(token,ip)=>call('/api/g',{data:form,token,ip});
  const first=key();
  for(let i=0;i<3;i++) assert.equal((await open(first)).code,200);
  const more=await Promise.all(Array.from({length:61},()=>open(key())));
  assert.equal(more.filter(r=>r.code===200).length,59);
  assert.match(more.find(r=>r.code===429).body,/太多攤/);
  assert.equal((await open(first)).code,200);
  assert.equal((await open(key(),'203.0.113.2')).code,200);
});

test('admin guesses sent at once are counted one by one, also across addresses',async t=>{
  const call=await boot(t,{ADMIN_TOKEN:'right-one'});
  const login=(token,ip)=>call('/api/admin/login',{data:{token},ip,headers:{'X-Admin-CSRF':'1'}});
  const burst=await Promise.all(Array.from({length:20},(_,i)=>login('wrong','2001:db8:1:2::'+(i+1))));
  assert.equal(burst.filter(r=>r.code===401).length,5);
  assert.equal((await login('right-one','203.0.113.9')).code,200);
  const many=await Promise.all(Array.from({length:110},(_,i)=>login('wrong','192.0.2.'+i)));
  assert.equal(many.filter(r=>r.code===401).length,95);
});

test('every theme picture comes in both sizes',async t=>{
  const call=await boot(t);
  for(const name of ['hotpot','cafe','drinks','games','outdoors']) for(const end of ['.webp','-s.webp','.jpg']){
    assert.ok(existsSync(new URL('../public/'+name+end,import.meta.url)));
    const res=await call('/'+name+end);
    assert.equal(res.code,200);
    assert.equal(res.type,end==='.jpg'?'image/jpeg':'image/webp');
  }
});

test('names must be visible, and hidden characters do not make a name different',()=>{
  const now=Date.now(), g=create(form,'host',now);
  const vote=(who,name)=>change(g,'vote',{name,picks:[]},who,now);
  for(const blank of ['\u200b','\u3164','\u2800 \u2800','\u202e','\ufe0f']) assert.throws(()=>vote('x',blank),{status:400});
  vote('a','小安');
  assert.throws(()=>vote('b','小\u200b安'),{status:409});
  vote('b','👨‍👩‍👧');
  assert.equal(g.members[2].name,'👨‍👩‍👧');
  for(let i=g.members.length;i<200;i++) vote('m'+i,'朋友'+i);
  assert.throws(()=>vote('late','晚到'),{status:409});
  vote('a','小安改名');
});
