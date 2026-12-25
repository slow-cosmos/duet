// Duet — Firebase(로그인 + Firestore 오프라인 캐시) 기반 PWA
const V = '12.18.0';
const B = `https://www.gstatic.com/firebasejs/${V}/`;
const $ = id => document.getElementById(id);
const show = id => ['boot', 'setup', 'login', 'app'].forEach(x => $(x).hidden = x !== id);

// firebase-config.js 는 텍스트로 읽어서 값만 뽑아냄 → Firebase 화면의 코드를 통째로 붙여넣어도 동작
async function loadConfig() {
  try {
    const txt = await (await fetch('./firebase-config.js', { cache: 'no-cache' })).text();
    const body = (txt.match(/firebaseConfig\s*=\s*\{([\s\S]*?)\}/) || [])[1] || '';
    const cfg = {};
    for (const m of body.matchAll(/["']?(\w+)["']?\s*:\s*["']([^"']*)["']/g)) cfg[m[1]] = m[2];
    return cfg;
  } catch (e) { return {}; }
}
const firebaseConfig = await loadConfig();
if (!firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith('여기에') || !firebaseConfig.projectId) { show('setup'); throw new Error('config'); }

const [{ initializeApp }, A, F] = await Promise.all([
  import(B + 'firebase-app.js'), import(B + 'firebase-auth.js'), import(B + 'firebase-firestore.js')
]);
const app = initializeApp(firebaseConfig);
const auth = A.getAuth(app);
// 기기에 데이터 캐시: 오프라인에서도 읽기/쓰기, 연결되면 자동 동기화
const db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });

// ---------- 날짜 / 키 ----------
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const DAY = ['일', '월', '화', '수', '목', '금', '토'];
// Week(주)는 월요일~일요일, 달력 화면만 일요일부터 보여줌
const monday = d => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const sundayOf = d => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - x.getDay()); return x; };
const keyOf = (v, d) => (v === 'a' || v === 'd') ? 'd-' + ymd(d) : v === 'w' ? 'w-' + ymd(monday(d)) : 'm-' + d.getFullYear() + '-' + pad(d.getMonth() + 1);
const md = d => (d.getMonth() + 1) + '월 ' + d.getDate() + '일';
function label(v, d) {
  if (v === 'a' || v === 'd') return md(d) + ' (' + DAY[d.getDay()] + ')';
  if (v === 'w') { const a = monday(d), b = new Date(a); b.setDate(a.getDate() + 6); return md(a) + ' – ' + (a.getMonth() === b.getMonth() ? b.getDate() + '일' : md(b)); }
  return d.getFullYear() + '년 ' + (d.getMonth() + 1) + '월';
}
function step(v, d, n) { const x = new Date(d); if (v === 'a' || v === 'd') x.setDate(x.getDate() + n); else if (v === 'w') x.setDate(x.getDate() + 7 * n); else { x.setDate(1); x.setMonth(x.getMonth() + n); } return x; }
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// ---------- 상태 ----------
let view = 'a', cur = new Date(), cache = {}, user = null, unsub = null, pending = false;
// 개인 / 업무 탭: 데이터는 항목마다 space 로 구분
let space = 'personal'; try { if (localStorage.getItem('duet-space') === 'work') space = 'work'; } catch (e) {}
let cacheAll = {}, byId = {}; // cacheAll[space][key] = {must, want}, byId[id] = 서버에 저장된 항목
let trash = [], unsubT = null, purged = false;
let drag = null, lp = null, noClick = 0;
let selMode = false, sel = new Set(); // 여러 개 선택
let editing = null, lastDel = null, addingSub = null, calMonth = null, tt;
let folded = { must: false, want: false };
try { folded = { ...folded, ...JSON.parse(localStorage.getItem('hy-folded') || '{}') }; } catch (e) {}

const get = k => cache[k] || { must: [], want: [] };
const UNITS = ['d', 'w', 'm'], UNAME = { d: 'Day', w: 'Week', m: 'Month' };
// 지금 화면에 보이는 묶음들: All이면 이번 주 Day 7개 + Week + Month
function viewGroups() {
  if (view !== 'a') return [{ v: view, k: keyOf(view, cur), date: cur }];
  // All: 날짜·연도 상관없이 할 일이 있는 모든 Day·Week·Month (날짜 순)
  const now = new Date(), keys = new Set(Object.keys(cache).filter(k => /^[dwm]-\d{4}-\d\d/.test(k) && ((cache[k].must || []).length || (cache[k].want || []).length)));
  [keyOf('d', now), keyOf('w', now), keyOf('m', now)].forEach(k => keys.add(k));
  const date = k => k[0] === 'm' ? new Date(+k.slice(2, 6), +k.slice(7, 9) - 1, 1) : parseYmd(k.slice(2));
  return [...keys].sort().sort((a, b) => 'dwm'.indexOf(a[0]) - 'dwm'.indexOf(b[0])).map(k => ({ v: k[0], k, date: date(k) }));
}
const curKeys = () => viewGroups().map(g => g.k);
const cleanSubs = l => Array.isArray(l) ? l.filter(x => x && typeof x.t === 'string').map(x => ({ id: String(x.id || uid()), t: x.t.slice(0, 300), done: !!x.done })) : [];
const clean = l => Array.isArray(l) ? l.filter(x => x && typeof x.t === 'string').map(x => ({ id: String(x.id || uid()), t: x.t.slice(0, 300), done: !!x.done, fold: !!x.fold, subs: cleanSubs(x.subs), ...(/^\d\d:\d\d$/.test(x.time || '') ? { time: x.time } : {}) })) : [];
const iref = id => F.doc(db, 'users', user.uid, 'items', id);
const pref = k => F.doc(db, 'users', user.uid, 'periods', k); // 예전 저장 방식(이전용으로만 읽음)

// 할 일 하나 = 문서 하나 (users/{uid}/items/{id}). 바뀐 칸만 합쳐서 써서
// 폰·PC에서 동시에, 또는 오프라인에서 따로 고쳐도 서로 덮어쓰지 않음
function save(k, d = get(k)) {
  cache[k] = d;
  render();
  if (!user) return;
  const batch = F.writeBatch(db); let n = 0;
  const present = new Set();
  for (const kk in cache) for (const kind of ['must', 'want']) for (const x of cache[kk][kind]) present.add(x.id);
  for (const kind of ['must', 'want']) d[kind].forEach((x, i) => {
    const s0 = byId[x.id];
    const want = { space, key: k, kind, order: i, t: x.t, done: !!x.done, fold: !!x.fold, subs: x.subs || [], time: x.time || null };
    const diff = {};
    for (const f in want) if (!s0 || JSON.stringify(s0[f] ?? null) !== JSON.stringify(want[f] ?? null)) diff[f] = want[f];
    if (!Object.keys(diff).length) return;
    if (!s0) diff.created = Date.now();
    diff.updated = F.serverTimestamp();
    batch.set(iref(x.id), diff, { merge: true }); n++;
    byId[x.id] = { ...(s0 || {}), ...want, id: x.id };
  });
  // 이 기간에서 빠졌고 화면 어디에도 없는 항목 = 지운 것
  for (const id in byId) {
    const s0 = byId[id];
    if (s0.space === space && s0.key === k && !present.has(id)) { batch.delete(iref(id)); delete byId[id]; n++; }
  }
  // await 하지 않음: 오프라인이면 기기에 먼저 저장되고, 연결되면 서버로 올라감
  if (n) batch.commit().catch(e => setSync('off', e.code === 'permission-denied' ? '권한 오류' : '저장 실패'));
}

function setSync(cls, t) { $('sync').className = 'sync ' + cls; $('sync').lastChild.textContent = t; }
function updSync() {
  if (!navigator.onLine) setSync('wait', '오프라인 · 기기에 저장');
  else if (pending) setSync('wait', '동기화 중');
  else setSync('on', '동기화됨');
}
addEventListener('online', updSync); addEventListener('offline', updSync);

// ---------- 렌더 ----------
const stats = l => { const n = l.length, d = l.filter(x => x.done).length; return { n, d, left: n - d, p: n ? Math.round(d / n * 100) : 0 }; };
const CK = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6.2 5 8.5l4.5-5"/></svg>';
const chev = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

function itemHTML(x, kind, key, tag) {
  const ss = stats(x.subs), open = !x.fold;
  const hasSubs = x.subs.length > 0;
  const picked = selMode && sel.has(key + '|' + kind + '|' + x.id);
  let h = `<li class="it ${x.done ? 'on' : ''} ${picked ? 'picked' : ''}" data-id="${esc(x.id)}" data-kind="${kind}" data-key="${key}"><div class="ln">
    ${selMode ? `<button class="ck" data-a="pick" aria-label="선택"><span class="pk">${picked ? CK : ''}</span></button>`
      : `<button class="ck" data-a="toggle" aria-label="완료 표시"><i>${x.done ? CK : ''}</i></button>`}
    <button class="tx" data-a="more">${esc(x.t)}${x.time ? `<span class="tm">⏰ ${x.time}</span>` : ''}${tag ? `<span class="dt ${NOW_TAGS.includes(tag) ? 'now' : ''}">${tag}</span>` : ''}</button>
    ${hasSubs ? `<button class="fold" data-a="fold" aria-expanded="${open}" aria-label="하위 할 일 ${open ? '접기' : '펼치기'}">${ss.d}/${ss.n}${chev}</button>` : ''}
    </div>`;
  if ((hasSubs && open) || addingSub === x.id) {
    h += `<ul class="subs">` + x.subs.map(s => `<li class="sub ${s.done ? 'on' : ''}" data-sid="${esc(s.id)}">
      <button class="ck" data-a="stoggle" aria-label="완료 표시"><i>${s.done ? CK : ''}</i></button>
      <button class="tx" data-a="smore">${esc(s.t)}</button></li>`).join('');
    h += addingSub === x.id
      ? `<li><form class="subform" data-id="${esc(x.id)}" data-key="${key}"><input aria-label="하위 할 일" placeholder="하위 할 일" enterkeyhint="enter" maxlength="300"><button>추가</button></form></li>`
      : `<li><button class="subadd" data-a="addsub">+ 하위 할 일</button></li>`;
    h += `</ul>`;
  }
  return h + '</li>';
}

