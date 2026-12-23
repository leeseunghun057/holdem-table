// 연습용 봇. viewFor가 준 상태(자기 패와 공개된 것)만 보고 고른다. 남의 패나 덱은 받지 않는다.
// 서버가 봇을 움직일 때와 화면이 튜토리얼 조언을 만들 때 함께 쓴다.

// loose: 클수록 자주 따라간다, bold: 클수록 자주 올린다
export const BOTS = [
  { name: '봇 여우', loose: 0.03, bold: 0.55 }, { name: '봇 곰', loose: -0.04, bold: 0.25 }, { name: '봇 수달', loose: 0.06, bold: 0.2 },
  { name: '봇 늑대', loose: 0, bold: 0.7 }, { name: '봇 부엉이', loose: -0.03, bold: 0.45 }, { name: '봇 고래', loose: 0.1, bold: 0.35 }, { name: '봇 토끼', loose: -0.06, bold: 0.15 },
];
export const LEVELS = { tutor: '튜토리얼', easy: '쉬움', normal: '보통', hard: '어려움' };

// 두 장의 값어치: 페어 > 높은 카드, 같은 무늬와 이어진 숫자는 가산
export function worth([a, b]) {
  const x = a >> 2, y = b >> 2, gap = Math.abs(x - y);
  return x === y ? 30 + x : Math.max(x, y) * 1.2 + Math.min(x, y) * 0.8 + ((a & 3) === (b & 3) ? 4 : 0) + (gap === 1 ? 3 : gap === 2 ? 1.5 : 0);
}
export const chooseDiscard = (cards) => cards.map((c) => [c, worth(cards.filter((x) => x !== c))]).sort((a, b) => b[1] - a[1])[0][0];

// 7장의 세기를 숫자 하나로. 확률 어림에 수백 번 쓰므로 evaluate보다 훨씬 빠르게 만들었다(크기 순서는 같다).
const cnt = new Uint8Array(13), suits = new Uint16Array(4);
const top = (m, n) => { let r = 0; for (let i = 12; i >= 0 && n; i--) if (m >> i & 1) { r |= 1 << i; n--; } return r; };
const run = (m) => { for (let i = 12; i >= 4; i--) if ((m >> (i - 4) & 31) === 31) return i; return (m & 0x100f) === 0x100f ? 3 : 0; };
export function strength(cards) {
  cnt.fill(0); suits.fill(0);
  let all = 0;
  for (const c of cards) { cnt[c >> 2]++; suits[c & 3] |= 1 << (c >> 2); all |= 1 << (c >> 2); }
  const mk = (cat, a, b, m) => cat * 2 ** 21 + a * 2 ** 17 + b * 2 ** 13 + m;
  let flush = 0;
  for (let i = 0; i < 4; i++) if (bits(suits[i]) >= 5) flush = suits[i];
  if (flush) { const s = run(flush); if (s) return mk(8, s, 0, 0); }
  let four = -1, three = -1, two = -1, two2 = -1;
  for (let i = 12; i >= 0; i--) {
    if (cnt[i] === 4) four = i;
    else if (cnt[i] === 3 && three < 0) three = i;
    else if (cnt[i] >= 2) { if (two < 0) two = i; else if (two2 < 0) two2 = i; }
  }
  if (four >= 0) return mk(7, four, 0, top(all & ~(1 << four), 1));
  if (three >= 0 && two >= 0) return mk(6, three, two, 0);
  if (flush) return mk(5, 0, 0, top(flush, 5));
  const s = run(all);
  if (s) return mk(4, s, 0, 0);
  if (three >= 0) return mk(3, three, 0, top(all & ~(1 << three), 2));
  if (two2 >= 0) return mk(2, two, two2, top(all & ~(1 << two) & ~(1 << two2), 1));
  if (two >= 0) return mk(1, two, 0, top(all & ~(1 << two), 3));
  return top(all, 5);
}
function bits(m) { let n = 0; for (; m; m &= m - 1) n++; return n; }

