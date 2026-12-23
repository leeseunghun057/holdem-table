// 서버와의 통신. 계정·방 만들기는 HTTP, 게임은 방마다 WebSocket 하나.
const LOCAL = ['127.0.0.1', 'localhost'].includes(location.hostname);
const API = LOCAL ? 'http://127.0.0.1:8787' : 'https://holdem-table.leeseunghun057.workers.dev';

const worker = new Worker('./js/timer.js');
function every(ms, fn) {
  let last = Date.now();
  const h = () => { if (Date.now() - last >= ms) { last = Date.now(); fn(); } };
  worker.addEventListener('message', h);
  return () => worker.removeEventListener('message', h);
}

// ---------- 신원 ----------
const SESS = 'ht.sess';
export const session = { get: () => localStorage.getItem(SESS), set: (s) => (s ? localStorage.setItem(SESS, s) : localStorage.removeItem(SESS)) };
export function guestKey() {
  let k = localStorage.getItem('ht.guest');
  if (!k) {
    k = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('ht.guest', k);
  }
  return k;
}
export const cleanName = (s) => [...String(s ?? '').replace(/[\p{C}\s]+/gu, ' ').trim()].slice(0, 10).join('');
export const cleanCode = (s) => { const c = String(s).toUpperCase().replace(/[^A-Z0-9]/g, ''); return /^(\d{4}|[A-HJKMNP-Z2-9]{8})$/.test(c) ? c : null; };

// 실패해도 던지지 않고 { error }를 돌려준다
export async function api(path, body) {
  const s = session.get();
  try {
    const r = await fetch(API + path, {
      method: body ? 'POST' : 'GET',
      headers: { ...(body && { 'Content-Type': 'application/json' }), ...(s && { Authorization: 'Bearer ' + s }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
    return await r.json();
  } catch { return { error: '서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 해 주세요.', offline: true }; }
}

// ---------- 방 ----------
export class Room {
  constructor(code, name, ui, watch = false) {
    Object.assign(this, { code, name, ui, watch, v: null, up: false, closed: false, wait: 500 });
    this.stop = every(15000, () => this.beat());
    this.onWake = () => { if (!document.hidden && !this.closed) { this.wait = 500; if (this.ws) this.beat(); else this.open(); } };
    document.addEventListener('visibilitychange', this.onWake);
    addEventListener('online', this.onWake);
    this.open();
  }
  open() {
    clearTimeout(this.retry);
    const ws = this.ws = new WebSocket(`${API.replace('http', 'ws')}/room/${this.code}`);
    this.seen = Date.now();
    ws.onopen = () => this.send({ t: 'hello', sess: session.get(), guest: guestKey(), name: this.name, watch: this.watch });
    ws.onmessage = (e) => {
      if (ws !== this.ws) return;
      this.seen = Date.now();
      if (e.data === 'pong') return;
      const m = JSON.parse(e.data);
      if (m.t === 'state') {
        const back = !this.up;
        this.up = true; this.wait = 500; this.v = m.v;
        this.ui.onView(m.v, back);
      } else if (m.t === 'book') this.ui.onBook(m);
      else if (m.t === 'replay') this.ui.onReplay(m.r);
      else if (m.t === 'err') this.ui.onError(m.text);
      else if (m.t === 'end') { this.close(); this.ui.onEnd(m.why); }
    };
    ws.onclose = () => { if (ws === this.ws) this.lost(); };
  }
  lost() {
    this.ws = null; this.up = false;
    if (this.closed) return;
    this.ui.onDown();
    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.open(), this.wait);
    this.wait = Math.min(this.wait * 2, 10000);
  }
  beat() {
    if (!this.ws) return;
    if (Date.now() - this.seen > 35000) { const ws = this.ws; this.lost(); ws.close(); return; } // 끊겼는데 닫힘 신호가 안 온 소켓
    if (this.ws.readyState === 1) this.ws.send('ping');
  }
  send(m) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m)); }
  close() {
    this.closed = true;
    this.stop(); clearTimeout(this.retry);
    document.removeEventListener('visibilitychange', this.onWake);
    removeEventListener('online', this.onWake);
    this.ws?.close();
  }
}