const typingSub = () => { const a = document.activeElement; return !!(a && a.matches && a.matches('.subform input')); };
// All 보기 날짜 표시: 오늘 / 이번 주 / 이번 달은 진하게, 다른 해면 연도도
const NOW_TAGS = ['오늘', '이번 주', '이번 달'];
function allTag(g) {
  const now = new Date(), d = g.date, yr = d.getFullYear() !== now.getFullYear() ? "'" + String(d.getFullYear()).slice(2) + ' ' : '';
  if (g.k === keyOf(g.v, now)) return NOW_TAGS['dwm'.indexOf(g.v)];
  if (g.v === 'd') return yr + (d.getMonth() + 1) + '/' + d.getDate() + ' (' + DAY[d.getDay()] + ')';
  if (g.v === 'w') { const b = new Date(d); b.setDate(d.getDate() + 6); return yr + (d.getMonth() + 1) + '/' + d.getDate() + '–' + (b.getMonth() === d.getMonth() ? b.getDate() : (b.getMonth() + 1) + '/' + b.getDate()); }
  return yr + (d.getMonth() + 1) + '월';
}
let doneFold = { must: false, want: false }; try { doneFold = { ...doneFold, ...JSON.parse(localStorage.getItem('duet-done-fold') || '{}') }; } catch (e) {}
document.addEventListener('click', e => {
  const h = e.target.closest && e.target.closest('.dgrp'); if (!h) return;
  const kind = h.closest('.col').dataset.kind; doneFold[kind] = !doneFold[kind];
  try { localStorage.setItem('duet-done-fold', JSON.stringify(doneFold)); } catch (er) {}
  render();
});
function render() {
  const typing = typingSub() || !!drag;
  document.querySelectorAll('.seg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === view));
  $('lbltx').textContent = label(view, cur);
  const groups = viewGroups(), todayK = 'd-' + ymd(new Date());
  [['must', 'lm', 'cm'], ['want', 'lw', 'cw']].forEach(([kind, lid, cid]) => {
    const list = groups.flatMap(g => get(g.k)[kind]), s = stats(list);
    $(cid).innerHTML = s.n ? `${s.n}개 · 남은 일 <b>${s.left}</b>` : '';
    const clr = document.querySelector(`[data-clear=${kind}]`); clr.hidden = !s.d || selMode; clr.textContent = `완료 ${s.d}개 삭제`;
    // All: Day·Week·Month 각각 한 목록으로 합치고, 항목마다 날짜만 표시
    // All: 남은 일은 Day·Week·Month로, 완료한 일은 맨 아래 '완료'에 따로 모음
    const allRows = view === 'a' ? groups.flatMap((g, di) => get(g.k)[kind].map(x => ({ x, k: g.k, v: g.v, di, tag: allTag(g) }))) : [];
    const blocks = view === 'a'
      ? [...['d', 'w', 'm'].map(v => ({ v, k: v + 'all', label: '', rows: allRows.filter(r => r.v === v && !r.x.done) })),
         { v: 'x', k: 'xdone', label: '', rows: allRows.filter(r => r.x.done) }]
      : groups.map(g => ({ v: g.v, k: g.k, rows: get(g.k)[kind].map(x => ({ x, k: g.k })) }));
    const body = blocks.map(b => {
      const rows = [...b.rows].sort((p, q) => (p.x.done - q.x.done) || ((p.di || 0) - (q.di || 0))); if (!rows.length) return '';
      const gs = stats(rows.map(r => r.x));
      if (b.v === 'x') { // 완료 묶음: 눌러서 접기/펼치기
        const f = doneFold[kind];
        return `<li class="grp dgrp" data-key="xdone" role="button" tabindex="0" aria-expanded="${!f}"><b>완료</b><span></span><em>${gs.n}개</em><i class="dchev">${f ? '▸' : '▾'}</i></li>` + (f ? '' : rows.map(r => itemHTML(r.x, kind, r.k, r.tag)).join(''));
      }
      const head = view === 'a' ? `<li class="grp" data-key="${b.k}"><b>${UNAME[b.v]}</b><span>${b.label}</span><em>${gs.n}개 · 남은 일 ${gs.left}</em></li>` : '';
      return head + rows.map(r => itemHTML(r.x, kind, r.k, r.tag)).join('');
    }).join('');
    if (!typing) $(lid).innerHTML = body ? body
      : `<li class="empty">${kind === 'must' ? '꼭 해야 하는 일을 적어 보세요' : '여유가 생기면 하고 싶은 일을 적어 보세요'}</li>`;
    const col = document.querySelector(`.col.${kind}`);
    col.classList.toggle('folded', folded[kind]);
    col.querySelectorAll('.ch').forEach(c => c.setAttribute('aria-expanded', !folded[kind]));
  });
  document.body.classList.toggle('selmode', selMode); $('selN').textContent = sel.size + '개 선택'; $('selDel').disabled = !sel.size;
  $('board').classList.toggle('fm', folded.must); $('board').classList.toggle('fw', folded.want);

  if ($('calS').classList.contains('open')) renderCal();
  if (addingSub && !typing) { const i = document.querySelector('.subform input'); if (i) i.focus(); }
}

// ---------- 달력 ----------
// 일·주·월 모두 같은 모양: 진한 배지 = 해야 할 일 남은 개수, 연한 배지 = 하고 싶은 일, 다 하면 흐린 ✓
function cntHTML(d) {
  const a = stats(d.must), b = stats(d.want); let h = '';
  if (a.n) h += `<i class="p r ${a.left ? '' : 'ok'}">${a.left || '✓'}</i>`;
  if (b.n) h += `<i class="p b ${b.left ? '' : 'ok'}">${b.left || '✓'}</i>`;
  return h;
}
function renderCal() {
  const y = calMonth.getFullYear(), m = calMonth.getMonth(), mk = 'm-' + y + '-' + pad(m + 1);
  $('cTitle').textContent = y + '년 ' + (m + 1) + '월';
  $('cSum').innerHTML = cntHTML(get(mk));
  $('cMonth').classList.toggle('sel', view === 'm' && keyOf('m', cur) === mk);
  $('cMonth').setAttribute('aria-label', (m + 1) + '월 보기');
  const start = sundayOf(new Date(y, m, 1)), today = ymd(new Date());
  const selD = (view === 'd' || view === 'a') ? ymd(cur) : '', selW = view === 'w' ? keyOf('w', cur) : '';
  let h = ['일', '월', '화', '수', '목', '금', '토'].map(x => `<div class="wd">${x}</div>`).join('') + '<div class="wd">주</div>';
  const d = new Date(start);
  for (let w = 0; w < 6; w++) {
    if (w > 0 && d.getMonth() !== m) break;
    const mon = new Date(d); mon.setDate(mon.getDate() + 1); const wkKey = 'w-' + ymd(mon), wkStart = ymd(mon), wkNo = w + 1;
    for (let i = 0; i < 7; i++) {
      const k = ymd(d);
      h += `<button class="day ${d.getMonth() !== m ? 'out' : ''} ${k === today ? 'tdy' : ''} ${k === selD ? 'sel' : ''}" data-d="${k}" aria-label="${d.getMonth() + 1}월 ${d.getDate()}일 보기"><span class="n">${d.getDate()}</span><span class="cnt">${cntHTML(get('d-' + k))}</span></button>`;
      d.setDate(d.getDate() + 1);
    }
    h += `<button class="wk ${wkKey === selW ? 'sel' : ''}" data-w="${wkStart}" aria-label="${wkNo}주차 보기"><span class="n">${wkNo}주</span><span class="cnt">${cntHTML(get(wkKey))}</span></button>`;
  }
  $('cal').innerHTML = h;
  $('cNote').classList.toggle('mv', !!moving);
  $('cNote').textContent = moving ? `‘${moving.t}’ 옮길 곳을 누르세요 · 날짜 = Day, 오른쪽 주 = Week, 맨 위 월 = Month` : '날짜·주·월을 누르면 그 기간으로 이동해요';
  $('cToday').textContent = moving ? '취소' : '오늘로 가기';
}
const goTo = (v, date) => {
  if (moving) { moveTo(keyOf(v === 'a' ? 'd' : v, date)); return; } view = v; cur = date; selMode = false; sel = new Set(); $('calS').classList.remove('open'); render(); };
const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
$('cMonth').onclick = () => {
  const now = new Date(), same = now.getFullYear() === calMonth.getFullYear() && now.getMonth() === calMonth.getMonth();
  goTo('m', same ? now : new Date(calMonth));
};
$('lbl').onclick = () => { calMonth = new Date(cur.getFullYear(), cur.getMonth(), 1); renderCal(); $('calS').classList.add('open'); };
$('cPrev').onclick = () => { calMonth.setMonth(calMonth.getMonth() - 1); renderCal(); };
$('cNext').onclick = () => { calMonth.setMonth(calMonth.getMonth() + 1); renderCal(); };
$('cal').onclick = e => {
  const day = e.target.closest('.day'), wk = e.target.closest('.wk');
  if (day) goTo(moving ? 'd' : (view === 'a' ? 'a' : 'd'), parseYmd(day.dataset.d));
  else if (wk) goTo('w', parseYmd(wk.dataset.w));
};
$('cToday').onclick = () => {
  if (moving) { moving = null; $('calS').classList.remove('open'); return; } cur = new Date(); if (view !== 'a') view = 'd'; $('calS').classList.remove('open'); render(); };
$('calS').onclick = e => { if (e.target.id === 'calS') { moving = null; $('calS').classList.remove('open'); } };

// ---------- 조작 ----------
document.querySelectorAll('.seg button').forEach(b => b.onclick = () => { view = b.dataset.v; render(); });
$('prev').onclick = () => { cur = step(view, cur, -1); render(); };
$('next').onclick = () => { cur = step(view, cur, 1); render(); };
document.querySelectorAll('.ch').forEach(h => h.onclick = () => {
  const k = h.dataset.fold; folded[k] = !folded[k];
  try { localStorage.setItem('hy-folded', JSON.stringify(folded)); } catch (e) {}
  render();
});
let sx = null, sy = null;
$('board').addEventListener('touchstart', e => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
$('board').addEventListener('touchend', e => {
  if (sx === null) return; const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy; sx = null;
  if (Math.abs(dx) > 90 && Math.abs(dx) > Math.abs(dy) * 2 && !document.activeElement.matches('input')) { cur = step(view, cur, dx < 0 ? 1 : -1); render(); }
}, { passive: true });

function addMain(f) {
  const inp = f.querySelector('input'), t = inp.value.trim(); if (!t) return;
  const k = keyOf(view, cur), d = get(k); d[f.dataset.k] = [{ id: uid(), t, done: false, fold: false, subs: [] }, ...d[f.dataset.k]]; cache[k] = d; // 새로 추가한 할 일은 맨 위로
  inp.value = ''; inp.blur(); save(k); // 추가하면 키보드 닫기 → 섹션 원래대로
}
// 안드로이드는 '완료' 키나 폼 제출 때 키보드를 닫아버림 → 엔터를 직접 처리하고, 추가 버튼은 입력칸 포커스를 뺏지 않게 함
const submitForm = f => f.classList.contains('subform') ? addSub(f) : addMain(f);
$('board').addEventListener('submit', e => { const f = e.target.closest('form'); if (!f) return; e.preventDefault(); submitForm(f); });
$('board').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.isComposing) return;
  const f = e.target.closest('form'); if (!f) return; e.preventDefault(); submitForm(f);
});
$('board').addEventListener('pointerdown', e => { if (e.target.closest('form button')) e.preventDefault(); });
function find(id, kind, k = keyOf(view, cur)) { const d = get(k); cache[k] = d; const list = d[kind]; const idx = list.findIndex(x => x.id === id); return { k, d, list, idx, it: list[idx] }; }
const setIt = (list, idx, patch) => { list[idx] = { ...list[idx], ...patch }; return list[idx]; };

