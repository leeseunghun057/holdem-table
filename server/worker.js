// 입구. 요청을 계정(Bank)과 방(Room)으로 나눠 보낸다.
import { Bank } from './bank.js';
import { Room } from './room.js';
import { guestId, cleanName, STACKS, BLINDS, TURNS } from './shared.js';
export { Bank, Room };

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newCode() {
  let s = '';
  while (s.length < 8) { const v = crypto.getRandomValues(new Uint8Array(1))[0]; if (v < 248) s += ALPHABET[v % 31]; }
  return s;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    const ok = origin === env.ORIGIN || (env.DEV === '1' && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin));
    const cors = { 'Access-Control-Allow-Origin': ok ? origin : env.ORIGIN, 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Max-Age': '86400', Vary: 'Origin', 'Cache-Control': 'no-store' };
    const json = (data, status = data?.error ? 400 : 200) => Response.json(data, { status, headers: cors });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!ok) return json({ error: '허용되지 않은 주소입니다.' }, 403);

    const bank = env.BANK.get(env.BANK.idFromName('main'));
    const room = url.pathname.match(/^\/(?:api\/rooms|room)\/([A-HJKMNP-Z2-9]{8})$/);
    try {
      if (room) {
        const stub = env.ROOM.get(env.ROOM.idFromName(room[1]));
        if (url.pathname.startsWith('/api/')) return json(await stub.info());
        if (req.headers.get('Upgrade') !== 'websocket') return json({ error: '잘못된 요청입니다.' }, 426);
        return stub.fetch(req);
      }
      if (req.method === 'GET' && url.pathname === '/api/rank') return json(await bank.rank());
      if (req.method !== 'POST') return json({ error: '없는 주소입니다.' }, 404);

      const text = await req.text();
      if (text.length > 2000) return json({ error: '요청이 너무 큽니다.' }, 413);
      const body = JSON.parse(text || '{}');
      const sess = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
      const ip = req.headers.get('CF-Connecting-IP') || 'local';
      switch (url.pathname) {
        case '/api/signup': return json(await bank.signup(String(body.name ?? ''), String(body.pw ?? ''), ip));
        case '/api/login': return json(await bank.login(String(body.name ?? ''), String(body.pw ?? ''), ip));
        case '/api/me': return json(await bank.me(sess));
        case '/api/logout': return json(await bank.logout(sess));
        case '/api/password': return json(await bank.changePw(sess, String(body.pw ?? ''), String(body.next ?? ''), ip));
        case '/api/delete': return json(await bank.remove(sess, String(body.pw ?? ''), ip));
        case '/api/friends': return json(await bank.friends(sess));
        case '/api/friends/add': return json(await bank.addFriend(sess, String(body.name ?? '')));
        case '/api/friends/drop': return json(await bank.dropFriend(sess, String(body.name ?? '')));
        case '/api/rooms': {
          const stack = +body.stack, blinds = String(body.blinds), turnSec = +body.turnSec, coin = !!body.coin, pineapple = body.pineapple === true;
          if (!STACKS.includes(stack) || !BLINDS.includes(blinds) || !TURNS.includes(turnSec)) return json({ error: '방 설정이 올바르지 않습니다.' });
          const [sb, bb] = blinds.split('/').map(Number);
          if (bb * 20 > stack) return json({ error: '시작 칩은 큰 블라인드의 20배 이상이어야 합니다.' });
          const user = sess ? await bank.auth(sess) : null;
          if (coin && !user) return json({ error: '코인 방은 로그인해야 만들 수 있습니다.' }, 401);
          if (coin && user.coins < stack) return json({ error: '코인이 부족합니다.' });
          if (!user && !cleanName(body.name)) return json({ error: '이름을 적어 주세요.' });
          if (!(await bank.allow('room', ip, 60, 3600))) return json({ error: '방을 너무 많이 만들었습니다. 잠시 뒤에 다시 해 주세요.' }, 429);
          const owner = user ? user.id : await guestId(body.guest);
          if (!owner) return json({ error: '잘못된 요청입니다.' });
          const code = newCode();
          await env.ROOM.get(env.ROOM.idFromName(code)).init(code, { stack, sb, bb, turnSec, pineapple }, coin, owner);
          return json({ code });
        }
        default: return json({ error: '없는 주소입니다.' }, 404);
      }
    } catch (e) {
      if (e instanceof SyntaxError) return json({ error: '잘못된 요청입니다.' });
      console.error(e);
      return json({ error: '서버에 문제가 생겼습니다. 잠시 뒤에 다시 해 주세요.' }, 500);
    }
  },
};
