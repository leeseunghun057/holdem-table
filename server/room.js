// 방 하나 = 딜러 하나. 방장이 나가도 게임이 이어지고, 각자에게는 자기 패만 보낸다.
// 쉬는 동안 메모리에서 내려가므로 상태는 저장소에, 시간은 알람에 맡긴다.
import { DurableObject } from 'cloudflare:workers';
import * as E from '../js/engine.js';
import { guestId, cleanName, hex } from './shared.js';
import { BOTS, chooseDiscard, decide } from '../js/bot.js';

const STALE = 75000; // 이만큼 신호가 없으면 끊긴 것으로 본다(클라이언트는 15초마다 ping)
const KEEP = 30; // 다시 볼 수 있는 지난 판 수
const AWAY = 5 * 60000; // 이만큼 돌아오지 않으면 자리를 정리하고 코인을 돌려준다

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.queue = Promise.resolve();
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => { this.s = (await ctx.storage.get('s')) ?? null; });
  }
  get bank() { return this.env.BANK.get(this.env.BANK.idFromName('main')); }
  // 계정 서버를 기다리는 동안 다른 메시지가 끼어들지 않게 한 줄로 세운다
  run(fn) { const p = this.queue.then(fn); this.queue = p.catch((e) => console.error(e)); return p; }

  async init(code, cfg, coin, owner, bots = 0, level = 'normal') {
    if (this.s) return false; // 이미 쓰고 있는 번호
    this.s = { code, coin, owner, g: E.createGame(cfg), running: false, banned: [], debts: [], born: Date.now(), nextAt: 0, deadline: 0, stepAt: 0, doneHand: 0, lastTurn: 0 };
    if (!coin) for (const [i, b] of BOTS.slice(0, bots).entries()) E.addPlayer(this.s.g, 'b' + i, b.name).bot = true;
    if (bots) this.s.level = level;
    if (bots) this.s.running = true; // 봇 연습은 앉으면 바로 시작한다
    await this.save();
    return true;
  }
  info() {
    const { s } = this;
    return s ? { ok: true, coin: s.coin, stack: s.g.cfg.stack, sb: s.g.cfg.sb, bb: s.g.cfg.bb, pineapple: !!s.g.cfg.pineapple, players: s.g.players.length } : { ok: false };
  }

  fetch() {
    if (this.ctx.getWebSockets().length > 40) return new Response(null, { status: 503 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ id: null, at: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }
  webSocketMessage(ws, text) {
    if (typeof text !== 'string' || text.length > 1000) return ws.close(1009);
    let m;
    try { m = JSON.parse(text); } catch { return ws.close(1003); }
    return this.run(() => this.receive(ws, m ?? {}));
  }
  webSocketClose(ws) { return this.run(() => this.gone(ws)); }
  webSocketError(ws) { return this.run(() => this.gone(ws)); }
  alarm() { return this.run(() => this.tick()); }

  sockets(id) { return this.ctx.getWebSockets().filter((w) => w.readyState === 1 && w.deserializeAttachment()?.id === id); }
  online(id) {
    if (id[0] === 'b') return true; // 봇
    return this.sockets(id).some((w) => Date.now() - Math.max(+(this.ctx.getWebSocketAutoResponseTimestamp(w) ?? 0), w.deserializeAttachment().at) < STALE);
  }
  // 놀고 있는 사람이 하나는 있어야 새 판을 연다. 봇끼리만 돌지 않게.
  ready() { return this.s.running && E.canStart(this.s.g) && this.s.g.players.some((p) => !p.bot && !p.left && !p.sitOut && p.stack > 0); }
  botTurn() {
    const { g } = this.s;
    return g.players.some((p) => p.bot && (g.turn === p.id || E.mustDiscard(g, p)));
  }
  playBots() {
    const { g } = this.s;
    for (const p of g.players) if (p.bot && E.mustDiscard(g, p)) E.discard(g, p.id, chooseDiscard(p.cards));
    const p = g.turn && E.find(g, g.turn);
    if (!p?.bot || g.turnId !== this.s.lastTurn) return; // 방금 넘어온 차례는 생각할 시간을 둔다
    const m = decide(E.viewFor(g, p.id), BOTS[+p.id.slice(1)], this.s.level);
    if (!E.act(g, p.id, m.type, m.amount)) E.act(g, p.id, E.legal(g, p.id).call ? 'fold' : 'check');
  }
  tell(ws, m) { try { ws.send(JSON.stringify(m)); } catch { /* 닫히는 중 */ } }
  end(ws, why) { ws.serializeAttachment({ id: null, at: 0 }); this.tell(ws, { t: 'end', why }); ws.close(1000); }

  async gone(ws) {
    const { id, watch } = ws.deserializeAttachment() ?? {};
    ws.serializeAttachment({ id: null, at: 0 });
    if (this.s && (watch || (id && E.find(this.s.g, id)))) await this.commit();
  }

  async receive(ws, m) {
    const { s } = this;
    if (!s) return this.end(ws, 'none');
    const { id, watch } = ws.deserializeAttachment();
    if (m.t === 'hello') return m.watch ? this.watch(ws, m) : this.join(ws, m);
    const p = id && E.find(s.g, id);
    if (watch || (p && !p.left)) {
      if (m.t === 'book') return this.tell(ws, { t: 'book', scores: Object.values(s.scores ?? {}), hands: s.hands ?? [] });
      if (m.t === 'replay') return this.replay(ws, id, m.no);
    }
    if (watch) return;
    if (!p || p.left) return this.end(ws, 'none');
    ws.serializeAttachment({ id, at: Date.now() });
    if (m.t === 'act') {
      if (m.turnId !== s.g.turnId || !E.act(s.g, id, m.type, m.amount)) return this.tell(ws, { t: 'state', v: this.view(id) });
      p.missed = 0;
    } else if (m.t === 'discard') { if (!E.discard(s.g, id, m.card)) return this.tell(ws, { t: 'state', v: this.view(id) }); }
    else if (m.t === 'sit') { E.setSitOut(s.g, id, m.on); p.missed = 0; }
    else if (m.t === 'start' && id === s.owner) { s.running = true; s.nextAt = 0; return this.tick(); }
    else if (m.t === 'rebuy') { if (!(await this.rebuy(p))) return this.tell(ws, { t: 'err', text: '코인이 부족합니다. 내일 접속하면 코인을 더 받습니다.' }); }
    else if (m.t === 'leave') { for (const w of this.sockets(id)) this.end(w, 'left'); this.drop(id); }
    else if (m.t === 'kick' && id === s.owner && m.id !== id) {
      s.banned.push(String(m.id));
      for (const w of this.sockets(m.id)) this.end(w, 'kicked');
      this.drop(m.id);
    } else return;
    await this.commit();
  }

  async join(ws, m) {
    const { s } = this;
    const user = m.sess ? await this.bank.auth(String(m.sess)) : null;
    if (s.coin && !user) return this.end(ws, 'login');
    const id = user ? user.id : await guestId(m.guest);
    if (!id) return this.end(ws, 'none');
    if (s.banned.includes(id)) return this.end(ws, 'kicked');
    let p = E.find(s.g, id);
    if (p?.left && !E.inPlay(s.g)) { this.pay(p); s.g.players = s.g.players.filter((x) => x !== p); p = null; }
    const free = (base) => { let name = base; for (let n = 2; s.g.players.some((x) => x !== p && x.name === name); n++) name = `${base} ${n}`; return name; };
    if (p) {
      p.left = false;
      if (user && p.name.split(' ')[0] !== user.name) { p.name = free(user.name); if (s.scores?.[id]) s.scores[id].name = p.name; } // 닉네임을 바꾸고 돌아온 사람
    } else {
      if (s.g.players.length >= E.MAX_PLAYERS) return this.end(ws, 'full');
      const tab = s.coin ? await this.take(id) : null;
      if (s.coin && !tab) return this.end(ws, 'poor');
      const base = user ? user.name : cleanName(m.name) || '손님';
      p = E.addPlayer(s.g, id, free(base));
      p.tab = tab;
    }
    p.offAt = 0;
    ws.serializeAttachment({ id, at: Date.now() });
    await this.commit();
  }

  // 관전: 자리에 앉지 않고 공개된 것만 본다
  async watch(ws, m) {
    const { s } = this;
    const user = m.sess ? await this.bank.auth(String(m.sess)) : null;
    if (s.banned.includes(user?.id ?? (await guestId(m.guest)))) return this.end(ws, 'kicked');
    ws.serializeAttachment({ id: null, watch: true, at: Date.now() });
    await this.commit();
  }

  // ---------- 점수표와 리플레이 ----------
  // 화면이 바뀔 때마다 공개된 상태를 한 장씩 남긴다. 버리는 중에는 남기지 않는다.
  film() {
    const { s } = this;
    const { g } = s;
    if (!s.rec || s.rec.no !== g.handNo || g.phase === 'discard') return;
    const key = [g.turnId, g.phase, g.board.length, g.runout].join();
    if (key === s.rec.key) return;
    s.rec.key = key;
    const news = Math.min(g.log.length, (g.notes || 0) - s.rec.notes);
    s.rec.notes = g.notes || 0;
    s.rec.frames.push({
      ph: g.phase, b: g.board.length, pot: g.phase === 'showdown' ? g.result.pot : E.potOf(g), t: g.turn, c: g.curBet, n: news ? g.log.slice(-news) : [],
      p: Object.fromEntries(g.players.filter((p) => p.inHand).map((p) => [p.id, [p.stack, p.bet, +p.folded, +p.allin, p.last]])),
    });
  }
  startRecord(before) {
    const { s } = this;
    s.rec = { no: s.g.handNo, before, key: '', notes: (s.g.notes || 0) - 1, frames: [] };
  }
  // 끝난 판을 저장하고 점수를 더한다. 판마다 한 번만 불린다.
  keepHand() {
    const { s } = this;
    const { g, rec } = s;
    if (!rec || rec.no !== g.handNo) return;
    this.film();
    const inHand = g.players.filter((p) => p.inHand);
    s.scores ??= {};
    for (const p of inHand) {
      const c = (s.scores[p.id] ??= { id: p.id, name: p.name, hands: 0, wins: 0, best: 0, net: 0 });
      const got = g.result.wins[p.id] || 0;
      c.hands++; if (got) c.wins++;
      c.best = Math.max(c.best, got); c.net += p.stack - rec.before[p.id];
    }
    this.ctx.storage.put('h' + rec.no, {
      no: rec.no, cfg: g.cfg, coin: s.coin, dealerSeat: g.dealerSeat, board: g.board, result: g.result, frames: rec.frames,
      players: inHand.map((p) => ({ id: p.id, name: p.name, seat: p.seat, cards: p.cards })),
    });
    this.ctx.storage.delete('h' + (rec.no - KEEP));
    const ids = Object.keys(g.result.wins);
    s.hands = [...(s.hands ?? []), { no: rec.no, pot: g.result.pot, who: ids.map((id) => E.find(g, id).name), how: g.result.hands[ids[0]]?.name ?? '' }].slice(-KEEP);
    s.rec = null;
  }
  // 내 패와 쇼다운에서 공개된 패만 보낸다
  async replay(ws, id, no) {
    const h = Number.isInteger(no) ? await this.ctx.storage.get('h' + no) : null;
    if (!h) return this.tell(ws, { t: 'err', text: '이 판은 더 이상 볼 수 없습니다.' });
    const players = h.players.map((p) => ({ ...p, cards: p.id === id || h.result.hands[p.id] ? p.cards : p.cards.map(() => null) }));
    this.tell(ws, { t: 'replay', r: { ...h, me: id, players } });
  }

  // ---------- 코인 ----------
  async take(id) {
    const { s } = this;
    const tab = hex(crypto.getRandomValues(new Uint8Array(12)));
    try { return (await this.bank.buyin(id, tab, s.code, s.g.cfg.stack)) ? tab : null; }
    catch (e) { s.debts.push({ seat: tab, amount: s.g.cfg.stack }); await this.save(); throw e; } // 빠져나갔을지 모르니 되돌린다
  }
  pay(p) { if (p.tab) { this.s.debts.push({ seat: p.tab, amount: p.stack }); p.tab = null; } }
  async rebuy(p) {
    const { s } = this;
    if (p.stack > 0 || (E.inPlay(s.g) && p.inHand)) return true;
    if (s.coin) {
      const tab = await this.take(p.id);
      if (!tab) return false;
      this.pay(p);
      p.tab = tab;
    }
    return E.rebuy(s.g, p.id);
  }
  drop(id) {
    const { s } = this;
    const p = E.find(s.g, id);
    if (!p || p.left) return;
    E.removePlayer(s.g, id);
    if (!s.g.players.includes(p)) this.pay(p); // 판에 끼어 있었다면 판이 끝난 뒤 commit에서 정산한다
    if (s.owner === id) s.owner = (s.g.players.find((x) => !x.left && !x.bot && this.online(x.id)) ?? s.g.players.find((x) => !x.left && !x.bot))?.id ?? id;
  }

  // ---------- 진행 ----------
  async tick() {
    const { s } = this;
    if (!s) return;
    const { g } = s;
    const now = Date.now();
    if (this.botTurn() && now >= s.botAt) this.playBots();
    else if (g.runout) { if (now >= s.stepAt) { E.step(g); s.stepAt = now + 1300; } }
    else if (g.phase === 'discard') { if (now >= s.deadline + 600) for (const p of g.players) E.autoDiscard(g, p); }
    else if (g.turn && now >= s.deadline + 600) {
      const p = E.find(g, g.turn);
      p.missed = (p.missed || 0) + 1;
      if (p.missed >= 2) p.sitOut = true; // 자리를 비운 사람 때문에 판이 늘어지지 않게
      E.act(g, p.id, E.legal(g, p.id).call ? 'fold' : 'check');
    }
    for (const p of [...g.players]) {
      if (p.left) continue;
      if (this.online(p.id)) p.offAt = 0;
      else if (!p.offAt) p.offAt = now;
      else if (now - p.offAt >= AWAY) this.drop(p.id);
    }
    if (!E.inPlay(g)) {
      this.closeHand();
      for (const p of g.players) { // 끊긴 사람은 쉬게 하고, 돌아오면 자동으로 다시 앉힌다
        if (p.offAt && !p.sitOut) p.sitOut = p.away = true;
        else if (!p.offAt && p.away) p.sitOut = p.away = false;
      }
      if (now >= s.nextAt && this.ready()) {
        for (const p of g.players) if (p.bot) E.rebuy(g, p.id); // 칩이 떨어진 봇은 다시 받는다
        const before = Object.fromEntries(g.players.map((p) => [p.id, p.stack]));
        if (E.startHand(g)) this.startRecord(before);
      }
    }
    await this.commit();
  }

  // 판이 끝난 직후 한 번: 다음 판 시각, 전적, 나간 사람 정산
  closeHand() {
    const { s } = this;
    const { g } = s;
    if (g.phase === 'showdown' && s.doneHand !== g.handNo) {
      s.doneHand = g.handNo;
      this.keepHand();
      s.nextAt = Date.now() + (s.level === 'tutor' ? 60000 : g.result.shown ? 8000 : 4000); // 튜토리얼은 읽고 직접 넘긴다
      if (s.coin) s.report = { hand: g.handNo, rows: g.players.filter((p) => p.inHand && p.tab).map((p) => ({ seat: p.tab, stack: p.stack, won: g.result.wins[p.id] || 0 })) };
    }
    if (!E.inPlay(g)) for (const p of g.players) if (p.left) this.pay(p);
  }

  async commit() {
    const { s } = this;
    const { g } = s;
    for (const p of g.players) if (!p.left) { if (this.online(p.id)) p.offAt = 0; else p.offAt ||= Date.now(); }
    this.closeHand();
    this.film();
    if (g.turnId !== s.lastTurn) {
      s.lastTurn = g.turnId;
      s.deadline = Date.now() + g.cfg.turnSec * 1000;
      s.stepAt = Date.now() + 1300;
      // 사람이 접은 판은 빨리 넘긴다
      const watching = !g.players.some((p) => !p.bot && p.inHand && !p.folded);
      s.botAt = Date.now() + (watching ? 350 : 900 + Math.random() * 1200);
    }
    await this.save();
    for (const w of this.ctx.getWebSockets()) {
      const { id, watch } = (w.readyState === 1 && w.deserializeAttachment()) || {};
      if (watch || (id && E.find(g, id))) this.tell(w, { t: 'state', v: this.view(id) });
    }
    if (s.report || s.debts.length) await this.flush();
    if (!g.players.some((p) => !p.left && !p.bot) && !E.inPlay(g) && !s.debts.length && Date.now() - s.born > 10 * 60000) {
      for (const w of this.ctx.getWebSockets()) if (w.readyState === 1) this.end(w, 'none');
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      this.s = null;
    }
  }
  // 전적을 먼저 적고 정산한다. 실패하면 남겨 두고 알람에서 다시 한다(두 번 해도 결과는 같다).
  async flush() {
    const { s } = this;
    try {
      if (s.report) { await this.bank.record(s.report.hand, s.report.rows); s.report = null; }
      while (s.debts.length) { await this.bank.settle(s.debts[0].seat, s.debts[0].amount); s.debts.shift(); }
    } catch (e) { console.error('정산 재시도 예정', e); }
    await this.save();
  }

  async save() {
    const { s } = this;
    const { g } = s;
    const now = Date.now();
    const at = [now + AWAY];
    if (s.debts.length || s.report) at.push(now + 10000);
    if (g.runout) at.push(s.stepAt);
    else if (g.turn || g.phase === 'discard') at.push(s.deadline + 700);
    else if (this.ready()) at.push(s.nextAt);
    if (this.botTurn()) at.push(s.botAt ?? 0);
    for (const p of g.players) if (p.offAt && !p.left) at.push(p.offAt + AWAY);
    await Promise.all([this.ctx.storage.put('s', s), this.ctx.storage.setAlarm(Math.max(now + 50, Math.min(...at)))]);
  }

  view(id) {
    const { s } = this;
    const { g } = s;
    const v = E.viewFor(g, id);
    const now = Date.now();
    Object.assign(v, {
      running: s.running, host: s.owner, coin: s.coin,
      left: g.turn || g.phase === 'discard' ? Math.max(0, s.deadline - now) : 0,
      level: s.level ?? null, watch: id === null, watchers: this.ctx.getWebSockets().filter((w) => w.readyState === 1 && w.deserializeAttachment()?.watch).length,
      next: g.phase === 'showdown' && this.ready() ? Math.max(0, s.nextAt - now) : 0,
    });
    for (const p of v.players) p.online = !E.find(g, p.id).offAt;
    return v;
  }
}
