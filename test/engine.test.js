import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../js/engine.js';

const C = (s) => s.split(' ').map((x) => '23456789TJQKA'.indexOf(x[0]) * 4 + 'shdc'.indexOf(x[1]));
const cat = (s) => E.evaluate(C(s)).cat;
const game = (stacks, cfg = {}) => {
  const g = E.createGame({ stack: 1000, sb: 10, bb: 20, ...cfg });
  stacks.forEach((s, i) => { E.addPlayer(g, 'p' + i, 'P' + i).stack = s; });
  return g;
};
// 원하는 패가 나오도록 덱을 짠다: hands[i] = i번 자리 패(딜러 = 0번), 번 카드 포함
const rig = (hands, board) => {
  const n = hands.length, order = [];
  for (let r = 0; r < 2; r++) for (let i = 1; i <= n; i++) order.push(C(hands[i % n])[r]);
  const b = C(board);
  const rest = Array.from({ length: 52 }, (_, i) => i).filter((c) => !order.includes(c) && !b.includes(c));
  return [...order, rest.pop(), b[0], b[1], b[2], rest.pop(), b[3], rest.pop(), b[4], ...rest].reverse();
};
const sum = (g) => g.players.reduce((s, p) => s + p.stack + p.total, 0);

test('족보 열 가지를 구분한다', () => {
  assert.equal(cat('As Ks Qs Js Ts 2d 3c'), 9);
  assert.equal(cat('9s 8s 7s 6s 5s Ad Ac'), 8);
  assert.equal(cat('9s 9h 9d 9c 5s Ad Ac'), 7);
  assert.equal(cat('9s 9h 9d Kc Ks Ad 2c'), 6);
  assert.equal(cat('As 9s 7s 4s 2s Kd Qc'), 5);
  assert.equal(cat('As 2h 3d 4c 5s Kd Kc'), 4);
  assert.equal(cat('9s 9h 9d Kc 5s Ad 2c'), 3);
  assert.equal(cat('9s 9h Kd Kc 5s Ad 2c'), 2);
  assert.equal(cat('9s 9h Jd Kc 5s Ad 2c'), 1);
  assert.equal(cat('9s 7h Jd Kc 5s Ad 2c'), 0);
  assert.equal(cat('Qs Kh Ad 2c 3s 7d 8c'), 0, '스트레이트는 A를 돌아 넘지 않는다');
});

test('같은 족보는 키커로 가른다', () => {
  const s = (x) => E.evaluate(C(x)).score;
  assert.ok(s('As Ah Kd 7c 5s 3d 2c') > s('Ad Ac Qd 7c 5s 3d 2c'));
  assert.ok(s('6s 5h 4d 3c 2s') > s('As 5h 4d 3c 2s'));
  assert.equal(s('As Ah Kd Qc Js 3d 2c'), s('Ad Ac Kh Qs Jc 4d 2h'));
  assert.ok(s('2s 2h 2d 3c 3s') > s('As Ks Qs Js 9s'));
});

test('섞은 덱은 52장이 한 번씩', () => {
  assert.equal(new Set(E.shuffledDeck()).size, 52);
});

test('둘이서는 딜러가 SB이고 프리플랍 먼저, 플랍부터는 나중', () => {
  const g = game([1000, 1000]);
  E.startHand(g);
  assert.equal(g.sbId, 'p0'); assert.equal(g.turn, 'p0');
  E.act(g, 'p0', 'call');
  assert.equal(g.turn, 'p1', 'BB도 행동할 권리가 있다');
  E.act(g, 'p1', 'check');
  assert.equal(g.phase, 'flop'); assert.equal(g.turn, 'p1');
});

test('셋이서는 딜러 다음이 SB, 프리플랍은 BB 다음부터', () => {
  const g = game([1000, 1000, 1000]);
  E.startHand(g);
  assert.deepEqual([g.sbId, g.bbId, g.turn], ['p1', 'p2', 'p0']);
  assert.equal(E.act(g, 'p1', 'fold'), false, '차례가 아니면 거절');
  assert.equal(E.act(g, 'p0', 'check'), false);
  assert.equal(E.act(g, 'p0', 'raise', 30), false, '최소 레이즈 미만');
  assert.equal(E.act(g, 'p0', 'raise', 40.5), false);
  assert.equal(E.act(g, 'p0', 'raise', 2000), false);
  assert.equal(E.act(g, 'p0', 'raise', 60), true);
  assert.equal(E.legal(g, 'p1').min, 100);
});

