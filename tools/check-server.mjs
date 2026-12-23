// 서버 시험: 계정, 코인 보존, 정산, 권한. 먼저 `npm run dev:server`로 로컬 서버를 띄운다.
import assert from 'node:assert/strict';
const API = process.argv[2] || 'http://127.0.0.1:8787';
const Origin = API.includes('127.0.0.1') ? 'http://127.0.0.1:8790' : 'https://leeseunghun057.github.io';
const tag = Math.random().toString(36).slice(2, 7);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (path, body, sess, origin = Origin, ip) => {
  const r = await fetch(API + path, { method: body ? 'POST' : 'GET', headers: { Origin: origin, ...(ip && { 'X-Test-IP': ip }), ...(sess && { Authorization: 'Bearer ' + sess }) }, body: body && JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
const me = async (s) => (await call('/api/me', {}, s)).me;
const guest = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
function sit(code, hello) {
  const ws = new WebSocket(API.replace('http', 'ws') + '/room/' + code, { headers: { Origin } });
  const c = { ws, v: null, end: null, err: null, raw: [], send: (m) => ws.send(JSON.stringify(m)) };
  ws.onopen = () => c.send({ t: 'hello', ...hello });
  ws.onmessage = (e) => { const m = JSON.parse(e.data); c.raw.push(e.data); if (m.t === 'state') c.v = m.v; if (m.t === 'book') c.book = m; if (m.t === 'replay') c.film = m.r; if (m.t === 'end') c.end = m.why; if (m.t === 'err') c.err = m.text; };
  return c;
}
const until = async (f, what, ms = 8000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('시간 초과: ' + what); await sleep(20); } };
const step = (name) => console.log('ok', name);

const guestOnly = process.argv[3] === 'guest'; // 가입 없이 손님 방만 시험한다(운영 서버에 시험 계정을 남기지 않게)
const pws = [guest(), guest(), guest()];
const names = ['가' + tag, '나' + tag, '다' + tag];
const users = [];
if (!guestOnly) {
for (let i = 0; i < 3; i++) { const r = await call('/api/signup', { name: names[i], pw: pws[i] }); assert.equal(r.error, undefined); assert.equal(r.me.coins, 100000); users.push(r.sess); }
assert.match((await call('/api/signup', { name: names[0].toUpperCase(), pw: pws[0] })).error, /이미/);
assert.match((await call('/api/signup', { name: 'x', pw: pws[0] })).error, /아이디/);
assert.match((await call('/api/signup', { name: 'ok' + tag, pw: 'short' })).error, /8자/);
assert.match((await call('/api/login', { name: names[0], pw: 'wrong-wrong' })).error, /맞지/);
assert.equal((await call('/api/login', { name: names[0], pw: pws[0] })).me.name, names[0]);
assert.equal((await call('/api/me', {}, 'f'.repeat(64))).me, null);
assert.equal((await call('/api/me', {}, users[0], 'https://evil.example')).status, 403);
for (let i = 0; i < 12; i++) { // 하루 가입 수 제한이 없다
  const r = await call('/api/signup', { name: `m${i}` + tag, pw: pws[0] }, undefined, Origin, 'm' + tag); assert.equal(r.error, undefined);
  await call('/api/delete', { pw: pws[0] }, r.sess, Origin, 'm' + tag);
}
step('가입·로그인·중복·잘못된 비밀번호·남의 사이트 차단');

const F = (path, i, name) => call('/api/friends' + path, { name }, users[i]);
assert.match((await call('/api/friends', {})).error, /로그인/);
assert.match((await F('/add', 0, '없는' + tag)).error, /없는/);
assert.match((await F('/add', 0, names[0])).error, /내 아이디/);
assert.equal((await F('/add', 0, names[1].toUpperCase())).ok, false);
assert.match((await F('/add', 0, names[1])).error, /이미 신청/);
assert.equal((await me(users[1])).asks, 1);
assert.deepEqual((await F('', 0)).friends, [], '수락 전에는 아무것도 보이지 않는다');
assert.deepEqual((await F('', 0)).sent, [names[1]]);
assert.equal((await F('/add', 1, names[0])).ok, true);
assert.match((await F('/add', 1, names[0])).error, /이미 친구/);
assert.deepEqual((await F('', 0)).friends, [{ name: names[1], coins: 100000, room: null }]);
await F('/add', 2, names[0]); await F('/drop', 0, names[2]);
assert.deepEqual((await F('', 2)), { status: 200, friends: [], asks: [], sent: [] }, '거절하면 양쪽에서 사라진다');
step('친구 신청·수락·거절, 수락 전 정보 숨김');

const N = (i, nick) => call('/api/nick', { nick }, users[i]);
assert.match((await call('/api/nick', { nick: '새이름' })).error, /로그인/);
assert.match((await N(0, '한 칸')).error, /2~10자/); assert.match((await N(0, names[1].toUpperCase())).error, /이미 누가/);
const nn = '별' + tag;
assert.equal((await N(0, nn)).me.name, nn); assert.equal((await me(users[0])).id, names[0]);
assert.match((await N(1, nn)).error, /이미 누가/); assert.match((await N(0, nn)).error, /지금 쓰는/);
assert.match((await call('/api/signup', { name: nn, pw: pws[0] })).error, /이미/, '남의 닉네임으로 가입할 수 없다');
assert.equal((await call('/api/login', { name: names[0], pw: pws[0] })).me.name, nn, '로그인 아이디는 그대로');
assert.equal((await F('', 1)).friends[0].name, nn); assert.match((await F('/add', 1, nn)).error, /이미 친구/);
assert.ok((await call('/api/rank')).rank.some((r) => r.name === nn) || (await call('/api/rank')).rank.length === 20);
step('닉네임 변경, 중복·사칭 막기, 아이디 로그인 유지');

const cfg = { coin: true, stack: 50000, blinds: '50/100', turnSec: 20 };
assert.match((await call('/api/rooms', cfg)).error, /로그인/);
assert.match((await call('/api/rooms', { ...cfg, stack: 777 }, users[0])).error, /설정/);
const { code } = await call('/api/rooms', cfg, users[0]);
const g0 = sit(code, { guest: guest(), name: '손님' });
await until(() => g0.end, '손님 거절'); assert.equal(g0.end, 'login');
const T = users.map((sess) => sit(code, { sess }));
await until(() => T.every((c) => c.v?.players.length === 3), '입장');
assert.equal((await me(users[0])).coins, 50000);
assert.equal((await me(users[0])).seats[0].amount, 50000);
assert.equal((await F('', 0)).friends[0].room, code, '친구가 있는 방이 보인다');
step('코인 방 입장료 차감, 손님 거절');

assert.ok(T[1].v.players.some((p) => p.name === nn), '방에서도 닉네임으로 보인다');
const n2 = '달' + tag; await N(0, n2); T[0].ws.close(); T[0] = sit(code, { sess: users[0] });
await until(() => T[0].v && T[1].v.players.some((p) => p.name === n2) && T[1].v.players.length === 3, '돌아오면 새 닉네임');
const ids = T.map((c) => c.v.me);
T.find((c) => c.v.me !== c.v.host).send({ t: 'start' });
await sleep(200); assert.equal(T[0].v.phase, 'idle', '방장만 시작할 수 있다');
T.find((c) => c.v.me === c.v.host).send({ t: 'start' });
await until(() => T.every((c) => c.v.phase === 'preflop'), '시작');
for (const c of T) for (const p of c.v.players) assert.equal(p.cards.every((x) => x === null), p.id !== c.v.me, '남의 패는 오지 않는다');
assert.ok(T.every((c) => c.raw.every((r) => !r.includes('"deck"') && !r.includes('"tab"') && !r.includes('sess'))));
const turn = () => T.find((c) => c.v.legal);
const idle = T.find((c) => !c.v.legal);
idle.send({ t: 'act', type: 'fold', turnId: idle.v.turnId }); await sleep(150);
assert.equal(idle.v.players.find((p) => p.id === idle.v.me).folded, false, '차례가 아니면 무시');
step('시작 권한, 패 숨김, 차례 아닌 행동 무시');

// 한 명은 올인, 한 명은 콜, 한 명은 판 도중에 나간다
const a = turn(); a.send({ t: 'act', type: 'raise', amount: a.v.legal.max, turnId: a.v.turnId });
await until(() => turn() && turn() !== a, '다음 차례');
const b = turn(); b.send({ t: 'act', type: 'call', turnId: b.v.turnId });
await until(() => turn() && turn() !== b, '마지막 차례');
const c = turn(); c.send({ t: 'leave' });
await until(() => c.end === 'left', '나가기');
await until(() => a.v.phase === 'showdown', '올인 자동 진행', 12000);
await sleep(500);
const sessOf = (x) => users[T.indexOf(x)];
const total = async () => { let n = 0; for (const u of users) { const m = await me(u); n += m.coins + m.seats.reduce((s, x) => s + x.amount, 0); } return n; };
assert.equal(await total(), 300000, '코인 총량 보존');
assert.equal((await me(sessOf(c))).seats.length, 0, '판 도중 나간 사람도 정산');
assert.equal((await me(sessOf(a))).hands, 1);
step('올인 자동 진행, 도중 퇴장 정산, 전적, 코인 총량 300,000 보존');

// 파산한 사람의 다시 받기(잔액 50,000 → 0), 그다음은 거절
const broke = [a, b].find((x) => x.v.players.find((p) => p.id === x.v.me).stack === 0);
if (broke) {
  broke.send({ t: 'rebuy' });
  await until(() => broke.v.players.find((p) => p.id === broke.v.me).stack > 0, '다시 받기');
  assert.equal((await me(sessOf(broke))).coins, 0);
  assert.equal(await total(), 300000);
  assert.match((await call('/api/rooms', cfg, sessOf(broke))).error, /부족/);
  step('코인으로 다시 받기, 잔액 부족 거절');
}
// 방장이 나가면 방장이 넘어간다. 모두 나가면 전부 정산된다.
const boss = [a, b].find((x) => x.v.me === x.v.host) ?? a, rest = boss === a ? b : a;
boss.send({ t: 'leave' }); await until(() => rest.v.host === rest.v.me, '방장 넘김');
rest.send({ t: 'leave' }); await until(() => rest.end === 'left', '나가기'); await sleep(500);
let sumCoins = 0; for (const u of users) { const m = await me(u); assert.equal(m.seats.length, 0); sumCoins += m.coins; }
assert.equal(sumCoins, 300000);
step('방장 이전, 모두 나간 뒤 코인 300,000 정산');

}
// 연습 방: 손님끼리, 새로 연결해도 같은 자리, 코인과 무관
const k = [guest(), guest()];
const pr = await call('/api/rooms', { coin: false, stack: 2000, blinds: '10/20', turnSec: 20, guest: k[0], name: '갑' });
const p1 = sit(pr.code, { guest: k[0], name: '갑' }), p2 = sit(pr.code, { guest: k[1], name: '갑' });
await until(() => p1.v?.players.length === 2 && p2.v, '연습 방 입장');
assert.deepEqual(p1.v.players.map((p) => p.name).sort(), ['갑', '갑 2']);
p2.ws.close(); await until(() => p1.v.players.some((p) => !p.online), '끊김 표시');
const p3 = sit(pr.code, { guest: k[1], name: '갑' }); await until(() => p3.v && p1.v.players.every((p) => p.online), '복귀');
assert.equal(p3.v.players.length, 2); assert.equal(p3.v.me, p2.v.me);
p1.send({ t: 'kick', id: p3.v.me }); await until(() => p3.end === 'kicked', '내보내기');
step('연습 방 손님, 재접속 복귀, 내보내기');

// 파인애플: 시간이 지나면 서버가 대신 버리고, 남의 카드는 버릴 수 없다
const q = [guest(), guest()];
const pa = await call('/api/rooms', { coin: false, pineapple: true, stack: 2000, blinds: '10/20', turnSec: 20, guest: q[0], name: '갑' });
assert.equal((await call('/api/rooms/' + pa.code)).pineapple, true);
const x1 = sit(pa.code, { guest: q[0], name: '갑' }), x2 = sit(pa.code, { guest: q[1], name: '을' });
await until(() => x1.v?.players.length === 2 && x2.v, '파인애플 입장');
x1.send({ t: 'start' });
await until(() => x1.v.phase === 'discard' && x2.v.phase === 'discard', '세 장');
const own = (x) => x.v.players.find((p) => p.id === x.v.me).cards;
assert.equal(own(x1).length, 3); assert.ok(own(x1).every(Number.isInteger));
assert.deepEqual(x1.v.players.find((p) => p.id !== x1.v.me).cards, [null, null, null]);
x1.send({ t: 'discard', card: own(x2)[0] }); x1.send({ t: 'discard', card: 'x' }); await sleep(200);
assert.equal(own(x1).length, 3);
const gone = own(x1)[0]; x1.send({ t: 'discard', card: gone });
await until(() => own(x1).length === 2, '버리기'); assert.ok(!own(x1).includes(gone)); assert.equal(x1.v.phase, 'discard');
await until(() => x1.v.phase === 'preflop' && x2.v.phase === 'preflop', '시간 초과 자동 버리기', 25000);
assert.equal(own(x2).length, 2); assert.ok(x1.v.turn);
for (const x of [x1, x2]) x.send({ t: 'leave' });
step('파인애플: 한 장 버리기, 시간 초과 자동 버리기');
// 봇 연습: 앉으면 바로 시작하고, 봇이 스스로 두고, 사람이 나가면 멈춘다
const bk = guest();
assert.match((await call('/api/rooms', { coin: false, bots: 9, stack: 5000, blinds: '25/50', turnSec: 60, guest: bk, name: '나' })).error, /봇/);
assert.match((await call('/api/rooms', { coin: false, bots: 2, level: 'toString', stack: 5000, blinds: '25/50', turnSec: 60, guest: bk, name: '나' })).error, /설정/);
const br = await call('/api/rooms', { coin: false, bots: 3, level: 'hard', stack: 5000, blinds: '25/50', turnSec: 60, guest: bk, name: '나' });
const y = sit(br.code, { guest: bk, name: '나' });
await until(() => y.v?.phase === 'preflop', '봇 방 자동 시작');
assert.equal(y.v.players.length, 4); assert.equal(y.v.level, 'hard'); assert.equal(y.v.host, y.v.me);
for (let end = Date.now() + 45000, acted = -1; y.v.handNo < 2 || y.v.phase === 'showdown';) {
  if (Date.now() > end) throw new Error('시간 초과: 봇과 한 판');
  assert.ok(y.v.phase === 'showdown' || y.v.players.every((p) => p.id === y.v.me || !y.v.turn || p.cards.every((c) => c === null)), '봇의 패도 숨긴다');
  if (y.v.legal && y.v.turnId !== acted) { acted = y.v.turnId; y.send({ t: 'act', type: y.v.legal.call ? 'call' : 'check', turnId: acted }); }
  await sleep(50);
}
assert.equal(y.v.players.reduce((n, p) => n + p.stack + p.total - p.buyin, 0), 0, '칩 보존');
// 관전과 리플레이: 공개된 패만 보이고, 관전자는 아무것도 바꿀 수 없다
const w = sit(br.code, { guest: guest(), watch: true });
await until(() => w.v?.watch, '관전'); assert.equal(w.v.me, null); assert.equal(w.v.watchers, 1); assert.equal(w.v.players.length, 4);
w.send({ t: 'kick', id: y.v.me }); w.send({ t: 'start' }); w.send({ t: 'book' }); y.send({ t: 'book' });
await until(() => w.book && y.book, '점수표');
assert.equal(y.end, null); assert.equal(y.book.scores.reduce((n, c) => n + c.net, 0), 0, '손익 합은 0'); assert.ok(y.book.hands.length >= 1);
for (const c of [w, y]) {
  c.send({ t: 'replay', no: 1 }); await until(() => c.film, '리플레이');
  for (const p of c.film.players) assert.equal(p.cards.every(Number.isInteger), p.id === c.v.me || !!c.film.result.hands[p.id], '접은 패는 리플레이에도 없다');
  assert.ok(c.film.frames.length > 2); assert.equal(c.film.frames.at(-1).ph, 'showdown');
}
assert.ok(w.raw.every((r) => { const m = JSON.parse(r); return m.t !== 'state' || m.v.phase === 'showdown' || !m.v.turn || m.v.players.every((p) => p.cards.every((x) => x === null)); }), '관전자는 진행 중인 패를 못 본다');
w.send({ t: 'replay', no: 999 }); await until(() => w.err, '없는 판'); w.ws.close(); await until(() => y.v.watchers === 0, '관전 끝');
step('관전, 점수표, 리플레이(숨긴 패는 안 보임)');
y.send({ t: 'leave' }); await until(() => y.end === 'left', '봇 방 나가기');
step('봇 연습: 자동 시작, 봇 행동, 다음 판, 패 숨김');

// 방 코드: 숫자 4자리, 겹치지 않음, 없는 방을 마구 찾으면 막힘
const codes = await Promise.all(Array.from({ length: 12 }, () => call('/api/rooms', { coin: false, stack: 2000, blinds: '10/20', turnSec: 20, guest: guest(), name: '갑' })));
assert.ok(codes.every((r) => /^\d{4}$/.test(r.code))); assert.equal(new Set(codes.map((r) => r.code)).size, 12);
step('방 코드 숫자 4자리, 중복 없음');
if (guestOnly) process.exit(0);
const seen = [];
for (let i = 0; i < 60 && !seen.includes(429); i++) seen.push((await call('/api/rooms/' + String(i * 137 % 10000).padStart(4, '0'), undefined, undefined, Origin, tag)).status);
assert.ok(seen.includes(429) && seen.length > 25, '마구 찾기 차단');
assert.equal((await call('/api/rooms/' + codes[0].code, undefined, undefined, Origin, tag)).status, 429, '막힌 동안에는 있는 방도 알려 주지 않는다');
step('없는 방 마구 찾기 차단');

assert.ok((await call('/api/rank')).rank.length > 0);
const np = guest();
const ch = await call('/api/password', { pw: pws[0], next: np }, users[0]);
assert.ok(ch.sess); assert.equal(await me(users[0]), null, '비밀번호를 바꾸면 옛 로그인은 풀린다');
assert.match((await call('/api/delete', { pw: 'wrong-wrong' }, ch.sess)).error, /맞지/);
assert.equal((await call('/api/delete', { pw: np }, ch.sess)).error, undefined);
for (const i of [1, 2]) await call('/api/delete', { pw: pws[i] }, users[i]);
assert.match((await call('/api/login', { name: names[0], pw: np })).error, /맞지/);
step('비밀번호 변경, 계정 삭제');
process.exit(0);
