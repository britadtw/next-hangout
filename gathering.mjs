export const THEMES = ['food', 'cafe', 'drinks', 'games', 'outdoors'];
const THEME_RULES = [
  ['drinks', /酒|小酌|乾杯|居酒屋|酒吧|bar|熱炒|串燒|微醺|暢飲|ktv|唱歌/i],
  ['cafe', /咖啡|下午茶|甜點|蛋糕|早午餐|brunch|茶敘|讀書/i],
  ['games', /桌遊|麻將|switch|電玩|劇本殺|密室|狼人殺|電影|看片|派對/i],
  ['outdoors', /球|羽球|籃球|網球|排球|爬山|登山|露營|野餐|跑步|單車|騎車|健身|游泳|散步|踏青|衝浪/i]
];

export function inferTheme(title = '', place = '') {
  const text = `${title} ${place}`;
  for (const [id, re] of THEME_RULES) if (re.test(text)) return id;
  return 'food';
}

export function requireThat(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), {status});
}

// 看不見的字元：控制字元、零寬字元、改變文字方向的符號，以及長得像空白的字。
const HIDDEN = /[\p{Cc}\p{Cf}\p{Z}\u115f\u1160\u2800\u3164\uffa0]/gu;
const sameName = (a, b) => a.replace(HIDDEN, '') === b.replace(HIDDEN, '');
const MAX_MEMBERS = 200;

function field(value, limit, required = true) {
  requireThat(typeof value === 'string', '請檢查欄位格式');
  const text = value.replace(/[\u202a-\u202e\u2066-\u2069]/g, '').trim();
  requireThat(!text || text.replace(HIDDEN, '').replace(/\p{M}/gu, ''), '請輸入看得見的文字');
  requireThat(text.length <= limit && (!required || text.length > 0), '請檢查必填欄位及字數');
  return text;
}

function pickTheme(value, title, place) {
  if (value === undefined || value === '') return inferTheme(title, place);
  requireThat(THEMES.includes(value), '不支援的聚會主題');
  return value;
}

// datetime-local entries always refer to the Asia/Taipei wall clock.
function future(value, now) {
  requireThat(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value), '請選擇完整日期與時間');
  const ms = Date.parse(value + ':00+08:00');
  requireThat(Number.isFinite(ms) && new Date(ms + 8 * 3600000).toISOString().slice(0,16) === value, '日期無效');
  requireThat(ms > now, '請選擇未來的時間');
  return ms;
}

export function create(data, owner, now) {
  requireThat(Array.isArray(data.slots) && data.slots.length >= 2 && data.slots.length <= 5, '請提供 2～5 個候選時段');
  const times = data.slots.map(value => future(value, now));
  requireThat(new Set(times).size === times.length, '候選時段重複了');
  requireThat(Number.isInteger(data.quorum) && data.quorum >= 2 && data.quorum <= 99, '成團門檻為 2～99 人');
  const earliest = Math.min(...times);
  const deadline = data.deadline ? future(data.deadline, now) : earliest;
  requireThat(deadline <= earliest, '回覆期限需在最早的候選時段之前或同時');
  const title = field(data.title, 60);
  const place = field(data.place ?? '', 100, false);
  const note = field(data.note ?? '', 300, false);
  const theme = pickTheme(data.theme, title, place);
  return {
    title, place, note, theme, quorum:data.quorum,
    times, deadline, owner, status:'open', winner:null,
    members:[{key:owner,name:field(data.name,24),picks:times.map((_,i)=>i),attending:false}]
  };
}

