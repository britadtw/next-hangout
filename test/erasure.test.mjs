import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

// SQLite keeps freed rows in the database file and old page copies in the write-ahead log unless told otherwise.
function leftovers(dbFile, markers){
  const bytes=Buffer.concat(['','-wal'].filter(suffix=>existsSync(dbFile+suffix)).map(suffix=>readFileSync(dbFile+suffix)));
  return markers.filter(marker=>bytes.includes(marker));
}

test('page copies an earlier run left in the write-ahead log are cleared at startup',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'hangout-erase-startup-'));
  const dbFile=join(dir,'crashed.db');
  // A process that exits without closing the database leaves its write-ahead log behind.
  const crashed=spawn(process.execPath,['--no-warnings','-e',`
    const {DatabaseSync}=require('node:sqlite');
    const db=new DatabaseSync(process.argv[1]);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; CREATE TABLE gatherings (id TEXT PRIMARY KEY, creation TEXT UNIQUE, content TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0)');
    db.prepare('INSERT INTO gatherings VALUES (?,?,?,1,1)').run('0123456789abcdef','crash-owner',JSON.stringify({title:'當機前的舊名稱'}));
    db.prepare('UPDATE gatherings SET content=? WHERE id=?').run(JSON.stringify({title:'新名稱'}),'0123456789abcdef');
    process.exit(0);
  `,dbFile],{stdio:'inherit'});
  await once(crashed,'exit');
  assert.deepEqual(leftovers(dbFile,['當機前的舊名稱']),['當機前的舊名稱']);
  const proc=spawn(process.execPath,['server.mjs'],{cwd:new URL('../',import.meta.url),env:{...process.env,MEET_DB:dbFile,PORT:'0',HOST:'127.0.0.1'},stdio:['ignore','pipe','inherit']});
  try{
    await Promise.race([once(createInterface({input:proc.stdout}),'line'),once(proc,'exit').then(()=>{throw Error('server exited');})]);
    assert.deepEqual(leftovers(dbFile,['當機前的舊名稱']),[]);
  }finally{
    if(proc.exitCode===null && !proc.signalCode){const stopped=once(proc,'exit');proc.kill();await stopped;}
    rmSync(dir,{recursive:true,force:true});
  }
});

test('deleted gatherings and replaced text leave no bytes in the database files while the server runs',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'hangout-erase-test-'));
  const dbFile=join(dir,'erase.db');
  {
    const seed=new DatabaseSync(dbFile);
    seed.exec('CREATE TABLE gatherings (id TEXT PRIMARY KEY, creation TEXT UNIQUE, content TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0)');
    const past=Date.parse('2024-05-01T19:00:00+08:00');
    seed.prepare('INSERT INTO gatherings VALUES (?,?,?,?,?)').run('8899aabbccddeeff','old-owner',JSON.stringify({
      title:'過期聚會甲',place:'',note:'',quorum:3,times:[past,past+86400000],deadline:past,
      owner:'old-owner',status:'open',winner:null,members:[{key:'old-owner',name:'過期主揪甲',picks:[0,1],attending:false}]
    }),past,past);
    seed.close();
  }
  const proc=spawn(process.execPath,['server.mjs'],{cwd:new URL('../',import.meta.url),env:{...process.env,MEET_DB:dbFile,PORT:'0',HOST:'127.0.0.1',ADMIN_TOKEN:'erase-admin'},stdio:['ignore','pipe','inherit']});
  try{
    const [line]=await Promise.race([once(createInterface({input:proc.stdout}),'line'),once(proc,'exit').then(()=>{throw Error('server exited');})]);
    const base=line.split(' ')[1].replace('localhost','127.0.0.1');
    const key=()=>randomBytes(16).toString('hex');
    const req=async(path,token,data)=>(await fetch(base+'/api/g'+path,{method:'POST',headers:{Authorization:'Bearer '+token},body:JSON.stringify(data)})).json();
    const host=key(),guest=key(),future=new Date().getUTCFullYear()+1;
    const {id}=await req('',host,{title:'改名前聚會乙',place:'改名前地點乙',note:'改名前備註乙',name:'主揪乙',quorum:3,slots:[future+'-07-01T19:00',future+'-07-02T19:00']});
    await req('/'+id+'/vote',guest,{name:'改名前暱稱乙',picks:[0]});
    await req('/'+id+'/vote',guest,{name:'朋友乙',picks:[0]});
    await req('/'+id+'/update',host,{title:'聚會乙',place:'地點乙',note:'備註乙'});
    assert.deepEqual(leftovers(dbFile,['改名前聚會乙','改名前地點乙','改名前備註乙','改名前暱稱乙']),[]);
    assert.deepEqual(leftovers(dbFile,['聚會乙','朋友乙']),['聚會乙','朋友乙']);

    const login=await fetch(base+'/api/admin/login',{method:'POST',headers:{'X-Admin-CSRF':'1'},body:JSON.stringify({token:'erase-admin'})});
    const headers={Cookie:login.headers.get('set-cookie').split(';')[0],'X-Admin-CSRF':'1'};
    const cleanup=await (await fetch(base+'/api/admin/cleanup',{method:'POST',headers,body:JSON.stringify({days:30,dryRun:false})})).json();
    assert.equal(cleanup.deletedCount,1);
    assert.equal((await fetch(base+'/api/admin/gatherings/'+id,{method:'DELETE',headers})).status,200);
    assert.deepEqual(leftovers(dbFile,['過期聚會甲','過期主揪甲','聚會乙','地點乙','備註乙','主揪乙','朋友乙']),[]);
  }finally{
    if(proc.exitCode===null && !proc.signalCode){const stopped=once(proc,'exit');proc.kill();await stopped;}
    rmSync(dir,{recursive:true,force:true});
  }
});