function addSub(f) {
  const t = f.querySelector('input').value.trim(); const kind = f.closest('.col').dataset.kind;
  const { k, list, idx, it } = find(f.dataset.id, kind, f.dataset.key); if (idx < 0) return;
  if (!t) { addingSub = null; render(); return; }
  const s = { id: uid(), t, done: false };
  setIt(list, idx, { subs: [...it.subs, s], fold: false, done: false });
  // 입력칸은 그대로 두고(키보드 유지) 새 하위 항목만 끼워 넣음 → 연달아 추가 가능
  const li = document.createElement('li'); li.className = 'sub'; li.dataset.sid = s.id;
  li.innerHTML = `<button class="ck" data-a="stoggle" aria-label="완료 표시"><i></i></button><button class="tx" data-a="smore"></button>`;
  li.querySelector('.tx').textContent = t;
  f.closest('li').before(li);
  const inp = f.querySelector('input'); inp.value = '';
  addingSub = null; inp.blur(); // 추가하면 키보드 닫기 → 섹션 원래대로
  save(k);
}
// 폰에서 입력 시작 → 입력하는 섹션만 남기고 키보드 위로 보이게
let typingT;
$('board').addEventListener('focusin', e => {
  if (!e.target.matches('input') || innerWidth >= 720) return;
  clearTimeout(typingT);
  const kind = e.target.closest('.col').dataset.kind;
  $('app').classList.add('typing'); $('board').classList.toggle('tm', kind === 'must'); $('board').classList.toggle('tw', kind === 'want');
  setTimeout(() => e.target.scrollIntoView({ block: 'center', behavior: 'smooth' }), 350);
});
$('board').addEventListener('focusout', () => {
  clearTimeout(typingT);
  typingT = setTimeout(() => {
    if (document.activeElement && document.activeElement.matches('#board input')) return;
    $('app').classList.remove('typing'); $('board').classList.remove('tm', 'tw');
  }, 250);
});
$('board').addEventListener('focusout', e => {
  const f = e.target.closest('.subform'); if (!f) return;
  setTimeout(() => {
    if (!addingSub || f.contains(document.activeElement)) return;
    const t = f.querySelector('input').value.trim();
    if (t) { // 적어둔 게 있으면 추가하고 닫음
      const kind = f.closest('.col').dataset.kind; const { k, list, idx, it } = find(f.dataset.id, kind, f.dataset.key);
      if (idx >= 0) { setIt(list, idx, { subs: [...it.subs, { id: uid(), t, done: false }], fold: false, done: false }); addingSub = null; save(k); return; }
    }
    addingSub = null; render();
  }, 200);
});
$('board').addEventListener('click', e => {
  if (Date.now() - noClick < 450) return; // 끌기 직후 손을 뗄 때 메뉴가 열리지 않게
  const b = e.target.closest('[data-a]'); if (!b) return;
  const li = b.closest('.it'); if (!li) return; const kind = li.dataset.kind, key0 = li.dataset.key;
  const { k, list, idx, it } = find(li.dataset.id, kind, key0); if (idx < 0) return;
  const a = b.dataset.a;
  if (selMode && a !== 'fold') { // 선택 모드: 항목 어디를 눌러도 선택/해제
    const key = k + '|' + kind + '|' + it.id; sel.has(key) ? sel.delete(key) : sel.add(key); render(); return;
  }
  if (a === 'toggle') {
    const done = !it.done; // 상위 완료 → 하위도 모두 완료
    setIt(list, idx, { done, subs: done ? it.subs.map(s => ({ ...s, done: true })) : it.subs }); save(k);
    if (it.time) nativeSync();
  } else if (a === 'fold') { setIt(list, idx, { fold: !it.fold }); save(k); }
  else if (a === 'more') openSheet({ id: it.id, kind, key: k });
  else if (a === 'addsub') { addingSub = it.id; render(); }
  else {
    const sid = b.closest('.sub').dataset.sid, si = it.subs.findIndex(s => s.id === sid); if (si < 0) return;
    if (a === 'stoggle') {
      const subs = it.subs.map((s, i) => i === si ? { ...s, done: !s.done } : s);
      setIt(list, idx, { subs, done: subs.every(s => s.done) }); save(k); // 하위 모두 완료 → 상위 자동 완료
    } else if (a === 'smore') openSheet({ id: it.id, kind, sid, key: k });
  }
});

// ---------- 끌어서 옮기기 (섹션 안·섹션 사이) ----------
// 폰: 항목을 꾹 누르고(0.4초) 끌기 / PC: 마우스로 바로 끌기
$('board').addEventListener('contextmenu', e => { if (e.target.closest('.it')) e.preventDefault(); });
$('board').addEventListener('pointerdown', e => {
  const li = e.target.closest('.it');
  if (!li || selMode || e.button > 0 || e.target.closest('.ck,.fold,.subs,form')) return;
  const st = { li, x: e.clientX, y: e.clientY, mouse: e.pointerType === 'mouse' };
  lp = st;
  if (!st.mouse) st.t = setTimeout(() => { if (lp === st) startDrag(st, lp.cx ?? st.x, lp.cy ?? st.y); }, 400);
});
addEventListener('pointermove', e => {
  if (drag) { drag.y = e.clientY; moveDrag(e.clientX, e.clientY); return; }
  if (!lp) return;
  lp.cx = e.clientX; lp.cy = e.clientY;
  const d = Math.hypot(e.clientX - lp.x, e.clientY - lp.y);
  if (lp.mouse && d > 6) startDrag(lp, e.clientX, e.clientY);
  else if (!lp.mouse && d > 10) { clearTimeout(lp.t); lp = null; } // 움직이면 스크롤로 간주
});
const stopPress = () => { if (lp) { clearTimeout(lp.t); lp = null; } };
addEventListener('pointerup', () => { stopPress(); if (drag) endDrag(true); });
addEventListener('pointercancel', () => { stopPress(); if (drag) endDrag(false); });
document.addEventListener('touchmove', e => { if (drag) e.preventDefault(); }, { passive: false });

function startDrag(st, x, y) {
  lp = null; clearTimeout(st.t);
  const r = st.li.getBoundingClientRect();
  const ghost = st.li.cloneNode(true); ghost.classList.add('ghost');
  Object.assign(ghost.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px' });
  st.li.closest('.col').appendChild(ghost);
  const ph = document.createElement('li'); ph.className = 'ph'; ph.style.height = r.height + 'px';
  st.li.after(ph); st.li.classList.add('dragging');
  drag = { li: st.li, id: st.li.dataset.id, kind: st.li.dataset.kind, key: st.li.dataset.key, ghost, ph, dy: y - r.top, y, target: null };
  if (navigator.vibrate) try { navigator.vibrate(12); } catch (e) {}
  moveDrag(x, y);
  const tick = () => { // 가장자리에 가면 자동 스크롤
    if (!drag) return;
    const col = drag.col, sc = col && col.querySelector('.scroll');
    if (sc) { const b = sc.getBoundingClientRect(); if (drag.y < b.top + 36) sc.scrollTop -= 7; else if (drag.y > b.bottom - 36) sc.scrollTop += 7; }
    drag.raf = requestAnimationFrame(tick);
  };
  drag.raf = requestAnimationFrame(tick);
}
function moveDrag(x, y) {
  drag.ghost.style.top = (y - drag.dy) + 'px';
  const el = document.elementFromPoint(x, y), col = el && el.closest('.col');
  document.querySelectorAll('.col.over').forEach(c => c !== col && c.classList.remove('over'));
  if (!col) return;
  drag.col = col;
  if (col.classList.contains('folded')) { col.classList.add('over'); drag.target = { kind: col.dataset.kind, beforeId: null, key: drag.key }; return; }
  const ul = col.querySelector('.scroll > ul');
  const items = [...ul.children].filter(c => (c.classList.contains('it') || c.classList.contains('grp')) && c !== drag.li);
  let before = null;
  for (const c of items) { const b = c.getBoundingClientRect(); if (y < b.top + b.height / 2) { before = c; break; } }
  // All 보기: 놓는 자리 바로 위 묶음(Day/Week/Month)으로 들어감
  let key = drag.key;
  if (view === 'a') {
    const prevs = items.filter(c => !before || c.compareDocumentPosition(before) & Node.DOCUMENT_POSITION_FOLLOWING);
    const above = prevs.reverse().find(c => c.classList.contains('grp') || c.classList.contains('it'));
    key = above ? above.dataset.key : 'dweek';
    // 완료 묶음 안에 놓으면 날짜는 그대로
    const dh = ul.querySelector('.dgrp');
    if (dh && above && (above === dh || dh.compareDocumentPosition(above) & Node.DOCUMENT_POSITION_FOLLOWING)) key = drag.key;
    // 같은 종류(Day/Week/Month) 안에서 옮기면 날짜는 그대로, 다른 종류로 옮기면 오늘·이번 주·이번 달로
    const t = key === 'dweek' ? 'd' : key[0];
    if (key !== drag.key && (/^[dwm]all$/.test(key) || key === 'dweek' || drag.key[0] === t)) key = drag.key[0] === t ? drag.key : keyOf(t, new Date());
  } else key = keyOf(view, cur);
  if (before) { if (drag.ph.nextSibling !== before) before.before(drag.ph); }
  else if (ul.lastChild !== drag.ph) ul.appendChild(drag.ph);
  drag.target = { kind: col.dataset.kind, beforeId: before && before.classList.contains('it') ? before.dataset.id : null, key };
}
function endDrag(drop) {
  const d = drag; drag = null; cancelAnimationFrame(d.raf); noClick = Date.now();
  d.ghost.remove(); d.ph.remove(); d.li.classList.remove('dragging');
  document.querySelectorAll('.col.over').forEach(c => c.classList.remove('over'));
  if (!drop || !d.target) { render(); return; }
  const k = d.key, k2 = d.target.key || k, doc = get(k), doc2 = k2 === k ? doc : get(k2);
  const src = [...doc[d.kind]], i = src.findIndex(x => x.id === d.id); if (i < 0) { render(); return; }
  const [it] = src.splice(i, 1); doc[d.kind] = src;
  const dst = (k2 === k && d.target.kind === d.kind) ? src : [...doc2[d.target.kind]];
  let j = d.target.beforeId ? dst.findIndex(x => x.id === d.target.beforeId) : dst.length; if (j < 0) j = dst.length;
  dst.splice(j, 0, it); doc2[d.target.kind] = dst;
  cache[k] = doc; cache[k2] = doc2;
  save(k, doc); if (k2 !== k) save(k2, doc2);
}

function openSheet(e) {
  const { it } = find(e.id, e.kind, e.key); editing = e; const unit = e.key[0];
  const sub = e.sid ? it.subs.find(s => s.id === e.sid) : null;
  $('edit').value = sub ? sub.t : it.t;
  $('aSub').hidden = !!sub; $('aMove').hidden = !!sub; $('aPick').hidden = !!sub;
  // 알림 시간: Day 항목만 (날짜가 정해져 있어야 그날 8시·5분 전에 알림)
  $('aTimeRow').hidden = !!sub || unit !== 'd'; $('aTimeNote').hidden = !!sub || unit === 'd';
  $('aTimeVal').textContent = it.time ? fmtTime(it.time) : '없음'; $('aTimeVal').classList.toggle('on', !!it.time);
  $('aDel').textContent = sub ? '하위 할 일 삭제' : (it.subs.length ? `삭제 (하위 ${it.subs.length}개 포함)` : '삭제');
  $('sheet').classList.add('open');
}
const closeSheet = () => { $('sheet').classList.remove('open'); editing = null; };
// 글자를 고치고 바깥을 누르거나 엔터를 치면 자동 저장 (저장 버튼 없음)
function applyEdit() {
  if (!editing) return;
  const { k, list, idx, it } = find(editing.id, editing.kind, editing.key); const t = $('edit').value.trim(); if (!t || idx < 0) return;
  const old = editing.sid ? (it.subs.find(s => s.id === editing.sid) || {}).t : it.t; if (t === old) return;
  if (editing.sid) setIt(list, idx, { subs: it.subs.map(s => s.id === editing.sid ? { ...s, t } : s) });
  else setIt(list, idx, { t });
  save(k);
}
function saveEdit() { applyEdit(); closeSheet(); }
$('sheet').onclick = e => { if (e.target.id === 'sheet') saveEdit(); };
$('edit').onkeydown = e => { if (e.key === 'Enter') saveEdit(); };
['aSub', 'aMove', 'aPick'].forEach(id => $(id).addEventListener('click', applyEdit, true)); // 먼저 고친 글자 반영
$('aSub').onclick = () => { const { k, list, idx } = find(editing.id, editing.kind, editing.key); addingSub = editing.id; setIt(list, idx, { fold: false }); closeSheet(); save(k); };
// Duet 안드로이드 앱 안에서 열렸으면, 알림과 관련된 변경 직후 폰 예약을 바로 갱신 (duet://sync)
const IN_APP = (() => {
  try {
    if (new URLSearchParams(location.search).get('src') === 'app' || document.referrer.startsWith('android-app://io.github.slowcosmos.duet')) sessionStorage.setItem('duet-app', '1');
    return sessionStorage.getItem('duet-app') === '1';
  } catch (e) { return false; }
})();
let syncT;
function nativeSync() {
  if (!IN_APP) return;
  clearTimeout(syncT);
  syncT = setTimeout(() => { location.href = 'intent://sync#Intent;scheme=duet;package=io.github.slowcosmos.duet;end'; }, 300);
}
// ---------- 윈도우 앱 알림 (Duet 윈도우 앱 안에서만) ----------
// 20초마다 확인해서, 오전 8시·5분 전 시각이 지났고(10분 이내) 아직 안 보낸 알림을 보냄 → 절전에서 깨어나도 놓치지 않음
function deskAlarms() {
  const out = [], base = new Date();
  for (let i = -1; i <= 1; i++) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i), k = 'd-' + ymd(d), timed = [];
    for (const doc of Object.values(cacheAll).map(c => c[k]).filter(Boolean)) for (const kind of ['must', 'want']) for (const it of doc[kind]) {
      if (it.done || !it.time) continue;
      const [h, m] = it.time.split(':').map(Number);
      timed.push(it.time + ' ' + it.t);
      out.push({ id: k + '|' + kind + '|' + it.id + '|pre', at: new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).getTime() - 5 * 60000,
        title: '5분 뒤 · ' + it.t, body: it.time + ' · ' + (kind === 'must' ? '해야 할 일' : '하고 싶은 일'),
        info: it.t + ' (' + it.time + ' 일정의 5분 전 알림)' });
    }
    if (timed.length) out.push({ id: k + '|morning', at: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 8, 0).getTime(),
      title: '오늘 알림 받을 할 일 ' + timed.length + '개', body: timed.sort().join('\n'), info: '아침 알림 (오늘 할 일 ' + timed.length + '개 모아서)' });
  }
  return out;
}
function deskTick() {
  if (!window.duetDesktop || !user) return;
  let fired = {}; try { fired = JSON.parse(localStorage.getItem('duet-fired') || '{}'); } catch (e) {}
  const now = Date.now();
  for (const a of deskAlarms()) {
    if (a.at <= now && a.at > now - 10 * 60000 && !fired[a.id]) { fired[a.id] = now; window.duetDesktop.notify(a.title, a.body); }
  }
  for (const id in fired) if (now - fired[id] > 3 * 864e5) delete fired[id]; // 오래된 기록 정리
  try { localStorage.setItem('duet-fired', JSON.stringify(fired)); } catch (e) {}
}
if (window.duetDesktop && !new URLSearchParams(location.search).get('memo')) setInterval(deskTick, 20000); // 메모 창에서는 알림 안 보냄(중복 방지)

