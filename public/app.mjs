const $ = id => document.getElementById(id);
const main = $('main');
const query = new URLSearchParams(location.search);
const id = /^\/g\/([a-f0-9]{16})$/.exec(location.pathname)?.[1];
const esc = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date = new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'numeric',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const shortDate = new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',month:'numeric',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const toInput = ms => new Date(ms + 8 * 3600000).toISOString().slice(0,16);
const fromInput = v => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) ? Date.parse(v + ':00+08:00') : NaN;
const calUTC = ms => new Date(ms).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,'');

const THEME_META = [
  {id:'food',label:'聚餐美食',img:'/hotpot'},
  {id:'cafe',label:'咖啡甜點',img:'/cafe'},
  {id:'drinks',label:'小酌乾杯',img:'/drinks'},
  {id:'games',label:'桌遊娛樂',img:'/games'},
  {id:'outdoors',label:'運動戶外',img:'/outdoors'}
];
const THEME_RULES = [
  ['drinks',/酒|小酌|乾杯|居酒屋|酒吧|bar|熱炒|串燒|微醺|暢飲|ktv|唱歌/i],
  ['cafe',/咖啡|下午茶|甜點|蛋糕|早午餐|brunch|茶敘|讀書/i],
  ['games',/桌遊|麻將|switch|電玩|劇本殺|密室|狼人殺|電影|看片|派對/i],
  ['outdoors',/球|羽球|籃球|網球|排球|爬山|登山|露營|野餐|跑步|單車|騎車|健身|游泳|散步|踏青|衝浪/i]
];
function inferTheme(title='',place=''){
  const text=`${title} ${place}`;
  for(const [tid,re] of THEME_RULES) if(re.test(text)) return tid;
  return 'food';
}
// 圖片有兩種大小：小圖 240px 給縮圖用，大圖給定案單。連結預覽用的 JPG 由伺服器指定。
function themeImg(tid,small=true){
  const img=THEME_META.find(t=>t.id===tid)?.img || '/hotpot';
  return img+(small ? '-s.webp' : '.webp');
}
function themePickerHTML(selected='food'){
  return '<div class="theme-grid" role="radiogroup" aria-label="預覽卡片插畫">'+THEME_META.map(t=>
    '<label class="theme-opt"><input type="radio" name="theme" value="'+t.id+'"'+(t.id===selected?' checked':'')+'><img src="'+themeImg(t.id)+'" alt="" width="120" height="120"><span>'+t.label+'</span></label>'
  ).join('')+'</div>';
}
function formatNote(text){
  return String(text||'').split(/(https?:\/\/[^\s<>"']+)/g).map((part,i)=>
    i%2===1 ? '<a href="'+esc(part)+'" target="_blank" rel="noopener">'+esc(part)+'</a>' : esc(part)
  ).join('');
}

let state, layout, pending=false, timer, clockOffset=0, dirtyPicks=null, justConfirmed=false, hostFormDirty=false;
let hostPick=null; // 發起人在定案選單選過的時段；還沒選就跟著目前最多人的時段
const now = () => Date.now() + clockOffset;

function notify(text) {
  $('notice').textContent=text;
  clearTimeout(timer);
  timer=setTimeout(()=>{$('notice').textContent='';},5500);
}
function savedName() {
  try {return localStorage.getItem('next-hangout:name')||'';} catch {return '';}
}
function rememberName(name) {
  const trimmed = String(name||'').trim();
  if(trimmed) try {localStorage.setItem('next-hangout:name',trimmed);} catch {}
}

const RECENT_KEY = 'next-hangout:recent';
const RECENT_INIT_KEY = 'next-hangout:recent-init';
function readRecentIds(){
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY)||'[]');
    const list = Array.isArray(raw) ? raw.filter(v=>typeof v==='string' && /^[a-f0-9]{16}$/.test(v)) : [];
    if(!localStorage.getItem(RECENT_INIT_KEY)){
      for(let i=0;i<localStorage.length;i++){
        const k = localStorage.key(i)||'';
        const m = /^next-hangout:([a-f0-9]{16})$/.exec(k);
        if(m && !list.includes(m[1])) list.push(m[1]);
      }
      localStorage.setItem(RECENT_INIT_KEY,'1');
      localStorage.setItem(RECENT_KEY,JSON.stringify(list.slice(0,12)));
    }
    return list.slice(0,12);
  } catch {return [];}
}
function writeRecentIds(list){
  try {
    localStorage.setItem(RECENT_INIT_KEY,'1');
    localStorage.setItem(RECENT_KEY,JSON.stringify(list.slice(0,12)));
  } catch {}
}
function touchRecent(gid){
  if(!/^[a-f0-9]{16}$/.test(gid)) return;
  const list = readRecentIds().filter(x=>x!==gid);
  list.unshift(gid);
  writeRecentIds(list);
}
function removeRecent(gid){
  writeRecentIds(readRecentIds().filter(x=>x!==gid));
}

function newKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
}
function claimHostHash() {
  if(!id) return false;
  const m = /^#host=([a-f0-9]{32})$/.exec(location.hash);
  if(!m) return false;
  try {localStorage.setItem('next-hangout:'+id,m[1]);} catch {}
  history.replaceState(null,'',location.pathname+location.search);
  return true;
}
function deviceKey() {
  const name='next-hangout:'+id;
  let key=localStorage.getItem(name);
  if(!key){key=newKey();localStorage.setItem(name,key);}
  return key;
}
// 重送是安全的：開攤和回覆都認這台裝置的鑰匙，不會多出一筆。
async function request(path,data,key) {
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),12000);
  try {
    const res=await fetch('/api/g'+path,{method:data?'POST':'GET',signal:controller.signal,
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:data?JSON.stringify(data):undefined});
    const value=await res.json().catch(()=>null);
    if(!res.ok) throw Object.assign(new Error(value?.error||'伺服器暫時沒有回應，請再試一次。'),{status:res.status});
    if(!value) throw new Error();
    return value;
  } catch(err) {
    throw err.status ? err : new Error('連線不穩，請再試一次。'); // 瀏覽器自己的錯誤訊息是英文
  } finally {clearTimeout(timeout);}
}
function facesHTML(names) {
  if(!names.length) return '';
  const shown = names.slice(0,6).map(n=>'<i>'+esc([...n][0])+'</i>').join('');
  const more = names.length>6 ? '<i class="more">+'+(names.length-6)+'</i>' : '';
  return '<span class="faces" aria-hidden="true">'+shown+more+'</span>';
}

