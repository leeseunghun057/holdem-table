// 계정과 코인 장부. 하나뿐인 Durable Object라 코인 증감이 서로 엇갈리지 않는다.
// 방에 가져간 코인은 seats에 따로 적는다. 정산은 그 줄을 지우면서 한 번만 일어난다.
import { DurableObject } from 'cloudflare:workers';
import { hex, sha } from './shared.js';

const START = 10000;
const DAILY = 2000;
const SESSION = 90 * 864e5;
const ROUNDS = 100000; // Workers가 허용하는 PBKDF2 최대 반복
const today = () => new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10); // 한국 날짜
const keyOf = (name) => name.normalize('NFC').trim().toLowerCase();
const NAME = /^[가-힣A-Za-z0-9_]{2,10}$/;

async function derive(pw, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: ROUNDS }, key, 256));
}
function same(a, b) { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
const random = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));

export class Bank extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, key TEXT UNIQUE, salt TEXT, hash TEXT, coins INTEGER, hands INTEGER DEFAULT 0, wins INTEGER DEFAULT 0, best INTEGER DEFAULT 0, daily TEXT, created INTEGER);
      CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, uid INTEGER, exp INTEGER);
      CREATE TABLE IF NOT EXISTS seats(seat TEXT PRIMARY KEY, uid INTEGER, room TEXT, amount INTEGER, hand INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS seats_uid ON seats(uid);
      CREATE TABLE IF NOT EXISTS friends(a INTEGER, b INTEGER, ok INTEGER DEFAULT 0, PRIMARY KEY(a, b));
      CREATE INDEX IF NOT EXISTS friends_b ON friends(b);
      CREATE TABLE IF NOT EXISTS limits(k TEXT PRIMARY KEY, n INTEGER, exp INTEGER);
      CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);`);
    // 닉네임은 나중에 생겼다. 비어 있으면 아이디가 곧 이름이다.
    if (!this.sql.exec('PRAGMA table_info(users)').toArray().some((c) => c.name === 'nick')) this.sql.exec('ALTER TABLE users ADD COLUMN nick TEXT; ALTER TABLE users ADD COLUMN nkey TEXT;');
    this.sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_nkey ON users(nkey)');
    this.sql.exec('INSERT OR IGNORE INTO meta VALUES(?, ?)', 'pepper', random(16));
    this.pepper = this.sql.exec('SELECT v FROM meta WHERE k = ?', 'pepper').one().v;
  }
  row(q, ...a) { return this.sql.exec(q, ...a).toArray()[0] ?? null; }

  // 아이디나 닉네임으로 찾는다. 둘을 통틀어 겹치지 않게 하므로 한 사람만 나온다.
  byName(name) { const k = keyOf(name); return this.row('SELECT * FROM users WHERE key = ? OR nkey = ?', k, k); }

  // 횟수 제한. IP는 되돌릴 수 없는 값으로만 잠깐 남긴다.
  async allow(kind, who, max, secs) {
    const k = kind + ':' + (await sha(this.pepper + who)).slice(0, 24);
    const now = Date.now();
    this.sql.exec('DELETE FROM limits WHERE exp < ?', now);
    this.sql.exec('INSERT INTO limits VALUES(?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = n + 1', k, now + secs * 1000);
    return this.row('SELECT n FROM limits WHERE k = ?', k).n <= max;
  }
  async tries(kind, who) {
    return this.row('SELECT n FROM limits WHERE k = ? AND exp > ?', kind + ':' + (await sha(this.pepper + who)).slice(0, 24), Date.now())?.n ?? 0;
  }

  async open(uid) {
    const s = random(32);
    this.sql.exec('DELETE FROM sessions WHERE exp < ?', Date.now());
    this.sql.exec('INSERT INTO sessions VALUES(?, ?, ?)', await sha(s), uid, Date.now() + SESSION);
    return s;
  }
  async user(sess) {
    if (!/^[0-9a-f]{64}$/.test(sess)) return null;
    return this.row('SELECT u.* FROM sessions s JOIN users u ON u.id = s.uid WHERE s.hash = ? AND s.exp > ?', await sha(sess), Date.now());
  }
  profile(id) {
    const u = this.row('SELECT * FROM users WHERE id = ?', id);
    const seats = this.sql.exec('SELECT room, amount FROM seats WHERE uid = ?', id).toArray();
    return { name: u.nick ?? u.name, id: u.name, coins: u.coins, hands: u.hands, wins: u.wins, best: u.best, seats, asks: this.links(id).filter((f) => !f.ok && !f.mine).length };
  }

  async signup(name, pw, ip) {
    name = name.normalize('NFC').trim();
    if (!NAME.test(name)) return { error: '아이디는 한글·영문·숫자 2~10자로 적어 주세요.' };
    if (pw.length < 8 || pw.length > 72) return { error: '비밀번호는 8자 이상으로 적어 주세요.' };
    if (!(await this.allow('try', ip, 40, 900))) return { error: '시도가 너무 많습니다. 15분 뒤에 다시 해 주세요.' };
    const key = keyOf(name);
    if (this.byName(name)) return { error: '이미 있는 아이디입니다.' };
    if (!(await this.allow('signup', ip, this.env.DEV === '1' ? 1000 : 10, 86400))) return { error: '오늘은 계정을 더 만들 수 없습니다.' };
    const salt = random(16);
    const hash = await derive(pw, salt);
    if (this.byName(name)) return { error: '이미 있는 아이디입니다.' };
    this.sql.exec('INSERT INTO users(name, key, salt, hash, coins, daily, created) VALUES(?, ?, ?, ?, ?, ?, ?)', name, key, salt, hash, START, today(), Date.now());
    const { id } = this.row('SELECT id FROM users WHERE key = ?', key);
    return { sess: await this.open(id), me: this.profile(id), bonus: START };
  }

  async check(u, pw, ip) {
    if (!(await this.allow('try', ip, 40, 900))) return '시도가 너무 많습니다. 15분 뒤에 다시 해 주세요.';
    if (u && !(await this.allow('user', String(u.id), 10, 900))) return '시도가 너무 많습니다. 15분 뒤에 다시 해 주세요.';
    const hash = await derive(pw.slice(0, 72), u?.salt ?? 'none');
    if (!u || !same(hash, u.hash)) return '아이디나 비밀번호가 맞지 않습니다.';
    this.sql.exec('DELETE FROM limits WHERE k = ?', 'user:' + (await sha(this.pepper + u.id)).slice(0, 24));
    return null;
  }
  async login(name, pw, ip) {
    const u = this.byName(name);
    const error = await this.check(u, pw, ip);
    if (error) return { error };
    const sess = await this.open(u.id);
    return { sess, ...(await this.me(sess)) };
  }
  // 하루 첫 접속이면 코인을 준다
  async me(sess) {
    const u = await this.user(sess);
    if (!u) return { me: null };
    let bonus = 0;
    if (u.daily !== today()) {
      bonus = DAILY;
      this.sql.exec('UPDATE users SET coins = coins + ?, daily = ? WHERE id = ?', bonus, today(), u.id);
    }
    return { me: this.profile(u.id), bonus };
  }
  async rename(sess, nick) {
    const u = await this.user(sess);
    if (!u) return { error: '다시 로그인해 주세요.' };
    nick = nick.normalize('NFC').trim();
    if (!NAME.test(nick)) return { error: '닉네임은 한글·영문·숫자 2~10자로 적어 주세요.' };
    if (nick === (u.nick ?? u.name)) return { error: '지금 쓰는 닉네임입니다.' };
    if (!(await this.allow('nick', String(u.id), 10, 86400))) return { error: '닉네임은 하루에 10번까지 바꿀 수 있습니다.' };
    const t = this.byName(nick);
    if (t && t.id !== u.id) return { error: '이미 누가 쓰고 있는 이름입니다.' };
    this.sql.exec('UPDATE users SET nick = ?, nkey = ? WHERE id = ?', nick, keyOf(nick), u.id);
    return { me: this.profile(u.id) };
  }
  async logout(sess) { this.sql.exec('DELETE FROM sessions WHERE hash = ?', await sha(sess)); return {}; }
  async changePw(sess, pw, next, ip) {
    const u = await this.user(sess);
    if (!u) return { error: '다시 로그인해 주세요.' };
    if (next.length < 8 || next.length > 72) return { error: '비밀번호는 8자 이상으로 적어 주세요.' };
    const error = await this.check(u, pw, ip);
    if (error) return { error };
    const salt = random(16);
    this.sql.exec('UPDATE users SET salt = ?, hash = ? WHERE id = ?', salt, await derive(next, salt), u.id);
    this.sql.exec('DELETE FROM sessions WHERE uid = ?', u.id); // 다른 기기는 모두 로그아웃
    return { sess: await this.open(u.id) };
  }
  async remove(sess, pw, ip) {
    const u = await this.user(sess);
    if (!u) return { error: '다시 로그인해 주세요.' };
    const error = await this.check(u, pw, ip);
    if (error) return { error };
    if (this.row('SELECT 1 FROM seats WHERE uid = ?', u.id)) return { error: '앉아 있는 방에서 나온 뒤에 지울 수 있습니다.' };
    this.sql.exec('DELETE FROM sessions WHERE uid = ?', u.id);
    this.sql.exec('DELETE FROM friends WHERE a = ? OR b = ?', u.id, u.id);
    this.sql.exec('DELETE FROM users WHERE id = ?', u.id);
    return {};
  }
  rank() {
    return { rank: this.sql.exec(`SELECT COALESCE(nick, name) AS name, hands, wins, coins + COALESCE((SELECT SUM(amount) FROM seats WHERE uid = users.id), 0) AS coins
      FROM users ORDER BY coins + COALESCE((SELECT SUM(amount) FROM seats WHERE uid = users.id), 0) DESC, id LIMIT 20`).toArray() };
  }

  // ---------- 친구 ----------
  // 한 쌍에 한 줄: a가 신청하고 b가 받는다. ok가 1이면 친구다.
  links(id) {
    return this.sql.exec(`SELECT u.id, COALESCE(u.nick, u.name) AS name, u.coins, f.ok, f.a = ? AS mine, (SELECT room FROM seats WHERE uid = u.id LIMIT 1) AS room
      FROM friends f JOIN users u ON u.id = CASE WHEN f.a = ? THEN f.b ELSE f.a END WHERE f.a = ? OR f.b = ? ORDER BY u.key`, id, id, id, id).toArray();
  }
  // 있는 방과 코인은 서로 친구가 된 사람에게만 보인다
  async friends(sess) {
    const u = await this.user(sess);
    if (!u) return { error: '다시 로그인해 주세요.' };
    const all = this.links(u.id);
    return {
      friends: all.filter((f) => f.ok).map(({ name, coins, room }) => ({ name, coins, room })),
      asks: all.filter((f) => !f.ok && !f.mine).map((f) => f.name),
      sent: all.filter((f) => !f.ok && f.mine).map((f) => f.name),
    };
  }
  async addFriend(sess, name) {
    const u = await this.user(sess);
    if (!u) return { error: '다시 로그인해 주세요.' };
    if (!(await this.allow('friend', String(u.id), 60, 3600))) return { error: '신청이 너무 많습니다. 잠시 뒤에 다시 해 주세요.' };
    const t = this.byName(name);
    if (!t) return { error: '없는 아이디입니다.' };
    if (t.id === u.id) return { error: '내 아이디입니다.' };
    const mine = this.links(u.id);
    const old = mine.find((f) => f.id === t.id);
    if (old?.ok) return { error: '이미 친구입니다.' };
    if (old?.mine) return { error: '이미 신청했습니다. 상대가 수락하면 친구가 됩니다.' };
    if (old) { this.sql.exec('UPDATE friends SET ok = 1 WHERE a = ? AND b = ?', t.id, u.id); return { name: t.nick ?? t.name, ok: true }; }
    if (mine.length >= 100 || this.links(t.id).length >= 100) return { error: '친구와 신청은 100명까지입니다.' };
    this.sql.exec('INSERT INTO friends(a, b) VALUES(?, ?)', u.id, t.id);
    return { name: t.nick ?? t.name, ok: false };
  }
  // 삭제, 거절, 신청 취소가 모두 같은 일이다
  async dropFriend(sess, name) {
    const u = await this.user(sess);
    if (!u) return { error: '다시 로그인해 주세요.' };
    const t = this.byName(name);
    if (t) this.sql.exec('DELETE FROM friends WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)', u.id, t.id, t.id, u.id);
    return {};
  }

  // ---------- 방(Room)만 부른다 ----------
  async auth(sess) { const u = await this.user(sess); return u && { id: 'u' + u.id, name: u.nick ?? u.name, coins: u.coins }; }
  buyin(uid, seat, room, amount) {
    const id = +uid.slice(1);
    if (this.row('SELECT 1 FROM seats WHERE seat = ?', seat)) return true; // 같은 요청이 두 번 온 경우
    const u = this.row('SELECT coins FROM users WHERE id = ?', id);
    if (!u || u.coins < amount) return false;
    this.sql.exec('UPDATE users SET coins = coins - ? WHERE id = ?', amount, id);
    this.sql.exec('INSERT INTO seats(seat, uid, room, amount) VALUES(?, ?, ?, ?)', seat, id, room, amount);
    return true;
  }
  settle(seat, amount) {
    const s = this.row('SELECT uid FROM seats WHERE seat = ?', seat);
    if (!s) return; // 이미 정산됨
    this.sql.exec('DELETE FROM seats WHERE seat = ?', seat);
    this.sql.exec('UPDATE users SET coins = coins + ? WHERE id = ?', amount, s.uid);
  }
  // 판이 끝날 때마다 자리의 코인과 전적을 적는다
  record(hand, rows) {
    for (const r of rows) {
      const s = this.row('SELECT uid, hand FROM seats WHERE seat = ?', r.seat);
      if (!s || s.hand >= hand) continue;
      this.sql.exec('UPDATE seats SET amount = ?, hand = ? WHERE seat = ?', r.stack, hand, r.seat);
      this.sql.exec('UPDATE users SET hands = hands + 1, wins = wins + ?, best = MAX(best, ?) WHERE id = ?', r.won > 0 ? 1 : 0, r.won, s.uid);
    }
  }
}