// 잠깐 일요일 기준이었던 주 키('w-일요일')를 월요일 키로
function oldWeekToNew(k) {
  const m = /^w-(\d{4})-(\d\d)-(\d\d)$/.exec(k); if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]); if (d.getDay() !== 0) return null;
  d.setDate(d.getDate() + 1); return 'w-' + ymd(d);
}
function setTime(t) {
  if (!editing) return; const { k, list, idx, it } = find(editing.id, editing.kind, editing.key); if (idx < 0) return;
  const { time, ...rest } = it; list[idx] = t ? { ...rest, time: t } : rest; save(k); nativeSync();
}
// ---------- 알림 시간 고르기 (오전/오후 · 시 · 5분 단위) ----------
const fmtTime = t => { const [h, m] = t.split(':').map(Number); return (h < 12 ? '오전 ' : '오후 ') + ((h + 11) % 12 + 1) + ':' + pad(m); };
let tp = { ap: 'am', h: 9, m: 0 };
function renderTP() {
  document.querySelectorAll('#timeS [data-ap]').forEach(b => b.setAttribute('aria-pressed', b.dataset.ap === tp.ap));
  $('tpH').innerHTML = Array.from({ length: 12 }, (_, i) => i + 1).map(h => `<button data-h="${h}" aria-pressed="${h === tp.h}">${h}</button>`).join('');
  $('tpM').innerHTML = Array.from({ length: 12 }, (_, i) => i * 5).map(m => `<button data-m="${m}" aria-pressed="${m === tp.m}">${pad(m)}</button>`).join('');
  $('tpVal').textContent = (tp.ap === 'am' ? '오전 ' : '오후 ') + tp.h + ':' + pad(tp.m);
}
$('aTimeRow').onclick = () => {
  const { it } = find(editing.id, editing.kind, editing.key); if (!it) return;
  if (it.time) { const [h, m] = it.time.split(':').map(Number); tp = { ap: h < 12 ? 'am' : 'pm', h: (h + 11) % 12 + 1, m }; }
  else tp = { ap: 'am', h: 9, m: 0 };
  $('tpOff').hidden = !it.time;
  applyEdit(); $('sheet').classList.remove('open'); renderTP(); $('timeS').classList.add('open');
};
$('timeS').onclick = e => {
  if (e.target.id === 'timeS') { $('timeS').classList.remove('open'); editing = null; return; }
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.ap) tp.ap = b.dataset.ap; else if (b.dataset.h) tp.h = +b.dataset.h; else if (b.dataset.m) tp.m = +b.dataset.m; else return;
  renderTP();
};
$('tpOk').onclick = e => {
  e.stopPropagation();
  const h24 = (tp.h % 12) + (tp.ap === 'pm' ? 12 : 0), t = pad(h24) + ':' + pad(tp.m);
  setTime(t); $('timeS').classList.remove('open'); editing = null;
  toast('그날 오전 8시와 ' + fmtTime(t) + ' 5분 전에 알려 드려요', false);
};
$('tpOff').onclick = e => { e.stopPropagation(); setTime(''); $('timeS').classList.remove('open'); editing = null; toast('알림을 껐어요', false); };

// 옮기기: 달력을 열고 날짜(Day)·주(Week)·월(Month) 중 누른 곳으로 옮김
let moving = null;
$('aMove').onclick = () => {
  const { it } = find(editing.id, editing.kind, editing.key); if (!it) return;
  moving = { id: editing.id, kind: editing.kind, key: editing.key, t: it.t };
  closeSheet(); calMonth = new Date(cur.getFullYear(), cur.getMonth(), 1); renderCal(); $('calS').classList.add('open');
};
function moveTo(k2) {
  const m = moving; moving = null; $('calS').classList.remove('open');
  if (!m || k2 === m.key) { render(); return; }
  const d1 = get(m.key), l1 = [...d1[m.kind]], i = l1.findIndex(x => x.id === m.id); if (i < 0) { render(); return; }
  const [it] = l1.splice(i, 1); d1[m.kind] = l1;
  const d2 = get(k2); d2[m.kind] = [...d2[m.kind], it];
  cache[m.key] = d1; cache[k2] = d2; save(m.key, d1); save(k2, d2); if (it.time) nativeSync();
  toast(keyName(k2) + '로 옮겼어요', false);
}
// ---------- 휴지통 (30일 보관) ----------
const DAY_MS = 864e5, KEEP = 30;
const tref = id => F.doc(db, 'users', user.uid, 'trash', id);
function toTrash(entry) {
  const id = uid(); F.setDoc(tref(id), { ...entry, space, deletedAt: Date.now() }).catch(() => {}); return id;
}
$('aDel').onclick = () => {
  const { k, list, idx, it } = find(editing.id, editing.kind, editing.key);
  if (editing.sid) {
    const si = it.subs.findIndex(s => s.id === editing.sid), sub = it.subs[si];
    const tid = toTrash({ key: k, kind: editing.kind, parentId: it.id, parentT: it.t, sub });
    lastDel = { tid, k, kind: editing.kind, id: it.id, sub, si };
    setIt(list, idx, { subs: it.subs.filter(s => s.id !== editing.sid) });
  } else {
    list.splice(idx, 1); if (it.time) nativeSync();
    const tid = toTrash({ key: k, kind: editing.kind, item: it });
    lastDel = { tid, k, kind: editing.kind, it, idx };
  }
  closeSheet(); save(k); toast('휴지통으로 옮겼어요', true);
};
function restore(t) {
  const key = oldWeekToNew(t.key) || t.key, sp = t.space === 'work' ? 'work' : 'personal';
  const base = { space: sp, key, kind: t.kind === 'want' ? 'want' : 'must', order: 1e6, fold: false, subs: [], time: null, created: Date.now(), updated: F.serverTimestamp() };
  if (t.sub) {
    const p = byId[t.parentId];
    if (p) F.setDoc(iref(p.id), { subs: [...(p.subs || []), t.sub], fold: false, done: false, updated: F.serverTimestamp() }, { merge: true });
    else F.setDoc(iref(uid()), { ...base, t: t.sub.t, done: !!t.sub.done }); // 상위가 없으면 일반 항목으로
  } else if (t.item && !byId[t.item.id]) {
    F.setDoc(iref(t.item.id), { ...base, t: t.item.t, done: !!t.item.done, fold: !!t.item.fold, subs: cleanSubs(t.item.subs), time: t.item.time || null });
  }
  F.deleteDoc(tref(t.id)).catch(() => {});
}
function keyName(k) {
  const [p, ...r] = k.split('-'); const n = r.map(Number);
  return p === 'd' ? n[1] + '월 ' + n[2] + '일' : p === 'w' ? n[1] + '/' + n[2] + ' 주' : n[0] + '년 ' + n[1] + '월';
}
function renderTrash() {
  const now = Date.now(), list = [...trash].sort((a, b) => b.deletedAt - a.deletedAt);
  $('trl').innerHTML = list.length ? list.map(t => {
    const left = Math.max(1, KEEP - Math.floor((now - t.deletedAt) / DAY_MS));
    const text = t.sub ? t.sub.t : t.item.t;
    const where = keyName(t.key) + ' · ' + (t.kind === 'must' ? '해야 할 일' : '하고 싶은 일') + (t.sub ? ' · ' + t.parentT + '의 하위' : '');
    return `<li class="tr" data-id="${esc(t.id)}"><div><p>${esc(text)}</p><small>${esc(where)} · <span style="white-space:nowrap">${left}일 후 삭제</span></small></div>
      <button data-t="restore">복원</button><button class="x" data-t="del" aria-label="영구 삭제">삭제</button></li>`;
  }).join('') : '<li class="empty">휴지통이 비어 있어요</li>';
  $('trEmpty').hidden = !list.length;
}
$('trashBtn').onclick = () => { renderTrash(); $('trashS').classList.add('open'); };
$('trClose').onclick = () => $('trashS').classList.remove('open');
$('trashS').onclick = e => {
  if (e.target.id === 'trashS') { $('trashS').classList.remove('open'); return; }
  const b = e.target.closest('[data-t]'); if (!b) return;
  const t = trash.find(x => x.id === b.closest('.tr').dataset.id); if (!t) return;
  if (b.dataset.t === 'restore') { restore(t); toast('복원했어요', false); }
  else F.deleteDoc(tref(t.id)).catch(() => {});
};
let emptyArm = 0;
$('trEmpty').onclick = () => {
  if (Date.now() - emptyArm > 3000) { emptyArm = Date.now(); $('trEmpty').textContent = '한 번 더 누르면 모두 지워져요'; setTimeout(() => $('trEmpty').textContent = '휴지통 비우기', 3000); return; }
  emptyArm = 0; $('trEmpty').textContent = '휴지통 비우기';
  trash.forEach(t => F.deleteDoc(tref(t.id)).catch(() => {}));
};
function toast(m, undo) { $('tmsg').textContent = m; $('undo').hidden = !undo; $('toast').classList.add('show'); clearTimeout(tt); tt = setTimeout(() => $('toast').classList.remove('show'), 4000); }
// ---------- 여러 개 선택 삭제 / 완료 항목 삭제 ----------
function bulkDelete(picks, msg) { // picks: [{key, kind, id}]
  const parts = [], tids = [];
  for (const k of [...new Set(picks.map(p => p.key))]) {
    const d = get(k); const before = { must: d.must, want: d.want };
    for (const kind of ['must', 'want']) {
      const ids = new Set(picks.filter(p => p.key === k && p.kind === kind).map(p => p.id)); if (!ids.size) continue;
      d[kind].filter(x => ids.has(x.id)).forEach(it => tids.push(toTrash({ key: k, kind, item: it })));
      d[kind] = d[kind].filter(x => !ids.has(x.id));
    }
    parts.push({ k, before, d });
  }
  if (!tids.length) return;
  parts.forEach(p => { cache[p.k] = p.d; });
  lastDel = { bulk: true, parts: parts.map(p => ({ k: p.k, before: p.before })), tids };
  parts.forEach(p => save(p.k, p.d)); toast(msg.replace('{n}', tids.length), true);
}
const exitSel = () => { selMode = false; sel = new Set(); render(); };
$('aPick').onclick = () => { selMode = true; sel = new Set([editing.key + '|' + editing.kind + '|' + editing.id]); closeSheet(); render(); };
$('selCancel').onclick = exitSel;
$('selAll').onclick = () => {
  const all = curKeys().flatMap(k => ['must', 'want'].flatMap(kind => folded[kind] ? [] : get(k)[kind].map(x => k + '|' + kind + '|' + x.id)));
  sel = sel.size === all.length ? new Set() : new Set(all); render();
};
$('selDel').onclick = () => {
  const picks = [...sel].map(s => { const [key, kind, ...r] = s.split('|'); return { key, kind, id: r.join('|') }; });
  selMode = false; sel = new Set(); bulkDelete(picks, '{n}개를 휴지통으로 옮겼어요');
};
document.querySelectorAll('[data-clear]').forEach(b => b.onclick = () => {
  const kind = b.dataset.clear;
  bulkDelete(curKeys().flatMap(k => get(k)[kind].filter(x => x.done).map(x => ({ key: k, kind, id: x.id }))), '완료 {n}개를 휴지통으로 옮겼어요');
});
[$('prev'), $('next'), $('cToday')].forEach(b => b.addEventListener('click', () => { if (selMode) exitSel(); }, true));
document.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => { selMode = false; sel = new Set(); }, true));

