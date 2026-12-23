// 노리밋 텍사스 홀덤 규칙 엔진. 화면·통신을 모르는 순수 로직이다.
// 카드는 0~51 정수: 숫자 = c >> 2 (0=2 … 12=A), 무늬 = c & 3 (0♠ 1♥ 2♦ 3♣)

export const MAX_PLAYERS = 8;
export const HAND_NAMES = ['하이카드', '원페어', '투페어', '트리플', '스트레이트', '플러시', '풀하우스', '포카드', '스트레이트 플러시', '로열 플러시'];
const STREETS = ['preflop', 'flop', 'turn', 'river'];

// ---------- 족보 ----------
function score5(cards) {
  const count = new Map();
  for (const c of cards) count.set(c >> 2, (count.get(c >> 2) || 0) + 1);
  const groups = [...count].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const ranks = groups.map((g) => g[0]);
  const shape = groups.map((g) => g[1]).join('');
  const flush = cards.every((c) => (c & 3) === (cards[0] & 3));
  let high = -1;
  if (ranks.length === 5) {
    if (ranks[0] - ranks[4] === 4) high = ranks[0];
    else if (ranks[0] === 12 && ranks[1] === 3) high = 3; // A-2-3-4-5
  }
  let cat = 0;
  let kick = ranks;
  if (high >= 0) { cat = flush ? (high === 12 ? 9 : 8) : 4; kick = [high]; }
  else if (shape === '41') cat = 7;
  else if (shape === '32') cat = 6;
  else if (flush) cat = 5;
  else if (shape === '311') cat = 3;
  else if (shape === '221') cat = 2;
  else if (shape === '2111') cat = 1;
  let score = cat;
  for (let i = 0; i < 5; i++) score = score * 13 + (kick[i] ?? 0);
  return { score, cat };
}

// 5~7장에서 가장 높은 5장
export function evaluate(cards) {
  let best = null;
  const pick = [];
  const go = (i) => {
    if (pick.length === 5) {
      const s = score5(pick);
      if (!best || s.score > best.score) best = { ...s, cards: [...pick] };
      return;
    }
    for (let j = i; j <= cards.length - (5 - pick.length); j++) { pick.push(cards[j]); go(j + 1); pick.pop(); }
  };
  go(0);
  best.name = HAND_NAMES[best.cat];
  return best;
}

