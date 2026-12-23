// 화면. 서버가 주는 상태를 그리고 버튼을 행동으로 바꾼다. 글자는 모두 textContent로만 넣는다.
import { evaluate, HAND_NAMES } from './engine.js';
import { LEVELS } from './bot.js';
import { coach, josa } from './coach.js';
import { Room, api, session, guestKey, cleanCode, cleanName } from './net.js';

const $ = (id) => document.getElementById(id);
const won = (n) => n.toLocaleString('ko-KR');
function el(tag, cls, ...kids) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...kids.filter((k) => k !== null && k !== undefined));
  return e;
}
function button(text, fn, cls) { const b = el('button', cls, text); b.type = 'button'; b.onclick = fn; return b; }
let toastTimer;
function toast(text) {
  const t = $('toast');
  if (t.showPopover) { if (t.matches(':popover-open')) t.hidePopover(); t.showPopover(); } // 열린 창보다 위에 보이게
  t.textContent = text; $('toast').classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('on'), 2200);
}

let room = null;
let view = null; // 화면에 그리는 상태(리플레이 중에는 지난 판)
let live = null; // 서버가 보낸 지금 상태
let replay = null; // { r, i, playing }
let book = { scores: [], hands: [] };
let me = null; // 로그인한 계정
let clock = { turnEnd: 0, nextEnd: 0 };
let shownBoard = 0;
let builtFor = '';
let sent = -1;
let picked = null; // 버리려고 고른 카드
const isHost = () => view?.host === view?.me;

// ---------- 첫 화면 ----------
const codeInUrl = () => cleanCode(location.hash.slice(1));
let joinInfo = null;
function home(message = '') {
  room = view = live = null; stopReplay();
  $('room').hidden = true; $('home').hidden = false;
  if ($('sheet').open) $('sheet').close();
  document.title = '홀덤 테이블';
  $('homeMsg').textContent = message;
  const code = codeInUrl();
  joinInfo = null;
  $('joinForm').hidden = !code;
  $('createForm').hidden = $('codeForm').hidden = !!code;
  $('joinCode').textContent = code || '';
  for (const i of document.querySelectorAll('.nick input')) i.value = localStorage.getItem('ht.name') || '';
  drawUser();
  if (code) lookUp(code);
}
async function lookUp(code) {
  joinInfo = null;
  $('joinInfo').textContent = '';
  const r = await api('/api/rooms/' + code);
  if (codeInUrl() !== code || room) return;
  if (r.error) { $('homeMsg').textContent = r.error; return; }
  if (!r.ok) { $('joinInfo').textContent = '없는 방이거나 이미 끝난 방입니다.'; return; }
  joinInfo = r;
  drawNick();
  $('joinInfo').textContent = `${r.coin ? `코인 방, 앉을 때 ${won(r.stack)} 코인을 가져갑니다` : `연습 방, 공짜 칩 ${won(r.stack)}`}. ${r.pineapple ? '파인애플(3장 받고 한 장 버리기)' : '홀덤'}, 블라인드 ${won(r.sb)}/${won(r.bb)}, 지금 ${r.players}명.`;
}
// 이름은 손님만 적는다. 코인 방은 아이디가 이름이다.
function drawNick() {
  for (const n of document.querySelectorAll('.nick')) {
    const bot = n.closest('form').id === 'createForm' && $('createForm').elements.kind.value === 'bot';
    n.hidden = !!me || bot || (n.closest('form').id === 'joinForm' && !!joinInfo?.coin);
    n.querySelector('input').required = !n.hidden;
  }
}
function drawKind() {
  const bot = $('createForm').elements.kind.value === 'bot';
  const tutor = bot && $('createForm').elements.level.value === 'tutor';
  $('levelBox').hidden = !bot; $('botBox').hidden = !bot || tutor; $('turnBox').hidden = bot;
  $('createForm').querySelector('.primary').textContent = tutor ? '배우기 시작' : bot ? '봇과 시작' : '방 만들기';
  drawNick();
}
function drawUser() {
  $('guestBox').hidden = !!me; $('userBox').hidden = !me;
  drawNick();
  if (!me) { if (!session.get() && $('createForm').elements.kind.value === 'coin') $('createForm').elements.kind.value = 'free'; drawKind(); $('resume').hidden = true; return; }
  drawKind();
  $('userName').textContent = me.name;
  $('coins').textContent = won(me.coins);
  $('openFriends').textContent = me.asks ? `친구 ${me.asks}` : '친구';
  $('openFriends').classList.toggle('new', !!me.asks);
  $('openFriends').setAttribute('aria-label', me.asks ? `친구, 받은 신청 ${me.asks}개` : '친구');
  const here = codeInUrl();
  const seats = me.seats.filter((s) => s.room !== here);
  $('resume').hidden = !seats.length;
  $('resume').replaceChildren(...seats.map((s) => el('p', '', `${s.room} 방에 ${won(s.amount)} 코인이 있습니다. `, button('돌아가기', () => { location.hash = s.room; }))));
}
async function refresh() {
  if (!session.get()) { me = null; return drawUser(); }
  const r = await api('/api/me', {});
  if (r.offline) return drawUser();
  signedIn(r);
}
function signedIn(r) {
  if (r.sess) session.set(r.sess);
  const first = !me;
  me = r.me ?? null;
  if (!me) session.set(null);
  else if (first) $('createForm').elements.kind.value = 'coin';
  if (r.bonus) toast(`코인 ${won(r.bonus)}개를 받았습니다`);
  drawUser();
}
function takeName(form) {
  if (me) return me.name;
  const name = cleanName(form.elements.name.value);
  if (!name) { $('homeMsg').textContent = '이름을 적어 주세요.'; return null; }
  localStorage.setItem('ht.name', name);
  return name;
}