$('undo').onclick = () => {
  if (!lastDel) return; const L = lastDel; lastDel = null; const d = L.k ? get(L.k) : null; if (L.k) cache[L.k] = d;
  if (L.bulk) {
    L.tids.forEach(t => F.deleteDoc(tref(t)).catch(() => {})); $('toast').classList.remove('show');
    L.parts.forEach(p => { const dd = { must: p.before.must, want: p.before.want }; cache[p.k] = dd; save(p.k, dd); }); return;
  }
  F.deleteDoc(tref(L.tid)).catch(() => {});
  if (L.sub) {
    const i = d[L.kind].findIndex(x => x.id === L.id);
    if (i >= 0) { const subs = [...d[L.kind][i].subs]; subs.splice(L.si, 0, L.sub); d[L.kind][i] = { ...d[L.kind][i], subs }; }
  } else { const l = [...d[L.kind]]; l.splice(L.idx, 0, L.it); d[L.kind] = l; }
  $('toast').classList.remove('show'); save(L.k);
};

// ---------- 예전 저장 방식(기간별 목록) → 할 일 하나씩 이전 ----------
// 1) 이전 전 상태를 통째로 백업(backups/pre-v2, 지우지 않음) 2) 항목 문서로 복사 3) 완료 표시(meta/v2)
// 예전 문서(periods)는 지우지 않고 그대로 둠. 같은 id로 쓰기 때문에 두 기기에서 동시에 돌아도 결과가 같음
let migChecked = false, backedUp = false;
async function migrateToItems() {
  if (!user) return;
  const metaRef = F.doc(db, 'users', user.uid, 'meta', 'v2');
  try {
    const m = await F.getDoc(metaRef);
    if (m.exists() && m.data().done) return;
    const old = await F.getDocs(F.collection(db, 'users', user.uid, 'periods'));
    if (!old.empty) {
      const periods = {};
      old.docs.forEach(d => { const x = d.data(); periods[d.id] = { must: clean(x.must), want: clean(x.want) }; });
      await F.setDoc(F.doc(db, 'users', user.uid, 'backups', 'pre-v2'), { at: Date.now(), kind: 'pre-v2', periods });
      const commits = []; let batch = F.writeBatch(db), n = 0;
      for (const [pk, pd] of Object.entries(periods)) {
        const key = oldWeekToNew(pk) || pk; if (!/^[dwm]-/.test(key)) continue;
        for (const kind of ['must', 'want']) pd[kind].forEach((it, i) => {
          if (byId[it.id]) return; // 이미 새 방식으로 있는 항목은 건드리지 않음
          batch.set(iref(it.id), { space: 'personal', key, kind, order: i, t: it.t, done: it.done, fold: it.fold, subs: it.subs, time: it.time || null, created: Date.now(), updated: F.serverTimestamp() });
          if (++n % 400 === 0) { commits.push(batch.commit()); batch = F.writeBatch(db); }
        });
      }
      commits.push(batch.commit()); await Promise.all(commits);
    }
    await F.setDoc(metaRef, { done: true, at: Date.now() });
  } catch (e) { migChecked = false; } // 실패하면 다음에 다시
}

// ---------- 자동 백업 (하루 한 번, 30일 보관) · 되돌리기 · 내보내기 ----------
const bref = id => F.doc(db, 'users', user.uid, 'backups', id);
async function maybeBackup() {
  if (backedUp || !user) return; backedUp = true;
  try {
    const today = ymd(new Date()), b = await F.getDoc(bref(today));
    if (!b.exists()) {
      const items = Object.values(byId);
      if (!items.length) { backedUp = false; return; } // 비어 있으면 백업하지 않고 다음에 다시(빈 백업이 남지 않게)
      let memos = {}; try { (await F.getDocs(F.collection(db, 'users', user.uid, 'memos'))).docs.forEach(d => { if (typeof d.data().text === 'string') memos[d.id] = d.data().text; }); } catch (e) {}
      await F.setDoc(bref(today), { at: Date.now(), items, memos });
    }
    const cut = ymd(new Date(Date.now() - 30 * 864e5));
    const all = await F.getDocs(F.collection(db, 'users', user.uid, 'backups'));
    all.docs.forEach(d => { if (/^\d{4}-\d\d-\d\d$/.test(d.id) && d.id < cut) F.deleteDoc(d.ref).catch(() => {}); });
  } catch (e) { backedUp = false; }
}
const backupItems = data => data.items || Object.entries(data.periods || {}).flatMap(([pk, pd]) => {
  const key = oldWeekToNew(pk) || pk;
  return ['must', 'want'].flatMap(kind => clean(pd[kind]).map((it, i) => ({ ...it, space: 'personal', key, kind, order: i, time: it.time || null })));
});
function backupName(id, data) {
  if (id === 'pre-v2') return '저장 방식 바꾸기 전';
  if (id.startsWith('before-restore-')) { const d = new Date(+id.slice(15)); return '되돌리기 직전 · ' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  const [y, m, dd] = id.split('-').map(Number); return y + '년 ' + m + '월 ' + dd + '일';
}
async function openBackups() {
  $('acct').classList.remove('open'); $('bkS').classList.add('open');
  $('bkl').innerHTML = '<li class="empty">불러오는 중…</li>';
  try {
    const all = await F.getDocs(F.collection(db, 'users', user.uid, 'backups'));
    const list = all.docs.map(d => ({ id: d.id, data: d.data() })).sort((a, b) => (b.data.at || 0) - (a.data.at || 0));
    $('bkl').innerHTML = list.length ? list.map(b => `<li class="tr" data-id="${esc(b.id)}"><div><p>${esc(backupName(b.id, b.data))}</p><small>할 일 ${backupItems(b.data).length}개</small></div><button data-b="restore">되돌리기</button></li>`).join('')
      : '<li class="empty">아직 백업이 없어요. 하루에 한 번 앱을 열면 자동으로 만들어져요.</li>';
  } catch (e) { $('bkl').innerHTML = '<li class="empty">백업을 불러오지 못했어요 (인터넷 연결 확인)</li>'; }
}
let bkArm = '';
$('bkl').onclick = async e => {
  const b = e.target.closest('[data-b]'); if (!b) return;
  const id = b.closest('.tr').dataset.id;
  if (bkArm !== id) { bkArm = id; b.textContent = '한 번 더 누르면 되돌려요'; setTimeout(() => { if (bkArm === id) { bkArm = ''; b.textContent = '되돌리기'; } }, 4000); return; }
  bkArm = ''; b.textContent = '되돌리는 중…';
  try {
    const snap = await F.getDoc(bref(id)); if (!snap.exists()) throw 0;
    const items = backupItems(snap.data());
    await F.setDoc(bref('before-restore-' + Date.now()), { at: Date.now(), items: Object.values(byId), memos: { ...memoText } }); // 지금 상태도 먼저 백업
    const keep = new Set(items.map(x => x.id)); const commits = []; let batch = F.writeBatch(db), n = 0;
    const add = () => { if (++n % 400 === 0) { commits.push(batch.commit()); batch = F.writeBatch(db); } };
    for (const id2 in byId) if (!keep.has(id2)) { batch.delete(iref(id2)); add(); }
    for (const it of items) {
      batch.set(iref(it.id), { space: it.space === 'work' ? 'work' : 'personal', key: it.key, kind: it.kind === 'want' ? 'want' : 'must', order: it.order || 0,
        t: it.t, done: !!it.done, fold: !!it.fold, subs: cleanSubs(it.subs), time: it.time || null, created: Date.now(), updated: F.serverTimestamp() }); add();
    }
    const bm = snap.data().memos; if (bm && typeof bm === 'object') for (const sp of ['personal', 'work']) if (typeof bm[sp] === 'string') { batch.set(mref(sp), { text: bm[sp], updated: F.serverTimestamp() }); add(); }
    commits.push(batch.commit()); await Promise.all(commits);
    $('bkS').classList.remove('open'); toast(backupName(id, {}) + ' 상태로 되돌렸어요', false);
  } catch (err) { b.textContent = '실패 · 다시 시도'; }
};
$('bkExport').onclick = () => {
  const data = { app: 'Duet', exportedAt: new Date().toISOString(), items: Object.values(byId), memos: { ...memoText }, trash };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
  a.download = 'duet-' + ymd(new Date()) + '.json'; document.body.appendChild(a); a.click(); a.remove();
};
$('bkClose').onclick = () => $('bkS').classList.remove('open');
$('bkS').onclick = e => { if (e.target.id === 'bkS') $('bkS').classList.remove('open'); };
$('backupBtn').onclick = openBackups;

// ---------- 개인 / 업무 ----------
function setSpace(sp) {
  space = sp === 'work' ? 'work' : 'personal';
  try { localStorage.setItem('duet-space', space); } catch (e) {}
  cache = (cacheAll[space] = cacheAll[space] || {});
  selMode = false; sel = new Set(); addingSub = null;
  document.querySelectorAll('#space button').forEach(b => b.setAttribute('aria-pressed', b.dataset.sp === space));
  render();
}
document.querySelectorAll('#space button').forEach(b => b.onclick = () => setSpace(b.dataset.sp));
setSpace(space);

// ---------- 메모 (개인·업무 따로, 마크다운) ----------
// 저장: users/{uid}/memos/{personal|work} 문서의 text. 입력을 멈추면 0.5초 뒤 저장, 오프라인이면 기기에 먼저 저장
const memoOnly = new URLSearchParams(location.search).get('memo'); // 윈도우 앱의 메모 전용 창
const mref = sp => F.doc(db, 'users', user.uid, 'memos', sp);
const MEMO_MAX = 300000;
let memoSp = space, memoText = { personal: '', work: '' }, memoEdited = 0, memoTimer = null, memoSaveSp = null, memoUnsub = null, memoLoaded = false;
let memoMode = 'rich'; // rich: 바로 바뀌는 편집기, raw: 마크다운 원문
const memoOpen = () => !$('memo').hidden;

function memoStart(u) {
  if (memoUnsub) { memoUnsub(); memoUnsub = null; }
  memoText = { personal: '', work: '' }; memoLoaded = false;
  if (!u) { $('memo').hidden = true; return; }
  memoUnsub = F.onSnapshot(F.collection(db, 'users', u.uid, 'memos'), { includeMetadataChanges: true }, snap => {
    // 내가 방금 친 내용은 덮어쓰지 않음 (저장 대기 중이거나 2초 안에 입력했으면)
    const busy = memoTimer || Date.now() - memoEdited < 2000;
    snap.docs.forEach(d => { const t = d.data().text; if (typeof t === 'string' && !(busy && d.id === memoSp)) memoText[d.id] = t; });
    memoLoaded = true;
    if (memoOpen() && !busy) memoFill();
    memoStat(snap.metadata.hasPendingWrites ? '저장 중…' : navigator.onLine ? '저장됨' : '기기에 저장됨');
  }, () => memoStat('연결 오류'));
  if (memoOnly) openMemo(memoOnly);
}
function memoStat(t) { $('mstat').textContent = t; }
function memoFill() {
  const ta = $('mtext'), v = memoText[memoSp] || '';
  if (ta.value !== v) { const s = ta.selectionStart, e = ta.selectionEnd; ta.value = v; if (document.activeElement === ta) ta.setSelectionRange(Math.min(s, v.length), Math.min(e, v.length)); }
  document.querySelectorAll('#mspace button').forEach(b => b.setAttribute('aria-pressed', b.dataset.sp === memoSp));
  const ed = $('medit'); ta.hidden = memoMode !== 'raw'; ed.hidden = memoMode === 'raw';
  if (memoMode === 'rich' && (ed.dataset.sp !== memoSp || edToMd(ed) !== v)) { ed.innerHTML = mdToEditor(v); ed.dataset.sp = memoSp; richNormalize(); }
  if (memoOnly) document.title = 'Duet 메모 · ' + (memoSp === 'work' ? '업무' : '개인');
}
function memoFlush() {
  if (!memoTimer) return; clearTimeout(memoTimer); memoTimer = null;
  const sp = memoSaveSp, text = memoText[sp] || '';
  F.setDoc(mref(sp), { text, updated: F.serverTimestamp() }).catch(() => memoStat('저장 실패 · 다시 입력해 주세요'));
}
$('mtext').addEventListener('input', () => {
  let v = $('mtext').value;
  if (v.length > MEMO_MAX) { v = v.slice(0, MEMO_MAX); $('mtext').value = v; toast('메모가 너무 길어요 (최대 30만 자)', false); }
  if (memoTimer && memoSaveSp !== memoSp) memoFlush();
  memoText[memoSp] = v; memoEdited = Date.now(); memoStat('입력 중…');
  clearTimeout(memoTimer); memoSaveSp = memoSp; memoTimer = setTimeout(memoFlush, 500);
});
$('mtext').addEventListener('blur', memoFlush);
window.addEventListener('pagehide', memoFlush);
document.addEventListener('visibilitychange', () => { if (document.hidden) memoFlush(); });
// 목록에서 Enter → 다음 줄도 같은 목록 기호로, 빈 항목에서 Enter → 목록 끝
$('mtext').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  const ta = e.target, s = ta.selectionStart; if (s !== ta.selectionEnd) return;
  const ls = ta.value.lastIndexOf('\n', s - 1) + 1, line = ta.value.slice(ls, s);
  const m = line.match(/^(\s*)([-*+] \[[ xX]\] |[-*+] |(\d+)([.)]) )(.*)$/); if (!m) return;
  e.preventDefault();
  if (!m[5].trim()) ta.setRangeText('', ls, s, 'end');
  else { const next = m[3] ? (+m[3] + 1) + m[4] + ' ' : m[2].replace(/\[[xX]\]/, '[ ]'); ta.setRangeText('\n' + m[1] + next, s, s, 'end'); }
  ta.dispatchEvent(new Event('input'));
});