// 모르는 카드를 여러 번 무작위로 채워 이길 확률을 어림한다. floor보다 약한 패는 상대가 이미 접었을 것으로 보고 덜 넣는다.
export function equity(mine, board, rivals, rounds = 90, rand = Math.random, floor = 0) {
  const known = new Set([...mine, ...board]);
  const rest = Array.from({ length: 52 }, (_, i) => i).filter((c) => !known.has(c));
  const need = 5 - board.length + rivals * 2;
  const draw = (i) => { const j = i + Math.floor(rand() * (rest.length - i)); [rest[i], rest[j]] = [rest[j], rest[i]]; };
  let won = 0;
  for (let r = 0; r < rounds; r++) {
    for (let k = 0; k < rivals; k++) for (let t = 0; t < 5; t++) { draw(k * 2); draw(k * 2 + 1); if (worth([rest[k * 2], rest[k * 2 + 1]]) >= floor) break; }
    for (let i = rivals * 2; i < need; i++) draw(i);
    const full = [...board, ...rest.slice(rivals * 2, need)];
    const me = strength([...mine, ...full]);
    let share = 1;
    for (let k = 0; k < rivals && share; k++) {
      const s = strength([rest[k * 2], rest[k * 2 + 1], ...full]);
      if (s > me) share = 0; else if (s === me) share /= 2;
    }
    won += share;
  }
  return won / rounds;
}

export function decide(v, style, level = 'normal', rand = Math.random) {
  const me = v.players.find((p) => p.id === v.me);
  const l = v.legal;
  const easy = level === 'easy' || level === 'tutor', hard = level === 'hard';
  const loose = style.loose + (easy ? 0.13 : hard ? -0.02 : 0);
  const bold = easy ? style.bold * 0.35 : hard ? 0.45 + style.bold * 0.5 : style.bold;
  const others = v.players.filter((p) => p !== me && p.inHand && !p.folded).length;
  const rivals = Math.min(3, others); // 계산을 줄이려고 상대는 셋까지만 본다
  const pre = v.phase === 'preflop';
  const raised = pre ? v.curBet > v.cfg.bb : l.call > 0;
  // 어려움은 상대가 들고 있을 만한 패를 짐작하고, 쉬움은 확률을 잘못 짚는다
  let e = equity(me.cards, v.board, rivals, hard ? 200 : 90, rand, hard ? (raised ? 16 : pre ? 0 : 13) : 0);
  if (easy) e = Math.max(0, Math.min(1, e + (rand() - 0.5) * 0.3));
  const fair = 1 / (rivals + 1);
  const raise = (part) => {
    let n = v.curBet + Math.round(((v.pot + l.call) * part) / v.cfg.sb) * v.cfg.sb;
    n = Math.max(l.min, Math.min(l.max, n));
    if (n - me.bet > me.stack * 0.65) { if (e < 0.6) return null; n = l.max; } // 거의 다 걸 바에는 올인, 자신 없으면 올리지 않는다
    return { type: 'raise', amount: n };
  };
  const strong = e > fair + (1 - fair) * (hard ? 0.24 : 0.3);
  const bluff = !l.call && !easy && rand() < bold * (hard && others < 3 ? 0.25 : 0.15);
  if (l.canRaise && ((strong && rand() < bold + (e > 0.8 ? 0.2 : 0)) || bluff)) {
    const r = raise(hard ? 0.55 + rand() * 0.35 : 0.4 + rand() * 0.5);
    if (r) return r;
  }
  if (!l.call) return { type: 'check' };
  // 첫 베팅에서는 싸더라도 평균보다 약한 패는 접는다(둘이서는 조금 넓게). 누가 올렸으면 더 까다롭게.
  if (pre && !easy) {
    const bar = fair * (others === 1 ? 0.82 : 1.02) * (raised && !hard ? 1.14 : 1);
    if (e + loose * 0.6 + (hard ? 0 : (rand() - 0.5) * 0.05) < bar) return { type: 'fold' };
  }
  const odds = l.call / (v.pot + l.call);
  // 큰돈을 걸어 온 상대는 무작위 패보다 강하다고 본다(어려움은 위에서 이미 따졌다)
  const risk = hard ? 0.02 : 0.05 + 0.16 * Math.min(1, l.call / (me.stack || 1));
  return { type: e + loose + (hard ? 0 : (rand() - 0.5) * 0.06) > odds + risk ? 'call' : 'fold' };
}