function enter(code, name, watch = false) {
  if (room) return;
  clock = { turnEnd: 0, nextEnd: 0 }; shownBoard = 0; builtFor = ''; sent = -1; picked = null;
  history.replaceState(null, '', '#' + code);
  sessionStorage.setItem('ht.in', code);
  if (watch) sessionStorage.setItem('ht.watch', '1'); else sessionStorage.removeItem('ht.watch');
  book = { scores: [], hands: [] };
  $('home').hidden = true; $('room').hidden = false;
  $('code').textContent = code;
  coachFor = '';
  for (const id of ['seats', 'hero', 'actions', 'board', 'info']) $(id).replaceChildren();
  $('pot').textContent = $('count').textContent = '';
  $('start').hidden = $('bigInvite').hidden = $('banner').hidden = true;
  $('status').textContent = '연결하는 중';
  room = new Room(code, name, { onView, onDown, onEnd, onError: toast, onBook, onReplay }, watch);
  keepAwake();
}

$('createForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const coin = f.kind.value === 'coin';
  if (coin && !me) return openAuth('signup');
  const bot = f.kind.value === 'bot';
  const name = bot ? me?.name || localStorage.getItem('ht.name') || '나' : takeName(e.target);
  if (!name) return;
  $('homeMsg').textContent = '';
  e.submitter.disabled = true;
  const r = await api('/api/rooms', { coin, pineapple: f.rule.value === 'pineapple', stack: +f.stack.value, blinds: f.blinds.value, turnSec: bot ? 60 : +f.turn.value, bots: !bot ? 0 : f.level.value === 'tutor' ? 2 : +f.bots.value, level: f.level.value, guest: guestKey(), name });
  e.submitter.disabled = false;
  if (r.error) $('homeMsg').textContent = r.error; else enter(r.code, name);
};
for (const r of document.querySelectorAll('input[name=level]')) r.onchange = drawKind;
for (const r of document.querySelectorAll('input[name=kind]')) r.onchange = () => { drawKind(); if (r.value === 'coin' && !me) openAuth('signup'); };
$('joinForm').onsubmit = (e) => {
  e.preventDefault();
  if (joinInfo?.coin && !me) return openAuth('signup');
  const name = takeName(e.target);
  if (name) enter(codeInUrl(), name);
};
$('toWatch').onclick = () => enter(codeInUrl(), '', true);
$('codeForm').onsubmit = (e) => {
  e.preventDefault();
  const code = cleanCode(e.target.elements.code.value);
  if (code) location.hash = code; else $('homeMsg').textContent = '방 코드는 숫자 4자리입니다.';
};
$('toCreate').onclick = () => { history.replaceState(null, '', location.pathname + location.search); home(); };
addEventListener('hashchange', () => { if (!room) home(); });

// ---------- 계정 ----------
for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => b.closest('dialog').close();
for (const d of document.querySelectorAll('dialog')) d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
let authMode = 'login';
function openAuth(mode) {
  authMode = mode;
  const up = mode === 'signup';
  $('authTitle').textContent = $('authGo').textContent = up ? '가입' : '로그인';
  $('authSwap').textContent = up ? '이미 계정이 있습니다' : '계정이 없습니다';
  $('authHint').textContent = up ? '아이디는 한글·영문·숫자 2~10자이고 처음에는 게임 이름으로도 쓰입니다(나중에 바꿀 수 있습니다). 비밀번호는 8자 이상입니다. 이메일을 받지 않으므로 잊으면 되찾을 수 없습니다.' : '';
  $('authForm').elements.pw.autocomplete = up ? 'new-password' : 'current-password';
  $('authMsg').textContent = '';
  if (!$('auth').open) $('auth').showModal();
}
$('openAuth').onclick = () => openAuth('login');
$('authSwap').onclick = () => openAuth(authMode === 'login' ? 'signup' : 'login');
$('auth').onclose = () => { $('authForm').elements.pw.value = ''; if (!me && $('createForm').elements.kind.value === 'coin') $('createForm').elements.kind.value = 'free'; drawKind(); };
$('authForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  $('authMsg').textContent = '';
  $('authGo').disabled = true;
  const r = await api('/api/' + authMode, { name: f.name.value, pw: f.pw.value });
  $('authGo').disabled = false;
  if (r.error) { $('authMsg').textContent = r.error; return; }
  me = null;
  signedIn(r);
  $('auth').close();
};
$('openAccount').onclick = () => {
  $('accName').textContent = '내 계정';
  $('accId').textContent = `(로그인 아이디: ${me.id ?? me.name})`;
  $('nickForm').elements.nick.value = me.name; $('nickMsg').textContent = '';
  const inRooms = me.seats.reduce((n, s) => n + s.amount, 0);
  const rows = [['코인', won(me.coins)], ...(inRooms ? [['방에 가져간 코인', won(inRooms)]] : []), ['참가한 판', won(me.hands)], ['이긴 판', me.hands ? `${won(me.wins)} (${Math.round((me.wins / me.hands) * 100)}%)` : '0'], ['가장 크게 딴 팟', won(me.best)]];
  $('stats').replaceChildren(...rows.map(([k, v]) => el('div', '', el('dt', '', k), el('dd', '', v))));
  $('accMsg').textContent = ''; $('pwForm').reset(); $('secure').open = false;
  $('account').showModal();
};
$('nickForm').onsubmit = async (e) => {
  e.preventDefault();
  $('nickMsg').textContent = '';
  const r = await api('/api/nick', { nick: e.target.elements.nick.value });
  if (r.error) { $('nickMsg').textContent = r.error; return; }
  me = r.me; drawUser(); $('account').close(); toast(`이제 ${josa(me.name, '으로', '로')} 보입니다`);
};
$('pwForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const r = await api('/api/password', { pw: f.pw.value, next: f.next.value });
  if (r.error) { $('accMsg').textContent = r.error; return; }
  session.set(r.sess); $('account').close(); toast('비밀번호를 바꿨습니다');
};
function signedOut() { session.set(null); me = null; $('account').close(); home(); }
$('logout').onclick = async () => { await api('/api/logout', {}); signedOut(); };
$('remove').onclick = async () => {
  const pw = $('pwForm').elements.pw.value;
  if (!pw) { $('accMsg').textContent = '계정을 지우려면 위에 지금 비밀번호를 적어 주세요.'; return; }
  if (!confirm('계정과 코인, 전적이 모두 지워지고 되돌릴 수 없습니다. 지울까요?')) return;
  const r = await api('/api/delete', { pw });
  if (r.error) $('accMsg').textContent = r.error; else { signedOut(); toast('계정을 지웠습니다'); }
};

