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
  const days = Array.from({ length: 7 }, (_, i) => { const d = monday(cur); d.setDate(d.getDate() + i); return d; });
  return [...days.map(d => ({ v: 'd', k: 'd-' + ymd(d), date: d })), { v: 'w', k: keyOf('w', cur), date: cur }, { v: 'm', k: keyOf('m', cur), date: cur }];
}
const curKeys = () => viewGroups().map(g => g.k);
const cleanSubs = l => Array.isArray(l) ? l.filter(x => x && typeof x.t === 'string').map(x => ({ id: String(x.id || uid()), t: x.t.slice(0, 300), done: !!x.done })) : [];
const clean = l => Array.isArray(l) ? l.filter(x => x && typeof x.t === 'string').map(x => ({ id: String(x.id || uid()), t: x.t.slice(0, 300), done: !!x.done, fold: !!x.fold, subs: cleanSubs(x.subs), ...(/^\d\d:\d\d$/.test(x.time || '') ? { time: x.time } : {}) })) : [];
const ref = k => F.doc(db, 'users', user.uid, 'periods', k);

function save(k, d = get(k)) {
  cache[k] = d;
  render();
  // await 하지 않음: 오프라인이면 기기에 먼저 저장되고, 연결되면 서버로 올라감
  F.setDoc(ref(k), { must: d.must, want: d.want, updated: F.serverTimestamp() })
    .catch(e => setSync('off', e.code === 'permission-denied' ? '권한 오류' : '저장 실패'));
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
    <button class="tx" data-a="more">${esc(x.t)}${x.time ? `<span class="tm">⏰ ${x.time}</span>` : ''}${tag ? `<span class="dt ${tag === '오늘' ? 'now' : ''}">${tag}</span>` : ''}</button>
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
function render() {
  const typing = typingSub() || !!drag;
  document.querySelectorAll('.seg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === view));
  $('lbltx').textContent = label(view, cur);
  const groups = viewGroups(), todayK = 'd-' + ymd(new Date());
  [['must', 'lm', 'cm'], ['want', 'lw', 'cw']].forEach(([kind, lid, cid]) => {
    const list = groups.flatMap(g => get(g.k)[kind]), s = stats(list);
    $(cid).innerHTML = s.n ? `${s.n}개 · 남은 일 <b>${s.left}</b>` : '';
    const clr = document.querySelector(`[data-clear=${kind}]`); clr.hidden = !s.d || selMode; clr.textContent = `완료 ${s.d}개 삭제`;
    // All: 이번 주 Day는 한 목록으로 합치고 항목마다 날짜만 표시
    const dayGs = view === 'a' ? groups.filter(g => g.v === 'd') : [];
    const blocks = view === 'a'
      ? [{ v: 'd', k: 'dweek', rows: dayGs.flatMap((g, di) => get(g.k)[kind].map(x => ({ x, k: g.k, di, tag: g.k === todayK ? '오늘' : (g.date.getMonth() + 1) + '/' + g.date.getDate() + ' (' + DAY[g.date.getDay()] + ')' }))),
          label: '' },
        ...groups.filter(g => g.v !== 'd').map(g => ({ v: g.v, k: g.k, rows: get(g.k)[kind].map(x => ({ x, k: g.k })), label: label(g.v, g.date) }))]
      : groups.map(g => ({ v: g.v, k: g.k, rows: get(g.k)[kind].map(x => ({ x, k: g.k })) }));
    const body = blocks.map(b => {
      const rows = [...b.rows].sort((p, q) => (p.x.done - q.x.done) || ((p.di || 0) - (q.di || 0))); if (!rows.length) return '';
      const gs = stats(rows.map(r => r.x));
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
  const k = keyOf(view, cur), d = get(k); d[f.dataset.k] = [...d[f.dataset.k], { id: uid(), t, done: false, fold: false, subs: [] }]; cache[k] = d;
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
    if (key === 'dweek' || key.startsWith('d-')) key = drag.key.startsWith('d-') ? drag.key : keyOf('d', cur);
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
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i), k = 'd-' + ymd(d), doc = get(k), timed = [];
    for (const kind of ['must', 'want']) for (const it of doc[kind]) {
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
if (window.duetDesktop) setInterval(deskTick, 20000);

// 잠깐 일요일 기준으로 옮겨졌던 'w-일요일' 문서를 다시 'w-다음 날(월요일)' 문서로 합치고 지움 (여러 기기에서 돌아도 안전)
let weeksMigrated = false;
function oldWeekToNew(k) {
  const m = /^w-(\d{4})-(\d\d)-(\d\d)$/.exec(k); if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]); if (d.getDay() !== 0) return null;
  d.setDate(d.getDate() + 1); return 'w-' + ymd(d);
}
function migrateWeeks() {
  if (weeksMigrated || !user) return; weeksMigrated = true;
  for (const k of Object.keys(cache)) {
    const nk = oldWeekToNew(k); if (!nk) continue;
    const src = cache[k], dst = get(nk);
    const merged = { must: [...dst.must], want: [...dst.want] };
    for (const kind of ['must', 'want']) for (const it of src[kind]) if (!merged[kind].some(x => x.id === it.id)) merged[kind].push(it);
    save(nk, merged);
    F.deleteDoc(ref(k)).catch(() => {});
    delete cache[k];
  }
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
  const id = uid(); F.setDoc(tref(id), { ...entry, deletedAt: Date.now() }).catch(() => {}); return id;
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
  t = { ...t, key: oldWeekToNew(t.key) || t.key };
  const d = get(t.key); cache[t.key] = d; const l = [...d[t.kind]];
  if (t.sub) {
    const i = l.findIndex(x => x.id === t.parentId);
    if (i >= 0) l[i] = { ...l[i], subs: [...l[i].subs, t.sub], fold: false, done: false };
    else l.push({ id: uid(), t: t.sub.t, done: t.sub.done, fold: false, subs: [] }); // 상위가 없으면 일반 항목으로
  } else if (t.item && !l.some(x => x.id === t.item.id)) l.push(t.item);
  d[t.kind] = l; save(t.key); F.deleteDoc(tref(t.id)).catch(() => {});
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

// ---------- 계정 ----------
function deskInfo() {
  const now = Date.now(), next = deskAlarms().filter(a => a.at > now).sort((a, b) => a.at - b.at)[0];
  const f = t => { const d = new Date(t); return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  return '윈도우 알림: 켜짐\n' + (next ? '다음 알림: ' + f(next.at) + ' · ' + next.info : '다음 알림: 없음 (오늘·내일 알림 시간 정한 할 일 없음)');
}
$('me').onclick = () => {
  $('deskBox').hidden = !window.duetDesktop; if (window.duetDesktop) $('deskInfo').textContent = deskInfo(); $('ver').textContent = '앱 버전 42'; $('who').textContent = (user.displayName ? user.displayName + ' · ' : '') + (user.email || ''); $('acct').classList.add('open'); };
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
  user = u; cache = {}; trash = []; purged = false;
  if (!u) { show('login'); return; }
  const me = $('me'); me.textContent = (u.displayName || u.email || '?').slice(0, 1);
  if (u.photoURL) { const img = new Image(); img.alt = ''; img.referrerPolicy = 'no-referrer'; img.onload = () => { me.textContent = ''; me.appendChild(img); }; img.src = u.photoURL; }
  show('app'); render(); updSync();
  unsub = F.onSnapshot(F.collection(db, 'users', u.uid, 'periods'), { includeMetadataChanges: true }, snap => {
    const next = {};
    snap.docs.forEach(d => { const x = d.data(); next[d.id] = { must: clean(x.must), want: clean(x.want) }; });
    cache = next; pending = snap.metadata.hasPendingWrites; updSync();
    if (!snap.metadata.fromCache) migrateWeeks();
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
