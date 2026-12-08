const $ = id => document.getElementById(id);
const main = $('main');
const query = new URLSearchParams(location.search);
const id = /^\/g\/([a-f0-9]{16})$/.exec(location.pathname)?.[1];
const esc = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date = new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'numeric',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const toInput = ms => new Date(ms + 8 * 3600000).toISOString().slice(0,16);
const fromInput = v => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) ? Date.parse(v + ':00+08:00') : NaN;
const calUTC = ms => new Date(ms).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,'');

let state, layout, pending=false, timer, clockOffset=0, dirtyPicks=null, justConfirmed=false;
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
async function request(path,data,key) {
  const res=await fetch('/api/g'+path,{method:data?'POST':'GET',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:data?JSON.stringify(data):undefined});
  const value=await res.json();
  if(!res.ok) throw Object.assign(new Error(value.error),{status:res.status});
  return value;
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
  main.innerHTML='<section class="inner"><p class="kicker">聚會邀約單</p><h1>這次，約什麼？</h1><form id="create" class="box"><label class="field">聚會名稱<input name="title" maxlength="60" required placeholder="例如：下班吃麻辣鍋"></label><label class="field">地點（選填，成團後仍可補填）<input name="place" maxlength="100" placeholder="例如：台北・公館（或留白待定）"></label><label class="field">你的暱稱<input name="name" maxlength="24" required placeholder="群組認得出的名字"></label><h3>你能到的候選時段</h3><p class="hint">台灣時間。同時達標時，依下列順序優先定案（可用 ↑ ↓ 調整）。</p><div id="dates"></div><button type="button" id="addDate" class="sub">＋ 加一個時段（自動帶入隔天同時段）</button><label class="field">幾人就成團？（含你）<input name="quorum" type="number" min="2" max="99" required value="4"></label><label class="field">回覆期限（選填）<input name="deadline" type="datetime-local"></label><div class="chips"><button type="button" class="chip" data-dl="24">設為最早時段前 1 天</button><button type="button" class="chip" data-dl="3">前 3 小時</button><button type="button" class="chip" data-dl="0">清空（預設最早時段）</button></div><p class="hint">預留期限方便提前訂餐廳；未達門檻時你仍可手動以現有人數定案。</p><button class="solid">建立邀約單 ↗</button></form></section>';
  const form=$('create');
  if(query.get('title'))form.elements.title.value=query.get('title').slice(0,60);
  if(query.get('place'))form.elements.place.value=query.get('place').slice(0,100);
  form.elements.name.value=savedName();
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
      location.assign('/g/'+result.id);
    } catch(err){notify(err.message);pending=false;}
  };
}

function inviteURL(){
  const local=['localhost','127.0.0.1','[::1]'].includes(location.hostname);
  return (local && state?.lanOrigin ? state.lanOrigin : location.origin)+'/g/'+id;
}
function inviteMessage(s){
  return ['📣 '+s.host+' 揪團：'+s.title,'📍 '+(s.place||'地點待定')+'　｜　'+s.quorum+' 人成團','👉 點連結勾選你有空的時間：',inviteURL()].join('\n');
}
function confirmedMessage(s){
  return ['🎉 約好了！'+s.title,'🗓 '+date.format(s.slots[s.winner].time)+'（台灣時間）','📍 '+(s.place||'地點待定'),'🙋 出席（'+s.attending.length+' 人）：'+s.attending.join('、'),inviteURL()].join('\n');
}
function lineShareURL(text){
  return 'https://line.me/R/share?text='+encodeURIComponent(text);
}
function googleCalendarURL(s){
  const start=s.slots[s.winner].time;
  const end=start+2*3600000;
  const params=new URLSearchParams({
    action:'TEMPLATE',
    text:s.title,
    dates:calUTC(start)+'/'+calUTC(end),
    location:s.place||'',
    details:'出席：'+s.attending.join('、')+'\n邀約連結：'+inviteURL()
  });
  return 'https://calendar.google.com/calendar/render?'+params.toString();
}
function downloadICS(s){
  const start=s.slots[s.winner].time;
  const end=start+2*3600000;
  const clean=v=>String(v||'').replace(/[\r\n,;\\]/g,' ');
  const ics=[
    'BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//NextHangout//TW',
    'BEGIN:VEVENT',
    'UID:'+id+'@next-hangout',
    'DTSTAMP:'+calUTC(now()),
    'DTSTART:'+calUTC(start),
    'DTEND:'+calUTC(end),
    'SUMMARY:'+clean(s.title),
    'LOCATION:'+clean(s.place||'地點待定'),
    'DESCRIPTION:'+clean('出席：'+s.attending.join('、')+' '+inviteURL()),
    'END:VEVENT','END:VCALENDAR'
  ].join('\r\n');
  const a=document.createElement('a');
  a.href='data:text/calendar;charset=utf-8,'+encodeURIComponent(ics);
  a.download=s.title.slice(0,20)+'.ics';
  a.click();
}
async function copyText(text, okMsg='已複製，可以貼到 LINE 群組了') {
  try {await navigator.clipboard.writeText(text);notify(okMsg);}
  catch {
    $('manual').hidden=false;
    $('manual').value=text;
    $('manual').focus();$('manual').select();
    notify('已選取文字，請長按複製後貼到群組');
  }
}