// ---------- 친구 ----------
let friendsDrawn = '';
async function loadFriends() {
  const r = await api('/api/friends', {});
  if (r.error) { $('friendMsg').textContent = r.error; return; }
  if (me && me.asks !== r.asks.length) { me.asks = r.asks.length; drawUser(); }
  const now = JSON.stringify(r);
  if (now === friendsDrawn) return; // 바뀐 게 없으면 누르던 버튼을 건드리지 않는다
  friendsDrawn = now;
  $('friendHint').hidden = r.friends.length > 0;
  const line = (name, sub, ...buttons) => el('li', '', el('div', '', el('b', '', name), el('small', '', sub)), ...buttons);
  const group = (title, items) => (items.length ? [el('h3', '', title), el('ul', '', ...items)] : []);
  $('friendList').replaceChildren(
    ...group('받은 신청', r.asks.map((n) => line(n, '친구 신청을 보냈습니다', button('수락', () => addFriend(n), 'primary'), button('거절', () => dropFriend(n))))),
    ...group('내 친구', r.friends.map((f) => line(f.name, `코인 ${won(f.coins)}${f.room ? ', 게임 중' : ''}`,
      f.room ? button('참가', () => { $('friends').close(); if (codeInUrl() === f.room) home(); else location.hash = f.room; }, 'primary') : null,
      button('삭제', () => { if (confirm(`${f.name}님을 친구에서 지울까요?`)) dropFriend(f.name); }, 'text')))),
    ...group('보낸 신청', r.sent.map((n) => line(n, '수락을 기다리는 중', button('취소', () => dropFriend(n), 'text')))),
    ...(r.friends.length + r.asks.length + r.sent.length ? [] : [el('p', 'fine', '아직 친구가 없습니다. 닉네임이나 아이디를 적어 신청해 보세요.')]));
}
async function addFriend(name) {
  $('friendMsg').textContent = '';
  const r = await api('/api/friends/add', { name });
  if (r.error) { if ($('friends').open) $('friendMsg').textContent = r.error; else toast(r.error); return false; }
  toast(r.ok ? `${r.name}님과 친구가 되었습니다` : `${r.name}님에게 신청했습니다`);
  if ($('friends').open) loadFriends();
  return true;
}
async function dropFriend(name) {
  $('friendMsg').textContent = '';
  const r = await api('/api/friends/drop', { name });
  if (r.error) $('friendMsg').textContent = r.error; else loadFriends();
}
$('openFriends').onclick = () => {
  friendsDrawn = ''; $('friendList').replaceChildren(); $('friendMsg').textContent = ''; $('friendForm').reset();
  $('friends').showModal();
  loadFriends();
};
$('friendForm').onsubmit = async (e) => { e.preventDefault(); if (await addFriend(e.target.elements.name.value)) e.target.reset(); };
setInterval(() => { if ($('friends').open && !document.hidden) loadFriends(); }, 10000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !room && me) refresh(); });

$('openRank').onclick = async () => {
  $('rankRows').replaceChildren();
  $('rank').showModal();
  const r = await api('/api/rank');
  if (r.error) { $('rankRows').append(el('tr', '', el('td', '', r.error))); return; }
  $('rankRows').replaceChildren(...r.rank.map((u, i) => ((i < 10 || u.name === me?.name) && el('tr', u.name === me?.name ? 'self' : '', el('td', '', el('span', 'no', `${i + 1}`), u.name), el('td', '', won(u.coins)), el('td', '', won(u.wins))))).filter(Boolean));
};

// 게임 중 휴대폰 화면이 꺼지면 연결이 끊기므로 켜 둔다
async function keepAwake() { try { if (room && !document.hidden) await navigator.wakeLock?.request('screen'); } catch { /* 지원 안 함 */ } }
document.addEventListener('visibilitychange', keepAwake);

