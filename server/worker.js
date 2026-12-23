// 입구. 요청을 계정(Bank)과 방(Room)으로 나눠 보낸다.
import { Bank } from './bank.js';
import { Room } from './room.js';
import { LEVELS } from '../js/bot.js';
import { guestId, cleanName, STACKS, BLINDS, TURNS } from './shared.js';
export { Bank, Room };

const newCode = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0');
// 숫자 4자리는 마구 넣어 볼 수 있으니, 없는 방을 자주 찾은 사람은 잠시 막는다
const MISSES = 30;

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
    const room = url.pathname.match(/^\/(?:api\/rooms|room)\/(\d{4}|[A-HJKMNP-Z2-9]{8})$/); // 8자리는 2026-12-23 이전에 만든 방
    const ip = env.DEV === '1' ? req.headers.get('X-Test-IP') || 'dev' : req.headers.get('CF-Connecting-IP') || 'local';
    try {
      if (room) {
        if ((await bank.tries('miss', ip)) >= MISSES) return json({ error: '없는 방을 너무 많이 찾았습니다. 10분 뒤에 다시 해 주세요.' }, 429);
        const stub = env.ROOM.get(env.ROOM.idFromName(room[1]));
        const info = await stub.info();
        if (!info.ok) await bank.allow('miss', ip, MISSES, 600);
        if (url.pathname.startsWith('/api/')) return json(info);
        if (req.headers.get('Upgrade') !== 'websocket') return json({ error: '잘못된 요청입니다.' }, 426);
        return stub.fetch(req);
      }
      if (req.method === 'GET' && url.pathname === '/api/rank') return json(await bank.rank());
      if (req.method !== 'POST') return json({ error: '없는 주소입니다.' }, 404);

      const text = await req.text();
      if (text.length > 2000) return json({ error: '요청이 너무 큽니다.' }, 413);
      const body = JSON.parse(text || '{}');
      const sess = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
      switch (url.pathname) {
        case '/api/signup': return json(await bank.signup(String(body.name ?? ''), String(body.pw ?? ''), ip));
        case '/api/login': return json(await bank.login(String(body.name ?? ''), String(body.pw ?? ''), ip));
        case '/api/me': return json(await bank.me(sess));
        case '/api/logout': return json(await bank.logout(sess));
        case '/api/password': return json(await bank.changePw(sess, String(body.pw ?? ''), String(body.next ?? ''), ip));
        case '/api/nick': return json(await bank.rename(sess, String(body.nick ?? '')));
        case '/api/delete': return json(await bank.remove(sess, String(body.pw ?? ''), ip));
        case '/api/friends': return json(await bank.friends(sess));
        case '/api/friends/add': return json(await bank.addFriend(sess, String(body.name ?? '')));
        case '/api/friends/drop': return json(await bank.dropFriend(sess, String(body.name ?? '')));
        case '/api/rooms': {
          const stack = +body.stack, blinds = String(body.blinds), turnSec = +body.turnSec, coin = !!body.coin, pineapple = body.pineapple === true, bots = coin ? 0 : +(body.bots ?? 0);
          if (!Number.isInteger(bots) || bots < 0 || bots > 7) return json({ error: '봇은 1~7명까지입니다.' });
          if (!STACKS.includes(stack) || !BLINDS.includes(blinds) || !TURNS.includes(turnSec)) return json({ error: '방 설정이 올바르지 않습니다.' });
          const level = String(body.level ?? 'normal');
          if (!Object.hasOwn(LEVELS, level)) return json({ error: '방 설정이 올바르지 않습니다.' });
          const [sb, bb] = blinds.split('/').map(Number);
          if (bb * 20 > stack) return json({ error: '시작 칩은 큰 블라인드의 20배 이상이어야 합니다.' });
          const user = sess ? await bank.auth(sess) : null;
          if (coin && !user) return json({ error: '코인 방은 로그인해야 만들 수 있습니다.' }, 401);
          if (coin && user.coins < stack) return json({ error: '코인이 부족합니다.' });
          if (!user && !cleanName(body.name)) return json({ error: '이름을 적어 주세요.' });
          if (!(await bank.allow('room', ip, 60, 3600))) return json({ error: '방을 너무 많이 만들었습니다. 잠시 뒤에 다시 해 주세요.' }, 429);
          const owner = user ? user.id : await guestId(body.guest);
          if (!owner) return json({ error: '잘못된 요청입니다.' });
          for (let i = 0; i < 40; i++) { // 쓰고 있는 번호면 다시 뽑는다
            const code = newCode();
            if (await env.ROOM.get(env.ROOM.idFromName(code)).init(code, { stack, sb, bb, turnSec: bots && level === 'tutor' ? 300 : turnSec, pineapple }, coin, owner, bots, level)) return json({ code });
          }
          return json({ error: '지금은 열린 방이 너무 많습니다. 잠시 뒤에 다시 해 주세요.' }, 503);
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