function openMemo(sp) {
  memoSp = sp === 'work' ? 'work' : 'personal';
  // 윈도우 앱: 메인 창과 따로 떨어진 메모 창 (크기·위치 기억)
  if (!memoOnly && window.duetDesktop && window.duetDesktop.openMemo) { window.duetDesktop.openMemo(memoSp); return; }
  const m = $('memo'), float = !memoOnly && innerWidth >= 720;
  m.classList.toggle('float', float);
  m.hidden = false;
  if (float) memoPlace();
  memoFill();
  if (!memoLoaded) memoStat('불러오는 중…');
  if (float || memoOnly) { if (memoMode === 'raw') $('mtext').focus(); else { $('medit').focus(); const el = $('medit').lastElementChild; if (el) caretTo(isList(el) ? el.lastElementChild : el, true); } }
}
function closeMemo() {
  memoFlush();
  if (memoOnly) { window.close(); return; }
  $('memo').hidden = true;
}
$('memoBtn').onclick = () => openMemo(space);
$('mclose').onclick = closeMemo;
if ($('mmode')) $('mmode').onclick = () => {
  if (memoMode === 'rich') richChanged();
  memoFlush(); memoMode = memoMode === 'raw' ? 'rich' : 'raw';
  memoFill(); (memoMode === 'raw' ? $('mtext') : $('medit')).focus();
};
document.querySelectorAll('#mspace button').forEach(b => b.onclick = () => { memoFlush(); memoSp = b.dataset.sp; memoFill(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && memoOpen() && !memoOnly) closeMemo(); });
// PC 브라우저: 떠 있는 메모 창 — 위쪽 막대를 끌어 옮기고, 오른쪽 아래 모서리로 크기 조절. 위치·크기 기억
function memoBox() { try { return JSON.parse(localStorage.getItem('duet-memo-box') || 'null'); } catch (e) { return null; } }
function memoPlace() {
  const m = $('memo'), b = memoBox() || { w: 420, h: 520, l: innerWidth - 444, t: 80 };
  const w = Math.min(Math.max(b.w, 300), innerWidth), h = Math.min(Math.max(b.h, 220), innerHeight);
  m.style.width = w + 'px'; m.style.height = h + 'px';
  m.style.left = Math.min(Math.max(b.l, 0), innerWidth - w) + 'px'; m.style.top = Math.min(Math.max(b.t, 0), innerHeight - h) + 'px';
}
function memoSaveBox() {
  const m = $('memo'); if (!m.classList.contains('float') || m.hidden) return;
  const r = m.getBoundingClientRect();
  try { localStorage.setItem('duet-memo-box', JSON.stringify({ l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) })); } catch (e) {}
}
$('mbar').addEventListener('pointerdown', e => {
  const m = $('memo'); if (!m.classList.contains('float') || e.target.closest('button')) return;
  const r = m.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top, bar = $('mbar');
  bar.setPointerCapture(e.pointerId);
  const mv = ev => { m.style.left = Math.min(Math.max(ev.clientX - dx, 0), innerWidth - r.width) + 'px'; m.style.top = Math.min(Math.max(ev.clientY - dy, 0), innerHeight - 40) + 'px'; };
  const up = () => { bar.removeEventListener('pointermove', mv); bar.removeEventListener('pointerup', up); memoSaveBox(); };
  bar.addEventListener('pointermove', mv); bar.addEventListener('pointerup', up);
});
new ResizeObserver(() => memoSaveBox()).observe($('memo'));
window.addEventListener('resize', () => { if (memoOpen() && $('memo').classList.contains('float')) memoPlace(); });

