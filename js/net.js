// 통신. 서버가 없으므로 공개 MQTT 중계 여러 곳에 동시에 붙어 같은 메시지를 보내고, 받는 쪽이 중복을 버린다.
// 중계에는 암호문만 지나간다: 방 열쇠(방 코드에서 유도)와 두 사람만의 열쇠(ECDH)를 쓴다.

export const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt', 'wss://test.mosquitto.org:8081/mqtt'];
const PREFIX = 'holdem-table/v1/';
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

// ---------- 백그라운드 탭에서도 느려지지 않는 시계 ----------
const worker = new Worker('./js/timer.js');
export function every(ms, fn) {
  let last = 0;
  const h = () => { const now = Date.now(); if (now - last >= ms) { last = now; fn(); } };
  worker.addEventListener('message', h);
  return () => worker.removeEventListener('message', h);
}

// ---------- 최소 MQTT 3.1.1 클라이언트 (QoS 0) ----------
const str = (s) => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
function packet(head, body) {
  const len = [];
  let n = body.length;
  do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 128; len.push(b); } while (n);
  const out = new Uint8Array(1 + len.length + body.length);
  out[0] = head; out.set(len, 1); out.set(body, 1 + len.length);
  return out;
}

class Mqtt {
  constructor(url, topic, onMessage, onStatus) {
    Object.assign(this, { url, topic, onMessage, onStatus, ready: false, closed: false, wait: 1000, seen: 0, opened: 0 });
    this.stop = every(10000, () => this.beat());
    this.open();
  }
  open() {
    if (this.closed) return;
    clearTimeout(this.retry);
    const ws = this.ws = new WebSocket(this.url, 'mqtt');
    ws.binaryType = 'arraybuffer';
    this.buf = new Uint8Array(0);
    this.opened = this.seen = Date.now();
    ws.onopen = () => ws.send(packet(0x10, [...str('MQTT'), 4, 2, 0, 45, ...str('ht' + b64(crypto.getRandomValues(new Uint8Array(12))))]));
    ws.onmessage = (e) => { if (ws === this.ws) this.feed(new Uint8Array(e.data)); };
    ws.onclose = () => { if (ws === this.ws) this.lost(); };
    ws.onerror = () => {};
  }
  lost() {
    this.ws = null;
    if (this.ready) { this.ready = false; this.onStatus(); }
    if (this.closed) return;
    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.open(), this.wait);
    this.wait = Math.min(this.wait * 2, 30000);
  }
  drop() { const ws = this.ws; this.ws = null; try { ws?.close(); } catch { /* 이미 닫힘 */ } this.lost(); }
  beat() {
    if (!this.ws) return;
    if (Date.now() - this.seen > 25000) return this.drop(); // 끊겼는데 닫힘 신호가 안 온 소켓
    if (this.ready) this.ws.send(new Uint8Array([0xc0, 0]));
  }
  wake() { this.wait = 1000; if (!this.ws) this.open(); else this.beat(); }
  feed(chunk) {
    this.seen = Date.now();
    const joined = new Uint8Array(this.buf.length + chunk.length);
    joined.set(this.buf); joined.set(chunk, this.buf.length);
    this.buf = joined;
    for (;;) {
      let i = 1, len = 0, mul = 1, b;
      do { if (i >= this.buf.length) return; b = this.buf[i++]; len += (b & 127) * mul; mul *= 128; } while (b & 128);
      if (this.buf.length < i + len) return;
      const type = this.buf[0] >> 4, qos = (this.buf[0] >> 1) & 3, body = this.buf.slice(i, i + len);
      this.buf = this.buf.slice(i + len);
      if (type === 2) {
        if (body[1] !== 0) return this.drop();
        this.ws.send(packet(0x82, [0, 1, ...str(this.topic), 0]));
      } else if (type === 9) { this.ready = true; this.wait = 1000; this.onStatus(); }
      else if (type === 3) this.onMessage(body.slice(2 + (body[0] << 8) + body[1] + (qos ? 2 : 0)));
    }
  }
  publish(topic, payload) { if (this.ready) this.ws.send(packet(0x30, [...str(topic), ...payload])); }
  close() { this.closed = true; this.stop(); clearTimeout(this.retry); const ws = this.ws; this.ws = null; ws?.close(); }
}