// ---------- 방에서 오는 신호 ----------
function onDown() {
  if (!view) { $('status').textContent = '서버에 연결하는 중'; return; }
  $('banner').textContent = '연결이 끊겼습니다. 다시 연결하는 중입니다.';
  $('banner').hidden = false;
}
async function onEnd(why) {
  const midHand = view?.coin && view.phase !== 'idle' && view.phase !== 'showdown' && view.players.find((p) => p.id === view.me)?.inHand;
  sessionStorage.removeItem('ht.in');
  if (why !== 'login') history.replaceState(null, '', location.pathname + location.search);
  home({
    full: '자리가 모두 찼습니다(최대 8명).', kicked: '방장이 자리를 비우게 했습니다.', none: '없는 방이거나 이미 끝난 방입니다.',
    poor: '코인이 부족합니다. 매일 처음 접속하면 2,000 코인을 받고, 연습 방은 코인 없이 할 수 있습니다.', login: '코인 방입니다. 로그인하면 앉을 수 있습니다.',
    left: midHand ? '남은 코인은 이번 판이 끝나면 저장됩니다.' : '',
  }[why] ?? '');
  if (why === 'login') openAuth('login');
  await new Promise((ok) => setTimeout(ok, 400)); // 정산이 끝날 틈을 준다
  if (!room) refresh();
}
function onView(v, back) {
  if (!room) return;
  const before = live;
  live = v;
  // 앉거나 코인을 더 가져오면 계정에 남은 코인이 바뀐다
  const buyin = (s) => s?.players.find((p) => p.id === s.me)?.buyin;
  if (v.coin && v.me && buyin(v) !== buyin(before)) refresh().then(() => { if (view && !replay) render(); });
  if (replay) {
    if (v.turn !== v.me && !choosing(v.players.find((p) => p.id === v.me), v)) return; // 뒤에서 이어지는 게임은 조용히 받아 둔다
    stopReplay(); toast('내 차례라 리플레이를 닫았습니다');
  }
  view = v;
  if ($('sheet').open && v.phase === 'showdown' && before?.phase !== 'showdown') room.send({ t: 'book' });
  if (back) { sent = -1; builtFor = ''; } // 끊긴 사이 보낸 행동은 사라졌을 수 있으니 다시 고르게 한다
  clock = { turnEnd: Date.now() + v.left, nextEnd: v.next ? Date.now() + v.next : 0 };
  $('banner').hidden = true;
  render();
}

// ---------- 그리기 ----------
const RANK = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const SUIT = ['♠', '♥', '♦', '♣'];
const SUIT_KO = ['스페이드', '하트', '다이아', '클로버'];
function card(c, cls = '') {
  if (c === null) { const e = el('div', 'card back'); e.setAttribute('aria-label', '뒤집힌 카드'); e.role = 'img'; return e; }
  const s = c & 3;
  const e = el('div', `card ${s === 1 || s === 2 ? 'red' : ''} ${cls}`, el('b', '', RANK[c >> 2]), el('i', '', SUIT[s] + '\uFE0E'));
  e.role = 'img'; e.setAttribute('aria-label', `${SUIT_KO[s]} ${RANK[c >> 2]}`);
  return e;
}

// 내 자리(아래)에서 시계 방향으로 도는 자리 7곳의 위치(%)
const SPOT = { LL: [0, 76], LH: [0, 30], TL: [23, 7], TM: [50, 7], TR: [77, 7], RH: [100, 30], RL: [100, 76], BM: [50, 88] };
const WATCH = 'BM'; // 관전할 때는 아래 가운데에도 한 사람이 앉는다
const LAYOUT = [[], ['TM'], ['LH', 'RH'], ['LH', 'TM', 'RH'], ['LL', 'LH', 'RH', 'RL'], ['LL', 'LH', 'TM', 'RH', 'RL'], ['LL', 'LH', 'TL', 'TR', 'RH', 'RL'], ['LL', 'LH', 'TL', 'TM', 'TR', 'RH', 'RL']];

const winCards = (v) => { // 이긴 사람들의 족보를 이루는 카드
  if (!v.result?.shown) return null;
  return new Set(Object.keys(v.result.wins).flatMap((id) => v.result.hands[id]?.cards || []));
};
const choosing = (p, v) => !!p && v.phase === 'discard' && p.inHand && !p.folded && p.cards.length === 3;
function stateText(p, v) {
  if (v.phase === 'showdown' && v.result?.wins[p.id]) return `+${won(v.result.wins[p.id])}`;
  if (p.left) return '나감';
  if (!p.online) return '연결 끊김';
  if (p.inHand && v.phase === 'showdown' && v.result?.hands[p.id]) return v.result.hands[p.id].name;
  if (v.phase === 'discard' && p.inHand && !p.folded) return choosing(p, v) ? (p.bet ? '' : '고르는 중') : '버림';
  if (p.inHand && v.phase !== 'idle') return p.last;
  if (!p.stack) return '칩 없음';
  return p.sitOut ? '쉬는 중' : v.phase === 'idle' ? '' : '다음 판부터';
}
// 이번 라운드에 낸 돈은 행동 이름보다 밝게 따로 보여 준다
const betOf = (p, v) => (p.bet && v.phase !== 'showdown' ? el('strong', 'bet', won(p.bet)) : null);
const outOf = (p, v) => p.left || !p.online || p.folded || (!p.inHand && v.phase !== 'idle') || p.sitOut;
const mark = (p, v) => (v.handNo && p.seat === v.dealerSeat && p.inHand ? Object.assign(el('span', 'mark', 'D'), { title: '딜러' }) : null);