// 작은 마크다운 변환기 (제목·굵게·기울임·취소선·코드·목록·체크·인용·링크·구분선)
function mdInline(s) {
  const keep = [], put = h => '\u0000' + (keep.push(h) - 1) + '\u0000';
  s = esc(s).replace(/`([^`]+)`/g, (_, c) => put('<code>' + c + '</code>'))
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => put('<a href="' + u + '" target="_blank" rel="noopener">' + t + '</a>'))
    .replace(/(^|[\s(])(https?:\/\/[^\s<]+)/g, (_, p, u) => p + put('<a href="' + u + '" target="_blank" rel="noopener">' + u + '</a>'))
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/__(.+?)__/g, '<b>$1</b>')
    .replace(/~~(.+?)~~/g, '<s>$1</s>')
    .replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)/g, '$1<i>$2</i>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[+i]);
}
// ---------- Notion처럼 바로 바뀌는 메모 편집기 (저장은 마크다운 글자 그대로) ----------
const ED = () => $('medit');
const ZW = /​/g;
const isList = n => n && (n.nodeName === 'UL' || n.nodeName === 'OL');
// 마크다운 → 편집기 블록 (한 줄 = 한 블록)
function mdToEditor(src) {
  const L = src.replace(/\r/g, '').split('\n'); let h = '', list = null, code = null;
  const inl = s => mdInline(s) || '<br>';
  const endList = () => { if (list) { h += list === 'ol' ? '</ol>' : '</ul>'; list = null; } };
  const openList = t => { if (list !== t) { endList(); h += t === 'ol' ? '<ol>' : t === 'tl' ? '<ul class="tl">' : '<ul>'; list = t; } };
  for (const ln of L) {
    if (code) { if (/^\s*```\s*$/.test(ln)) { h += '<pre>' + (esc(code.join('\n')) || '<br>') + '</pre>'; code = null; } else code.push(ln); continue; }
    let m;
    if (/^\s*```/.test(ln)) { endList(); code = []; continue; }
    if ((m = ln.match(/^(#{1,6})\s+(.*)$/))) { endList(); const n = Math.min(m[1].length, 3); h += `<h${n}>${inl(m[2])}</h${n}>`; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(ln)) { endList(); h += '<hr contenteditable="false">'; continue; }
    if ((m = ln.match(/^>\s?(.*)$/))) { endList(); h += '<blockquote>' + inl(m[1]) + '</blockquote>'; continue; }
    if ((m = ln.match(/^\s*[-*+]\s+\[([ xX])\]\s?(.*)$/))) { openList('tl'); h += `<li class="tk" data-c="${m[1] === ' ' ? 0 : 1}">${inl(m[2])}</li>`; continue; }
    if ((m = ln.match(/^\s*[-*+]\s+(.*)$/))) { openList('ul'); h += '<li>' + inl(m[1]) + '</li>'; continue; }
    if ((m = ln.match(/^\s*\d+[.)]\s+(.*)$/))) { openList('ol'); h += '<li>' + inl(m[1]) + '</li>'; continue; }
    endList(); h += '<p>' + inl(ln) + '</p>';
  }
  endList();
  if (code) h += '<pre>' + (esc(code.join('\n')) || '<br>') + '</pre>';
  return h || '<p><br></p>';
}
// 편집기 → 마크다운
function inlMd(node) {
  let s = '';
  node.childNodes.forEach((c, i) => {
    if (c.nodeType === 3) { s += c.data.replace(ZW, '').replace(/ /g, ' '); return; }
    if (c.nodeType !== 1) return;
    const n = c.nodeName, t = () => inlMd(c);
    if (n === 'BR') { if (i < node.childNodes.length - 1) s += '\n'; }
    else if (n === 'B' || n === 'STRONG') { const x = t(); if (x.trim()) s += '**' + x + '**'; else s += x; }
    else if (n === 'I' || n === 'EM') { const x = t(); if (x.trim()) s += '*' + x + '*'; else s += x; }
    else if (n === 'S' || n === 'DEL' || n === 'STRIKE') { const x = t(); if (x.trim()) s += '~~' + x + '~~'; else s += x; }
    else if (n === 'CODE') { const x = c.textContent.replace(ZW, ''); if (x) s += '`' + x + '`'; }
    else if (n === 'A') { const x = t(), u = c.getAttribute('href') || ''; s += x === u || !u ? x : '[' + x + '](' + u + ')'; }
    else s += t();
  });
  return s;
}
function edToMd(ed) {
  const out = [];
  const lines = (pre, s) => s.split('\n').forEach(l => out.push(pre + l));
  ed.childNodes.forEach(b => {
    if (b.nodeType === 3) { if (b.data.trim()) lines('', b.data); return; }
    if (b.nodeType !== 1) return;
    const n = b.nodeName;
    if (/^H[1-6]$/.test(n)) out.push('#'.repeat(Math.min(+n[1], 3)) + ' ' + inlMd(b).replace(/\n/g, ' '));
    else if (n === 'HR') out.push('---');
    else if (n === 'BLOCKQUOTE') lines('> ', inlMd(b));
    else if (n === 'PRE') { out.push('```'); let t = ''; b.childNodes.forEach((c, i) => { t += c.nodeName === 'BR' ? (i < b.childNodes.length - 1 ? '\n' : '') : c.textContent; }); out.push(t.replace(ZW, '')); out.push('```'); }
    else if (isList(b)) {
      let k = 0;
      b.querySelectorAll(':scope > li').forEach(li => {
        const x = inlMd(li).replace(/\n/g, ' ');
        if (li.classList.contains('tk')) out.push('- [' + (li.dataset.c === '1' ? 'x' : ' ') + '] ' + x);
        else if (n === 'OL') out.push(++k + '. ' + x);
        else out.push('- ' + x);
      });
    }
    else lines('', inlMd(b));
  });
  while (out.length > 1 && out[out.length - 1] === '') out.pop(); // 맨 끝 빈 줄 정리
  return out.join('\n');
}

// 커서 도우미
const curRange = () => { const s = getSelection(); return s.rangeCount ? s.getRangeAt(0) : null; };
function blockOf(node) {
  const ed = ED();
  while (node && node !== ed) {
    const p = node.parentNode;
    if (p === ed) return node;
    if (node.nodeName === 'LI' && isList(p) && p.parentNode === ed) return node;
    node = p;
  }
  return null;
}
function textBefore(block, r) { const x = document.createRange(); x.setStart(block, 0); x.setEnd(r.startContainer, r.startOffset); return x.toString().replace(ZW, '').replace(/ /g, ' '); }
function textAfter(block, r) { const x = document.createRange(); x.setStart(r.endContainer, r.endOffset); x.setEnd(block, block.childNodes.length); return x.toString().replace(ZW, ''); }
function caretTo(el, atEnd) {
  if (el.nodeName !== 'HR') { [...el.childNodes].forEach(n => { if (n.nodeType === 3 && !n.data.replace(ZW, '').length) n.remove(); }); if (!el.childNodes.length) el.innerHTML = '<br>'; }
  const r = document.createRange(); r.selectNodeContents(el); r.collapse(!atEnd);
  const s = getSelection(); s.removeAllRanges(); s.addRange(r);
}
function delPrefix(el, k) { // 블록 앞의 k글자(# , - 같은 기호) 지우기
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let t; while (k > 0 && (t = w.nextNode())) { const d = t.data.replace(ZW, ''); const n = Math.min(k, d.length); t.data = d.slice(n); k -= n; }
}
const isEmpty = el => !el.textContent.replace(ZW, '').length && !el.querySelector('hr');
// 블록을 다른 종류로 바꾸기 (내용 유지)
function morph(block, kind) {
  const ed = ED(); let el;
  if (kind === 'ul' || kind === 'ol' || kind === 'tl') {
    el = document.createElement('li'); if (kind === 'tl') { el.className = 'tk'; el.dataset.c = '0'; }
  } else el = document.createElement(kind);
  while (block.firstChild) el.appendChild(block.firstChild);
  if (block.nodeName === 'LI') { // 목록에서 빼내기: 뒤 항목들은 새 목록으로
    const list = block.parentNode, after = [];
    for (let n = block.nextSibling; n; n = n.nextSibling) after.push(n);
    block.remove();
    let anchor = list;
    if (el.nodeName === 'LI') { const nl = newList(kind); nl.appendChild(el); anchor.after(nl); anchor = nl; }
    else { anchor.after(el); anchor = el; }
    if (after.length) { const rest = list.cloneNode(false); after.forEach(n => rest.appendChild(n)); anchor.after(rest); }
    if (!list.children.length) list.remove();
  } else if (el.nodeName === 'LI') {
    const prev = block.previousSibling, next = block.nextSibling;
    if (sameList(prev, kind)) { prev.appendChild(el); block.remove(); if (sameList(next, kind)) { while (next.firstChild) prev.appendChild(next.firstChild); next.remove(); } }
    else if (sameList(next, kind)) { next.prepend(el); block.remove(); }
    else { const nl = newList(kind); nl.appendChild(el); block.replaceWith(nl); }
  } else block.replaceWith(el);
  if (!el.childNodes.length) el.innerHTML = '<br>';
  return el;
}
function newList(kind) { const l = document.createElement(kind === 'ol' ? 'ol' : 'ul'); if (kind === 'tl') l.className = 'tl'; return l; }
function sameList(n, kind) { return isList(n) && (kind === 'ol' ? n.nodeName === 'OL' : n.nodeName === 'UL' && (kind === 'tl') === n.classList.contains('tl')); }
function listKind(li) { const p = li.parentNode; return p.nodeName === 'OL' ? 'ol' : p.classList.contains('tl') ? 'tl' : 'ul'; }

// 줄 맨 앞에 입력한 기호 → 블록 바꾸기 / 글자 사이 기호 → 굵게·기울임·코드
function richShortcut() {
  const r = curRange(); if (!r || !r.collapsed) return false;
  const block = blockOf(r.startContainer); if (!block || block.nodeName === 'PRE') return false;
  const before = textBefore(block, r), plain = block.nodeName === 'P' || block.nodeName === 'DIV';
  let m, to = null, cut = 0;
  if (plain || /^H\d$/.test(block.nodeName) || block.nodeName === 'BLOCKQUOTE') {
    if ((m = before.match(/^(#{1,3}) $/))) { to = 'h' + m[1].length; cut = m[0].length; }
    else if (plain && /^[-*+] $/.test(before)) { to = 'ul'; cut = 2; }
    else if (plain && (m = before.match(/^\d+[.)] $/))) { to = 'ol'; cut = m[0].length; }
    else if (plain && (m = before.match(/^(?:[-*+] )?\[[ xX]?\] $/))) { to = 'tl'; cut = m[0].length; }
    else if (plain && before === '> ') { to = 'blockquote'; cut = 2; }
    else if (plain && before === '```') { to = 'pre'; cut = 3; }
    else if (plain && before === '---' && !textAfter(block, r)) { const hr = document.createElement('hr'); hr.contentEditable = 'false'; const p = document.createElement('p'); block.replaceWith(hr); hr.after(p); caretTo(p); return true; }
  } else if (block.nodeName === 'LI' && listKind(block) === 'ul' && (m = before.match(/^\[[ xX]?\] $/))) { to = 'tl'; cut = m[0].length; }
  if (to) { delPrefix(block, cut); const el = morph(block, to); caretTo(el); return true; }
  // 글자 꾸미기: **굵게** *기울임* ~~취소선~~ `코드`
  const node = r.startContainer; if (node.nodeType !== 3 || node.parentNode.closest('code,pre')) return false;
  const txt = node.data.slice(0, r.startOffset);
  const pats = [[/\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, 'b', '**'], [/~~([^~\s](?:[^~]*[^~\s])?)~~$/, 's', '~~'], [/`([^`]+)`$/, 'code', '`'], [/(?:^|[^*\w])\*([^*\s](?:[^*]*[^*\s])?)\*$/, 'i', '*'], [/(?:^|[^_\w])_([^_\s](?:[^_]*[^_\s])?)_$/, 'i', '_']];
  for (const [re, tag, mk] of pats) {
    const mm = txt.match(re); if (!mm) continue;
    const whole = mk + mm[1] + mk;
    const start = r.startOffset - whole.length;
    const x = document.createRange(); x.setStart(node, start); x.setEnd(node, r.startOffset); x.deleteContents();
    const el = document.createElement(tag); el.textContent = mm[1];
    const z = document.createTextNode('​');
    x.insertNode(z); x.insertNode(el);
    const s = getSelection(), c = document.createRange(); c.setStart(z, 1); c.collapse(true); s.removeAllRanges(); s.addRange(c);
    return true;
  }
  return false;
}
// Enter / Backspace 다루기
function richBeforeInput(e) {
  const t = e.inputType; let r = curRange(); if (!r) return;
  const ed = ED();
  if (r.collapsed && (r.startContainer === ed || r.startContainer.parentNode === ed && r.startContainer.nodeType === 3)) {
    richNormalize(); // 블록 밖(편집기 바로 아래)에 커서가 있으면 가까운 줄 안으로
    if (r.startContainer === ed) { const b = ed.childNodes[Math.min(r.startOffset, ed.childNodes.length - 1)] || ed.lastChild; const el = isList(b) ? b.lastElementChild : b; if (el && el.nodeName !== 'HR') caretTo(el, r.startOffset >= ed.childNodes.length); }
    r = curRange(); if (!r) return;
  }
  const block = blockOf(r.startContainer); if (!block) return;
  if (t === 'insertParagraph') {
    e.preventDefault();
    if (!r.collapsed) r.deleteContents();
    if (block.nodeName === 'PRE') {
      // 코드 블록: 줄바꿈, 맨 끝에서 빈 줄에 한 번 더 Enter → 코드 블록 밖으로
      const b4 = textBefore(block, r);
      if (!textAfter(block, r) && (b4.endsWith('\n') || block.lastChild && block.lastChild.nodeName === 'BR' && b4 === block.textContent && /\n$|^$/.test(b4))) {
        if (block.lastChild && block.lastChild.nodeName === 'BR') block.lastChild.remove();
        if (block.lastChild && block.lastChild.nodeType === 3) block.lastChild.data = block.lastChild.data.replace(/\n$/, '');
        const p = document.createElement('p'); block.after(p); caretTo(p); richChanged(); return;
      }
      const br = document.createElement('br'); r.insertNode(br);
      if (!br.nextSibling || br.nextSibling.nodeName !== 'BR' && !br.nextSibling.textContent) br.after(document.createElement('br'));
      const c = document.createRange(); c.setStartAfter(br); c.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(c);
      richChanged(); return;
    }
    if (block.nodeName === 'LI' && isEmpty(block)) { const p = morph(block, 'p'); caretTo(p); richChanged(); return; } // 빈 항목 → 목록 끝
    if (block.nodeName === 'BLOCKQUOTE' && isEmpty(block)) { const p = morph(block, 'p'); caretTo(p); richChanged(); return; }
    // 줄 맨 앞에서 Enter → 위에 빈 줄 추가 (제목·목록 모양은 그대로)
    if (textBefore(block, r) === '' && !isEmpty(block)) {
      const nb = block.nodeName === 'LI' ? document.createElement('li') : document.createElement('p');
      if (block.nodeName === 'LI' && block.classList.contains('tk')) { nb.className = 'tk'; nb.dataset.c = '0'; }
      nb.innerHTML = '<br>'; block.before(nb); caretTo(block); richChanged(); return;
    }
    const x = document.createRange(); x.setStart(r.startContainer, r.startOffset); x.setEnd(block, block.childNodes.length);
    const frag = x.extractContents();
    let nb;
    if (block.nodeName === 'LI') { nb = document.createElement('li'); if (block.classList.contains('tk')) { nb.className = 'tk'; nb.dataset.c = '0'; } }
    else if (block.nodeName === 'BLOCKQUOTE') nb = document.createElement('blockquote');
    else nb = document.createElement('p'); // 제목 다음 줄은 보통 글
    nb.appendChild(frag);
    [block, nb].forEach(el => { if (!el.textContent.replace(ZW, '') && !el.querySelector('br')) el.innerHTML = '<br>'; });
    block.after(nb); caretTo(nb); richChanged(); return;
  }
  if (t === 'deleteContentBackward' && r.collapsed && block.nodeName !== 'P' && block.nodeName !== 'DIV' && textBefore(block, r) === '') {
    // 줄 맨 앞에서 지우기: 빈 줄이면 보통 글로. 글자가 있으면 아무것도 안 함
    // (폰 키보드가 단어를 고치며 지우기를 여러 번 보낼 때 제목·목록이 풀리거나 윗줄과 합쳐지지 않게)
    e.preventDefault();
    if (isEmpty(block)) { const p = morph(block, 'p'); caretTo(p); richChanged(); }
    return;
  }
}
// 버튼으로 바꾸기: 제목·소제목·글머리 목록·번호 목록·체크 (같은 버튼을 다시 누르면 보통 글)
function blockKind(b) { return b.nodeName === 'LI' ? listKind(b) : b.nodeName.toLowerCase(); }
function caretOffset(block, r) { return textBefore(block, r).length; }
function setCaret(el, n) {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let t, last = null;
  while ((t = w.nextNode())) { const len = t.data.replace(ZW, '').length; last = t; if (n <= len) { const c = document.createRange(); c.setStart(t, Math.min(n, t.data.length)); c.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(c); return; } n -= len; }
  caretTo(el, true);
}
function selBlocks(r) {
  const ed = ED(), out = [];
  ed.childNodes.forEach(n => { if (n.nodeType !== 1) return; (isList(n) ? [...n.children] : [n]).forEach(b => { if (b.nodeName !== 'HR' && r.intersectsNode(b)) out.push(b); }); });
  return out;
}
function applyFormat(f) {
  const ed = ED(); let r = curRange();
  if (!r || !ed.contains(r.startContainer)) { ed.focus(); const l = ed.lastElementChild; caretTo(isList(l) ? l.lastElementChild : l, true); r = curRange(); }
  const first = blockOf(r.startContainer); if (!first) return;
  const off = caretOffset(first, r);
  let blocks = r.collapsed ? [first] : selBlocks(r); if (!blocks.length) blocks = [first];
  const to = blocks.every(b => blockKind(b) === f) ? 'p' : f;
  let firstNew = null;
  blocks.forEach(b => { const el = blockKind(b) === to ? b : morph(b, to); if (!firstNew) firstNew = el; });
  ed.focus(); setCaret(firstNew, off);
  richChanged(); toolState();
}
function toolState() {
  const r = curRange(), b = r && ED().contains(r.startContainer) ? blockOf(r.startContainer) : null, k = b ? blockKind(b) : '';
  document.querySelectorAll('#mtools button').forEach(x => x.setAttribute('aria-pressed', x.dataset.f === k));
}
document.querySelectorAll('#mtools button').forEach(b => {
  b.addEventListener('pointerdown', e => e.preventDefault()); // 키보드·커서 유지
  b.addEventListener('click', () => applyFormat(b.dataset.f));
});
document.addEventListener('selectionchange', () => { if (memoOpen()) toolState(); });