// ---------- 신원과 열쇠 ----------
const EC = { name: 'ECDH', namedCurve: 'P-256' };
export async function loadIdentity(slot = 'ht.id') {
  let jwk = null;
  try { jwk = JSON.parse(localStorage.getItem(slot)); } catch { /* 새로 만든다 */ }
  if (!jwk) {
    const pair = await crypto.subtle.generateKey(EC, true, ['deriveKey']);
    jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    localStorage.setItem(slot, JSON.stringify(jwk));
  }
  const priv = await crypto.subtle.importKey('jwk', jwk, EC, false, ['deriveKey']);
  const pub = b64(new Uint8Array([4, ...unb64(jwk.x), ...unb64(jwk.y)]));
  return { id: await idOf(pub), pub, priv };
}
export async function idOf(pub) { return b64(await crypto.subtle.digest('SHA-256', unb64(pub))).slice(0, 12); }
export async function pairKey(me, pub) {
  const other = await crypto.subtle.importKey('raw', unb64(pub), EC, false, []);
  return crypto.subtle.deriveKey({ name: 'ECDH', public: other }, me.priv, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function newCode() {
  let s = '';
  while (s.length < 8) { const v = crypto.getRandomValues(new Uint8Array(1))[0]; if (v < 248) s += ALPHABET[v % 31]; }
  return s;
}
export const cleanCode = (s) => { const c = String(s).toUpperCase().replace(/[^A-Z0-9]/g, ''); return /^[A-HJKMNP-Z2-9]{8}$/.test(c) ? c : null; };

async function roomKeys(code) {
  const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(PREFIX), iterations: 200000 }, base, 512));
  return { topic: PREFIX + b64(bits.slice(32, 48)), key: await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']) };
}

// ---------- 방 연결 ----------
// 메시지 = [열쇠 종류 1][보낸 사람 12][IV 12][암호문]
export class Link {
  // keyFor(id): 그 사람과의 열쇠. onMessage(from, obj, isPrivate)
  static async open(code, me, isHost, { keyFor, onMessage, onStatus }) {
    const l = new Link();
    const room = await roomKeys(code);
    Object.assign(l, { me, room, keyFor, onMessage, seen: new Set(), inQ: Promise.resolve(), outQ: Promise.resolve() });
    l.inbox = `${room.topic}/${isHost ? 'host' : me.id}`;
    l.socks = BROKERS.map((u) => new Mqtt(u, l.inbox, (m) => l.receive(m), () => onStatus?.(l.count())));
    l.onVisible = () => { if (!document.hidden) l.wake(); };
    document.addEventListener('visibilitychange', l.onVisible);
    addEventListener('online', l.onVisible);
    return l;
  }
  count() { return this.socks?.filter((s) => s.ready).length ?? 0; }
  wake() { this.socks.forEach((s) => s.wake()); }
  receive(m) {
    if (m.length < 42 || m.length > 65536) return;
    const mark = b64(m.slice(13, 25));
    if (this.seen.has(mark)) return;
    this.seen.add(mark);
    if (this.seen.size > 3000) this.seen.delete(this.seen.values().next().value);
    this.inQ = this.inQ.then(async () => {
      const from = dec.decode(m.slice(1, 13));
      const key = m[0] ? this.keyFor(from) : this.room.key;
      if (!key) return this.onMessage(from, null, true);
      const aad = new Uint8Array([...m.slice(0, 13), ...enc.encode(this.inbox)]);
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: m.slice(13, 25), additionalData: aad }, key, m.slice(25));
      await this.onMessage(from, JSON.parse(dec.decode(plain)), !!m[0]);
    }).catch((e) => console.debug('버린 메시지', e.name));
  }
  // to: 'host' 또는 참가자 id. key가 없으면 방 열쇠로 보낸다.
  send(to, obj, key) {
    const body = enc.encode(JSON.stringify(obj));
    this.outQ = this.outQ.then(async () => {
      const topic = `${this.room.topic}/${to}`;
      const head = new Uint8Array([key ? 1 : 0, ...enc.encode(this.me.id)]);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new Uint8Array([...head, ...enc.encode(topic)]) }, key || this.room.key, body);
      const msg = new Uint8Array([...head, ...iv, ...new Uint8Array(ct)]);
      this.socks.forEach((s) => s.publish(topic, msg));
    }).catch((e) => console.warn('보내기 실패', e));
    return this.outQ;
  }
  close() {
    document.removeEventListener('visibilitychange', this.onVisible);
    removeEventListener('online', this.onVisible);
    return this.outQ.then(() => setTimeout(() => this.socks.forEach((s) => s.close()), 300));
  }
}