function hostDecisionForms(s) {
  const cur=now();
  const future=s.slots.map((slot,i)=>({slot,i})).filter(({slot})=>slot.time>cur);
  if(!future.length) return '<p class="hint">所有候選時段皆已過去。</p>';
  const best=[...future].sort((a,b)=>b.slot.names.length-a.slot.names.length)[0].i;
  const options=future.map(({slot,i})=>'<option value="'+i+'"'+(i===best?' selected':'')+'>'+date.format(slot.time)+'（'+slot.names.length+' 人可到）</option>').join('');
  return '<form id="confirm" class="stack-form"><label class="field">以現有人數定案<select name="slot">'+options+'</select></label><button class="sub">就約這天</button></form><form id="extend" class="stack-form"><label class="field">調整回覆期限至<input type="datetime-local" name="deadline" value="'+toInput(s.deadline)+'" required></label><button class="sub">更新期限</button></form>';
}

function hostPanelHTML(s) {
  if(!s.isHost || s.status==='closed') return '';
  const cur=now();
  const canEdit = s.status!=='confirmed' || s.slots[s.winner].time>cur;
  if(!canEdit) return '';
  const placeForm='<form id="updatePlace" class="stack-form"><label class="field">更新聚會地點／訂位備註<input name="place" maxlength="100" value="'+esc(s.place)+'" placeholder="例如：詹記敦南店（19:00 訂位 Brad）"></label><button class="sub">儲存地點</button></form>';
  const earlyForms = s.status==='open' ? hostDecisionForms(s) : '';
  const backup='<div class="backup-box"><p class="hint">從 LINE 換開 Safari／Chrome 或換手機時，可用下方專屬連結接手發起人權限（<strong>請勿貼到群組</strong>）：</p><button type="button" class="sub" id="copyHostLink">複製主揪備份連結</button></div>';
  const closeBtn='<hr><button type="button" class="sub danger-text" id="close">'+(s.status==='confirmed'?'取消這場聚會':'結束這一攤')+'</button>';
  if(s.status==='expired'){
    return '<div class="box"><h3>發起人選項</h3>'+hostDecisionForms(s)+placeForm+backup+closeBtn+'</div>';
  }
  return '<details class="box host-panel"><summary>發起人管理與換機備份</summary><div class="panel-body">'+placeForm+earlyForms+backup+closeBtn+'</div></details>';
}

