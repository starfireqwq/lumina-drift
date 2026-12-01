import assert from 'node:assert/strict';
import {
  buildRoomShareUrl,
  DEFAULT_WEB_PORTAL_URL,
  getWebPortalUrl,
  resetWebPortalUrl,
  resolveServerTargetOrigin,
  setWebPortalUrl,
} from '../src/utils/serverLinks';
import {
  buildRtcConfiguration,
  getEffectiveSignalingUrl,
  setP2PNetworkSettings,
} from '../src/engine/p2p/p2pSettings';

// Mock minimal localStorage for Node tsx execution
const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
  clear: () => { store.clear(); },
};

// 1. Default portal URL wraps public HTTPS tunnel links (Cloudflare / ngrok / Tailscale Funnel / HTTPS FRP)
assert.equal(getWebPortalUrl(), DEFAULT_WEB_PORTAL_URL);
const cfShare = buildRoomShareUrl('https://random-abc.trycloudflare.com', 'canvas-42', 'v1');
const cfParsed = new URL(cfShare);
assert.equal(cfParsed.origin + cfParsed.pathname, new URL(DEFAULT_WEB_PORTAL_URL).origin + new URL(DEFAULT_WEB_PORTAL_URL).pathname);
assert.equal(cfParsed.searchParams.get('server'), 'https://random-abc.trycloudflare.com');
assert.equal(cfParsed.searchParams.get('room'), 'canvas-42');
assert.equal(cfParsed.searchParams.get('preview'), 'v1');

// 1b. Gateway share link without room id also routes through fixed portal, and desktop/Android unwraps ?server=
const gatewayCfShare = buildRoomShareUrl('https://random-abc.trycloudflare.com');
assert.equal(
  gatewayCfShare,
  'https://starfireqwq.github.io/lumina-drift/?server=https%3A%2F%2Frandom-abc.trycloudflare.com'
);
assert.equal(resolveServerTargetOrigin(cfShare), 'https://random-abc.trycloudflare.com');
assert.equal(resolveServerTargetOrigin(gatewayCfShare), 'https://random-abc.trycloudflare.com');
assert.equal(resolveServerTargetOrigin('http://192.168.1.50:3000/?room=canvas-42'), 'http://192.168.1.50:3000');

const ngrokShare = buildRoomShareUrl('https://demo-studio.ngrok-free.app', 'canvas-99');
const ngrokParsed = new URL(ngrokShare);
assert.equal(ngrokParsed.searchParams.get('server'), 'https://demo-studio.ngrok-free.app');
assert.equal(ngrokParsed.searchParams.get('room'), 'canvas-99');

// 2. Plain HTTP links (LAN Wi-Fi & HTTP FRP) MUST stay direct to prevent Mixed Content blocking
const lanShare = buildRoomShareUrl('http://192.168.1.50:3000', 'canvas-42');
assert.equal(lanShare, 'http://192.168.1.50:3000/?room=canvas-42');

const httpFrpShare = buildRoomShareUrl('http://tnn-1.taiwanfrp.me:58632', 'canvas-42');
assert.equal(httpFrpShare, 'http://tnn-1.taiwanfrp.me:58632/?room=canvas-42');

// 3. Disabling web portal falls back to direct URL even for HTTPS tunnels
assert.equal(setWebPortalUrl(''), '');
const directCf = buildRoomShareUrl('https://random-abc.trycloudflare.com', 'canvas-42');
assert.equal(directCf, 'https://random-abc.trycloudflare.com/?room=canvas-42');

// 4. Custom HTTPS portal & reset to default
const customPortal = setWebPortalUrl('https://portal.example.com/app/');
assert.equal(customPortal, 'https://portal.example.com/app/');
const customShare = buildRoomShareUrl('https://random-abc.trycloudflare.com', 'canvas-7');
assert.ok(customShare.startsWith('https://portal.example.com/app/?server=https%3A%2F%2Frandom-abc.trycloudflare.com&room=canvas-7'));
assert.equal(resetWebPortalUrl(), DEFAULT_WEB_PORTAL_URL);

// 5. Voice & P2P shared RTCConfiguration includes Cloudflare STUN + custom TURN
setP2PNetworkSettings({
  signalingUrl: 'wss://signal.example.workers.dev',
  turnServers: [{ urls: 'turn:relay.example.com:3478', username: 'u', credential: 'p' }],
  trickleIce: true,
});
assert.equal(getEffectiveSignalingUrl(), 'wss://signal.example.workers.dev');
const rtc = buildRtcConfiguration();
const flatUrls = (rtc.iceServers ?? []).flatMap((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]));
assert.ok(flatUrls.includes('stun:stun.cloudflare.com:3478'), 'Cloudflare STUN included');
assert.ok(flatUrls.includes('turn:relay.example.com:3478'), 'Custom TURN included');

console.log('✓ v158 Phase 1.4-1.6 web portal, Mixed Content guard & shared STUN/TURN checks passed');
