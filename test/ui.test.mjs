import test from 'node:test';
import assert from 'node:assert/strict';
import {create, change, view} from '../gathering.mjs';

const HOUR = 3600000;
const local = ms => new Date(ms+8*HOUR).toISOString().slice(0,16);

// 只做出 app.mjs 會碰到的 DOM；定案選單從畫面的 HTML 解析出來。
function makeEl(id) {
  return {id, hidden:false, value:'', textContent:'', className:'', innerHTML:'', href:'',
    addEventListener() {}, querySelectorAll:()=>[], focus() {}, select() {}};
}
function parseSelect(html) {
  const inner = /<select[^>]*id="confirmSlot"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? /<form id="confirm"[\s\S]*?<select[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1];
  if (inner === undefined) return null;
  const options = [...inner.matchAll(/<option value="(\d+)"( selected)?>([^<]*)/g)].map(m=>({value:m[1],textContent:m[3],selected:Boolean(m[2])}));
  return {options, value:(options.find(o=>o.selected) ?? options[0])?.value};
}

test('定案選單跟著回覆更新：人數正確、預選最多人的時段，主持人選過就不動', async t => {
  const id = 'a'.repeat(16);
  const start = Date.now();
  const g = create({title:'年末火鍋',place:'',name:'Brad',quorum:4,slots:[24,48,72].map(h=>local(start+h*HOUR))},'host',start);
  const elements = new Map([['main',makeEl('main')],['notice',makeEl('notice')]]);
  let menu, mainHtml = '';
  Object.defineProperty(elements.get('main'),'innerHTML',{get:()=>mainHtml,set:html=>{
    mainHtml = html;
    menu = parseSelect(html);
    for (const key of [...elements.keys()]) if (!['main','notice'].includes(key)) elements.delete(key);
    for (const [,name] of html.matchAll(/ id="([\w-]+)"/g)) elements.set(name,name==='confirmSlot' ? menu : makeEl(name));
    for (let i=0;i<g.times.length;i++) for (const name of ['who-','count-']) elements.set(name+i,makeEl(name+i));
  }});
  const fakes = {
    localStorage:{getItem:()=>null,setItem() {},removeItem() {},length:0},
    location:{pathname:'/g/'+id,search:'',hash:'',origin:'http://localhost'},
    history:{replaceState() {}},
    document:{hidden:false,title:'',getElementById:name=>elements.get(name) ?? null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener() {}},
    window:{EventSource:true},
    EventSource:class {constructor() {fakes.source=this;this.readyState=1;}},
    setInterval:()=>0,
    fetch:async()=>({ok:true,status:200,json:async()=>view(g,'host',Date.now())})
  };
  const originals = Object.keys(fakes).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]);
  for (const [k] of originals) Object.defineProperty(globalThis,k,{value:fakes[k],configurable:true,writable:true});
  t.after(()=>originals.forEach(([k,d])=>d ? Object.defineProperty(globalThis,k,d) : delete globalThis[k]));
  const settle = () => new Promise(r=>setTimeout(r,20));
  const push = async () => {fakes.source.onmessage({data:'update'});await settle();};
  const vote = (name,picks) => change(g,'vote',{name,picks},name,Date.now());
  const counts = () => menu.options.map(o=>Number(/（(\d+) 人可到）/.exec(o.textContent)[1]));

  await import('../public/app.mjs');
  await settle();
  assert.deepEqual(counts(),[1,1,1]);
  assert.equal(menu.value,'0');

  // 頁面開著時有人回覆：第三個時段變成最多人
  vote('小安',[2]);
  vote('阿哲',[1,2]);
  await push();
  assert.deepEqual(counts(),[1,2,3]);
  assert.equal(menu.value,'2');

  // 主持人點開選單挑了第二個時段，之後人數照樣更新，但不改主持人的選擇
  menu.value = '1';
  menu.onchange();
  vote('小安',[0,2]);
  await push();
  assert.deepEqual(counts(),[2,2,3]);
  assert.equal(menu.value,'1');

  // 改了聚會名稱會重畫整頁，選擇仍要留著
  change(g,'update',{title:'跨年火鍋'},'host',Date.now());
  await push();
  assert.match(mainHtml,/跨年火鍋/);
  assert.equal(menu.value,'1');

  // 選好的時段過期就回到仍可選、最多人的時段
  g.times[1] = Date.now()-1000;
  await push();
  assert.deepEqual(menu.options.map(o=>o.value),['0','2']);
  assert.equal(menu.value,'2');
});
