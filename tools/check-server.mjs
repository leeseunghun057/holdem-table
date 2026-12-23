// 서버 시험: 계정, 코인 보존, 정산, 권한. 먼저 `npm run dev:server`로 로컬 서버를 띄운다.
import assert from 'node:assert/strict';
const API = process.argv[2] || 'http://127.0.0.1:8787';
const Origin = API.includes('127.0.0.1') ? 'http://127.0.0.1:8790' : 'https://leeseunghun057.github.io';
const tag = Math.random().toString(36).slice(2, 7);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (path, body, sess, origin = Origin) => {
  const r = await fetch(API + path, { method: body ? 'POST' : 'GET', headers: { Origin: origin, ...(sess && { Authorization: 'Bearer ' + sess }) }, body: body && JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
const me = async (s) => (await call('/api/me', {}, s)).me;
const guest = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
function sit(code, hello) {
  const ws = new WebSocket(API.replace('http', 'ws') + '/room/' + code, { headers: { Origin } });
  const c = { ws, v: null, end: null, err: null, raw: [], send: (m) => ws.send(JSON.stringify(m)) };
  ws.onopen = () => c.send({ t: 'hello', ...hello });
  ws.onmessage = (e) => { const m = JSON.parse(e.data); c.raw.push(e.data); if (m.t === 'state') c.v = m.v; if (m.t === 'end') c.end = m.why; if (m.t === 'err') c.err = m.text; };
  return c;
}
const until = async (f, what, ms = 8000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('시간 초과: ' + what); await sleep(20); } };
const step = (name) => console.log('ok', name);

const pws = [guest(), guest(), guest()];
const names = ['가' + tag, '나' + tag, '다' + tag];
const users = [];
for (let i = 0; i < 3; i++) { const r = await call('/api/signup', { name: names[i], pw: pws[i] }); assert.equal(r.error, undefined); assert.equal(r.me.coins, 10000); users.push(r.sess); }
assert.match((await call('/api/signup', { name: names[0].toUpperCase(), pw: pws[0] })).error, /이미/);
assert.match((await call('/api/signup', { name: 'x', pw: pws[0] })).error, /아이디/);
assert.match((await call('/api/signup', { name: 'ok' + tag, pw: 'short' })).error, /8자/);
assert.match((await call('/api/login', { name: names[0], pw: 'wrong-wrong' })).error, /맞지/);
assert.equal((await call('/api/login', { name: names[0], pw: pws[0] })).me.name, names[0]);
assert.equal((await call('/api/me', {}, 'f'.repeat(64))).me, null);
assert.equal((await call('/api/me', {}, users[0], 'https://evil.example')).status, 403);
step('가입·로그인·중복·잘못된 비밀번호·남의 사이트 차단');

const cfg = { coin: true, stack: 5000, blinds: '50/100', turnSec: 20 };
assert.match((await call('/api/rooms', cfg)).error, /로그인/);
assert.match((await call('/api/rooms', { ...cfg, stack: 50000 }, users[0])).error, /부족/);
assert.match((await call('/api/rooms', { ...cfg, stack: 777 }, users[0])).error, /설정/);
const { code } = await call('/api/rooms', cfg, users[0]);
const g0 = sit(code, { guest: guest(), name: '손님' });
await until(() => g0.end, '손님 거절'); assert.equal(g0.end, 'login');
const T = users.map((sess) => sit(code, { sess }));
await until(() => T.every((c) => c.v?.players.length === 3), '입장');
assert.equal((await me(users[0])).coins, 5000);
assert.equal((await me(users[0])).seats[0].amount, 5000);
step('코인 방 입장료 차감, 손님·잔액 부족 거절');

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
assert.equal(await total(), 30000, '코인 총량 보존');
assert.equal((await me(sessOf(c))).seats.length, 0, '판 도중 나간 사람도 정산');
assert.equal((await me(sessOf(a))).hands, 1);
step('올인 자동 진행, 도중 퇴장 정산, 전적, 코인 총량 30,000 보존');

// 파산한 사람의 다시 받기(잔액 5,000 → 0), 그다음은 거절
const broke = [a, b].find((x) => x.v.players.find((p) => p.id === x.v.me).stack === 0);
if (broke) {
  broke.send({ t: 'rebuy' });
  await until(() => broke.v.players.find((p) => p.id === broke.v.me).stack > 0, '다시 받기');
  assert.equal((await me(sessOf(broke))).coins, 0);
  assert.equal(await total(), 30000);
  step('코인으로 다시 받기');
}
// 방장이 나가면 방장이 넘어간다. 모두 나가면 전부 정산된다.
const boss = [a, b].find((x) => x.v.me === x.v.host) ?? a, rest = boss === a ? b : a;
boss.send({ t: 'leave' }); await until(() => rest.v.host === rest.v.me, '방장 넘김');
rest.send({ t: 'leave' }); await until(() => rest.end === 'left', '나가기'); await sleep(500);
let sumCoins = 0; for (const u of users) { const m = await me(u); assert.equal(m.seats.length, 0); sumCoins += m.coins; }
assert.equal(sumCoins, 30000);
step('방장 이전, 모두 나간 뒤 코인 30,000 정산');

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
