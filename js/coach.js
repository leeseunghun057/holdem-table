// 튜토리얼 조언. 화면에 보이는 정보만으로 지금 상황, 추천 행동, 이유를 쉬운 말로 만든다.
import { evaluate, HAND_NAMES } from './engine.js';
import { chooseDiscard, equity } from './bot.js';

const won = (n) => n.toLocaleString('ko-KR');
// 받침에 맞는 조사를 붙인다. 숫자는 읽는 소리로, 모르는 글자는 받침이 없는 것으로 본다.
export function josa(word, withEnd, without) {
  const c = word.at(-1), k = c.charCodeAt(0) - 0xac00;
  const last = k >= 0 && k < 11172 ? k % 28 : '013678'.includes(c) ? (c === '1' || c === '7' || c === '8' ? 8 : 1) : 0;
  return word + (last && !(withEnd === '으로' && last === 8) ? withEnd : without);
}
const NUM = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const SUIT = ['♠', '♥', '♦', '♣'];
export const cardName = (c) => SUIT[c & 3] + '\uFE0E' + NUM[c >> 2];
const pct = (x) => `${Math.round(x * 100)}%`;
const OPEN = { flop: '가운데에 카드 3장이 열렸습니다.', turn: '네 번째 카드가 열렸습니다.', river: '마지막 카드까지 열렸습니다.' };
const MEANS = {
  폴드: '이번 판을 포기했습니다. 이미 낸 칩은 돌려받지 못합니다.', 체크: '칩을 내지 않고 차례를 넘겼습니다.', 콜: '앞사람이 건 만큼 따라 냈습니다.',
  벳: '칩을 걸었습니다. 계속하려면 같은 만큼 내야 합니다.', 레이즈: '판돈을 올렸습니다. 계속하려면 올린 만큼 더 내야 합니다.', 올인: '가진 칩을 모두 걸었습니다.',
};

// { tip: 추천 행동(없으면 빈 값), text: 설명, move } 를 돌려준다
export function coach(v, rand = Math.random) {
  const me = v.players.find((p) => p.id === v.me);
  if (v.phase === 'idle') return { tip: '', text: '곧 카드를 나눕니다.' };
  if (v.phase === 'discard') {
    if (me.cards.length !== 3 || me.folded) return { tip: '', text: '봇이 버릴 카드를 고르고 있습니다.' };
    const c = chooseDiscard(me.cards), rest = me.cards.filter((x) => x !== c);
    const why = rest[0] >> 2 === rest[1] >> 2 ? '같은 숫자 두 장이 가장 강합니다.' : '높은 카드, 같은 무늬, 이어진 숫자를 남기는 것이 좋습니다.';
    return { tip: `${cardName(c)} 버리기`, text: why, move: { type: 'discard', card: c } };
  }
  if (v.phase === 'showdown') return { tip: '', text: ending(v, me) };
  if (me.folded) return { tip: '', text: '이번 판은 접었습니다. 봇들이 어떻게 하는지 지켜보세요.' };
  if (v.runout) return { tip: '', text: '더 걸 칩이 없어 남은 카드를 모두 엽니다.' };
  if (!v.legal) {
    const talk = [...v.log].reverse().find((t) => !t.startsWith('—'));
    const last = v.players.find((p) => p !== me && talk?.startsWith(p.name + ' ') && MEANS[p.last]);
    return { tip: '', text: last ? `${last.name} ${last.last}: ${MEANS[last.last]}` : '다른 사람 차례입니다. 기다리세요.' };
  }
  return myTurn(v, me, rand);
}

function myTurn(v, me, rand) {
  const l = v.legal;
  const rivals = v.players.filter((p) => p !== me && p.inHand && !p.folded).length;
  const e = equity(me.cards, v.board, rivals, 400, rand);
  const fair = 1 / (rivals + 1);
  const strong = e > fair + (1 - fair) * 0.3;
  const pre = v.phase === 'preflop';
  const small = v.players.length === 2 ? me.seat === v.dealerSeat : me.last === 'SB';
  const start = !pre ? OPEN[v.phase]
    : me.last === 'BB' ? `빅 블라인드라서 ${josa(won(me.bet), '을', '를')} 먼저 냈습니다.`
      : small && me.last === 'SB' ? `스몰 블라인드라서 ${josa(won(me.bet), '을', '를')} 먼저 냈습니다.` : '내 카드 두 장만 보고 정할 때입니다.';
  const hand = v.board.length ? `내 패는 ${evaluate([...me.cards, ...v.board]).name}, ` : '';
  const chance = `${hand}이길 확률은 약 ${pct(e)}입니다.`;
  const bet = Math.max(l.min, Math.min(l.max, v.curBet + Math.round(((v.pot + l.call) * 0.5) / v.cfg.sb) * v.cfg.sb));
  const all = bet === l.max;
  if (!l.call) {
    if (strong && l.canRaise) return { tip: all ? '올인' : `벳 ${won(bet)}`, text: `${start} ${chance} 강한 편이니 팟의 절반쯤 걸어 판돈을 키워 보세요.`, move: { type: 'raise', amount: bet } };
    return { tip: '체크', text: `${start} ${chance} 강하지 않으니 칩을 내지 말고 넘기세요.`, move: { type: 'check' } };
  }
  const odds = l.call / (v.pot + l.call);
  if (strong && l.canRaise && (!all || e > 0.6)) return { tip: all ? '올인' : `레이즈 ${won(bet)}`, text: `${start} ${chance} 강한 편이니 올려서 더 받아 내세요.`, move: { type: 'raise', amount: bet } };
  const price = `${josa(won(l.call), '을', '를')} 내고 ${josa(won(v.pot), '을', '를')} 노리니 ${pct(odds)}만 넘으면 이득입니다.`;
  if (e > odds + 0.04 && (!pre || e > fair * 0.95)) return { tip: `콜 ${won(l.call)}`, text: `${start} ${chance} ${price}`, move: { type: 'call' } };
  return { tip: '폴드', text: `${start} ${chance} ${e > odds + 0.04 ? '평균보다 약한 시작 패입니다. 접고 다음 판을 기다리세요.' : `${price} 확률이 모자라니 접으세요.`}`, move: { type: 'fold' } };
}

function ending(v, me) {
  const { wins, hands, shown } = v.result;
  const ids = Object.keys(wins), mine = !!wins[me.id];
  const who = v.players.find((p) => p.id === ids[0])?.name ?? '나간 사람';
  if (!shown) return mine ? '모두 접어서 패를 보이지 않고 이겼습니다. 끝까지 남는 것도 이기는 방법입니다.' : `모두 접어서 ${josa(who, '이', '가')} 패를 보이지 않고 이겼습니다.`;
  const top = hands[ids[0]].name;
  if (mine && ids.length > 1) return `${josa(top, '으로', '로')} 비겨서 팟을 나눠 가졌습니다.`;
  const rank = (n) => HAND_NAMES.indexOf(n);
  const other = Object.entries(hands).filter(([id]) => (mine ? id !== me.id : id === me.id)).map(([, h]) => h.name).sort((a, b) => rank(b) - rank(a))[0];
  if (!other) return `${josa(who, '이', '가')} ${josa(top, '으로', '로')} 이겼습니다.`;
  const why = other === top ? `둘 다 ${josa(top, '이지만', '지만')} 숫자가 더 높은 쪽이 이깁니다.` : `${josa(top, '이', '가')} ${other}보다 높습니다.`;
  return mine ? `이겼습니다! ${why}` : `${who} 승리. ${why}`;
}
