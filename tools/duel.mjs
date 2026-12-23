// 난이도끼리 붙여 보기: node tools/duel.mjs hard normal 8000 → 앞쪽이 판마다 딴 칩(BB)
import assert from 'node:assert/strict';
import * as E from '../js/engine.js';
import { BOTS, decide } from '../js/bot.js';

// 같은 자리에서 난이도만 바꿔 두 봇을 붙이고, 앞 봇이 판마다 딴 칩(BB 단위)을 센다
const duel = (a, b, hands) => {
  let net = 0;
  for (let h = 0; h < hands; h++) {
    const g = E.createGame({ stack: 5000, sb: 25, bb: 50 });
    for (let i = 0; i < 4; i++) E.addPlayer(g, 'b' + i, 'B' + i);
    g.dealerSeat = h % 4;
    E.startHand(g);
    while (g.phase !== 'showdown') {
      if (g.runout) { E.step(g); continue; }
      const i = +g.turn.slice(1), m = decide(E.viewFor(g, g.turn), BOTS[i], i % 2 === (h >> 2) % 2 ? a : b);
      assert.ok(E.act(g, g.turn, m.type, m.amount));
    }
    net += g.players.reduce((s, p, i) => s + (i % 2 === (h >> 2) % 2 ? p.stack - 5000 : 0), 0);
  }
  return net / hands / 50;
};
const [a, b, n = 4000] = process.argv.slice(2);
const parts = Array.from({ length: 10 }, () => duel(a, b, Math.ceil(n / 10 / 8) * 8));
const mean = parts.reduce((x, y) => x + y) / 10;
console.log(`${a} 대 ${b}: 판당 ${mean.toFixed(2)} BB (오차 ±${(Math.sqrt(parts.reduce((s, x) => s + (x - mean) ** 2, 0) / 90) * 2).toFixed(2)})`);