function render() {
  const v = view;
  const mine = v.players.find((p) => p.id === v.me);
  if (!mine && !v.watch) return;
  const best = winCards(v);
  const cls = (c) => (best ? (best.has(c) ? 'best' : 'off') : '');

  $('info').replaceChildren(el('span', '', `${v.coin ? '코인 방' : v.level ? (v.level === 'tutor' ? '튜토리얼' : `봇 연습 ${LEVELS[v.level]}`) : '연습 방'}${v.cfg.pineapple ? ' 파인애플' : ''} ${won(v.cfg.sb)}/${won(v.cfg.bb)}`), ' ', el('span', '', v.handNo ? `${v.handNo}번째 판` : ''), v.watchers ? ` 관전 ${v.watchers}` : '');
  $('pot').textContent = v.pot ? `팟 ${won(v.pot)}` : '';

  const i = v.players.indexOf(mine);
  const others = mine ? [...v.players.slice(i + 1), ...v.players.slice(0, i)] : v.players;
  const spots = mine ? LAYOUT[others.length] : [WATCH, ...(LAYOUT[others.length - 1] ?? [])];
  $('seats').replaceChildren(...others.map((p, k) => {
    const spot = v.level === 'tutor' && others.length === 2 ? ['TL', 'TR'][k] : spots[k];
    const [x, y] = SPOT[spot];
    const open = p.cards.some((c) => c !== null);
    const cards = p.cards.length && p.inHand && !p.folded ? el('div', `cards${open ? ' open' : ''}${p.cards.length > 2 ? ' three' : ''}`, ...p.cards.map((c) => card(c, cls(c)))) : null;
    const s = el('div', `seat ${spot}${cards ? ' has' : ''}${open ? ' show' : ''}${outOf(p, v) ? ' out' : ''}${v.turn === p.id ? ' turn' : ''}${v.phase === 'showdown' && v.result.wins[p.id] ? ' win' : ''}`,
      el('div', 'name', el('span', '', p.name), mark(p, v)), el('div', `stack${p.stack > 99999 ? ' long' : ''}`, won(p.stack)), el('div', 'last', betOf(p, v), stateText(p, v)), cards,
      v.turn === p.id ? el('div', 'timer') : null);
    // 가장자리 자리는 상자 절반만큼 안으로 들인다
    s.style.left = `calc(${x}% + ${(50 - x) / 50} * var(--half))`;
    s.style.top = `calc(${y}% + ${y < 10 ? 10 : 0}px)`;
    return s;
  }));

  if (v.board.length < shownBoard) shownBoard = 0;
  const idle = v.phase === 'idle';
  $('board').hidden = idle;
  $('board').replaceChildren(...Array.from({ length: 5 }, (_, k) => (k < v.board.length ? card(v.board[k], `${cls(v.board[k])}${k >= shownBoard ? ' new' : ''}`) : el('div', 'card slot'))));
  shownBoard = v.board.length;

  // 내 자리
  const h = $('hero');
  h.hidden = !mine;
  if (!mine) {
    h.className = 'hero'; $('coach').hidden = true; $('table').classList.remove('tutor');
    renderActions(v, null);
    if ($('sheet').open) renderSheet();
    return tick();
  }
  const pick = choosing(mine, v);
  const myTurn = v.turn === mine.id || pick;
  if (!pick || !mine.cards.includes(picked)) picked = null;
  h.className = `hero${myTurn ? ' turn' : ''}`;
  let hand = '';
  if (mine.cards.length && !mine.folded) {
    hand = pick ? '' : v.board.length >= 3 ? evaluate([...mine.cards, ...v.board]).name : mine.cards[0] >> 2 === mine.cards[1] >> 2 ? HAND_NAMES[1] : HAND_NAMES[0];
  }
  const refocus = pick && h.contains(document.activeElement) ? picked : null;
  const pickCard = (c) => {
    const b = button('', () => { picked = c; builtFor = ''; render(); }, 'pick');
    b.append(card(c, c === picked ? 'off' : ''));
    b.setAttribute('aria-pressed', c === picked);
    return b;
  };
  h.replaceChildren(
    el('div', 'cards', ...(pick ? mine.cards.map(pickCard) : mine.cards.length ? mine.cards.map((c) => card(c, mine.folded ? 'off' : cls(c))) : [el('div', 'card slot'), el('div', 'card slot')])),
    el('div', 'who', el('div', 'name', el('span', '', mine.name), mark(mine, v)), el('div', 'hand', hand), v.coin && me && !pick && !v.replay ? el('div', 'purse', `남은 코인 ${won(me.coins)}`) : null),
    el('div', 'right', el('small', '', '내 칩'), el('strong', '', won(mine.stack)), betOf(mine, v), el('span', '', v.result?.hands[mine.id] && !v.result.wins[mine.id] ? '' : stateText(mine, v))),
    myTurn ? el('div', 'timer') : '');
  if (refocus !== null) h.querySelector('[aria-pressed=true]')?.focus();

  renderCoach(v);
  renderActions(v, mine);
  if ($('sheet').open) renderSheet();
  document.title = myTurn ? '내 차례 — 홀덤 테이블' : '홀덤 테이블';
  tick();
}

// 튜토리얼 조언. 확률 계산이 무거우니 상황이 바뀔 때만 다시 만든다.
let coachFor = '';
let advice = null;
function renderCoach(v) {
  const on = v.level === 'tutor';
  if (!on) advice = null;
  $('coach').hidden = !on; $('table').classList.toggle('tutor', on);
  if (!on) return;
  const key = [v.handNo, v.turnId, v.phase, v.log.at(-1), v.players.find((p) => p.id === v.me).cards.length].join('/');
  if (key === coachFor) return;
  coachFor = key;
  const c = coach(v);
  advice = c.move;
  $('coach').firstChild.textContent = c.tip && `추천: ${c.tip}`;
  $('coach').lastChild.textContent = c.text;
}

