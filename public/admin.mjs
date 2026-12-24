const $ = id => document.getElementById(id);
const root = $('admin-main');
const esc = v => String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtTime = new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const fmtSlot = new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',month:'numeric',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

const THEME_IMG = {
  food:'/hotpot-s.webp',
  cafe:'/cafe-s.webp',
  drinks:'/drinks-s.webp',
  games:'/games-s.webp',
  outdoors:'/outdoors-s.webp'
};
const STATUS_LABEL = {
  all:'全部',
  open:'進行中',
  confirmed:'已成團',
  expired:'回覆截止',
  closed:'已結束'
};

let timer, filterStatus='all', searchQuery='', currentPage=1, debounceTimer;
const openDetails = new Map();

function notify(text){
  $('notice').textContent=text;
  clearTimeout(timer);
  timer=setTimeout(()=>{$('notice').textContent='';},5000);
}

function formatBytes(bytes){
  if(!bytes) return '記憶體模式';
  if(bytes < 1024) return bytes+' B';
  if(bytes < 1048576) return (bytes/1024).toFixed(1)+' KB';
  return (bytes/1048576).toFixed(2)+' MB';
}

function statusPill(status){
  const cls = status==='confirmed' ? 'pill-ok' : status==='open' ? 'pill-open' : 'pill-muted';
  return '<span class="pill '+cls+'">'+esc(STATUS_LABEL[status]||status)+'</span>';
}

async function api(path, method='GET', data=null){
  const headers = {'X-Admin-CSRF':'1'};
  if(data) headers['Content-Type']='application/json';
  const res = await fetch('/api/admin'+path,{method,headers,body:data?JSON.stringify(data):undefined});
  const body = await res.json();
  if(!res.ok){
    if(res.status===401 && path!=='/login') renderLogin();
    throw Object.assign(new Error(body.error||'操作失敗'),{status:res.status});
  }
  return body;
}

function renderLogin(){
  root.innerHTML='<section class="inner"><p class="kicker">ADMINISTRATION</p><h1>後台登入</h1><form id="loginForm" class="box"><label class="field">管理密碼（ADMIN_TOKEN）<input type="password" name="token" required autocomplete="current-password" placeholder="請輸入管理密碼"></label><button class="solid">登入管理後台</button></form></section>';
  $('loginForm').onsubmit = async e=>{
    e.preventDefault();
    const token = new FormData(e.target).get('token');
    try {
      await api('/login','POST',{token});
      notify('已登入管理後台');
      await initDashboard();
    } catch(err){
      notify(err.message);
    }
  };
}