function defaultEvening(daysAhead) {
  const base = Date.now() + daysAhead * 86400000;
  const dayPrefix = toInput(base).slice(0,11);
  return dayPrefix + '19:00';
}
function dateRow(i, initialValue=''){
  const row=document.createElement('div');
  row.className='date-row';
  row.innerHTML='<span class="idx">'+i+'</span><input aria-label="候選時段 '+i+'" name="slot" type="datetime-local" required><div class="row-btns"><button type="button" class="icon-btn" data-move="-1" aria-label="往上移">↑</button><button type="button" class="icon-btn" data-move="1" aria-label="往下移">↓</button><button type="button" class="icon-btn" data-remove aria-label="移除此時段">×</button></div>';
  if(initialValue) row.querySelector('input').value=initialValue;
  return row;
}
function updateRows() {
  const rows=[...$('dates').children];
  rows.forEach((row,i)=>{
    row.querySelector('.idx').textContent=i+1;
    row.querySelector('input').setAttribute('aria-label','候選時段 '+(i+1));
    row.querySelector('[data-move="-1"]').disabled=i===0;
    row.querySelector('[data-move="1"]').disabled=i===rows.length-1;
    row.querySelector('[data-remove]').disabled=rows.length<=2;
  });
  $('addDate').disabled=rows.length>=5;
}
function createForm() {
  document.title='開一攤新聚會 · 下次就約這天';
  const presetTitle = (query.get('title')||'').slice(0,60);
  const presetPlace = (query.get('place')||'').slice(0,100);
  const presetThemeRaw = query.get('theme')||'';
  const hasPresetTheme = THEME_META.some(t=>t.id===presetThemeRaw);
  const initialTheme = hasPresetTheme ? presetThemeRaw : inferTheme(presetTitle,presetPlace);
  main.innerHTML='<section class="inner"><p class="kicker">聚會邀約單</p><h1>這次，約什麼？</h1><form id="create" class="box"><label class="field">聚會名稱<input name="title" maxlength="60" required placeholder="例如：下班吃麻辣鍋"></label><label class="field">地點（選填，成團後仍可補填）<input name="place" maxlength="100" placeholder="例如：台北・公館（或留白待定）"></label><label class="field">聚會備註（選填）<textarea name="note" maxlength="300" rows="2" placeholder="例如：每人預算約 800、菜單連結、可帶伴侶…"></textarea></label><div class="field">預覽卡片插畫<p class="hint">分享到 LINE 群組時的預覽圖，會依名稱自動推薦，也可手動切換。</p>'+themePickerHTML(initialTheme)+'</div><label class="field">你的暱稱<input name="name" maxlength="24" required placeholder="群組認得出的名字"></label><h3>你能到的候選時段</h3><p class="hint">台灣時間。同時達標時，依下列順序優先定案（可用 ↑ ↓ 調整）。</p><div id="dates"></div><button type="button" id="addDate" class="sub">＋ 加一個時段（自動帶入隔天同時段）</button><label class="field">幾人就成團？（含你）<input name="quorum" type="number" min="2" max="99" required value="4"></label><label class="field">回覆期限（選填）<input name="deadline" type="datetime-local"></label><div class="chips"><button type="button" class="chip" data-dl="24">設為最早時段前 1 天</button><button type="button" class="chip" data-dl="3">前 3 小時</button><button type="button" class="chip" data-dl="0">清空（預設最早時段）</button></div><p class="hint">預留期限方便提前訂餐廳；未達門檻時你仍可手動以現有人數定案。</p><button class="solid">建立邀約單 ↗</button></form></section>';
  const form=$('create');
  if(presetTitle) form.elements.title.value=presetTitle;
  if(presetPlace) form.elements.place.value=presetPlace;
  form.elements.name.value=savedName();
  let manualTheme = hasPresetTheme;
  const syncAutoTheme = ()=>{
    if(manualTheme) return;
    const rec = inferTheme(form.elements.title.value, form.elements.place.value);
    const radio = form.querySelector('input[name="theme"][value="'+rec+'"]');
    if(radio) radio.checked = true;
  };
  form.elements.title.addEventListener('input',syncAutoTheme);
  form.elements.place.addEventListener('input',syncAutoTheme);
  form.querySelector('.theme-grid').addEventListener('change',()=>{manualTheme=true;});

  $('dates').append(dateRow(1,defaultEvening(1)),dateRow(2,defaultEvening(2)));
  updateRows();
  $('addDate').onclick=()=>{
    const inputs=[...$('dates').querySelectorAll('input')];
    const lastMs=fromInput(inputs.at(-1)?.value||'');
    const nextVal=Number.isFinite(lastMs)?toInput(lastMs+86400000):defaultEvening(inputs.length+1);
    $('dates').append(dateRow(inputs.length+1,nextVal));
    updateRows();
  };
  $('dates').onclick=e=>{
    const btn=e.target.closest('button');
    if(!btn) return;
    const row=btn.closest('.date-row');
    if(btn.hasAttribute('data-remove')){row.remove();updateRows();}
    else if(btn.dataset.move==='-1' && row.previousElementSibling){row.parentNode.insertBefore(row,row.previousElementSibling);updateRows();}
    else if(btn.dataset.move==='1' && row.nextElementSibling){row.parentNode.insertBefore(row.nextElementSibling,row);updateRows();}
  };
  form.querySelector('.chips').onclick=e=>{
    const btn=e.target.closest('[data-dl]');
    if(!btn) return;
    const hrs=Number(btn.dataset.dl);
    if(!hrs){form.elements.deadline.value='';return;}
    const valid=[...form.querySelectorAll('input[name="slot"]')].map(el=>fromInput(el.value)).filter(Number.isFinite);
    if(!valid.length){notify('請先選擇候選時段');return;}
    const target=Math.min(...valid)-hrs*3600000;
    if(target<=Date.now()){notify('距離最早時段不足 '+hrs+' 小時，請手動選擇期限');return;}
    form.elements.deadline.value=toInput(target);
  };
  const key=newKey();
  form.onsubmit=async e=>{
    e.preventDefault();
    if(pending)return;
    pending=true;
    const data=new FormData(form);
    rememberName(data.get('name'));
    try {
      const result=await request('',{...Object.fromEntries(data),quorum:Number(data.get('quorum')),slots:data.getAll('slot')},key);
      localStorage.setItem('next-hangout:'+result.id,key);
      touchRecent(result.id);
      location.assign('/g/'+result.id);
    } catch(err){notify(err.message);pending=false;}
  };
}

