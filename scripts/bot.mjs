// A computer rider that joins a live race over WebSocket and plays sensibly within the rules.
// Usage: node scripts/bot.mjs <host> <RACE CODE> [name]
const [host, code, botName = 'Claude'] = process.argv.slice(2);
const minPlayers = Number(process.env.MIN_PLAYERS || 2);
if (!host || !code) {
  console.error('Usage: node scripts/bot.mjs <host> <RACE CODE> [name]');
  process.exit(1);
}
const THINK_MS = 1600;
const token = `bot-${code}-${botName}-0000000000000000`;
let room = null;
let busyVersion = -1;
let ws;
let startTimer = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect() {
  const proto = /^(localhost|127\.)/.test(host) ? "ws" : "wss";
  ws = new WebSocket(`${proto}://${host}/api/games/${code}/ws`);
  ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', token, name: botName }));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'error') console.log('server:', m.message);
    if (m.t !== 'room') return;
    room = m;
    if (m.view?.phase.kind === 'finished') {
      console.log('Race over:', m.view.log.slice(-1)[0]);
      setTimeout(() => process.exit(0), 2000);
    }
    // If the bot is hosting, start once someone has joined.
    if (!m.view && m.hostId === m.you && m.players.length >= minPlayers && !startTimer)
      startTimer = setTimeout(() => ws.send(JSON.stringify({ t: 'start' })), 4000);
    tick();
  };
  ws.onclose = () => setTimeout(connect, 2000);
}

const act = (action) => ws.send(JSON.stringify({ t: 'action', action }));

// --- helpers on the player view ---------------------------------------------------
const me = (v) => v.players.find((p) => p.id === room.you);
const others = (v) => v.players.filter((p) => p.id !== room.you);
const card = (v, id) => v.cards[id];
const base = (v, r, s = v.road) => card(v, r.wheelsucker?.copyOf ?? r.cardId).abilities[s];
const ab = (v, r, s = v.road) => Math.max(0, base(v, r, s) - r.bottles);
const fresh = (rs) => rs.filter((r) => !r.exhausted);
const byAb = (v, rs, s) => [...rs].sort((a, b) => ab(v, b, s) - ab(v, a, s));
const top = (v, rs, n, s) => byAb(v, rs, s).slice(0, n);
const sum = (v, rs, s) => rs.reduce((t, r) => t + ab(v, r, s), 0);
const hand = (v) => me(v).hand ?? [];
const handOf = (v, kind, name) => hand(v).filter((id) => card(v, id).kind === kind && (!name || card(v, id).name === name));
const hasBreak = (v) => v.players.some((p) => p.riders.some((r) => r.group === 'break'));
const myBreak = (v) => me(v).riders.filter((r) => r.group === 'break');
const oppBest = (v, s) => Math.max(0, ...others(v).map((p) => sum(v, top(v, fresh(p.riders), 3, s), s)));

function canReact(v) {
  const w = v.window;
  if (!w || v.phase.kind !== 'reaction' || w.passed.includes(room.you)) return false;
  if (w.context !== 'order') return true;
  return w.stack[w.stack.length - 1]?.player !== room.you;
}