function renderShell(){
  root.innerHTML=`
    <div class="admin-head">
      <div>
        <p class="kicker" style="margin:0">ADMIN DASHBOARD</p>
        <h1>營運數據與聚會管理</h1>
      </div>
      <div class="admin-actions">
        <button type="button" class="sub" id="refreshBtn">↻ 重新整理</button>
        <a class="sub" href="/api/admin/backup">⬇ 下載 SQLite 備份</a>
        <button type="button" class="sub danger-text" id="logoutBtn">登出</button>
      </div>
    </div>
    <section id="stats" class="stat-grid" aria-label="營運指標"></section>
    <details class="box" id="cleanupPanel">
      <summary style="cursor:pointer;font-weight:700">批次清理舊資料（過期／已關閉聚會）</summary>
      <form id="cleanupForm" class="panel-body">
        <div class="admin-toolbar">
          <label style="display:flex;align-items:center;gap:8px;font-weight:650">清理最後活動與時段皆已超過
            <input type="number" name="days" value="30" min="0" max="3650" style="width:96px"> 天
          </label>
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
            <input type="checkbox" name="includeConfirmed" style="width:20px;height:20px;min-height:20px">
            包含已辦完的成團聚會
          </label>
        </div>
        <div class="bar">
          <button type="button" class="sub" id="previewCleanup">預覽符合筆數</button>
          <button type="submit" class="sub danger-text">執行批次刪除</button>
        </div>
        <p id="cleanupPreview" class="hint"></p>
      </form>
    </details>
    <section class="box">
      <div class="tabs" id="statusTabs"></div>
      <form id="searchForm" class="admin-toolbar">
        <input type="search" id="searchInput" placeholder="搜尋標題、地點、備註、主揪或參與者暱稱、ID…">
        <button class="sub" type="submit">搜尋</button>
      </form>
      <div id="listMeta" class="hint"></div>
      <div id="gatheringList"></div>
      <div id="pager" class="bar" style="justify-content:space-between"></div>
    </section>
  `;

  $('refreshBtn').onclick = ()=>refreshAll();
  $('logoutBtn').onclick = async ()=>{
    await api('/logout','POST',{});
    notify('已登出');
    renderLogin();
  };

  const getCleanupPayload = dryRun=>{
    const fd = new FormData($('cleanupForm'));
    return {
      days:Number(fd.get('days')||0),
      includeConfirmed:fd.has('includeConfirmed'),
      dryRun
    };
  };
  $('previewCleanup').onclick = async ()=>{
    try {
      const res = await api('/cleanup','POST',getCleanupPayload(true));
      const names = res.sample.map(s=>`「${s.title}」`).join('、');
      $('cleanupPreview').textContent = res.count
        ? `符合條件共 ${res.count} 攤${names ? '（例如：'+names+(res.count>res.sample.length?'…':'')+'）' : ''}`
        : '目前沒有符合條件的舊資料。';
    } catch(err){ notify(err.message); }
  };
  $('cleanupForm').onsubmit = async e=>{
    e.preventDefault();
    try {
      const preview = await api('/cleanup','POST',getCleanupPayload(true));
      if(!preview.count){
        $('cleanupPreview').textContent='目前沒有符合條件的舊資料。';
        return;
      }
      if(!window.confirm(`確定要永久刪除符合條件的 ${preview.count} 筆舊聚會嗎？此操作無法復原（建議先下載備份）。`)) return;
      const done = await api('/cleanup','POST',getCleanupPayload(false));
      $('cleanupPreview').textContent=`已清理 ${done.deletedCount} 筆舊資料。`;
      notify(`已刪除 ${done.deletedCount} 筆舊聚會`);
      currentPage=1;
      await refreshAll();
    } catch(err){ notify(err.message); }
  };

  $('statusTabs').onclick = e=>{
    const btn = e.target.closest('[data-status]');
    if(!btn) return;
    filterStatus = btn.dataset.status;
    currentPage = 1;
    renderTabs();
    loadList();
  };

  $('searchForm').onsubmit = e=>{
    e.preventDefault();
    searchQuery = $('searchInput').value.trim();
    currentPage = 1;
    loadList();
  };
  $('searchInput').oninput = e=>{
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(()=>{
      searchQuery = e.target.value.trim();
      currentPage = 1;
      loadList();
    },250);
  };

  $('gatheringList').onclick = async e=>{
    const detailBtn = e.target.closest('[data-detail]');
    if(detailBtn){
      const gid = detailBtn.dataset.detail;
      if(openDetails.has(gid)){
        openDetails.delete(gid);
        loadList();
      } else {
        try {
          const detail = await api('/gatherings/'+gid);
          openDetails.set(gid,detail);
          loadList();
        } catch(err){ notify(err.message); }
      }
      return;
    }
    const delBtn = e.target.closest('[data-delete]');
    if(delBtn){
      const gid = delBtn.dataset.delete;
      const title = delBtn.dataset.title || gid;
      if(!window.confirm(`確定要刪除「${title}」（${gid}）嗎？刪除後無法復原。`)) return;
      try {
        await api('/gatherings/'+gid,'DELETE');
        openDetails.delete(gid);
        notify('已刪除該筆聚會');
        await refreshAll();
      } catch(err){ notify(err.message); }
    }
  };

  $('pager').onclick = e=>{
    const btn = e.target.closest('[data-page]');
    if(!btn) return;
    currentPage = Number(btn.dataset.page);
    loadList();
  };
}

function renderTabs(){
  $('statusTabs').innerHTML = Object.entries(STATUS_LABEL).map(([k,label])=>
    `<button type="button" class="tab${filterStatus===k?' active':''}" data-status="${k}">${label}</button>`
  ).join('');
}

async function loadOverview(){
  const s = await api('/overview');
  $('stats').innerHTML = `
    <div class="stat-card"><span>總聚會場次</span><strong>${s.total}</strong><small>今日 +${s.todayCount}　／　近 7 日 +${s.weekCount}</small></div>
    <div class="stat-card"><span>成團轉換率</span><strong>${s.confirmRate}%</strong><small>已成團 ${s.byStatus.confirmed} 攤（平均 ${s.avgConfirmedSize} 人）</small></div>
    <div class="stat-card"><span>進行中／未定案</span><strong>${s.byStatus.open} / ${s.byStatus.expired}</strong><small>進行中 ${s.byStatus.open}・截止 ${s.byStatus.expired}・結束 ${s.byStatus.closed}</small></div>
    <div class="stat-card"><span>累計參與人次</span><strong>${s.totalMembers}</strong><small>含發起人與所有投票／出席回覆</small></div>
    <div class="stat-card"><span>系統與資料庫</span><strong>${formatBytes(s.dbBytes)}</strong><small>目前在線 SSE 連線：${s.sseConnections}</small></div>
  `;
}