function layoutFor(s, draftName='') {
  const cur=now();
  const nameVal = s.me?.name || draftName || savedName();
  document.title = s.title + ' · 下次就約這天';
  const head='<p class="kicker">'+esc(s.host)+' 發起的聚會</p><h1>'+esc(s.title)+'</h1><p class="subhead">'+esc(s.place || '地點待定')+'　／　'+s.quorum+' 人成團</p>';
  let middle='';
  if(s.status==='open'){
    middle='<form id="vote" class="box"><div class="box-head"><h2>哪些時間你能到？</h2><span class="live-dot">即時同步</span></div><p class="hint">可複選・台灣時間・同時達標依序定案</p><div id="slots"></div><p id="unavailable" class="hint unavailable" hidden></p><label class="field">你的暱稱<input name="name" maxlength="24" value="'+esc(nameVal)+'" required placeholder="群組認得出的名字"></label><p class="hint">送出後，任一時段湊齊 '+s.quorum+' 人即刻成團！成團前可隨時修改；全不勾選代表這幾個時間都無法配合。</p><button class="solid">'+(s.me?'更新我的回覆':'確認我能到的時段')+'</button></form><p class="hint">回覆截止於 '+date.format(s.deadline)+'</p><div class="box share-box"><h3>丟進群組揪人</h3><div class="bar"><button type="button" class="solid" id="shareCopy">複製群組邀請文案</button><a class="line-btn" id="lineInvite" target="_blank" rel="noopener" href="'+esc(lineShareURL(inviteMessage(s)))+'">傳送到 LINE ↗</a><button type="button" class="sub" id="link">僅複製網址</button></div></div>';
  }else if(s.status==='confirmed'){
    const stampClass = justConfirmed ? 'done pop' : 'done';
    justConfirmed = false;
    middle='<div class="ticket-card"><div class="ticket-head"><span>聚會定案單</span><span>'+s.quorum+' 人門檻達成</span></div><div class="ticket-inner"><span class="'+stampClass+'">約好了</span><h2>'+date.format(s.slots[s.winner].time)+'</h2><p class="ticket-place">📍 '+esc(s.place||'地點待定')+'</p><div id="attendees-faces" class="ticket-faces"></div><p id="attendees" class="guestlist"></p><div class="bar"><button type="button" id="resultCopy" class="solid">複製群組公告</button><a class="line-btn" id="lineResult" target="_blank" rel="noopener" href="'+esc(lineShareURL(confirmedMessage(s)))+'">傳送到 LINE ↗</a></div><div class="bar cal-bar"><a class="sub" id="gcal" target="_blank" rel="noopener" href="'+esc(googleCalendarURL(s))+'">＋ Google 行事曆</a><button type="button" class="sub" id="icsBtn">下載 .ics</button><a class="quiet" href="/?'+esc(new URLSearchParams({create:'',title:s.title,place:s.place}).toString())+'">換我約下一攤 ↗</a></div></div></div>';
    if(s.slots[s.winner].time>cur && !s.isHost){
      middle+='<form id="attend" class="box">'+(s.me?'':'<label class="field">你的暱稱<input name="name" maxlength="24" value="'+esc(nameVal)+'" required placeholder="輸入暱稱直接加一"></label>')+'<button class="sub">'+(s.me?.attending?'取消我的出席':'我也要去 ＋1')+'</button></form>';
    }
  }else if(s.status==='expired'){
    const bestSlot = (s.slots.filter(x=>x.time>cur).sort((a,b)=>b.names.length-a.names.length)[0] || s.slots[0]);
    middle='<div class="box"><h2>回覆截止了</h2><p class="hint">目前最多人可到的時段：'+date.format(bestSlot.time)+'（'+bestSlot.names.length+' 人）</p><div id="slots"></div><p id="unavailable" class="hint unavailable" hidden></p></div>';
  }else middle='<div class="box"><h2>這一攤已結束</h2><p class="hint">發起人已關閉或取消這場邀約。</p><a class="primary" href="/?create">開一攤新的邀約</a></div>';

  main.innerHTML='<section class="inner">'+head+middle+hostPanelHTML(s)+'<textarea id="manual" aria-label="可複製的分享內容" hidden readonly></textarea></section>';

  if($('link')) $('link').onclick=()=>copyText(inviteURL(),'已複製邀請連結');
  if($('shareCopy')) $('shareCopy').onclick=()=>copyText(inviteMessage(state));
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
  if($('icsBtn')) $('icsBtn').onclick=()=>downloadICS(state);
  if($('updatePlace')) $('updatePlace').onsubmit=e=>{
    e.preventDefault();
    mutate('update',{place:new FormData(e.target).get('place')});
  };
  for(const action of ['confirm','extend']){
    if($(action)) $(action).onsubmit=e=>{
      e.preventDefault();const data=Object.fromEntries(new FormData(e.target));if(action==='confirm') data.slot=Number(data.slot);mutate(action,data);
    };
  }
  if($('close')) $('close').onclick=()=>{if(window.confirm('確定要結束／取消這一攤嗎？'))mutate('close',{});};
}

function render(s) {
  if(Number.isFinite(s.now)) clockOffset = s.now - Date.now();
  const cur = now();
  const draftName = document.querySelector('input[name="name"]')?.value || '';
  const slotExpiryMask = s.slots.map(slot=>slot.time<=cur);
  const next=JSON.stringify([s.status,s.deadline,s.title,s.place,s.isHost,s.me,slotExpiryMask]);
  state=s;
  if(layout!==next){layout=next;layoutFor(s,draftName);}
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
    if(current===version)render(s);
  } catch(err){if(current===version){
      if(!state && err.status===404) main.innerHTML='<section class="inner"><h1>找不到這一攤</h1><p>請確認朋友傳來的邀請連結是否完整。</p><a class="primary" href="/">回首頁</a></section>';
      else notify(err.message);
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

if(id){
  const claimed=claimHostHash();
  main.innerHTML='<section class="inner"><p>正在讀取邀約…</p></section>';
  refresh().then(()=>{if(claimed)notify('已啟用發起人管理權限');});
  let es;
  if(window.EventSource){
    es=new EventSource('/api/g/'+id+'/events');
    es.onmessage=()=>refresh();
  }
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
  setInterval(()=>{if(!document.hidden && (!es || es.readyState!==1))refresh();},10000);
}else if(query.has('create'))createForm();
else $('demo').onclick=()=>{
  const done=$('demo').classList.toggle('played');
  $('demo-faces').innerHTML=done?'<i>安</i><i>凱</i><i>B</i><i class="you">你</i>':'<i>安</i><i>凱</i><i>B</i>';
  $('demo-badge').textContent=done?'約好了！':'試玩';
  $('demo-badge').className=done?'demo-stamp':'';
  $('demo-count').textContent=done?'4 / 4 人 · 約好了':'3 / 4 人';
  $('demo').textContent=done?'已成團！再玩一次 ↺':'差你一位，試試看 ↗';
};