function statusText(v) {
  const name = (id) => v.players.find((p) => p.id === id)?.name ?? '나간 사람';
  if (v.phase === 'showdown') {
    const w = Object.keys(v.result.wins);
    const how = v.result.shown && v.result.hands[w[0]] ? `, ${v.result.hands[w[0]].name}` : '';
    const text = `${w.map(name).join(', ')} 승리${how}`;
    if (v.level === 'tutor') return text;
    if (v.level && v.players.find((p) => p.id === v.me)?.stack === 0) return `${text}. 칩을 다시 받으면 이어집니다.`;
    return clock.nextEnd || v.replay || v.watch ? text : `${text}. 칩이 있는 사람이 둘 이상이면 다음 판을 시작합니다.`;
  }
  if (v.replay && v.note) return v.note;
  if (v.phase === 'idle') {
    if (v.players.length < 2) return isHost() ? '초대 링크를 보내 친구를 부르세요.' : '다른 사람을 기다리는 중';
    return isHost() && !v.running ? `${v.players.length}명이 앉았습니다.` : '방장이 시작하기를 기다리는 중';
  }
  if (v.phase === 'discard') return choosing(v.players.find((p) => p.id === v.me), v) ? '버릴 카드를 고르세요' : '다른 사람이 고르는 중';
  if (!v.turn) return '올인, 남은 카드를 엽니다';
  return v.turn === v.me ? '내 차례' : `${name(v.turn)} 차례`;
}

// 매초 바뀌는 것만 따로 갱신한다
function tick() {
  const v = view;
  if (!v || $('room').hidden) return;
  const text = statusText(v);
  if ($('status').textContent !== text) $('status').textContent = text;
  $('start').hidden = !(isHost() && !v.running && v.players.length > 1);
  $('bigInvite').hidden = v.phase !== 'idle';
  const timed = (v.turn || v.phase === 'discard') && !v.replay;
  const until = timed ? clock.turnEnd : v.phase === 'showdown' ? clock.nextEnd : 0;
  const secs = until ? `${Math.max(0, Math.ceil((until - Date.now()) / 1000))}` : '';
  const count = secs && (v.level === 'tutor' ? '' : timed ? secs : `다음 판 ${secs}`);
  if ($('count').textContent !== count) $('count').textContent = count;
  $('table').classList.toggle('mine', v.turn === v.me || $('hero').classList.contains('turn'));
  const left = Math.max(0, clock.turnEnd - Date.now());
  for (const t of document.querySelectorAll('.timer')) {
    t.style.transform = `scaleX(${left / (v.cfg.turnSec * 1000)})`;
    t.classList.toggle('late', left < 7000);
  }
}
setInterval(tick, 200);

function renderActions(v, mine) {
  const box = $('actions');
  if (replay) return renderReplay(box);
  if (!mine) {
    const recent = v.phase === 'idle' ? [] : v.log.slice(-2), full = v.players.length >= 8, key = `watch${full}${recent.join('|')}`;
    if (key === builtFor) return;
    builtFor = key;
    const sit = button(full ? '자리가 모두 찼습니다' : '앉아서 같이 하기', sitDown, 'primary');
    sit.disabled = full;
    return box.replaceChildren(el('ol', 'recent', ...recent.map((t) => el('li', '', t))), el('div', 'main', sit));
  }
  const l = v.legal;
  const broke = !mine.stack && !(mine.inHand && v.phase !== 'showdown' && v.phase !== 'idle');
  const recent = v.phase === 'idle' ? [] : v.log.slice(-3);
  const pick = choosing(mine, v);
  const next = v.level === 'tutor' && v.phase === 'showdown' && isHost() && !broke;
  const key = next ? 'next' : pick ? `d${v.handNo}/${picked}` : l ? `t${v.turnId}` : broke ? 'rebuy' : mine.sitOut ? 'sit' : `log${recent.join('|')}`;
  if (key === builtFor) return; // 고르던 금액이 지워지지 않게 차례가 바뀔 때만 새로 만든다
  builtFor = key;
  box.replaceChildren();
  if (broke) return box.append(el('div', 'main', button(v.coin ? `코인 ${won(v.cfg.stack)} 더 가져오기` : `칩 ${won(v.cfg.stack)} 다시 받기`, () => room.send({ t: 'rebuy' }), 'primary')));
  if (next) return box.append(el('div', 'main', button('다음 판', (e) => { e.target.disabled = true; room.send({ t: 'start' }); }, 'primary')));
  if (pick) {
    if (picked === null) navigator.vibrate?.(80);
    const c = picked;
    const go = button(c === null ? '버릴 카드를 누르세요' : `${SUIT[c & 3]}\uFE0E ${RANK[c >> 2]} 버리기`, () => { go.disabled = true; room.send({ t: 'discard', card: c }); }, 'primary');
    go.disabled = c === null;
    return box.append(el('div', 'main', go));
  }
  if (!l) {
    if (mine.sitOut) box.append(el('div', 'main', button('다시 참여하기', () => room.send({ t: 'sit', on: false }), 'primary')));
    else box.append(el('ol', 'recent', ...recent.map((t) => el('li', '', t))));
    return;
  }

  navigator.vibrate?.(80);
  const send = (type, amount) => {
    if (sent === v.turnId) return;
    sent = v.turnId;
    for (const x of box.querySelectorAll('button, input')) x.disabled = true;
    room.send({ t: 'act', type, amount, turnId: v.turnId });
  };
  const main = el('div', 'main',
    button('폴드', () => send('fold')),
    l.call ? button(l.call === mine.stack ? `올인 ${won(l.call)}` : `콜 ${won(l.call)}`, () => send('call'), 'primary') : button('체크', () => send('check'), 'primary'));
  if (l.canRaise) {
    const go = button('', () => send('raise', amount()), 'raise');
    const range = Object.assign(el('input'), { type: 'range', min: l.min, max: l.max, step: 1, value: l.min });
    const num = Object.assign(el('input'), { type: 'number', inputMode: 'numeric', min: l.min, max: l.max, value: l.min });
    range.setAttribute('aria-label', '베팅액 조절'); num.setAttribute('aria-label', '베팅액');
    const clamp = (n) => Math.min(l.max, Math.max(l.min, Math.round(n) || l.min));
    const amount = () => clamp(+num.value);
    const label = () => { const a = amount(); range.style.setProperty('--p', `${((a - l.min) / (l.max - l.min || 1)) * 100}%`); go.textContent = a === l.max ? `올인 ${won(a)}` : `${v.curBet ? '레이즈' : '벳'} ${won(a)}`; };
    const set = (n) => { num.value = range.value = clamp(n); label(); };
    // 슬라이더는 스몰 블라인드 단위로 끊는다
    range.oninput = () => { const n = +range.value; num.value = n >= l.max || n <= l.min ? clamp(n) : clamp(Math.round(n / v.cfg.sb) * v.cfg.sb); label(); };
    num.oninput = () => { range.value = amount(); label(); };
    num.onblur = () => set(+num.value);
    const potBet = (f) => v.curBet + f * (v.pot + l.call);
    // 금액 고르기 두 가지: 슬라이더, 또는 누를 때마다 더하는 버튼. 고른 방식은 기억한다.
    const slide = el('div', 'size', el('div', 'presets', button('최소', () => set(l.min)), button('½팟', () => set(potBet(0.5))), button('팟', () => set(potBet(1))), button('올인', () => set(l.max))), range, num);
    const tap = el('div', 'size', el('div', 'presets wide', button('최소', () => set(l.min)), ...[10, 100, 1000].map((n) => button(`+${won(n)}`, () => set(amount() + n))), button('올인', () => set(l.max))));
    const swap = button('', () => { localStorage.setItem('ht.bet', slide.hidden ? 'slide' : 'tap'); mode(); }, 'text swap');
    const mode = () => { const t = localStorage.getItem('ht.bet') === 'tap'; slide.hidden = t; tap.hidden = !t; swap.textContent = t ? '슬라이더로 고르기' : '버튼으로 고르기'; };
    mode();
    box.append(swap, slide, tap);
    main.append(go);
    if (advice?.type === 'raise') set(advice.amount); else label(); // 추천 금액을 미리 맞춰 둔다
  }
  box.append(main);
}

