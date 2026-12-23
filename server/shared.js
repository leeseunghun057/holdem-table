export const STACKS = [2000, 5000, 10000, 20000, 50000];
export const BLINDS = ['10/20', '25/50', '50/100', '100/200', '250/500'];
export const TURNS = [20, 30, 60];

const enc = new TextEncoder();
export const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
export const cleanName = (s) => [...String(s ?? '').replace(/[\p{C}\s]+/gu, ' ').trim()].slice(0, 10).join('');
// 손님은 자기 기기에만 있는 비밀 문자열로 자리를 되찾는다. 남에게 보이는 id는 그 해시다.
export async function guestId(key) {
  return typeof key === 'string' && /^[0-9a-f]{32}$/.test(key) ? 'g' + (await sha('guest:' + key)).slice(0, 16) : null;
}
