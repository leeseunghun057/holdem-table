import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../js/engine.js';
import { BOTS, equity, chooseDiscard, decide, strength } from '../js/bot.js';
import { coach, josa } from '../js/coach.js';

const C = (s) => s.split(' ').map((x) => '23456789TJQKA'.indexOf(x[0]) * 4 + 'shdc'.indexOf(x[1]));

test('이길 확률: 에이스 페어는 높고 7-2는 낮다', () => {
  assert.ok(equity(C('As Ah'), [], 1, 1500) > 0.78);
  assert.ok(equity(C('7s 2h'), [], 1, 1500) < 0.42);
  assert.equal(equity(C('As Ks'), C('Qs Js Ts 2d 3c'), 3), 1);
});

test('버릴 카드: 페어를 남기고, 아니면 약한 카드를 버린다', () => {
  assert.equal(chooseDiscard(C('2h 2d Ks')), C('Ks')[0]);
  assert.equal(chooseDiscard(C('As Kd 3h')), C('3h')[0]);
});

test('봇끼리 두어도 규칙을 지키고, 칩이 보존되고, 지나치게 접거나 지르지 않는다', () => {
  let seats = 0, joined = 0, hands = 0, flops = 0, acts = 0, folds = 0, raises = 0, slow = 0;
  for (let t = 0; t < 24; t++) {
    const g = E.createGame({ stack: 5000, sb: 25, bb: 50, pineapple: t % 2 === 1 });
    const n = 2 + (t % 6);
    for (let i = 0; i < n; i++) E.addPlayer(g, 'b' + i, BOTS[i].name);
    for (let h = 0; h < 6 && E.startHand(g); h++) {
      hands++;
      for (const p of g.players) if (E.mustDiscard(g, p)) assert.ok(E.discard(g, p.id, chooseDiscard(E.viewFor(g, p.id).players.find((x) => x.id === p.id).cards)));
      let guard = 0;
      const put = new Set();
      while (g.phase !== 'showdown') {
        assert.ok(guard++ < 300, '끝나지 않는 판');
        if (g.runout) { E.step(g); continue; }
        const v = E.viewFor(g, g.turn);
        assert.ok(v.players.every((p) => p.id === v.me || p.cards.every((c) => c === null)), '남의 패를 보지 않는다');
        const at = performance.now();
        const m = decide(v, BOTS[+g.turn.slice(1)]);
        slow = Math.max(slow, performance.now() - at);
        if (v.phase === 'preflop' && m.type !== 'fold' && m.type !== 'check') put.add(g.turn);
        acts++; if (m.type === 'fold') folds++; if (m.type === 'raise') raises++;
        assert.ok(E.act(g, g.turn, m.type, m.amount), JSON.stringify(m));
      }
      if (g.board.length) flops++;
      seats += n; joined += put.size;
      assert.equal(g.players.reduce((s, p) => s + p.stack, 0), n * 5000);
    }
  }
  console.log(`판 ${hands}, 참여율 ${Math.round((joined / seats) * 100)}%, 플랍까지 ${Math.round((flops / hands) * 100)}%, 폴드 ${Math.round((folds / acts) * 100)}%, 레이즈 ${Math.round((raises / acts) * 100)}%, 가장 오래 걸린 판단 ${slow.toFixed(0)}ms`);
  assert.ok(joined / seats > 0.25 && joined / seats < 0.65 && flops / hands > 0.35 && folds / acts < 0.6 && raises / acts > 0.05 && raises / acts < 0.45);
});

test('빠른 족보 비교는 원래 족보 계산과 순서가 같다', () => {
  const sign = Math.sign;
  let prev = null;
  for (let t = 0; t < 12000; t++) {
    const c = E.shuffledDeck().slice(0, 7);
    if (t % 3 === 0) for (let i = 0; i < 7; i++) c[i] = (c[i] >> 2) % 7 * 4 + (c[i] & 3); // 페어·플러시가 잘 나오게 좁힌다
    if (new Set(c).size < 7) continue;
    const now = [E.evaluate(c).score, strength(c)];
    if (prev) assert.equal(sign(now[0] - prev[0]), sign(now[1] - prev[1]), JSON.stringify(c));
    prev = now;
  }
});

test('조사를 받침에 맞게 붙인다', () => {
  assert.deepEqual([josa('트리플', '이', '가'), josa('원페어', '이', '가'), josa('트리플', '으로', '로'), josa('풀하우스', '으로', '로'), josa('봇 곰', '이', '가')], ['트리플이', '원페어가', '트리플로', '풀하우스로', '봇 곰이']);
  assert.deepEqual(['25', '50', '1,234', '8'].map((n) => josa(n, '을', '를')), ['25를', '50을', '1,234를', '8을']);
});

test('튜토리얼 조언은 언제나 둘 수 있는 행동이고, 설명이 비지 않는다', () => {
  const tips = {};
  for (let t = 0; t < 120; t++) {
    const g = E.createGame({ stack: 1500, sb: 25, bb: 50, pineapple: t % 3 === 0 });
    for (let i = 0; i < 3; i++) E.addPlayer(g, 'b' + i, BOTS[i].name);
    for (let h = 0; h < 3 && E.startHand(g); h++) {
      const say = (id) => { const c = coach(E.viewFor(g, id)); assert.ok(c.text.length > 5 && !/undefined|NaN|null/.test(c.text + c.tip), c.text); return c; };
      for (const p of g.players) if (E.mustDiscard(g, p)) { const c = say(p.id); assert.ok(E.discard(g, p.id, c.move.card)); }
      while (g.phase !== 'showdown') {
        for (const p of g.players) if (p.id !== g.turn) say(p.id);
        if (g.runout) { E.step(g); continue; }
        const c = say(g.turn);
        tips[c.move.type] = (tips[c.move.type] || 0) + 1;
        assert.ok(E.act(g, g.turn, c.move.type, c.move.amount), JSON.stringify(c));
      }
      for (const p of g.players) say(p.id);
    }
  }
  console.log('조언', JSON.stringify(tips));
  assert.ok(tips.fold && tips.call && tips.raise && tips.check);
});