// 관전하다가 앉기: 초대 화면으로 가서 이름·로그인을 그대로 거친다
function sitDown() { const code = codeInUrl(); room.close(); sessionStorage.removeItem('ht.in'); history.replaceState(null, '', '#' + code); home(); }

// ---------- 리플레이 ----------
function onReplay(r) {
  if (live && live.turn === live.me && live.me) return toast('내 차례가 끝난 뒤에 볼 수 있습니다');
  $('sheet').close();
  replay = { r, i: 0, playing: true };
  $('room').classList.add('replay');
  showFrame();
}
function stopReplay() {
  if (!replay) return;
  clearTimeout(replay.timer);
  replay = null; builtFor = ''; coachFor = ''; shownBoard = 0;
  $('room').classList.remove('replay');
  if (live) { view = live; render(); }
}
function showFrame() {
  const { r, i } = replay;
  const f = r.frames[i], end = f.ph === 'showdown';
  view = {
    me: r.me, watch: !r.players.some((p) => p.id === r.me), replay: true, note: end ? '' : f.n.filter((t) => !t.startsWith('—')).join(', ') || '카드를 나눴습니다',
    cfg: r.cfg, coin: r.coin, level: null, phase: f.ph, board: r.board.slice(0, f.b), pot: f.pot, dealerSeat: r.dealerSeat, turn: f.t, turnId: i, curBet: f.c, handNo: r.no,
    result: end ? r.result : null, log: [], legal: null, running: true, host: null, left: 0, next: 0,
    players: r.players.filter((p) => f.p[p.id]).map((p) => { const [stack, bet, folded, allin, last] = f.p[p.id]; return { ...p, stack, bet, folded: !!folded, allin: !!allin, last, inHand: true, online: true, total: 0, buyin: 0 }; }),
  };
  clock = { turnEnd: 0, nextEnd: 0 };
  render();
  clearTimeout(replay.timer);
  if (replay.playing && i < r.frames.length - 1) replay.timer = setTimeout(() => { replay.i++; showFrame(); }, 1500);
  else replay.playing = false;
  renderReplay($('actions'));
}
function renderReplay(box) {
  const { r, i, playing } = replay, n = r.frames.length;
  const go = (to) => { replay.playing = false; replay.i = Math.max(0, Math.min(n - 1, to)); showFrame(); };
  const had = box.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  const b = (k, text, fn, off, cls) => { const x = button(text, fn, cls); x.dataset.k = k; x.disabled = off; return x; };
  const range = Object.assign(el('input'), { type: 'range', min: 0, max: n - 1, value: i });
  range.setAttribute('aria-label', '리플레이 위치'); range.dataset.k = 'range';
  range.style.setProperty('--p', `${(i / (n - 1 || 1)) * 100}%`);
  range.onchange = () => go(+range.value);
  box.replaceChildren(
    el('div', 'size', el('span', 'film', `리플레이 ${i + 1}/${n}`), range, b('close', '닫기', stopReplay)),
    el('div', 'main', b('prev', '이전', () => go(i - 1), !i),
      b('play', playing ? '멈춤' : i === n - 1 ? '처음부터' : '재생', () => { if (playing) { replay.playing = false; clearTimeout(replay.timer); return renderReplay(box); } replay.playing = true; if (i === n - 1) replay.i = 0; showFrame(); }, false, 'primary'),
      b('next', '다음', () => go(i + 1), i === n - 1)));
  if (had) box.querySelector(`[data-k=${had}]:not(:disabled)`)?.focus();
}

