// 방 진행. Host는 방장 브라우저에서 딜러 노릇을 하고, Guest는 방장에게 행동을 보내고 화면 상태를 받는다.
// 둘 다 화면 쪽에 같은 모양(onView, act, rebuy, sit, leave)으로 보인다.
import * as E from './engine.js';
import { Link, idOf, pairKey, every } from './net.js';

const OFFLINE = 20000;
const HOST_KEY = 'ht.host.';
export const cleanName = (s) => [...String(s ?? '').replace(/[\p{C}\s]+/gu, ' ').trim()].slice(0, 10).join('');

export function savedRoom(code) {
  for (const k of Object.keys(localStorage)) { // 이틀 지난 방은 치운다
    if (!k.startsWith(HOST_KEY)) continue;
    try { if (Date.now() - JSON.parse(localStorage.getItem(k)).at > 2 * 864e5) localStorage.removeItem(k); } catch { localStorage.removeItem(k); }
  }
  try { return JSON.parse(localStorage.getItem(HOST_KEY + code)); } catch { return null; }
}

export class Host {
  static async open({ code, me, name, cfg, saved, ui }) {
    const h = new Host();
    Object.assign(h, { code, me, ui, members: new Map(), isHost: true, links: 0 });
    if (saved) {
      Object.assign(h, { g: saved.g, running: saved.running, banned: saved.banned, nextAt: Date.now() + 4000, deadline: Date.now() + saved.g.cfg.turnSec * 1000 });
      for (const [id, m] of saved.members) h.members.set(id, { ...m, key: await pairKey(me, m.pub), seen: Date.now(), online: true });
    } else {
      Object.assign(h, { g: E.createGame(cfg), running: false, banned: [], nextAt: 0, deadline: 0 });
      E.addPlayer(h.g, me.id, name);
    }
    h.lastTurn = h.g.turnId;
    h.link = await Link.open(code, me, true, {
      keyFor: (id) => h.members.get(id)?.key,
      onMessage: (from, m, priv) => h.receive(from, m, priv),
      onStatus: (n) => { h.links = n; h.show(); },
    });
    h.stop = every(500, () => h.tick());
    h.commit();
    return h;
  }

  async receive(from, m, priv) {
    if (this.banned.includes(from)) return this.link.send(from, { t: 'kicked' });
    if (!m) return this.link.send(from, { t: 'who' });
    if (!priv) {
      if (m.t !== 'hello' || (await idOf(m.pub)) !== from || from === this.me.id) return;
      let mem = this.members.get(from);
      if (!mem) {
        const name = cleanName(m.name) || '손님';
        const taken = this.g.players.filter((p) => p.name === name || p.name.startsWith(name + ' ')).length;
        if (!E.find(this.g, from) && !E.addPlayer(this.g, from, taken ? `${name} ${taken + 1}` : name)) return this.link.send(from, { t: 'full' });
        E.addPlayer(this.g, from, name); // 나갔다 같은 판에 돌아온 경우 자리를 되살린다
        mem = { pub: m.pub, key: await pairKey(this.me, m.pub), last: 0 };
        this.members.set(from, mem);
      }
      mem.seen = Date.now(); mem.online = true;
      this.link.send(from, { t: 'host', pub: this.me.pub });
      return this.commit();
    }
    const mem = this.members.get(from);
    if (!mem || !(m.n > mem.last)) return; // 되풀이된 옛 메시지
    mem.last = m.n;
    mem.seen = Date.now();
    if (!mem.online) { mem.online = true; this.commit(); }
    if (m.t === 'ping') return m.rev === this.rev ? this.link.send(from, { t: 'pong' }, mem.key) : this.sendTo(from, mem);
    if (m.t === 'act') { if (!this.play(from, m)) this.sendTo(from, mem); }
    else if (m.t === 'rebuy') { if (E.rebuy(this.g, from)) this.commit(); }
    else if (m.t === 'sit') { E.setSitOut(this.g, from, m.on); this.commit(); }
    else if (m.t === 'leave') { this.members.delete(from); E.removePlayer(this.g, from); this.commit(); }
  }

  play(id, { type, amount, turnId }) {
    if (turnId !== this.g.turnId || !E.act(this.g, id, type, amount)) return false;
    const p = E.find(this.g, id);
    if (p) p.missed = 0;
    this.commit();
    return true;
  }

  // 화면용 상태. 공개 정보 + 그 사람 패만 들어간다.
  view(id) {
    const v = E.viewFor(this.g, id);
    v.running = this.running;
    v.left = this.g.turn ? Math.max(0, this.deadline - Date.now()) : 0;
    v.next = this.g.phase === 'showdown' && E.canStart(this.g) ? Math.max(0, this.nextAt - Date.now()) : 0;
    v.host = this.me.id;
    for (const p of v.players) p.online = p.id === this.me.id || !!this.members.get(p.id)?.online;
    return v;
  }
  sendTo(id, mem) { this.link.send(id, { t: 'state', rev: this.rev, ack: mem.last, v: this.view(id) }, mem.key); }
  show() { if (this.link) this.ui.onView(this.view(this.me.id), { links: this.links, hostOk: true }); }

  commit() {
    const { g } = this;
    if (g.turnId !== this.lastTurn) {
      this.lastTurn = g.turnId;
      this.deadline = Date.now() + g.cfg.turnSec * 1000;
      this.stepAt = Date.now() + 1300;
    }
    if (g.phase === 'showdown' && this.doneHand !== g.handNo) {
      this.doneHand = g.handNo;
      this.nextAt = Date.now() + (g.result.shown ? 8000 : 4000);
    }
    this.rev = Math.max(Date.now(), (this.rev || 0) + 1);
    const members = [...this.members].map(([id, m]) => [id, { pub: m.pub, last: m.last }]);
    localStorage.setItem(HOST_KEY + this.code, JSON.stringify({ at: Date.now(), g, running: this.running, banned: this.banned, members }));
    for (const [id, m] of this.members) this.sendTo(id, m);
    this.show();
  }