export function phase(g, now) {
  return g.status === 'open' && now >= g.deadline ? 'expired' : g.status;
}
function lock(g,index) {
  g.winner = index;
  g.status = 'confirmed';
  for (const person of g.members) person.attending = person.picks.includes(index);
}
function participant(g,key,name) {
  let person = g.members.find(p => p.key === key);
  const nickname = field(name,24);
  requireThat(!g.members.some(p=>p.key!==key && sameName(p.name,nickname)), '這個暱稱已有人使用，換一個暱稱吧',409);
  if (!person) {
    requireThat(g.members.length < MAX_MEMBERS, '這一攤已經有 '+MAX_MEMBERS+' 人回覆，不能再加了',409);
    person = {key,name:nickname,picks:[],attending:false};
    g.members.push(person);
  }
  person.name = nickname;
  return person;
}
export function change(g,action,data,key,now) {
  const status = phase(g,now);
  if (action === 'vote') {
    requireThat(status === 'open', '邀約狀態已更新，請查看最新結果',409);
    requireThat(Array.isArray(data.picks) && data.picks.every(i=>Number.isInteger(i) && i>=0 && i<g.times.length), '時段無效');
    const picks = [...new Set(data.picks)];
    requireThat(key !== g.owner || picks.length === g.times.length, '發起人參加所有候選時段');
    participant(g,key,data.name).picks = picks;
    const winner = g.times.findIndex((time,i)=>time > now && g.members.filter(p=>p.picks.includes(i)).length >= g.quorum);
    if (winner !== -1) lock(g,winner);
  } else if (action === 'attend') {
    requireThat(status === 'confirmed' && g.times[g.winner] > now, '這場聚會目前無法變更出席',409);
    requireThat(typeof data.attending === 'boolean', '請確認出席狀態');
    requireThat(key !== g.owner || data.attending, '發起人固定出席；若需取消聚會請結束這一攤',409);
    requireThat(data.attending || g.members.some(p=>p.key===key), '找不到你的出席紀錄',409);
    participant(g,key,data.name).attending = data.attending;
  } else {
    requireThat(g.owner === key, '這項操作需要發起人身分',403);
    if (action === 'update') {
      requireThat(status !== 'closed' && (status !== 'confirmed' || g.times[g.winner] > now), '這場聚會目前無法編輯資訊',409);
      if (data.place !== undefined) g.place = field(data.place ?? '',100,false);
      if (data.title !== undefined) g.title = field(data.title,60);
      if (data.note !== undefined) g.note = field(data.note ?? '',300,false);
      if (data.theme !== undefined && data.theme !== '') g.theme = pickTheme(data.theme, g.title, g.place);
    } else if (action === 'close') {
      requireThat(status !== 'closed' && (status !== 'confirmed' || g.times[g.winner] > now), '這場聚會已結束',409);
      g.status = 'closed';
    } else if (action === 'confirm') {
      requireThat(status === 'open' || status === 'expired', '邀約已定案或結束',409);
      requireThat(Number.isInteger(data.slot) && g.times[data.slot] > now, '請選擇仍在未來的時段');
      lock(g,data.slot);
    } else if (action === 'extend') {
      requireThat(status === 'open' || status === 'expired', '邀約已定案或結束',409);
      const deadline = future(data.deadline,now);
      const upcoming = g.times.filter(time=>time > now);
      requireThat(upcoming.length && deadline <= Math.min(...upcoming),'新期限需在下一個候選時段之前或同時');
      g.deadline = deadline;
    } else requireThat(false,'未知操作',404);
  }
}
export function view(g,key,now) {
  const me = g.members.find(p=>p.key===key);
  const theme = THEMES.includes(g.theme) ? g.theme : inferTheme(g.title, g.place);
  return {
    title:g.title,place:g.place,note:g.note??'',theme,quorum:g.quorum,deadline:g.deadline,status:phase(g,now),winner:g.winner,now,
    host:g.members[0].name,isHost:g.owner===key, me:me ? {name:me.name,picks:me.picks,attending:me.attending}:null,
    slots:g.times.map((time,i)=>({time,names:g.members.filter(p=>p.picks.includes(i)).map(p=>p.name)})),
    attending:g.members.filter(p=>p.attending).map(p=>p.name),
    unavailable:g.members.filter(p=>p.picks.length===0 && !p.attending).map(p=>p.name)
  };
}