// 암호학적 난수로 섞는다(치우침 없는 Fisher–Yates)
export function shuffledDeck() {
  const d = Array.from({ length: 52 }, (_, i) => i);
  const buf = new Uint32Array(1);
  for (let i = 51; i > 0; i--) {
    const n = i + 1;
    const limit = Math.floor(2 ** 32 / n) * n;
    do crypto.getRandomValues(buf); while (buf[0] >= limit);
    const j = buf[0] % n;
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

// ---------- 상태 ----------
// pineapple: 3장을 받고 베팅 전에 한 장을 버린다
export function createGame({ stack = 10000, sb = 50, bb = 100, turnSec = 30, pineapple = false } = {}) {
  return {
    cfg: { stack, sb, bb, turnSec, pineapple }, players: [], phase: 'idle', board: [], deck: [],
    dealerSeat: -1, sbId: null, bbId: null, turn: null, turnId: 0,
    curBet: 0, minRaise: bb, runout: false, handNo: 0, result: null, log: [],
  };
}

export const find = (g, id) => g.players.find((p) => p.id === id);
export const inPlay = (g) => g.phase === 'discard' || STREETS.includes(g.phase);
const alive = (g) => g.players.filter((p) => p.inHand && !p.folded);
const eligible = (g) => g.players.filter((p) => p.stack > 0 && !p.sitOut && !p.left);
export const canStart = (g) => !inPlay(g) && eligible(g).length >= 2;
export const potOf = (g) => g.players.reduce((s, p) => s + p.total, 0);

function note(g, text) { g.log.push(text); g.notes = (g.notes || 0) + 1; if (g.log.length > 60) g.log.shift(); }

export function addPlayer(g, id, name) {
  const old = find(g, id);
  if (old) { old.left = false; return old; }
  if (g.players.length >= MAX_PLAYERS) return null;
  let seat = 0;
  while (g.players.some((p) => p.seat === seat)) seat++;
  const p = {
    id, name, seat, stack: g.cfg.stack, buyin: g.cfg.stack, bet: 0, total: 0, cards: [],
    inHand: false, folded: false, allin: false, actedAt: null, last: '', sitOut: false, left: false,
  };
  g.players.push(p);
  g.players.sort((a, b) => a.seat - b.seat);
  note(g, `${name} 입장`);
  return p;
}

export function removePlayer(g, id) {
  const p = find(g, id);
  if (!p || p.left) return;
  p.left = true;
  note(g, `${p.name} 퇴장`);
  if (inPlay(g) && p.inHand) {
    // 올인한 사람의 패는 끝까지 살아 있다. 자리는 다음 판에 비운다.
    if (!p.folded && !p.allin) foldAny(g, p);
    else autoDiscard(g, p);
  } else g.players = g.players.filter((x) => x !== p);
}

function foldAny(g, p) {
  p.folded = true;
  p.last = '폴드';
  const i = g.players.indexOf(p);
  if (g.phase === 'discard') return settleDiscard(g);
  if (g.turn === p.id) proceed(g, i + 1);
  else if (g.turn) proceed(g, g.players.findIndex((x) => x.id === g.turn));
  else if (alive(g).length === 1) finish(g);
}

export function setSitOut(g, id, on) { const p = find(g, id); if (p) p.sitOut = !!on; }

export function rebuy(g, id) {
  const p = find(g, id);
  if (!p || p.stack > 0 || (inPlay(g) && p.inHand)) return false;
  p.stack = g.cfg.stack;
  p.buyin += g.cfg.stack;
  p.sitOut = false;
  note(g, `${p.name} 칩 다시 받음`);
  return true;
}

function nextSeat(g, seat, list) {
  const s = [...list].sort((a, b) => a.seat - b.seat);
  return s.find((p) => p.seat > seat) || s[0];
}

function put(p, amount) {
  const n = Math.min(amount, p.stack);
  p.stack -= n; p.bet += n; p.total += n;
  if (p.stack === 0) p.allin = true;
  return n;
}

export function startHand(g, deck = shuffledDeck()) {
  if (!canStart(g)) return false;
  g.players = g.players.filter((p) => !p.left);
  const list = eligible(g);
  for (const p of g.players) {
    Object.assign(p, { bet: 0, total: 0, cards: [], folded: false, allin: false, actedAt: null, last: '', inHand: list.includes(p) });
  }
  const { sb, bb } = g.cfg;
  Object.assign(g, { deck: [...deck], board: [], phase: 'preflop', result: null, runout: false, curBet: bb, minRaise: bb, handNo: g.handNo + 1, turn: null });
  const dealer = nextSeat(g, g.dealerSeat, list);
  g.dealerSeat = dealer.seat;
  // 둘이서 할 때는 딜러가 스몰 블라인드다
  const small = list.length === 2 ? dealer : nextSeat(g, dealer.seat, list);
  const big = nextSeat(g, small.seat, list);
  g.sbId = small.id; g.bbId = big.id;
  put(small, sb); small.last = 'SB';
  put(big, bb); big.last = 'BB';
  for (let r = 0; r < (g.cfg.pineapple ? 3 : 2); r++) {
    let p = dealer;
    for (let i = 0; i < list.length; i++) { p = nextSeat(g, p.seat, list); p.cards.push(g.deck.pop()); }
  }
  note(g, `— ${g.handNo}번째 판 —`);
  if (g.cfg.pineapple) { g.phase = 'discard'; g.turnId++; } // 모두 동시에 고른다
  else proceed(g, g.players.indexOf(big) + 1);
  return true;
}

// ---------- 한 장 버리기 ----------
export const mustDiscard = (g, p) => g.phase === 'discard' && p.inHand && !p.folded && p.cards.length === 3;
export function discard(g, id, c) {
  const p = find(g, id);
  if (!p || !mustDiscard(g, p) || !p.cards.includes(c)) return false;
  p.cards = p.cards.filter((x) => x !== c);
  settleDiscard(g);
  return true;
}
// 시간이 지났거나 나간 사람: 페어는 남기고, 아니면 가장 낮은 카드를 버린다
export function autoDiscard(g, p) {
  if (!mustDiscard(g, p)) return;
  const [a, b, c] = [...p.cards].sort((x, y) => x - y);
  discard(g, p.id, a >> 2 === b >> 2 ? c : a);
}
function settleDiscard(g) {
  if (alive(g).length === 1) return finish(g);
  if (alive(g).some((p) => p.cards.length === 3)) return;
  g.phase = 'preflop';
  proceed(g, g.players.findIndex((p) => p.id === g.bbId) + 1);
}

// from 자리부터 다음 차례를 찾는다. 없으면 이번 베팅 라운드가 끝난 것이다.
function proceed(g, from) {
  const live = alive(g);
  if (live.length === 1) return finish(g);
  const n = g.players.length;
  const actors = live.filter((p) => !p.allin);
  let next = null;
  for (let k = 0; k < n && !next; k++) {
    const p = g.players[(from + k) % n];
    if (actors.includes(p) && (p.actedAt === null || p.bet < g.curBet)) next = p;
  }
  // 상대가 모두 올인이고 더 낼 것이 없으면 물을 필요가 없다
  if (next && actors.length === 1 && next.bet >= Math.max(...live.filter((p) => p !== next).map((p) => p.bet))) next = null;
  if (next) {
    if (g.turn !== next.id) { g.turn = next.id; g.turnId++; }
    return;
  }
  g.turn = null;
  g.turnId++;
  if (g.phase === 'river') return finish(g);
  if (actors.length <= 1) { g.runout = true; return; } // 남은 카드는 step()으로 한 장씩 연다
  dealStreet(g);
  proceed(g, g.players.findIndex((p) => p.seat === g.dealerSeat) + 1);
}

function dealStreet(g) {
  for (const p of g.players) { p.bet = 0; p.actedAt = null; if (p.inHand && !p.folded && !p.allin) p.last = ''; }
  g.curBet = 0;
  g.minRaise = g.cfg.bb;
  g.phase = STREETS[STREETS.indexOf(g.phase) + 1];
  g.deck.pop(); // 번 카드
  for (let i = g.phase === 'flop' ? 3 : 1; i > 0; i--) g.board.push(g.deck.pop());
}

// 올인 뒤 자동 진행 한 단계
export function step(g) {
  if (!g.runout) return false;
  if (g.phase === 'river') finish(g);
  else dealStreet(g);
  return true;
}

export function legal(g, id) {
  const p = find(g, id);
  if (!p || g.turn !== id) return null;
  const call = Math.min(p.stack, Math.max(0, g.curBet - p.bet));
  const max = p.bet + p.stack;
  const rivals = alive(g).some((x) => x !== p && !x.allin);
  // 최소 레이즈에 못 미친 올인은, 이미 행동한 사람에게 레이즈 권리를 다시 주지 않는다
  const reopened = p.actedAt === null || g.curBet - p.actedAt >= g.minRaise;
  const canRaise = rivals && reopened && max > g.curBet;
  return { call, canRaise, min: Math.min(max, g.curBet + g.minRaise), max };
}

// type: fold | check | call | raise(amount = 이번 라운드 총 베팅액)
export function act(g, id, type, amount) {
  const l = legal(g, id);
  if (!l) return false;
  const p = find(g, id);
  const i = g.players.indexOf(p);
  if (type === 'fold') {
    note(g, `${p.name} 폴드`);
    foldAny(g, p);
    return true;
  }
  if (type === 'check') {
    if (l.call > 0) return false;
    p.last = '체크';
  } else if (type === 'call') {
    if (l.call === 0) return false;
    put(p, l.call);
    p.last = p.allin ? '올인' : '콜';
  } else if (type === 'raise') {
    if (!l.canRaise || !Number.isSafeInteger(amount) || amount > l.max || amount < l.min) return false;
    const by = amount - g.curBet;
    const first = g.curBet === 0;
    put(p, amount - p.bet);
    if (by >= g.minRaise) g.minRaise = by;
    g.curBet = amount;
    p.last = p.allin ? '올인' : first ? '벳' : '레이즈';
  } else return false;
  p.actedAt = g.curBet;
  note(g, `${p.name} ${p.last}${type === 'check' ? '' : ` ${p.bet.toLocaleString('ko-KR')}`}`);
  proceed(g, i + 1);
  return true;
}

// 메인 팟과 사이드 팟
export function splitPots(players) {
  const live = players.filter((p) => p.inHand && !p.folded);
  const levels = [...new Set(live.map((p) => p.total))].sort((a, b) => a - b);
  const pots = [];
  let prev = 0;
  levels.forEach((lv, k) => {
    const cap = k === levels.length - 1 ? Infinity : lv; // 접은 사람이 더 낸 몫은 마지막 팟으로
    const amount = players.reduce((s, p) => s + Math.max(0, Math.min(p.total, cap) - prev), 0);
    if (amount > 0) pots.push({ amount, ids: live.filter((p) => p.total >= lv).map((p) => p.id) });
    prev = lv;
  });
  return pots;
}

function finish(g) {
  const live = alive(g);
  // 아무도 받지 않은 베팅은 돌려준다
  const [top, second] = [...g.players].sort((a, b) => b.total - a.total);
  if (!top.folded && top.total > second.total) {
    const back = top.total - second.total;
    top.total -= back; top.stack += back; top.bet = Math.max(0, top.bet - back);
  }
  const shown = live.length > 1;
  const hands = {};
  if (shown) for (const p of live) hands[p.id] = evaluate([...p.cards, ...g.board]);
  const wins = {};
  for (const pot of splitPots(g.players)) {
    const best = shown ? Math.max(...pot.ids.map((id) => hands[id].score)) : 0;
    let winners = shown ? pot.ids.filter((id) => hands[id].score === best) : [live[0].id];
    // 나누어떨어지지 않는 칩은 딜러 왼쪽부터
    winners = winners.map((id) => find(g, id)).sort((a, b) => ((a.seat - g.dealerSeat + 99) % 100) - ((b.seat - g.dealerSeat + 99) % 100));
    const share = Math.floor(pot.amount / winners.length);
    let odd = pot.amount % winners.length;
    for (const w of winners) wins[w.id] = (wins[w.id] || 0) + share + (odd-- > 0 ? 1 : 0);
  }
  const pot = potOf(g);
  for (const p of g.players) { p.stack += wins[p.id] || 0; p.bet = 0; p.total = 0; }
  for (const [id, n] of Object.entries(wins)) {
    note(g, `${find(g, id).name} +${n.toLocaleString('ko-KR')}${shown ? ` (${hands[id].name})` : ''}`);
  }
  g.result = { shown, pot, wins, hands: Object.fromEntries(Object.entries(hands).map(([id, h]) => [id, { name: h.name, cards: h.cards }])) };
  Object.assign(g, { phase: 'showdown', turn: null, runout: false, curBet: 0 });
}

// 한 사람에게 보여도 되는 것만 담은 상태. 덱과 남의 패는 절대 넣지 않는다.
export function viewFor(g, id) {
  const open = g.runout || (g.phase === 'showdown' && g.result?.shown);
  return {
    me: id, cfg: g.cfg, phase: g.phase, board: g.board, pot: g.phase === 'showdown' ? g.result.pot : potOf(g),
    dealerSeat: g.dealerSeat, turn: g.turn, turnId: g.turnId, curBet: g.curBet, handNo: g.handNo,
    runout: g.runout, result: g.result, log: g.log.slice(-40), legal: legal(g, id),
    players: g.players.map((p) => ({
      id: p.id, name: p.name, seat: p.seat, stack: p.stack, buyin: p.buyin, bet: p.bet, inHand: p.inHand, folded: p.folded,
      allin: p.allin, last: p.last, sitOut: p.sitOut, left: p.left, total: p.total,
      cards: p.id === id || (open && p.inHand && !p.folded) ? p.cards : p.cards.map(() => null),
    })),
  };
}
