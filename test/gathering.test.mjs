import test from 'node:test';
import assert from 'node:assert/strict';
import {create,change,view,inferTheme} from '../gathering.mjs';
const now=Date.parse('2030-01-01T00:00:00+08:00');
const options={name:'Brad',title:'跨年火鍋',place:'公館',quorum:3,slots:['2030-01-06T19:00','2030-01-05T19:00'],deadline:'2030-01-03T19:00'};
const make=()=>create(options,'owner',now);
const vote=(g,key,picks)=>change(g,'vote',{name:key,picks},key,now);

test('host counts once, editing is idempotent and only final dates can receive attendance',()=>{
  const g=make();
  vote(g,'小安',[0]);vote(g,'小安',[1]);vote(g,'小安',[1]);
  assert.deepEqual(view(g,'小安',now).slots.map(s=>s.names.length),[1,2]);
  vote(g,'小晴',[0,1]);assert.equal(g.winner,1);
  assert.deepEqual(view(g,'小晴',now).attending,['Brad','小安','小晴']);
  assert.throws(()=>vote(g,'小凱',[0]));
  change(g,'attend',{name:'小凱',attending:true},'小凱',now);
  change(g,'attend',{name:'小安',attending:false},'小安',now);
  assert.equal(g.winner,1);
  assert.deepEqual(view(g,'guest',now).attending,['Brad','小晴','小凱']);
});
test('simultaneous threshold uses host priority, not calendar order',()=>{
  const g=make();vote(g,'A',[0,1]);vote(g,'B',[1,0]);assert.equal(g.winner,0);
});
test('deadline options are restricted to host, elapsed slots never win',()=>{
  const g=make();const after=g.deadline+1;
  assert.equal(view(g,'guest',after).status,'expired');
  assert.throws(()=>change(g,'close',{},'guest',after));
  assert.throws(()=>change(g,'vote',{name:'guest',picks:[0]},'guest',after));
  change(g,'extend',{deadline:'2030-01-04T20:00'},'owner',after);
  assert.equal(view(g,'owner',after).status,'open');
  change(g,'confirm',{slot:1},'owner',g.deadline+1);assert.equal(g.winner,1);
  const closed=make();change(closed,'close',{},'owner',after);
  assert.equal(closed.status,'closed');
  const later=make();vote(later,'A',[0,1]);
  const pastFirst=Date.parse('2030-01-05T20:00:00+08:00');
  change(later,'extend',{deadline:'2030-01-06T14:00'},'owner',pastFirst);
  change(later,'vote',{name:'B',picks:[1]},'B',pastFirst);assert.equal(later.status,'open');
});
test('invalid dates, duplicate slots and invalid quorum are rejected',()=>{
  for(const override of [{quorum:1},{slots:[options.slots[0],options.slots[0]]},{slots:['2030-02-31T19:00',options.slots[0]]},{slots:[options.slots[0]]}]){
    assert.throws(()=>create({...options,...override},'owner',now));
  }
});
test('unavailable replies are visible, host stays attending and can update place or confirm early',()=>{
  const g=make();
  vote(g,'小凱',[]);
  vote(g,'小安',[1]);
  assert.deepEqual(view(g,'owner',now).unavailable,['小凱']);
  change(g,'confirm',{slot:1},'owner',now);
  assert.equal(g.status,'confirmed');
  assert.equal(g.winner,1);
  assert.throws(()=>change(g,'attend',{name:'Brad',attending:false},'owner',now));
  change(g,'update',{place:'詹記敦南店'},'owner',now);
  assert.equal(view(g,'guest',now).place,'詹記敦南店');
  assert.throws(()=>change(g,'update',{place:'偷改'},'guest',now));
  change(g,'attend',{name:'小凱',attending:true},'小凱',now);
  assert.deepEqual(view(g,'guest',now).unavailable,[]);
  assert.deepEqual(view(g,'guest',now).attending,['Brad','小凱','小安']);
});
test('notes, theme inference and host info updates (title, place, note, theme)',()=>{
  assert.equal(inferTheme('週六下午茶','中山站咖啡廳'),'cafe');
  assert.equal(inferTheme('下班居酒屋小酌','東區'),'drinks');
  assert.equal(inferTheme('週末桌遊團','西門'),'games');
  assert.equal(inferTheme('週日打羽球','運動中心'),'outdoors');
  assert.equal(inferTheme('麻辣火鍋','公館'),'food');

  const g=create({...options,title:'週末打羽球',note:'請自備球拍，場地費均分'},'owner',now);
  const initial=view(g,'guest',now);
  assert.equal(initial.theme,'outdoors');
  assert.equal(initial.note,'請自備球拍，場地費均分');

  change(g,'update',{title:'改約桌遊下午茶',place:'公館桌遊店',note:'每人低消 200',theme:'games'},'owner',now);
  const updated=view(g,'guest',now);
  assert.equal(updated.title,'改約桌遊下午茶');
  assert.equal(updated.place,'公館桌遊店');
  assert.equal(updated.note,'每人低消 200');
  assert.equal(updated.theme,'games');

  assert.throws(()=>create({...options,theme:'unknown'},'owner',now));
  assert.throws(()=>create({...options,note:'x'.repeat(301)},'owner',now));
});
