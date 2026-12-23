// 연습용 봇. viewFor가 준 상태(자기 패와 공개된 것)만 보고 고른다. 남의 패나 덱은 받지 않는다.
import { evaluate } from '../js/engine.js';

// loose: 클수록 자주 따라간다, bold: 클수록 자주 올린다
export const BOTS = [
  { name: '봇 여우', loose: 0.03, bold: 0.55 }, { name: '봇 곰', loose: -0.04, bold: 0.25 }, { name: '봇 수달', loose: 0.06, bold: 0.2 },
  { name: '봇 늑대', loose: 0, bold: 0.7 }, { name: '봇 부엉이', loose: -0.03, bold: 0.45 }, { name: '봇 고래', loose: 0.1, bold: 0.35 }, { name: '봇 토끼', loose: -0.06, bold: 0.15 },
];

// 모르는 카드를 여러 번 무작위로 채워 이길 확률을 어림한다
export function equity(mine, board, rivals, rounds = 90, rand = Math.random) {
  const known = new Set([...mine, ...board]);
  const rest = Array.from({ length: 52 }, (_, i) => i).filter((c) => !known.has(c));
  const need = 5 - board.length + rivals * 2;
  let won = 0;
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < need; i++) { const j = i + Math.floor(rand() * (rest.length - i)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
    const full = [...board, ...rest.slice(rivals * 2, need)];
    const me = evaluate([...mine, ...full]).score;
    let share = 1;
    for (let k = 0; k < rivals && share; k++) {
      const s = evaluate([rest[k * 2], rest[k * 2 + 1], ...full]).score;
      if (s > me) share = 0; else if (s === me) share /= 2;
    }
    won += share;
  }
  return won / rounds;
}

// 세 장 중 남길 두 장: 페어 > 높은 카드, 같은 무늬와 이어진 숫자는 가산
export function chooseDiscard(cards) {
  const worth = ([a, b]) => {
    const x = a >> 2, y = b >> 2, gap = Math.abs(x - y);
    return x === y ? 30 + x : Math.max(x, y) * 1.2 + Math.min(x, y) * 0.8 + ((a & 3) === (b & 3) ? 4 : 0) + (gap === 1 ? 3 : gap === 2 ? 1.5 : 0);
  };
  return cards.map((c) => [c, worth(cards.filter((x) => x !== c))]).sort((a, b) => b[1] - a[1])[0][0];
}

export function decide(v, style, rand = Math.random) {
  const me = v.players.find((p) => p.id === v.me);
  const l = v.legal;
  const others = v.players.filter((p) => p !== me && p.inHand && !p.folded).length;
  const rivals = Math.min(3, others); // 계산을 줄이려고 상대는 셋까지만 본다
  const e = equity(me.cards, v.board, rivals, 90, rand);
  const fair = 1 / (rivals + 1);
  const raise = (part) => {
    let n = v.curBet + Math.round(((v.pot + l.call) * part) / v.cfg.sb) * v.cfg.sb;
    n = Math.max(l.min, Math.min(l.max, n));
    if (n - me.bet > me.stack * 0.65) { if (e < 0.6) return null; n = l.max; } // 거의 다 걸 바에는 올인, 자신 없으면 올리지 않는다
    return { type: 'raise', amount: n };
  };
  const strong = e > fair + (1 - fair) * 0.3;
  if (l.canRaise && ((strong && rand() < style.bold + (e > 0.8 ? 0.2 : 0)) || (!l.call && rand() < style.bold * 0.15))) {
    const r = raise(0.4 + rand() * 0.5);
    if (r) return r;
  }
  if (!l.call) return { type: 'check' };
  // 첫 베팅에서는 싸더라도 평균보다 약한 패는 접는다(둘이서는 조금 넓게). 누가 올렸으면 더 까다롭게.
  if (v.phase === 'preflop') {
    const bar = fair * (others === 1 ? 0.82 : 1.02) * (v.curBet > v.cfg.bb ? 1.14 : 1);
    if (e + style.loose * 0.6 + (rand() - 0.5) * 0.05 < bar) return { type: 'fold' };
  }
  const odds = l.call / (v.pot + l.call);
  // 큰돈을 걸어 온 상대는 무작위 패보다 강하다고 본다
  const risk = 0.05 + 0.16 * Math.min(1, l.call / (me.stack || 1));
  return { type: e + style.loose + (rand() - 0.5) * 0.06 > odds + risk ? 'call' : 'fold' };
}