test('모두 접으면 패를 보이지 않고 이긴다', () => {
  const g = game([1000, 1000, 1000]);
  E.startHand(g); E.act(g, 'p0', 'fold'); E.act(g, 'p1', 'fold');
  assert.equal(g.phase, 'showdown'); assert.equal(g.result.shown, false);
  assert.equal(E.find(g, 'p2').stack, 1010);
  assert.deepEqual(E.viewFor(g, 'p0').players[2].cards, [null, null]);
});

test('사이드 팟: 짧은 올인은 메인 팟만 가져간다', () => {
  const g = game([100, 300, 1000]);
  E.startHand(g, rig(['As Ah', 'Ks Kh', 'Qs Qh'], '2d 7c 9h 3s Jd'));
  E.act(g, 'p0', 'raise', 100); E.act(g, 'p1', 'raise', 300); E.act(g, 'p2', 'raise', 1000) || E.act(g, 'p2', 'call');
  assert.equal(g.runout, true);
  while (g.runout) E.step(g);
  assert.deepEqual(g.players.map((p) => p.stack), [300, 400, 700]);
});

test('비기면 나누고 남는 칩은 딜러 왼쪽이 받는다', () => {
  const g = game([1000, 1000, 1000], { sb: 5, bb: 11 });
  E.startHand(g, rig(['Ks Qh', 'Ah 3h', 'Ad 3d'], 'Ac Kc 9s 9d 5h'));
  E.act(g, 'p0', 'call'); E.act(g, 'p1', 'call'); E.act(g, 'p2', 'check');
  while (g.phase !== 'showdown') E.act(g, g.turn, 'check');
  assert.deepEqual(g.players.map((p) => p.stack), [989, 1006, 1005]);
});

test('최소 레이즈에 못 미친 올인은 레이즈 권리를 다시 열지 않는다', () => {
  const g = game([1000, 1000, 130]);
  E.startHand(g);
  E.act(g, 'p0', 'raise', 100); E.act(g, 'p1', 'call'); E.act(g, 'p2', 'raise', 130);
  assert.equal(g.turn, 'p0');
  assert.equal(E.legal(g, 'p0').canRaise, false);
  assert.equal(E.legal(g, 'p0').call, 30);
});

test('올인한 사람이 나가도 패는 살아 있고, 차례인 사람이 나가면 접힌다', () => {
  const g = game([500, 1000, 1000]);
  E.startHand(g);
  E.act(g, 'p0', 'raise', 500);
  E.removePlayer(g, 'p0');
  assert.equal(E.find(g, 'p0').folded, false);
  E.removePlayer(g, 'p1');
  assert.equal(g.turn, 'p2');
  E.act(g, 'p2', 'call');
  while (g.runout) E.step(g);
  assert.equal(g.phase, 'showdown'); assert.equal(sum(g), 2500);
});

test('남의 패와 덱은 보기 상태에 없다', () => {
  const g = game([1000, 1000, 1000]);
  E.startHand(g);
  const v = E.viewFor(g, 'p1');
  assert.equal('deck' in v, false);
  assert.deepEqual(v.players[0].cards, [null, null]);
  assert.equal(v.players[1].cards.every(Number.isInteger), true);
});

test('무작위 2만 판: 칩 총량이 보존되고 멈추지 않는다', () => {
  let seed = 7;
  const R = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  for (let t = 0; t < 4000; t++) {
    const g = game(Array.from({ length: 2 + R(7) }, () => 1 + R(600)));
    for (let h = 0; h < 5 && E.startHand(g); h++) {
      const total = sum(g);
      let guard = 0;
      while (g.phase !== 'showdown') {
        assert.ok(guard++ < 500, '끝나지 않는 판');
        if (g.runout) { E.step(g); continue; }
        assert.ok(g.turn, '차례가 비었다');
        const l = E.legal(g, g.turn), r = R(20);
        if (r === 0) { E.removePlayer(g, g.players[R(g.players.length)].id); continue; }
        if (r < 5 && l.canRaise) assert.ok(E.act(g, g.turn, 'raise', r === 1 ? l.max : l.min + R(l.max - l.min + 1)));
        else if (r < 9) assert.ok(E.act(g, g.turn, 'fold'));
        else assert.ok(E.act(g, g.turn, l.call ? 'call' : 'check'));
      }
      assert.equal(sum(g), total);
      assert.ok(g.players.every((p) => p.stack >= 0));
      assert.ok(g.board.length <= 5);
    }
  }
});