function richNormalize() {
  const ed = ED();
  [...ed.childNodes].forEach(n => {
    if (n.nodeType === 3) { if (n.data.replace(ZW, '').trim()) { const p = document.createElement('p'); n.replaceWith(p); p.appendChild(n); } else n.remove(); }
    else if (n.nodeName === 'DIV') { const p = document.createElement('p'); while (n.firstChild) p.appendChild(n.firstChild); n.replaceWith(p); }
    else if (isList(n) && !n.querySelector('li')) n.remove();
  });
  if (!ed.firstChild) ed.innerHTML = '<p><br></p>';
  ed.toggleAttribute('data-empty', ed.children.length === 1 && ed.firstElementChild.nodeName === 'P' && isEmpty(ed.firstElementChild));
}
let composing = false;
function richChanged() {
  richNormalize();
  const v = edToMd(ED());
  if (v === (memoText[memoSp] || '')) return;
  if (memoTimer && memoSaveSp !== memoSp) memoFlush();
  memoText[memoSp] = v; memoEdited = Date.now(); memoStat('입력 중…');
  clearTimeout(memoTimer); memoSaveSp = memoSp; memoTimer = setTimeout(memoFlush, 500);
}
{
  const ed = ED();
  ed.addEventListener('beforeinput', e => { if (!e.isComposing) richBeforeInput(e); });
  ed.addEventListener('compositionstart', () => { composing = true; });
  ed.addEventListener('compositionend', () => { composing = false; setTimeout(() => { richShortcut(); richChanged(); }, 0); });
  ed.addEventListener('input', e => { if (e.isComposing || composing) { memoEdited = Date.now(); return; } richShortcut(); richChanged(); });
  ed.addEventListener('blur', () => { richChanged(); memoFlush(); });
  // 붙여넣기: 글자만, 여러 줄이면 마크다운으로 읽어서 블록으로
  ed.addEventListener('paste', e => {
    const t = (e.clipboardData || window.clipboardData).getData('text/plain'); if (t == null) return;
    e.preventDefault();
    if (!t.includes('\n')) { document.execCommand('insertText', false, t); return; }
    const r = curRange(); const block = r && blockOf(r.startContainer);
    const tmp = document.createElement('div'); tmp.innerHTML = mdToEditor(t);
    const nodes = [...tmp.childNodes]; if (!nodes.length) return;
    if (block) { const top = block.nodeName === 'LI' ? block.parentNode : block; let a = top; nodes.forEach(n => { a.after(n); a = n; }); if (isEmpty(block) && block.nodeName === 'P') block.remove(); }
    else nodes.forEach(n => ed.appendChild(n));
    let last = nodes[nodes.length - 1]; if (isList(last)) last = last.lastElementChild; caretTo(last, true);
    richChanged();
  });
  // 체크 상자 누르기, Ctrl+클릭으로 링크 열기
  ed.addEventListener('click', e => {
    const li = e.target.closest && e.target.closest('li.tk');
    if (li && e.clientX - li.getBoundingClientRect().left < 28) { e.preventDefault(); li.dataset.c = li.dataset.c === '1' ? '0' : '1'; richChanged(); return; }
    const a = e.target.closest && e.target.closest('a[href]');
    if (a && (e.ctrlKey || e.metaKey)) { e.preventDefault(); window.open(a.href, '_blank', 'noopener'); }
  });
}

// ---------- 계정 ----------
function deskInfo() {
  const now = Date.now(), next = deskAlarms().filter(a => a.at > now).sort((a, b) => a.at - b.at)[0];
  const f = t => { const d = new Date(t); return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  return '윈도우 알림: 켜짐\n' + (next ? '다음 알림: ' + f(next.at) + ' · ' + next.info : '다음 알림: 없음 (오늘·내일 알림 시간 정한 할 일 없음)');
}
$('me').onclick = () => {
  $('deskBox').hidden = !window.duetDesktop; if (window.duetDesktop) $('deskInfo').textContent = deskInfo(); $('ver').textContent = '앱 버전 48'; $('who').textContent = (user.displayName ? user.displayName + ' · ' : '') + (user.email || ''); $('acct').classList.add('open'); };
$('acClose').onclick = () => $('acct').classList.remove('open');
$('acct').onclick = e => { if (e.target.id === 'acct') $('acct').classList.remove('open'); };
$('logout').onclick = async () => { $('acct').classList.remove('open'); await A.signOut(auth); };

const provider = new A.GoogleAuthProvider();
provider.setCustomParameters({ prompt: 'select_account' });
$('gsign').onclick = async () => {
  $('lerr').textContent = '';
  if (!navigator.onLine) { $('lerr').textContent = '처음 로그인은 인터넷 연결이 필요해요.'; return; }
  try { await A.signInWithPopup(auth, provider); }
  catch (e) {
    if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') { await A.signInWithRedirect(auth, provider); }
    else if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') $('lerr').textContent = '로그인 실패: ' + (e.code || e.message);
  }
};
A.getRedirectResult(auth).catch(e => { $('lerr').textContent = '로그인 실패: ' + (e.code || e.message); });

A.onAuthStateChanged(auth, u => {
  if (unsub) { unsub(); unsub = null; }
  if (unsubT) { unsubT(); unsubT = null; }
  user = u; cacheAll = {}; byId = {}; cache = (cacheAll[space] = {}); trash = []; purged = false; migChecked = false; backedUp = false;
  memoStart(u);
  if (!u) { show('login'); return; }
  const me = $('me'); me.textContent = (u.displayName || u.email || '?').slice(0, 1);
  if (u.photoURL) { const img = new Image(); img.alt = ''; img.referrerPolicy = 'no-referrer'; img.onload = () => { me.textContent = ''; me.appendChild(img); }; img.src = u.photoURL; }
  show('app'); render(); updSync();
  unsub = F.onSnapshot(F.collection(db, 'users', u.uid, 'items'), { includeMetadataChanges: true }, snap => {
    const all = {}, ids = {};
    snap.docs.forEach(doc => {
      const x = doc.data(); if (!x || typeof x.t !== 'string' || typeof x.key !== 'string') return;
      const sp = x.space === 'work' ? 'work' : 'personal', kind = x.kind === 'want' ? 'want' : 'must';
      const it = { id: doc.id, t: x.t.slice(0, 300), done: !!x.done, fold: !!x.fold, subs: cleanSubs(x.subs), ...(/^\d\d:\d\d$/.test(x.time || '') ? { time: x.time } : {}) };
      ids[doc.id] = { ...it, space: sp, key: x.key, kind, order: typeof x.order === 'number' ? x.order : 0, time: it.time || null };
      ((all[sp] = all[sp] || {})[x.key] = all[sp][x.key] || { must: [], want: [] })[kind].push(it);
    });
    for (const sp in all) for (const k in all[sp]) for (const kind of ['must', 'want'])
      all[sp][k][kind].sort((a, b) => (ids[a.id].order - ids[b.id].order) || (a.id < b.id ? -1 : 1));
    cacheAll = all; byId = ids; cache = (cacheAll[space] = cacheAll[space] || {});
    pending = snap.metadata.hasPendingWrites; updSync();
    if (!snap.metadata.fromCache) {
      if (!migChecked) { migChecked = true; migrateToItems().then(() => maybeBackup()); }
      else maybeBackup();
    }
    render(); // 하위 항목 입력 중이면 render()가 목록을 건드리지 않음
  }, e => setSync('off', e.code === 'permission-denied' ? '권한 오류' : '연결 오류'));
  unsubT = F.onSnapshot(F.collection(db, 'users', u.uid, 'trash'), snap => {
    const cut = Date.now() - KEEP * DAY_MS;
    trash = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(t => typeof t.deletedAt === 'number' && t.key && (t.item || t.sub));
    // 30일 지난 항목은 앱을 열 때 정리
    if (!purged && !snap.metadata.fromCache) { purged = true; trash.filter(t => t.deletedAt < cut).forEach(t => F.deleteDoc(tref(t.id)).catch(() => {})); }
    trash = trash.filter(t => t.deletedAt >= cut);
    if ($('trashS').classList.contains('open')) renderTrash();
  }, () => {});
});