function inviteURL(){
  const local=['localhost','127.0.0.1','[::1]'].includes(location.hostname);
  return (local && state?.lanOrigin ? state.lanOrigin : location.origin)+'/g/'+id;
}
function inviteMessage(s){
  const lines=['📣 '+s.host+' 揪團：'+s.title,'📍 '+(s.place||'地點待定')+'　｜　'+s.quorum+' 人成團'];
  if(s.note) lines.push('📝 '+s.note);
  lines.push('👉 點連結勾選你有空的時間：',inviteURL());
  return lines.join('\n');
}
function confirmedMessage(s){
  const lines=['🎉 約好了！'+s.title,'🗓 '+date.format(s.slots[s.winner].time)+'（台灣時間）','📍 '+(s.place||'地點待定')];
  if(s.note) lines.push('📝 '+s.note);
  lines.push('🙋 出席（'+s.attending.length+' 人）：'+s.attending.join('、'),inviteURL());
  return lines.join('\n');
}
function lineShareURL(text){
  return 'https://line.me/R/share?text='+encodeURIComponent(text);
}
// iPads report a Macintosh user agent, so check the touch points as well.
const phone=/Android|iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints>1);
// Only LINE on phones understands line.me/R/share. A computer lands on LINE's homepage, so copy the same text there.
async function sendToLine(e,text){
  if(phone) return;
  e.preventDefault();
  const link=e.currentTarget;
  if(await copyText(text)) flash(link,'已複製，貼到 LINE');
}
function flash(button,text){
  button.dataset.label=button.dataset.label??button.textContent; // A second click must not save the copied message as the label.
  button.textContent=text;
  clearTimeout(button.flashing);
  button.flashing=setTimeout(()=>{button.textContent=button.dataset.label;},2200);
}
function googleCalendarURL(s){
  const start=s.slots[s.winner].time;
  const end=start+2*3600000;
  const detailLines=['出席：'+s.attending.join('、')];
  if(s.note) detailLines.push('備註：'+s.note);
  detailLines.push('邀約連結：'+inviteURL());
  const params=new URLSearchParams({
    action:'TEMPLATE',
    text:s.title,
    dates:calUTC(start)+'/'+calUTC(end),
    location:s.place||'',
    details:detailLines.join('\n')
  });
  return 'https://calendar.google.com/calendar/render?'+params.toString();
}
function downloadICS(s){
  const start=s.slots[s.winner].time;
  const end=start+2*3600000;
  const clean=v=>String(v||'').replace(/[\r\n,;\\]/g,' ');
  const descParts=['出席：'+s.attending.join('、')];
  if(s.note) descParts.push('備註：'+s.note);
  descParts.push(inviteURL());
  const ics=[
    'BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//NextHangout//TW',
    'BEGIN:VEVENT',
    'UID:'+id+'@next-hangout',
    'DTSTAMP:'+calUTC(now()),
    'DTSTART:'+calUTC(start),
    'DTEND:'+calUTC(end),
    'SUMMARY:'+clean(s.title),
    'LOCATION:'+clean(s.place||'地點待定'),
    'DESCRIPTION:'+clean(descParts.join(' ')),
    'END:VEVENT','END:VCALENDAR'
  ].join('\r\n');
  const a=document.createElement('a');
  a.href='data:text/calendar;charset=utf-8,'+encodeURIComponent(ics);
  a.download=s.title.slice(0,20)+'.ics';
  a.click();
}
async function copyText(text, okMsg='已複製，可以貼到 LINE 群組了') {
  try {await navigator.clipboard.writeText(text);notify(okMsg);return true;}
  catch {
    $('manual').hidden=false;
    $('manual').value=text;
    $('manual').focus();$('manual').select();
    notify('已選取文字，請'+(phone?'長按':'按 Ctrl+C（Mac 按 ⌘C）')+'複製後貼到群組');
    return false;
  }
}

function confirmChoices(s) {
  const cur=now();
  const choices=s.slots.map((slot,i)=>({i,size:slot.names.length,open:slot.time>cur,label:date.format(slot.time)+'（'+slot.names.length+' 人可到）'})).filter(c=>c.open);
  if(!choices.some(c=>c.i===hostPick)) hostPick=null;
  const picked=hostPick ?? [...choices].sort((a,b)=>b.size-a.size)[0]?.i;
  return {choices,picked};
}
function hostDecisionForms(s) {
  const {choices,picked}=confirmChoices(s);
  if(!choices.length) return '<p class="hint">所有候選時段皆已過去。</p>';
  const options=choices.map(({i,label})=>'<option value="'+i+'"'+(i===picked?' selected':'')+'>'+label+'</option>').join('');
  return '<form id="confirm" class="stack-form"><label class="field">以現有人數定案<select name="slot" id="confirmSlot">'+options+'</select></label><button class="sub">就約這天</button></form><form id="extend" class="stack-form"><label class="field">調整回覆期限至<input type="datetime-local" name="deadline" value="'+toInput(s.deadline)+'" required></label><button class="sub">更新期限</button></form>';
}