// --- decisions ----------------------------------------------------------------------
function decide(v) {
  const ph = v.phase;
  const mine = me(v);
  if (ph.kind === 'handDiscard' && ph.player === room.you) return { type: 'discard', cardIds: worstCards(v, ph.count) };
  if (ph.kind === 'rainChoice' && ph.choices[room.you]) return { type: 'rainChoice', rider: ph.choices[room.you][0] };
  if (ph.kind === 'forcedPlay' && ph.player === room.you) return forcedPlay(v, ph.cardId);
  if (ph.kind === 'attackResponse' && ph.player === room.you) return respond(v);
  if (ph.kind === 'reaction') return canReact(v) ? react(v) : null;
  if (ph.kind !== 'turn' || v.players[v.active].id !== room.you) return null;

  const ordersLeft = 3 - v.ordersUsed;
  if (ordersLeft <= 0) return { type: 'endTurn' };

  // 1. Switch to the road our team is best on.
  if (!v.finalKm) {
    for (const id of handOf(v, 'road')) {
      const s = card(v, id).surface;
      const gain = sum(v, top(v, fresh(mine.riders), 3, s), s) - sum(v, top(v, fresh(mine.riders), 3), v.road);
      if (s !== v.road && gain >= 2) return { type: 'playRoad', cardId: id };
    }
  }
  // 2. More riders means a stronger sprint.
  const riderCards = handOf(v, 'rider');
  if (riderCards.length && mine.riders.length < 5) return { type: 'playRider', cardId: best(v, riderCards) };
  // 3. Refresh a tired rider by discarding our least useful card.
  const tired = mine.riders.filter((r) => r.exhausted);
  if (tired.length && !v.refreshedThisTurn && hand(v).length > 1)
    return { type: 'refresh', discard: worstCards(v, 1)[0], rider: byAb(v, tired)[0].cardId };
  // 4. Useful actions.
  const a = useAction(v);
  if (a) return a;
  // 5. Attack when it looks like it will stick.
  if (!v.attackedThisTurn) {
    const pel = fresh(mine.riders.filter((r) => r.group === 'peloton'));
    const squad = top(v, pel, 3);
    const t = sum(v, squad);
    const need = hasBreak(v) ? v.gap + Math.ceil(oppBest(v) / 2) : Math.ceil(oppBest(v) * 0.7) + 1;
    const worthIt = !hasBreak(v) || myBreak(v).length === 0 || v.finalKm;
    if (squad.length && worthIt && t >= need && t > 0)
      return { type: 'attack', lead: squad[0].cardId, supporters: squad.slice(1).map((r) => r.cardId) };
  }
  // 6. Work the gap: stretch it if we're up the road, chase if we're not.
  if (hasBreak(v) && !v.gapChangedThisTurn) {
    const inFront = myBreak(v).length > 0;
    const helpers = byAb(v, fresh(mine.riders.filter((r) => r.group === 'peloton'))).reverse();
    const helper = helpers.find((r) => ab(v, r) > 0);
    if (helper && (inFront || mine.riders.some((r) => r.group === 'peloton')))
      return { type: 'changeGap', rider: helper.cardId, direction: inFront ? 'up' : 'down' };
  }
  // 7. Draw while there's time.
  if (v.deck > 3 && hand(v).length < 5) return { type: 'draw' };
  return { type: 'endTurn' };
}

function best(v, ids) {
  return [...ids].sort((a, b) => card(v, b).abilities[v.road] - card(v, a).abilities[v.road])[0];
}

function worstCards(v, n) {
  const score = (id) => {
    const c = card(v, id);
    if (c.kind === 'road') return c.surface === v.road ? 0 : 1;
    if (c.kind === 'rider') return me(v).riders.length >= 5 ? 1 : 3 + c.abilities[v.road] / 10;
    if (c.kind === 'reaction') return 6;
    return 4;
  };
  return [...hand(v)].sort((a, b) => score(a) - score(b)).slice(0, n);
}

function rivalBest(v, filter = () => true) {
  const rs = others(v).flatMap((p) => p.riders.filter((r) => !r.panacheUntil && filter(r)));
  return byAb(v, rs)[0];
}

function useAction(v) {
  const mine = me(v);
  for (const id of handOf(v, 'action')) {
    const n = card(v, id).name;
    if (n === 'Puncture') {
      const t = rivalBest(v, (r) => r.group === 'break');
      if (t) return { type: 'playCard', cardId: id, params: { target: t.cardId } };
    }
    if (n === 'Bridge the Gap' && hasBreak(v)) {
      const r = byAb(v, mine.riders.filter((r) => r.group === 'peloton'))[0];
      if (r) return { type: 'playCard', cardId: id, params: { target: r.cardId } };
    }
    if (n === 'Empty Bottle') {
      const t = rivalBest(v);
      if (t) return { type: 'playCard', cardId: id, params: { target: t.cardId } };
    }
    if (n === 'Feed Zone' && !v.finalKm && mine.riders.filter((r) => r.exhausted || r.bottles).length >= 2)
      return { type: 'playCard', cardId: id, params: {} };
    if (n === 'Race Radio') {
      const t = others(v).sort((a, b) => b.handCount - a.handCount)[0];
      if (t?.handCount) return { type: 'playCard', cardId: id, params: { targetPlayer: t.id } };
    }
  }
  return null;
}

function respond(v) {
  const at = v.attack;
  const attackers = v.players.flatMap((p) => p.riders).filter((r) => [at.lead, ...at.supporters].includes(r.cardId));
  const A = sum(v, attackers);
  const mine = me(v);
  const pel = fresh(mine.riders.filter((r) => r.group === 'peloton'));
  // Ride along with a strong attack if we have good legs for this road.
  if (!at.bridging && A >= 6 && pel.length) {
    const join = top(v, pel, Math.min(2, pel.length));
    if (sum(v, join) >= 3) return { type: 'attackResponse', mode: 'join', riders: join.map((r) => r.cardId) };
  }
  // Otherwise shut it down if we can, with as few riders as possible.
  const pool = byAb(v, fresh(mine.riders));
  const threshold = at.bridging ? A - v.gap + 1 : A;
  let used = [];
  for (const r of pool) {
    if (used.length === 3 || sum(v, used) >= threshold) break;
    used.push(r);
  }
  if (used.length && sum(v, used) >= threshold) return { type: 'attackResponse', mode: 'defend', riders: used.map((r) => r.cardId) };
  return { type: 'attackResponse', mode: 'pass' };
}