  tick() {
    const { g } = this;
    const now = Date.now();
    let changed = false;
    for (const [id, m] of this.members) {
      if (!m.online || now - m.seen < OFFLINE) continue;
      m.online = false; changed = true;
    }
    if (!E.inPlay(g)) for (const p of g.players) { // 끊긴 사람은 쉬게 하고, 돌아오면 자동으로 다시 앉힌다
      const off = p.id !== this.me.id && !this.members.get(p.id)?.online;
      if (off && !p.sitOut) { p.sitOut = p.away = true; changed = true; }
      else if (!off && p.away) { p.sitOut = p.away = false; changed = true; }
    }
    if (g.runout && now >= (this.stepAt || 0)) { E.step(g); this.stepAt = now + 1300; changed = true; }
    else if (g.turn && now > this.deadline + 700) {
      const p = E.find(g, g.turn);
      const l = E.legal(g, p.id);
      p.missed = (p.missed || 0) + 1;
      // 자리를 비운 사람 때문에 판이 늘어지지 않게 다음 판부터 쉬게 한다
      if (p.missed >= 2) p.sitOut = true;
      E.act(g, p.id, l.call ? 'fold' : 'check');
      changed = true;
    } else if (this.running && !E.inPlay(g) && now >= this.nextAt && E.startHand(g)) changed = true;
    if (changed) this.commit();
  }

  start() { this.running = true; this.nextAt = 0; this.tick(); }
  act(type, amount, turnId) { this.play(this.me.id, { type, amount, turnId }); }
  rebuy() { if (E.rebuy(this.g, this.me.id)) this.commit(); }
  sit(on) { E.setSitOut(this.g, this.me.id, on); this.commit(); }
  kick(id) {
    this.link.send(id, { t: 'kicked' });
    this.banned.push(id); this.members.delete(id);
    E.removePlayer(this.g, id); this.commit();
  }
  async leave() {
    this.stop();
    localStorage.removeItem(HOST_KEY + this.code);
    for (const [id, m] of this.members) this.link.send(id, { t: 'bye' }, m.key);
    await this.link.close();
  }
}

export class Guest {
  static async open({ code, me, name, ui }) {
    const c = new Guest();
    Object.assign(c, { code, me, name, ui, links: 0, key: null, rev: 0, n: 0, heard: Date.now(), pinned: null });
    c.link = await Link.open(code, me, false, {
      keyFor: (from) => (from === c.hostId ? c.key : null),
      onMessage: (from, m, priv) => c.receive(from, m, priv),
      onStatus: (n) => { const up = n > c.links; c.links = n; if (up) c.beat(); c.show(); },
    });
    c.stopBeat = every(4000, () => c.beat());
    return c;
  }
  // 방장과 짝이 맺어지기 전에는 인사를, 그 뒤에는 생존 신호를 보낸다
  beat() {
    if (!this.link) return;
    if (!this.key) this.link.send('host', { t: 'hello', pub: this.me.pub, name: this.name });
    else {
      this.tell({ t: 'ping', rev: this.rev });
      const a = this.pending;
      if (a && a.turnId === this.v?.turnId) this.tell(a); else this.pending = null;
    }
    this.show();
  }
  tell(m) { this.n = Math.max(Date.now(), this.n + 1); return this.link.send('host', { ...m, n: this.n }, this.key); }
  async receive(from, m, priv) {
    if (!m) return;
    if (!priv) {
      if (this.hostId && from !== this.hostId) return; // 처음 만난 방장만 믿는다
      if (m.t === 'host') {
        if ((await idOf(m.pub)) !== from) return;
        if (!this.key) { this.key = await pairKey(this.me, m.pub); this.hostId = from; this.rev = 0; this.beat(); }
      } else if (m.t === 'who') { this.key = null; this.beat(); }
      else if (m.t === 'full' || m.t === 'kicked') { this.ui.onEnd(m.t); this.close(); }
      return;
    }
    this.heard = Date.now();
    if (m.t === 'bye') { this.ui.onEnd('bye'); return this.close(); }
    if (m.t === 'state' && m.rev > this.rev) {
      this.rev = m.rev; this.n = Math.max(this.n, m.ack); this.v = m.v;
      if (this.pending?.turnId !== m.v.turnId) this.pending = null;
    }
    this.show();
  }
  show() {
    const info = { links: this.links, hostOk: Date.now() - this.heard < 15000 };
    if (this.v) this.ui.onView(this.v, info, this.rev); else this.ui.onWait(info);
  }
  act(type, amount, turnId) { 
    const a = this.pending = { t: 'act', type, amount, turnId };
    this.tell(a);
    // 중계는 전달을 보장하지 않는다. 반영이 안 보이면 다시 보낸다(방장은 turnId로 중복을 거른다)
    setTimeout(() => { if (this.pending === a) this.tell(a); }, 1500);
  }
  rebuy() { this.tell({ t: 'rebuy' }); }
  sit(on) { this.tell({ t: 'sit', on }); }
  close() { this.stopBeat?.(); this.link?.close(); }
  async leave() { this.stopBeat(); if (this.key) await this.tell({ t: 'leave' }); this.close(); }
}