function hostPanelHTML(s, hostDraft=null) {
  if(!s.isHost || s.status==='closed') return '';
  const cur=now();
  const canEdit = s.status!=='confirmed' || s.slots[s.winner].time>cur;
  if(!canEdit) return '';
  const valTitle = hostDraft ? hostDraft.title : s.title;
  const valPlace = hostDraft ? hostDraft.place : s.place;
  const valNote = hostDraft ? hostDraft.note : (s.note||'');
  const valTheme = hostDraft ? hostDraft.theme : (s.theme||'food');
  const infoForm='<form id="updateInfo" class="stack-form"><label class="field">聚會名稱<input name="title" maxlength="60" required value="'+esc(valTitle)+'"></label><label class="field">聚會地點／訂位資訊<input name="place" maxlength="100" value="'+esc(valPlace)+'" placeholder="例如：詹記敦南店（19:00 訂位 Brad）"></label><label class="field">聚會備註<textarea name="note" maxlength="300" rows="2" placeholder="例如：每人預算約 800、菜單連結…">'+esc(valNote)+'</textarea></label><div class="field">預覽卡片插畫'+themePickerHTML(valTheme)+'</div><button class="sub">儲存聚會資訊</button></form>';
  const earlyForms = s.status==='open' ? hostDecisionForms(s) : '';
  const backup='<div class="backup-box"><p class="hint">從 LINE 換開 Safari／Chrome 或換手機時，可用下方專屬連結接手發起人權限（<strong>請勿貼到群組</strong>）：</p><button type="button" class="sub" id="copyHostLink">複製主揪備份連結</button></div>';
  const closeBtn='<hr><button type="button" class="sub danger-text" id="close">'+(s.status==='confirmed'?'取消這場聚會':'結束這一攤')+'</button>';
  if(s.status==='expired'){
    return '<div class="box"><h3>發起人選項</h3>'+hostDecisionForms(s)+infoForm+backup+closeBtn+'</div>';
  }
  const openAttr = hostDraft?.panelOpen ? ' open' : '';
  return '<details class="box host-panel"'+openAttr+'><summary>發起人管理（編輯標題／地點／備註／換機備份）</summary><div class="panel-body">'+infoForm+earlyForms+backup+closeBtn+'</div></details>';
}