function react(v) {
  const w = v.window;
  const mine = me(v);
  const mineIds = new Set(mine.riders.map((r) => r.cardId));
  if (w.context === 'order') {
    const top_ = w.stack[w.stack.length - 1];
    const target = top_?.params?.target;
    const panache = handOf(v, 'reaction', 'Panache')[0];
    if (panache && target && mineIds.has(target) && ['Puncture', 'Empty Bottle'].includes(card(v, top_.cardId).name))
      return { type: 'playCard', cardId: panache, params: { target } };
    return { type: 'pass' };
  }
  if (w.context === 'sprint') {
    const sprinter = byAb(v, mine.riders)[0];
    if (!sprinter) return { type: 'pass' };
    for (const id of handOf(v, 'reaction')) {
      const n = card(v, id).name;
      if (['Energy Gel', 'Domestique', 'Tailwind'].includes(n)) return { type: 'playCard', cardId: id, params: { mode: 'boost', target: sprinter.cardId } };
      if (n === 'Headwind') {
        const rival = rivalBest(v);
        if (rival) return { type: 'playCard', cardId: id, params: { mode: 'boost', target: rival.cardId } };
      }
    }
    return { type: 'pass' };
  }
  // Attack: back our own riders.
  const at = v.attack;
  const ids = [at.lead, ...at.supporters, ...Object.values(at.joiners).flat(), ...Object.values(at.defenders).flat()];
  const ours = ids.filter((id) => mineIds.has(id));
  if (!ours.length) return { type: 'pass' };
  for (const id of handOf(v, 'reaction')) {
    const n = card(v, id).name;
    if (['Tailwind', 'Energy Gel'].includes(n) && w.stack.length < 2) return { type: 'playCard', cardId: id, params: { mode: 'boost', target: ours[0] } };
  }
  return { type: 'pass' };
}

function forcedPlay(v, id) {
  const c = card(v, id);
  const mine = me(v);
  if (c.kind === 'rider') return { type: 'playRider', cardId: id, replace: mine.riders.length >= 5 ? byAb(v, mine.riders).at(-1).cardId : undefined };
  if (c.kind === 'road') return { type: 'playRoad', cardId: id };
  const a = useAction({ ...v, players: v.players.map((p) => (p.id === room.you ? { ...p, hand: [id] } : p)) });
  if (a) return a;
  const any = mine.riders[0]?.cardId;
  return { type: 'playCard', cardId: id, params: c.name === 'Panache' ? { target: any } : { mode: 'refresh', target: any } };
}

// Race Radio forced a card the heuristics couldn't place: try every possible target until one is legal.
function tryForced(v, id) {
  const all = v.players.flatMap((p) => p.riders.map((r) => r.cardId));
  const mine = me(v).riders.map((r) => r.cardId);
  const c = [];
  for (const x of all) {
    c.push({ target: x }, { mode: 'refresh', target: x }, { mode: 'boost', target: x });
    for (const y of all) c.push({ target: x, source: y });
  }
  for (const x of mine)
    for (const y of mine)
      if (x !== y) for (const what of ['exhaustion', 'bottle']) c.push({ mode: 'swap', from: x, to: y, what });
  c.push({}, { mode: 'gap' });
  for (const p of v.players) if (p.id !== room.you) c.push({ targetPlayer: p.id });
  const version = v.version;
  let i = 0;
  const next = () => {
    if (room.view?.version !== version || i >= c.length) return;
    act({ type: 'playCard', cardId: id, params: c[i++] });
    setTimeout(next, 250);
  };
  console.log('forced: trying', c.length, 'targets');
  next();
}

async function tick() {
  const v = room?.view;
  if (!v || busyVersion === v.version) return;
  const action = decide(v);
  if (!action) return;
  busyVersion = v.version;
  await sleep(THINK_MS);
  if (room.view.version !== v.version) {
    busyVersion = -1;
    return tick();
  }
  console.log('->', JSON.stringify(action));
  act(action);
  // If the server rejects it, fall back to the simplest legal move.
  setTimeout(() => {
    if (room.view?.version === v.version) {
      const ph = room.view.phase.kind;
      if (ph === 'forcedPlay') return tryForced(room.view, room.view.phase.cardId);
      const fallback = ph === 'reaction' ? { type: 'pass' } : ph === 'attackResponse' ? { type: 'attackResponse', mode: 'pass' } : { type: 'endTurn' };
      console.log('fallback ->', JSON.stringify(fallback));
      act(fallback);
    }
  }, 2500);
}

connect();