// ---------- 점수표·지난 판·기록 창 ----------
let tab = 'score';
function setTab(t) {
  tab = t;
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', b.dataset.tab === t);
  for (const p of document.querySelectorAll('[data-pane]')) p.hidden = p.dataset.pane !== t;
}
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => setTab(b.dataset.tab);
setTab('score');
function onBook(m) { book = m; if ($('sheet').open) renderSheet(); }
function renderSheet() {
  const v = live;
  const score = (id) => book.scores.find((c) => c.id === id) ?? { hands: 0, wins: 0, best: 0, net: 0 };
  const gone = book.scores.filter((c) => !v.players.some((p) => p.id === c.id)).map((c) => ({ ...c, away: true }));
  const rows = [...v.players, ...gone].sort((a, b) => score(b.id).net - score(a.id).net);
  $('past').replaceChildren(...(book.hands.length ? [...book.hands].reverse().map((h) => el('li', '', el('div', '', el('b', '', `${h.no}번째 판`), el('small', '', `${h.who.join(', ')} +${won(h.pot)}${h.how ? `, ${h.how}` : ''}`)), button('보기', () => room.send({ t: 'replay', no: h.no })))) : [el('li', 'fine', '끝난 판이 아직 없습니다. 최근 30판까지 다시 볼 수 있습니다.')]));
  $('ledger').replaceChildren(...rows.map((p) => {
    const c = score(p.id), net = c.net;
    const kick = v.host === v.me && p.id !== v.me && !p.left && !p.away
      ? button('내보내기', () => { if (confirm(`${p.name}님을 내보낼까요? 이 방에 다시 들어올 수 없습니다.`)) room.send({ t: 'kick', id: p.id }); }) : '';
    const friend = me && p.id !== v.me && p.id.startsWith('u') // 계정 이름에는 빈칸이 없다(뒤에 붙은 번호는 방에서 단 것)
      ? button('친구+', async (e) => { const b = e.target; b.disabled = true; await addFriend(p.name.split(' ')[0]); b.disabled = false; }) : '';
    if (friend) friend.setAttribute('aria-label', `${p.name}님에게 친구 신청`);
    return el('tr', `${p.id === v.me ? 'self' : ''}${p.away || p.left ? ' away' : ''}`, el('td', '', p.name, el('small', '', c.hands ? `${c.hands}판 중 ${c.wins}승, 최고 ${won(c.best)}` : '아직 없음')), el('td', '', p.away ? '나감' : won(p.stack)), el('td', '', (net > 0 ? '+' : '') + won(net)), el('td', '', friend, kick));
  }));
  $('log').replaceChildren(...[...v.log].reverse().map((t) => el('li', '', t)));
  $('sit').hidden = v.watch;
  $('sit').textContent = v.players.find((p) => p.id === v.me)?.sitOut ? '다시 참여하기' : '다음 판부터 쉬기';
}
$('menu').onclick = () => { stopReplay(); $('sit').hidden = !live; if (live) { room.send({ t: 'book' }); renderSheet(); } $('sheet').showModal(); };
const card5 = (t) => t.split(' ').map((x) => card(RANK.indexOf(x.slice(0, -1)) * 4 + 'shdc'.indexOf(x.at(-1))));
$('handRows').replaceChildren(...[
  ['로열 플러시', '10s Js Qs Ks As', '같은 무늬 10부터 A까지'], ['스트레이트 플러시', '5h 6h 7h 8h 9h', '같은 무늬로 이어진 5장'], ['포카드', 'Qs Qh Qd Qc 4s', '같은 숫자 4장'],
  ['풀하우스', '8s 8h 8d Kc Ks', '트리플과 원페어'], ['플러시', '2d 6d 9d Jd Kd', '같은 무늬 5장'], ['스트레이트', '4s 5h 6d 7c 8s', '이어진 숫자 5장'], ['트리플', '7s 7h 7d Kc 2s', '같은 숫자 3장'],
  ['투페어', 'Js Jh 5d 5c As', '페어 두 쌍'], ['원페어', '10s 10h Kd 6c 3s', '같은 숫자 2장'], ['하이카드', 'As Jh 8d 5c 2s', '아무것도 없으면 높은 숫자'],
].map(([name, cards, what]) => el('li', '', el('div', '', el('b', '', name), el('small', '', what)), el('div', 'cards', ...card5(cards)))));
$('openHands').onclick = () => $('hands').showModal();
$('sit').onclick = () => { room.send({ t: 'sit', on: !view.players.find((p) => p.id === view.me).sitOut }); $('sheet').close(); };
$('leave').onclick = () => {
  if (room.watch) { room.close(); return onEnd('left'); }
  if (!confirm(view?.coin ? '방에서 나가고 남은 코인을 저장할까요?' : '방에서 나갈까요?')) return;
  if (room.up) return room.send({ t: 'leave' }); // 서버가 정산하고 닫아 준다
  room.close(); onEnd('left');
};
$('start').onclick = () => room.send({ t: 'start' });
$('bigInvite').onclick = $('invite').onclick = async () => {
  const url = `${location.origin}${location.pathname}#${codeInUrl()}`;
  if (navigator.share && matchMedia('(pointer: coarse)').matches) { try { await navigator.share({ title: '홀덤 테이블', url }); } catch { /* 취소 */ } return; }
  try { await navigator.clipboard.writeText(url); toast('초대 링크를 복사했습니다'); } catch { prompt('이 링크를 보내세요', url); }
};

// 새로고침하면 있던 방으로 바로 돌아간다
for (const k of Object.keys(localStorage)) if (k.startsWith('ht.host.') || k === 'ht.id') localStorage.removeItem(k); // 옛 버전이 남긴 것
home();
const back = codeInUrl();
const wasIn = back && sessionStorage.getItem('ht.in') === back;
if (wasIn) enter(back, localStorage.getItem('ht.name') || '나', !!sessionStorage.getItem('ht.watch'));
refresh();