function layoutFor(s, draft={}) {
  const cur=now();
  const nameVal = s.me?.name || savedName();
  document.title = s.title + ' · 下次就約這天';
  const noteBlock = s.note ? '<div class="note-box">'+formatNote(s.note)+'</div>' : '';
  const head = s.status==='confirmed'
    ? '<p class="kicker">'+esc(s.host)+' 發起的聚會</p><h1>'+esc(s.title)+'</h1><p class="subhead">'+esc(s.place || '地點待定')+'　／　'+s.quorum+' 人成團</p>'
    : '<div class="invite-banner"><img class="invite-thumb" src="'+themeImg(s.theme)+'" alt="" width="64" height="64"><div><p class="kicker" style="margin:0">'+esc(s.host)+' 發起的聚會</p></div></div><h1>'+esc(s.title)+'</h1><p class="subhead">'+esc(s.place || '地點待定')+'　／　'+s.quorum+' 人成團</p>'+noteBlock;
  let middle='';
  if(s.status==='open'){
    middle='<form id="vote" class="box"><div class="box-head"><h2>哪些時間你能到？</h2><span class="live-dot">即時同步</span></div><p class="hint">可複選・台灣時間・同時達標依序定案</p><div id="slots"></div><p id="unavailable" class="hint unavailable" hidden></p><label class="field">你的暱稱<input name="name" maxlength="24" value="'+esc(nameVal)+'" required placeholder="群組認得出的名字"></label><p class="hint">送出後，任一時段湊齊 '+s.quorum+' 人即刻成團！成團前可隨時修改；全不勾選代表這幾個時間都無法配合。</p><button class="solid">'+(s.me?'更新我的回覆':'確認我能到的時段')+'</button></form><p class="hint">回覆截止於 '+date.format(s.deadline)+'</p><div class="box share-box"><h3>丟進群組揪人</h3><div class="bar"><button type="button" class="solid" id="shareCopy">複製群組邀請文案</button><a class="line-btn" id="lineInvite" target="_blank" rel="noopener" href="'+esc(lineShareURL(inviteMessage(s)))+'">傳送到 LINE ↗</a><button type="button" class="sub" id="link">僅複製網址</button></div></div>';
  }else if(s.status==='confirmed'){
    const stampClass = justConfirmed ? 'done pop' : 'done';
    justConfirmed = false;
    const nextParams = new URLSearchParams({create:'',title:s.title,place:s.place,theme:s.theme||'food'});
    middle='<div class="ticket-card"><div class="ticket-head"><span>聚會定案單</span><span>'+s.quorum+' 人門檻達成</span></div><img class="ticket-cover" src="'+themeImg(s.theme,false)+'" alt="" width="820" height="330"><div class="ticket-inner"><span class="'+stampClass+'">約好了</span><h2>'+date.format(s.slots[s.winner].time)+'</h2><p class="ticket-place">📍 '+esc(s.place||'地點待定')+'</p>'+noteBlock+'<div id="attendees-faces" class="ticket-faces"></div><p id="attendees" class="guestlist"></p><div class="bar"><button type="button" id="resultCopy" class="solid">複製群組公告</button><a class="line-btn" id="lineResult" target="_blank" rel="noopener" href="'+esc(lineShareURL(confirmedMessage(s)))+'">傳送到 LINE ↗</a></div><div class="bar cal-bar"><a class="sub" id="gcal" target="_blank" rel="noopener" href="'+esc(googleCalendarURL(s))+'">＋ Google 行事曆</a><button type="button" class="sub" id="icsBtn">下載 .ics</button><a class="quiet" href="/?'+esc(nextParams.toString())+'">換我約下一攤 ↗</a></div></div></div>';
    if(s.slots[s.winner].time>cur && !s.isHost){
      middle+='<form id="attend" class="box">'+(s.me?'':'<label class="field">你的暱稱<input name="name" maxlength="24" value="'+esc(nameVal)+'" required placeholder="輸入暱稱直接加一"></label>')+'<button class="sub">'+(s.me?.attending?'取消我的出席':'我也要去 ＋1')+'</button></form>';
    }
    middle+='<a href="https://portaly.cc/bradmakeitagain/support" target="_blank" rel="noopener noreferrer" style="display:flex;align-items:center;justify-content:center;width:fit-content;min-height:44px;margin:4px auto 0;font-size:13px;font-weight:400;color:inherit;text-underline-offset:3px">☕ 請 Brad 喝杯咖啡</a>';
  }else if(s.status==='expired'){
    const bestSlot = (s.slots.filter(x=>x.time>cur).sort((a,b)=>b.names.length-a.names.length)[0] || s.slots[0]);
    middle='<div class="box"><h2>回覆截止了</h2><p class="hint">目前最多人可到的時段：'+date.format(bestSlot.time)+'（'+bestSlot.names.length+' 人）</p><div id="slots"></div><p id="unavailable" class="hint unavailable" hidden></p></div>';
  }else middle='<div class="box"><h2>這一攤已結束</h2><p class="hint">發起人已關閉或取消這場邀約。</p><a class="primary" href="/?create">開一攤新的邀約</a></div>';

  main.innerHTML='<section class="inner">'+head+middle+hostPanelHTML(s,draft.host)+'<textarea id="manual" aria-label="可複製的分享內容" hidden readonly></textarea></section>';

  const nameInput = document.querySelector(NAME_INPUT);
  if(nameInput && draft.name) nameInput.value=draft.name;
  if($('link')) $('link').onclick=()=>copyText(inviteURL(),'已複製邀請連結');
  if($('shareCopy')) $('shareCopy').onclick=()=>copyText(inviteMessage(state));
  if($('lineInvite')) $('lineInvite').onclick=e=>sendToLine(e,inviteMessage(state));
  if($('copyHostLink')) $('copyHostLink').onclick=()=>copyText(inviteURL()+'#host='+deviceKey(),'已複製主揪備份連結（請勿貼到群組）');

  if($('slots')) {
    const activePicks = dirtyPicks ?? s.me?.picks ?? [];
    $('slots').innerHTML=s.slots.map((slot,i)=>{
      const expiredSlot = slot.time<=cur;
      const checked = activePicks.includes(i) ? 'checked ' : '';
      const disabled = (s.isHost || expiredSlot) ? 'disabled' : '';
      return '<label class="slot'+(expiredSlot?' slot-past':'')+'">'+(s.status==='open'?'<input type="checkbox" name="pick" value="'+i+'" '+checked+disabled+'>':'<span>·</span>')+'<span class="slot-main"><span class="slot-time">'+date.format(slot.time)+'</span><span class="slot-who" id="who-'+i+'"></span></span><strong id="count-'+i+'"></strong></label>';
    }).join('');
    $('slots').onchange=()=>{
      dirtyPicks=[...$('slots').querySelectorAll('input[name="pick"]:checked')].map(el=>Number(el.value));
    };
  }
  if($('vote')) $('vote').onsubmit=e=>{
    e.preventDefault();const data=new FormData(e.target);
    const name=data.get('name');
    rememberName(name);
    mutate('vote',{name,picks:s.isHost?s.slots.map((_,i)=>i):data.getAll('pick').map(Number)});
  };
  if($('attend')) $('attend').onsubmit=e=>{
    e.preventDefault();
    const name=state.me?.name || new FormData(e.target).get('name');
    rememberName(name);
    mutate('attend',{name,attending:!state.me?.attending});
  };
  if($('resultCopy')) $('resultCopy').onclick=()=>copyText(confirmedMessage(state));
  if($('lineResult')) $('lineResult').onclick=e=>sendToLine(e,confirmedMessage(state));
  if($('icsBtn')) $('icsBtn').onclick=()=>downloadICS(state);
  if($('updateInfo')) {
    $('updateInfo').addEventListener('input',()=>{hostFormDirty=true;});
    $('updateInfo').addEventListener('change',()=>{hostFormDirty=true;});
    $('updateInfo').onsubmit=async e=>{
      e.preventDefault();
      const fd = new FormData(e.target);
      await mutate('update',{
        title:fd.get('title'),
        place:fd.get('place'),
        note:fd.get('note'),
        theme:fd.get('theme')
      });
    };
  }
  if($('confirmSlot')) {
    // 點開選單就算選過，之後有人回覆也不會在發起人眼前換掉日期
    $('confirmSlot').onfocus=$('confirmSlot').onchange=()=>{hostPick=Number($('confirmSlot').value);};
  }
  for(const action of ['confirm','extend']){
    if($(action)) $(action).onsubmit=e=>{
      e.preventDefault();const data=Object.fromEntries(new FormData(e.target));if(action==='confirm') data.slot=Number(data.slot);mutate(action,data);
    };
  }
  if($('close')) $('close').onclick=()=>{if(window.confirm('確定要結束／取消這一攤嗎？'))mutate('close',{});};
}