test('라운드가 바뀌며 같은 사람이 연달아 차례여도 turnId가 바뀐다', () => {
  const g = game([1000, 1000, 1000]);
  E.startHand(g); E.act(g, 'p0', 'call'); E.act(g, 'p1', 'fold');
  const before = g.turnId;
  assert.equal(g.turn, 'p2');
  E.act(g, 'p2', 'check');
  assert.equal(g.phase, 'flop'); assert.equal(g.turn, 'p2');
  assert.notEqual(g.turnId, before);
});

test('파인애플: 3장을 받고 모두 버려야 베팅이 시작된다', () => {
  const g = game([1000, 1000, 1000], { pineapple: true });
  E.startHand(g);
  assert.equal(g.phase, 'discard'); assert.equal(g.turn, null);
  assert.ok(g.players.every((p) => p.cards.length === 3));
  assert.deepEqual(E.viewFor(g, 'p0').players[1].cards, [null, null, null]);
  const other = g.players[1].cards[0], mine = g.players[0].cards[1];
  assert.equal(E.discard(g, 'p0', other), false, '남의 카드는 버릴 수 없다');
  assert.equal(E.discard(g, 'p0', mine), true);
  assert.equal(g.players[0].cards.includes(mine), false);
  assert.equal(E.discard(g, 'p0', g.players[0].cards[0]), false, '두 번 버릴 수 없다');
  assert.equal(E.act(g, 'p0', 'fold'), false, '모두 고르기 전에는 베팅하지 않는다');
  E.removePlayer(g, 'p1');
  assert.equal(g.phase, 'discard');
  E.discard(g, 'p2', g.players[2].cards[0]);
  assert.equal(g.phase, 'preflop'); assert.equal(g.turn, 'p0');
});

test('파인애플: 시간이 지나면 페어는 남기고 가장 낮은 카드를 버린다', () => {
  const g = game([1000, 1000], { pineapple: true });
  E.startHand(g);
  g.players[0].cards = C('Ks 2h 2d'); g.players[1].cards = C('Ks 9h 2d');
  E.autoDiscard(g, g.players[0]); E.autoDiscard(g, g.players[1]);
  assert.deepEqual(new Set(g.players[0].cards), new Set(C('2h 2d')));
  assert.deepEqual(new Set(g.players[1].cards), new Set(C('Ks 9h')));
});

test('파인애플 무작위 판: 도중에 나가도 칩이 보존되고 멈추지 않는다', () => {
  const R = (n) => Math.floor(Math.random() * n);
  for (let t = 0; t < 1500; t++) {
    const g = game(Array.from({ length: 2 + R(7) }, () => 1 + R(300)), { pineapple: true });
    for (let h = 0; h < 4 && E.startHand(g); h++) {
      const total = sum(g);
      let guard = 0;
      while (g.phase !== 'showdown') {
        assert.ok(guard++ < 500, '끝나지 않는 판');
        if (R(15) === 0) { E.removePlayer(g, g.players[R(g.players.length)].id); continue; }
        if (g.phase === 'discard') { const p = g.players.find((x) => E.mustDiscard(g, x)); assert.ok(p, '고를 사람이 없는데 멈췄다'); E.discard(g, p.id, p.cards[R(3)]); continue; }
        if (g.runout) { E.step(g); continue; }
        const l = E.legal(g, g.turn), r = R(10);
        if (r < 3 && l.canRaise) E.act(g, g.turn, 'raise', r ? l.min : l.max);
        else if (r < 4) E.act(g, g.turn, 'fold');
        else E.act(g, g.turn, l.call ? 'call' : 'check');
      }
      assert.equal(sum(g), total);
      if (g.result.shown) assert.ok(g.players.every((p) => !p.inHand || p.folded || p.cards.length === 2));
    }
  }
});