function detailHTML(d){
  const slots = d.slots.map((slot,i)=>{
    const win = d.winner===i ? ' <strong>（定案時段）</strong>' : '';
    return `<li>${esc(fmtSlot.format(slot.time))}${win} — ${slot.names.length} 人：${esc(slot.names.join('、')||'無')}</li>`;
  }).join('');
  const note = d.note ? `<p style="margin:6px 0"><strong>備註：</strong>${esc(d.note)}</p>` : '';
  const unavail = d.unavailable.length ? `<p style="margin:6px 0"><strong>無法配合：</strong>${esc(d.unavailable.join('、'))}</p>` : '';
  const attend = d.status==='confirmed' ? `<p style="margin:6px 0"><strong>最終出席（${d.attending.length} 人）：</strong>${esc(d.attending.join('、'))}</p>` : '';
  return `<div class="admin-detail">
    ${note}${attend}${unavail}
    <p style="margin:6px 0"><strong>候選時段明細：</strong></p>
    <ul style="margin:4px 0 8px;padding-left:20px">${slots}</ul>
    <small class="meta">回覆截止：${esc(fmtTime.format(d.deadline))}　｜　最後更新：${esc(fmtTime.format(d.updatedAt))}　｜　在線觀看 SSE：${d.sseSubscribers}</small>
  </div>`;
}

async function loadList(){
  const params = new URLSearchParams({status:filterStatus,q:searchQuery,page:String(currentPage),limit:'20'});
  const data = await api('/gatherings?'+params.toString());
  const totalPages = Math.max(1, Math.ceil(data.total / data.limit));
  $('listMeta').textContent = `共 ${data.total} 筆聚會（第 ${data.page} / ${totalPages} 頁）`;
  if(!data.items.length){
    $('gatheringList').innerHTML = '<p class="hint" style="padding:12px 0">沒有符合篩選條件的聚會。</p>';
  } else {
    $('gatheringList').innerHTML = data.items.map(item=>{
      const progress = item.status==='confirmed' && item.winnerTime
        ? `定案：${esc(fmtSlot.format(item.winnerTime))}（${item.attendingCount} 人出席）`
        : `最高進度：${item.bestCount} / ${item.quorum} 人（共 ${item.memberCount} 人回覆）`;
      const expanded = openDetails.get(item.id);
      return `<article class="admin-item">
        <div class="admin-item-top">
          <div class="admin-item-title">
            <img src="${THEME_IMG[item.theme]||'/hotpot-s.webp'}" alt="" width="42" height="42">
            <div>
              <h3>${esc(item.title)} ${statusPill(item.status)}</h3>
              <div class="admin-meta">
                <span>主揪：<strong>${esc(item.host)}</strong></span>
                <span>📍 ${esc(item.place||'地點待定')}</span>
                <span>${progress}</span>
                <span>建立：${esc(fmtTime.format(item.createdAt))}</span>
                <code>${item.id}</code>
              </div>
            </div>
          </div>
          <div class="admin-actions">
            <button type="button" class="sub" data-detail="${item.id}">${expanded?'收合明細':'展開明細'}</button>
            <a class="sub" href="/g/${item.id}" target="_blank" rel="noopener">前台 ↗</a>
            <button type="button" class="sub danger-text" data-delete="${item.id}" data-title="${esc(item.title)}">刪除</button>
          </div>
        </div>
        ${expanded ? detailHTML(expanded) : ''}
      </article>`;
    }).join('');
  }
  $('pager').innerHTML = `
    <button type="button" class="sub" data-page="${data.page-1}" ${data.page<=1?'disabled':''}>← 上一頁</button>
    <span class="hint">第 ${data.page} / ${totalPages} 頁</span>
    <button type="button" class="sub" data-page="${data.page+1}" ${data.page>=totalPages?'disabled':''}>下一頁 →</button>
  `;
}

async function refreshAll(){
  try {
    await Promise.all([loadOverview(),loadList()]);
  } catch(err){
    if(err.status!==401) notify(err.message);
  }
}

async function initDashboard(){
  renderShell();
  renderTabs();
  await refreshAll();
}

(async()=>{
  try {
    const sess = await api('/session');
    if(sess.authenticated) await initDashboard();
    else renderLogin();
  } catch(err){
    root.innerHTML='<section class="inner"><h1>無法開啟後台</h1><p>'+esc(err.message)+'</p></section>';
  }
})();