const NAME_INPUT = '#vote input[name="name"], #attend input[name="name"]';
function captureDraft(){
  const nameInput = document.querySelector(NAME_INPUT);
  // 只留正在改的暱稱；沒動過的跟著伺服器更新。
  const draft = {name:nameInput && nameInput.value!==nameInput.defaultValue ? nameInput.value : '', host:null};
  const infoForm = $('updateInfo');
  const panel = document.querySelector('details.host-panel');
  if(infoForm && hostFormDirty){
    const fd = new FormData(infoForm);
    draft.host = {
      panelOpen:panel ? panel.open : true,
      title:String(fd.get('title')||''),
      place:String(fd.get('place')||''),
      note:String(fd.get('note')||''),
      theme:String(fd.get('theme')||'food')
    };
  } else if(panel?.open){
    draft.host = {
      panelOpen:true,
      title:state?.title||'',
      place:state?.place||'',
      note:state?.note||'',
      theme:state?.theme||'food'
    };
  }
  return draft;
}

function render(s) {
  if(Number.isFinite(s.now)) clockOffset = s.now - Date.now();
  const cur = now();
  const draft = captureDraft();
  const slotExpiryMask = s.slots.map(slot=>slot.time<=cur);
  const next=JSON.stringify([s.status,s.deadline,s.title,s.place,s.note,s.theme,s.isHost,s.me,slotExpiryMask]);
  if(s.status==='confirmed' && state?.status!=='confirmed') document.dispatchEvent?.(new Event('brad:finish'));
  state=s;
  if(layout!==next){layout=next;layoutFor(s,draft);}
  if($('slots')) s.slots.forEach(({time,names},i)=>{
    $('who-'+i).innerHTML=facesHTML(names)+'<small>'+esc(names.join('、'))+'</small>';
    const badge=$('count-'+i);
    if(time<=cur){
      badge.textContent='已過期';
      badge.className='muted';
    }else if(s.status==='expired'){
      badge.textContent=names.length+' 人可到';
      badge.className='';
    }else{
      const gap=Math.max(0,s.quorum-names.length);
      badge.textContent=gap===1?'差 1 人！':gap===0?'已達標':'差 '+gap+' 人';
      badge.className=gap===1?'almost':'';
    }
  });
  if($('confirmSlot')) {
    const {choices,picked}=confirmChoices(s);
    for(const option of $('confirmSlot').options) {
      const label=choices.find(c=>String(c.i)===option.value)?.label;
      if(label && option.textContent!==label) option.textContent=label;
    }
    $('confirmSlot').value=String(picked);
  }
  if($('unavailable')){
    const list=s.unavailable||[];
    $('unavailable').hidden=!list.length;
    $('unavailable').textContent=list.length?'已回覆無法配合：'+list.join('、'):'';
  }
  if($('attendees')){
    $('attendees-faces').innerHTML=facesHTML(s.attending);
    $('attendees').textContent='出席 '+s.attending.length+' 人：'+s.attending.join('、');
  }
  if($('lineInvite')) $('lineInvite').href=lineShareURL(inviteMessage(s));
  if($('lineResult')) $('lineResult').href=lineShareURL(confirmedMessage(s));
  if($('gcal')) $('gcal').href=googleCalendarURL(s);
}

let version=0;
async function refresh(){
  if(pending)return;
  const current=++version;
  try {
    const s=await request('/'+id,null,deviceKey());
    if(current===version){
      touchRecent(id);
      render(s);
    }
  } catch(err){if(current===version){
      if(err.status===404){
        removeRecent(id);
        main.innerHTML='<section class="inner"><h1>找不到這一攤</h1><p>請確認朋友傳來的邀請連結是否完整，或這場聚會已被移除。</p><a class="primary" href="/">回首頁</a></section>';
      } else if(state) notify(err.message);
      else {
        main.innerHTML='<section class="inner"><h1>還沒讀到這一攤</h1><p>'+esc(err.message)+'</p><button type="button" class="primary" id="retry">重新讀取</button></section>';
        $('retry').onclick=refresh;
        setTimeout(()=>{if(!state)refresh();},5000);
      }
    }}
}
async function mutate(action,data) {
  if(pending)return;
  pending=true;
  const prevStatus=state?.status;
  ++version;
  try {
    const next=await request('/'+id+'/'+action,data,deviceKey());
    dirtyPicks=null;
    if(action==='update') hostFormDirty=false; // 沒存成功時，填到一半的內容要留著
    touchRecent(id);
    if(prevStatus!=='confirmed' && next.status==='confirmed'){
      justConfirmed=true;
      render(next);
      notify('約好了！已湊齊成團 🎉');
    } else {
      render(next);
      notify('已更新');
    }
  } catch(err){
    if(err.status===409 && err.message.includes('暱稱已有人使用')){
      notify('這個暱稱已回覆過囉！若你剛從 LINE 換開 Safari／Chrome，請回原瀏覽器修改，避免重複算票。');
    } else {
      notify(err.message);
    }
    if(err.status===409){pending=false;await refresh();return;}
  } finally {
    pending=false;
  }
}

async function loadRecentHome(){
  const box = $('recent');
  if(!box) return;
  const ids = readRecentIds();
  if(!ids.length) return;
  try {
    const items = ids.map(gid=>{
      let token='';
      try { token = localStorage.getItem('next-hangout:'+gid)||''; } catch {}
      return {id:gid,token};
    });
    const res = await fetch('/api/recent',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({items})
    });
    if(!res.ok) return;
    const data = await res.json();
    const validIds = new Set(data.items.map(x=>x.id));
    if(validIds.size !== ids.length) writeRecentIds(ids.filter(x=>validIds.has(x)));
    if(!data.items.length){box.hidden=true;return;}
    const renderRecent = list=>{
      if(!list.length){box.hidden=true;return;}
      box.hidden=false;
      box.innerHTML='<div class="recent-head"><h2>我最近參與／發起的聚會</h2><small class="meta">僅顯示於這台裝置</small></div><div class="recent-grid">'+list.map(item=>{
        const role = item.isHost ? '<span class="pill pill-host">你發起</span>'
          : item.attending ? '<span class="pill pill-ok">已出席</span>'
          : item.replied ? '<span class="pill">已回覆</span>' : '';
        let statusPill='';
        if(item.status==='confirmed' && item.winnerTime){
          statusPill='<span class="pill pill-ok">約好了 · '+esc(shortDate.format(item.winnerTime))+'</span>';
        } else if(item.status==='open'){
          statusPill='<span class="pill pill-open">'+(item.gap===0?'已達標':'差 '+item.gap+' 人成團')+'</span>';
        } else if(item.status==='expired'){
          statusPill='<span class="pill pill-muted">回覆截止</span>';
        } else {
          statusPill='<span class="pill pill-muted">已結束</span>';
        }
        const sub = item.place ? esc(item.place) : esc(item.host)+' 發起';
        return '<div class="recent-item" data-id="'+item.id+'"><a class="recent-link" href="/g/'+item.id+'"><img class="recent-thumb" src="'+themeImg(item.theme)+'" alt="" width="48" height="48"><span class="recent-meta"><span class="recent-title">'+esc(item.title)+'</span><span class="recent-sub">'+role+statusPill+'<span>'+sub+'</span></span></span></a><button type="button" class="recent-del" data-del="'+item.id+'" aria-label="從近期列表隱藏">×</button></div>';
      }).join('')+'</div>';
    };
    let currentList = data.items;
    renderRecent(currentList);
    box.onclick = e=>{
      const btn = e.target.closest('[data-del]');
      if(!btn) return;
      const targetId = btn.dataset.del;
      removeRecent(targetId);
      currentList = currentList.filter(x=>x.id!==targetId);
      renderRecent(currentList);
    };
  } catch {}
}

if(id){
  const claimed=claimHostHash();
  main.innerHTML='<section class="inner"><p>正在讀取邀約…</p></section>';
  refresh().then(()=>{if(claimed)notify('已啟用發起人管理權限');});
  let es;
  if(window.EventSource){
    es=new EventSource('/api/g/'+id+'/events');
    es.onmessage=()=>refresh();
    // 斷線期間的更新不會補送，重新連上時自己讀一次。
    let opened=false;
    es.onopen=()=>{if(opened)refresh();opened=true;};
  }
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
  setInterval(()=>{if(!document.hidden && (!es || es.readyState!==1))refresh();},10000);
}else if(query.has('create'))createForm();
else {
  loadRecentHome();
  $('demo').onclick=()=>{
    const done=$('demo').classList.toggle('played');
    $('demo-faces').innerHTML=done?'<i>安</i><i>凱</i><i>B</i><i class="you">你</i>':'<i>安</i><i>凱</i><i>B</i>';
    $('demo-badge').textContent=done?'約好了！':'試玩';
    $('demo-badge').className=done?'demo-stamp':'';
    $('demo-count').textContent=done?'4 / 4 人 · 約好了':'3 / 4 人';
    $('demo').textContent=done?'已成團！再玩一次 ↺':'差你一位，試試看 ↗';
  };
}
