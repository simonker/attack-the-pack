import { buildCatalogue, roadName } from './cards';
import { nextRandom, shuffle } from './rng';
import {
  Action,
  Card,
  CardParams,
  DEFAULT_RULINGS,
  GameState,
  Player,
  RiderInPlay,
  RuleError,
  Rulings,
  StackItem,
  Surface,
} from './types';

export const MAX_ORDERS = 3;
export const MAX_RIDERS = 5;
export const HAND_LIMIT = 5;

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

export interface NewGameOptions {
  players: { id: string; name: string }[];
  seed: number;
  firstPlayer?: string;
  rulings?: Partial<Rulings>;
}

export function newGame(opts: NewGameOptions): GameState {
  const n = opts.players.length;
  if (n < 2 || n > 4) throw new RuleError('Attack the Pack is for 2 to 4 players.');
  const rulings = { ...DEFAULT_RULINGS, ...opts.rulings };
  const cards = buildCatalogue();
  let rng = opts.seed | 0;
  const all = Object.values(cards);

  let riders: string[];
  [riders, rng] = shuffle(all.filter((c) => c.kind === 'rider').map((c) => c.id), rng);
  let roads: string[];
  [roads, rng] = shuffle(all.filter((c) => c.kind === 'road').map((c) => c.id), rng);

  const players: Player[] = opts.players.map((p) => ({ id: p.id, name: p.name, hand: [], riders: [] }));
  for (const p of players) {
    for (let i = 0; i < 3; i++) p.riders.push(freshRider(riders.shift()!));
  }
  const removed: string[] = [];
  if (n === 2) removed.push(...riders.splice(0, 6));

  const startRoad = roads.shift()!;
  const rest = [...riders, ...roads, ...all.filter((c) => c.kind === 'action' || c.kind === 'reaction').map((c) => c.id)];
  let deck: string[];
  [deck, rng] = shuffle(rest, rng);
  if (n === 2) removed.push(...deck.splice(0, Math.floor(deck.length * rulings.twoPlayerDeckFraction)));

  for (const p of players) p.hand.push(...deck.splice(0, 3));

  let active = 0;
  if (opts.firstPlayer) {
    active = players.findIndex((p) => p.id === opts.firstPlayer);
    if (active < 0) throw new RuleError('Unknown first player.');
  } else {
    const [r, s] = nextRandom(rng);
    rng = s;
    active = Math.floor(r * n);
  }

  const road = cards[startRoad];
  const state: GameState = {
    version: 1,
    rulings,
    cards,
    players,
    deck,
    gap: [],
    discard: [],
    road: road.kind === 'road' ? road.surface : 'flat',
    roadCardId: startRoad,
    active,
    ordersUsed: 0,
    attackedThisTurn: false,
    refreshedThisTurn: false,
    gapChangedThisTurn: false,
    finalKm: null,
    phase: { kind: 'turn' },
    window: null,
    attack: null,
    boosts: {},
    sprintResults: null,
    winners: null,
    rngState: rng,
    startDeck: deck.length,
    log: [],
  };
  void removed; // cards removed in a 2-player game are out of the race
  log(state, `The race starts on ${roadName(state.road)}. ${players[active].name} goes first.`);
  return state;
}

function freshRider(cardId: string): RiderInPlay {
  return { cardId, group: 'peloton', exhausted: false, bottles: 0, panacheUntil: null, wheelsucker: null };
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export function activePlayer(s: GameState): Player {
  return s.players[s.active];
}

export function player(s: GameState, id: string): Player {
  const p = s.players.find((x) => x.id === id);
  if (!p) throw new RuleError('Unknown player.');
  return p;
}

export function findRider(s: GameState, riderId: string): { owner: Player; rider: RiderInPlay } | null {
  for (const owner of s.players) {
    const rider = owner.riders.find((r) => r.cardId === riderId);
    if (rider) return { owner, rider };
  }
  return null;
}

function mustFindRider(s: GameState, riderId: string) {
  const f = findRider(s, riderId);
  if (!f) throw new RuleError('That rider is not in the race.');
  return f;
}

export function allRiders(s: GameState): { owner: Player; rider: RiderInPlay }[] {
  return s.players.flatMap((owner) => owner.riders.map((rider) => ({ owner, rider })));
}

export function breakExists(s: GameState): boolean {
  return allRiders(s).some((x) => x.rider.group === 'break');
}

export function cardName(s: GameState, id: string): string {
  return s.cards[id]?.name ?? id;
}

/** Base ability on the current road: the printed number, or the copied rider's under Wheelsucker. */
export function baseAbility(s: GameState, rider: RiderInPlay, surface: Surface = s.road): number {
  const source = s.cards[rider.wheelsucker ? rider.wheelsucker.copyOf : rider.cardId];
  return source.kind === 'rider' ? source.abilities[surface] : 0;
}

/** Ability after Empty Bottles, before contest boosts. Never below 0. */
export function ability(s: GameState, rider: RiderInPlay): number {
  return Math.max(0, baseAbility(s, rider) - rider.bottles);
}

/** Ability including any boosts in the current attack or sprint. */
export function contestAbility(s: GameState, rider: RiderInPlay): number {
  return Math.max(0, ability(s, rider) + (s.boosts[rider.cardId] ?? 0));
}

function isImmuneTo(rider: RiderInPlay, owner: Player, actor: string): boolean {
  return rider.panacheUntil !== null && owner.id !== actor;
}

function contestParticipants(s: GameState): Set<string> {
  const ids = new Set<string>();
  if (s.window?.context === 'attack' && s.attack) {
    ids.add(s.attack.lead);
    s.attack.supporters.forEach((r) => ids.add(r));
    Object.values(s.attack.joiners).flat().forEach((r) => ids.add(r));
    Object.values(s.attack.defenders).flat().forEach((r) => ids.add(r));
  }
  if (s.window?.context === 'sprint') allRiders(s).forEach((x) => ids.add(x.rider.cardId));
  return ids;
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

/** Applies one player's action and returns the new state. Throws RuleError if it is not legal. */
export function applyAction(state: GameState, playerId: string, action: Action): GameState {
  const s: GameState = structuredClone(state);
  player(s, playerId);
  if (s.phase.kind === 'finished') throw new RuleError('The race is over.');

  switch (s.phase.kind) {
    case 'turn':
      requireActive(s, playerId);
      doTurnAction(s, playerId, action);
      break;
    case 'attackResponse':
      if (s.phase.player !== playerId) throw new RuleError('Waiting for another player to respond to the attack.');
      if (action.type !== 'attackResponse') throw new RuleError('Join, defend or let the attack go.');
      doAttackResponse(s, playerId, action);
      break;
    case 'reaction':
      if (action.type === 'pass') doPass(s, playerId);
      else if (action.type === 'playCard') doReaction(s, playerId, action.cardId, action.params ?? {});
      else throw new RuleError('Play a reaction or pass.');
      break;
    case 'handDiscard':
      if (s.phase.player !== playerId) throw new RuleError('Waiting for another player to discard.');
      if (action.type !== 'discard') throw new RuleError('Choose cards to discard.');
      doHandDiscard(s, playerId, action.cardIds);
      break;
    case 'rainChoice':
      if (action.type !== 'rainChoice') throw new RuleError('Choose which rider to drop in the rain.');
      doRainChoice(s, playerId, action.rider);
      break;
    case 'forcedPlay':
      if (s.phase.player !== playerId) throw new RuleError('Waiting for another player.');
      doForcedPlay(s, playerId, action);
      break;
  }
  // Nothing else can be done once all 3 team orders are used, so the turn ends by itself.
  if (s.phase.kind === 'turn' && s.ordersUsed >= MAX_ORDERS) endTurn(s);
  s.version++;
  return s;
}

function requireActive(s: GameState, playerId: string) {
  if (activePlayer(s).id !== playerId) throw new RuleError("It's not your turn.");
}

function useOrder(s: GameState) {
  if (s.ordersUsed >= MAX_ORDERS) throw new RuleError('You have used all 3 orders this turn.');
  s.ordersUsed++;
}

function doTurnAction(s: GameState, pid: string, a: Action) {
  switch (a.type) {
    case 'playRider':
      useOrderAfter(s, () => playRider(s, pid, a.cardId, a.replace));
      return;
    case 'playRoad':
      useOrderAfter(s, () => playRoad(s, pid, a.cardId));
      return;
    case 'playCard':
      useOrderAfter(s, () => playCardAsOrder(s, pid, a.cardId, a.params ?? {}));
      return;
    case 'draw':
      useOrderAfter(s, () => drawOrder(s, pid));
      return;
    case 'attack':
      if (s.attackedThisTurn) throw new RuleError('You can only attack once per turn.');
      useOrderAfter(s, () => startAttack(s, pid, a.lead, a.supporters ?? []));
      return;
    case 'refresh':
      if (s.refreshedThisTurn) throw new RuleError('You can only refresh by discarding once per turn.');
      useOrderAfter(s, () => refreshByDiscard(s, pid, a.discard, a.rider));
      return;
    case 'changeGap':
      if (s.gapChangedThisTurn) throw new RuleError('You can only change the gap once per turn.');
      useOrderAfter(s, () => changeGap(s, pid, a.rider, a.direction));
      return;
    case 'endTurn':
      endTurn(s);
      return;
    default:
      throw new RuleError('That move is not available right now.');
  }
}

/** Validates the order slot first, then runs the move; errors leave the clone discarded by the caller. */
function useOrderAfter(s: GameState, fn: () => void) {
  useOrder(s);
  fn();
}

function takeFromHand(p: Player, cardId: string) {
  const i = p.hand.indexOf(cardId);
  if (i < 0) throw new RuleError("That card isn't in your hand.");
  p.hand.splice(i, 1);
}

// --- Riders and roads -------------------------------------------------------

function playRider(s: GameState, pid: string, cardId: string, replace?: string) {
  const p = player(s, pid);
  if (s.cards[cardId]?.kind !== 'rider') throw new RuleError('That is not a rider card.');
  if (!p.hand.includes(cardId)) throw new RuleError("That card isn't in your hand.");
  if (replace) {
    const i = p.riders.findIndex((r) => r.cardId === replace);
    if (i < 0) throw new RuleError('You can only swap out one of your own riders.');
    p.riders.splice(i, 1);
    s.discard.push(replace);
  } else if (p.riders.length >= MAX_RIDERS) {
    throw new RuleError('Your team is full. Choose a rider to swap out.');
  }
  takeFromHand(p, cardId);
  p.riders.push(freshRider(cardId));
  log(s, `${p.name} brings ${cardName(s, cardId)} into the Peloton${replace ? `, dropping ${cardName(s, replace)}` : ''}.`);
  checkCaught(s);
}

function playRoad(s: GameState, pid: string, cardId: string) {
  const p = player(s, pid);
  const c = s.cards[cardId];
  if (c?.kind !== 'road') throw new RuleError('That is not a road card.');
  if (s.finalKm) throw new RuleError("Road cards can't be played in the Final Kilometre.");
  takeFromHand(p, cardId);
  if (s.roadCardId) s.discard.push(s.roadCardId);
  s.roadCardId = cardId;
  s.road = c.surface;
  log(s, `${p.name} changes the road to ${roadName(c.surface)}.`);
}

function drawOrder(s: GameState, pid: string) {
  if (s.deck.length === 0) throw new RuleError('The draw deck is empty.');
  drawCards(s, pid, 1);
  log(s, `${player(s, pid).name} draws a card.`);
}

function drawCards(s: GameState, pid: string, count: number) {
  const p = player(s, pid);
  const n = Math.min(count, s.deck.length);
  p.hand.push(...s.deck.splice(0, n));
  if (n > 0 && s.deck.length === 0 && !s.finalKm) {
    s.finalKm = { triggeredBy: pid };
    log(s, `${p.name} draws the last card. The Final Kilometre begins!`);
  }
}

// --- Refresh and gap ----------------------------------------------------------

function refreshByDiscard(s: GameState, pid: string, discardId: string, riderId: string) {
  const p = player(s, pid);
  const r = p.riders.find((x) => x.cardId === riderId);
  if (!r) throw new RuleError('You can only refresh your own riders.');
  if (!r.exhausted) throw new RuleError('That rider is already fresh.');
  takeFromHand(p, discardId);
  s.discard.push(discardId);
  r.exhausted = false;
  r.tiredBy = undefined;
  s.refreshedThisTurn = true;
  log(s, `${p.name} discards a card to refresh ${cardName(s, riderId)}.`);
}

function exhaust(r: RiderInPlay, reason: string) {
  if (r.panacheUntil !== null) return;
  r.exhausted = true;
  r.tiredBy = reason;
}

function changeGap(s: GameState, pid: string, riderId: string, direction: 'up' | 'down') {
  if (!breakExists(s)) throw new RuleError('There is no break, so there is no gap to change.');
  const p = player(s, pid);
  const r = p.riders.find((x) => x.cardId === riderId);
  if (!r) throw new RuleError('Use one of your own riders.');
  if (r.exhausted) throw new RuleError('That rider is exhausted.');
  const amount = ability(s, r);
  exhaust(r, direction === 'up' ? (r.group === 'break' ? 'pulled on the front' : 'blocked the chase') : 'chased');
  s.gapChangedThisTurn = true;
  const moved = moveGap(s, direction === 'up' ? amount : -amount);
  log(s, `${p.name} uses ${cardName(s, riderId)} to ${direction === 'up' ? 'extend' : 'cut'} the gap by ${Math.abs(moved)} (now ${s.gap.length}).`);
  checkCaught(s);
}

/** Moves cards between the deck and the gap count. Returns the signed number moved. */
function moveGap(s: GameState, delta: number): number {
  if (delta > 0) {
    const n = Math.min(delta, s.deck.length);
    s.gap.push(...s.deck.splice(0, n));
    if (n > 0 && s.deck.length === 0 && !s.finalKm) {
      // Proposed ruling: emptying the deck into the gap also starts the Final Kilometre.
      s.finalKm = { triggeredBy: activePlayer(s).id };
      log(s, `The gap swallows the last card. The Final Kilometre begins!`);
    }
    return n;
  }
  const n = Math.min(-delta, s.gap.length);
  const back = s.gap.splice(s.gap.length - n, n);
  s.deck.unshift(...back);
  return -n;
}

function setGap(s: GameState, size: number) {
  moveGap(s, size - s.gap.length);
}

/** Applies catch rules after anything that moves riders or the gap. */
function checkCaught(s: GameState) {
  const riders = allRiders(s);
  const inBreak = riders.filter((x) => x.rider.group === 'break');
  const inPeloton = riders.filter((x) => x.rider.group === 'peloton');
  if (inBreak.length === 0) {
    if (s.gap.length) setGap(s, 0);
    return;
  }
  const caught = inPeloton.length === 0 || (s.rulings.gapZeroCatches && s.gap.length === 0);
  if (caught) {
    inBreak.forEach((x) => (x.rider.group = 'peloton'));
    setGap(s, 0);
    log(s, 'The Break has been caught. Everyone is back together in the Peloton.');
  }
}

// --- Attacks -------------------------------------------------------------------

function startAttack(s: GameState, pid: string, lead: string, supporters: string[]) {
  const p = player(s, pid);
  const ids = [lead, ...supporters];
  if (supporters.length > 2) throw new RuleError('Up to 2 riders can support an attack.');
  if (new Set(ids).size !== ids.length) throw new RuleError('Pick each rider once.');
  for (const id of ids) {
    const r = p.riders.find((x) => x.cardId === id);
    if (!r) throw new RuleError('Attack with your own riders.');
    if (r.group !== 'peloton') throw new RuleError('Attacks are made from the Peloton.');
    if (r.exhausted) throw new RuleError(`${cardName(s, id)} is exhausted.`);
  }
  exhaust(p.riders.find((x) => x.cardId === lead)!, 'led the attack');
  s.attackedThisTurn = true;
  const order = clockwiseFrom(s, pid).slice(1).map((x) => x.id);
  s.attack = {
    initiator: pid,
    lead,
    supporters,
    bridging: breakExists(s),
    responders: order,
    joiners: {},
    defenders: {},
  };
  s.boosts = {};
  const follow = supporters.map((id) => cardName(s, id));
  log(
    s,
    `${p.name} launches an attack${s.attack.bridging ? ' to bridge to the Break' : ''} with ${cardName(s, lead)} (now tired from leading).` +
      (follow.length ? ` ${follow.join(' & ')} follow${follow.length === 1 ? 's' : ''}!` : ''),
  );
  nextResponder(s);
}

function clockwiseFrom(s: GameState, pid: string): Player[] {
  const i = s.players.findIndex((p) => p.id === pid);
  return s.players.map((_, k) => s.players[(i + k) % s.players.length]);
}

function nextResponder(s: GameState) {
  const a = s.attack!;
  const next = a.responders.shift();
  if (next) s.phase = { kind: 'attackResponse', player: next };
  else openWindow(s, 'attack', []);
}

function doAttackResponse(s: GameState, pid: string, a: Extract<Action, { type: 'attackResponse' }>) {
  const p = player(s, pid);
  const ids = a.mode === 'pass' ? [] : a.riders ?? [];
  if (a.mode !== 'pass') {
    if (ids.length < 1 || ids.length > 3) throw new RuleError('Choose 1 to 3 riders.');
    if (new Set(ids).size !== ids.length) throw new RuleError('Pick each rider once.');
    for (const id of ids) {
      const r = p.riders.find((x) => x.cardId === id);
      if (!r) throw new RuleError('Use your own riders.');
      if (r.exhausted) throw new RuleError(`${cardName(s, id)} is exhausted.`);
      if (a.mode === 'join' && r.group !== 'peloton') throw new RuleError('Only riders in the Peloton can join an attack.');
      if (a.mode === 'defend' && !s.rulings.defendersFromAnyGroup && r.group !== 'peloton')
        throw new RuleError('Only riders in the Peloton can defend.');
    }
    ids.forEach((id) => exhaust(p.riders.find((x) => x.cardId === id)!, a.mode === 'join' ? 'joined the attack' : 'defended'));
    if (a.mode === 'join') s.attack!.joiners[pid] = ids;
    else s.attack!.defenders[pid] = ids;
  }
  log(s, a.mode === 'pass' ? `${p.name} lets the attack go.` : `${p.name} ${a.mode === 'join' ? 'joins' : 'defends'} with ${ids.map((id) => cardName(s, id)).join(', ')}.`);
  nextResponder(s);
}

function resolveAttack(s: GameState) {
  const a = s.attack!;
  const attackers = [a.lead, ...a.supporters, ...Object.values(a.joiners).flat()];
  const defenders = Object.values(a.defenders).flat();
  const sum = (ids: string[]) =>
    ids.reduce((t, id) => {
      const f = findRider(s, id);
      return t + (f ? contestAbility(s, f.rider) : 0);
    }, 0);
  const attackTotal = sum(attackers);
  const defendTotal = sum(defenders);
  const result = attackTotal - defendTotal;
  const stillIn = attackers.filter((id) => findRider(s, id));
  const moveToBreak = () => stillIn.forEach((id) => (findRider(s, id)!.rider.group = 'break'));

  let msg = `Attack ${attackTotal} vs defence ${defendTotal}. `;
  if (!a.bridging) {
    if (result > 0 && s.deck.length > 0) {
      moveToBreak();
      let gap = result;
      if (s.players.every((p) => p.riders.some((r) => r.group === 'break')) && s.rulings.allInBreakGap === 'leadTrio') {
        gap = sum([a.lead, ...a.supporters].filter((id) => findRider(s, id)));
      }
      setGap(s, gap);
      msg += `A Break forms with a gap of ${s.gap.length}.`;
    } else {
      msg += result > 0 ? 'No cards are left to make a gap.' : 'The attack is shut down.';
    }
  } else if (result > 0 && result >= s.gap.length) {
    moveToBreak();
    msg += 'They bridge across to the Break!';
  } else {
    msg += `Not enough to bridge a gap of ${s.gap.length}.`;
  }
  log(s, msg);
  s.attack = null;
  s.boosts = {};
  checkCaught(s);
}

// --- Cards ---------------------------------------------------------------------

function playCardAsOrder(s: GameState, pid: string, cardId: string, params: CardParams) {
  const c = s.cards[cardId];
  if (c?.kind !== 'action' && c?.kind !== 'reaction') throw new RuleError('Choose an action or reaction card.');
  const p = player(s, pid);
  if (!p.hand.includes(cardId)) throw new RuleError("That card isn't in your hand.");
  validateCard(s, pid, c, params, 'order');
  takeFromHand(p, cardId);
  log(s, `${p.name} plays ${c.name}.`);
  openWindow(s, 'order', [{ player: pid, cardId, params }]);
}

function doReaction(s: GameState, pid: string, cardId: string, params: CardParams) {
  const w = s.window!;
  const c = s.cards[cardId];
  if (c?.kind !== 'reaction') throw new RuleError('Only reaction cards can be played now.');
  const p = player(s, pid);
  if (!p.hand.includes(cardId)) throw new RuleError("That card isn't in your hand.");
  if (!canReact(s, pid)) throw new RuleError("You can't react to your own play.");
  validateCard(s, pid, c, params, w.context);
  takeFromHand(p, cardId);
  w.stack.push({ player: pid, cardId, params });
  w.passed = [];
  log(s, `${p.name} reacts with ${c.name}!`);
  if (!s.rulings.reactionChaining && w.context === 'order') closeWindow(s);
}

/** Players who may still act in the open window. */
export function windowPlayers(s: GameState): string[] {
  if (!s.window) return [];
  return s.players.map((p) => p.id).filter((id) => canReact(s, id) && !s.window!.passed.includes(id));
}

function canReact(s: GameState, pid: string): boolean {
  const w = s.window;
  if (!w) return false;
  if (w.context !== 'order') return true;
  if (!s.rulings.reactionChaining && w.stack.length > 1) return false;
  return w.stack[w.stack.length - 1].player !== pid;
}

function doPass(s: GameState, pid: string) {
  const w = s.window!;
  if (!canReact(s, pid)) throw new RuleError('Nothing to respond to.');
  if (!w.passed.includes(pid)) w.passed.push(pid);
  if (windowPlayers(s).length === 0) closeWindow(s);
}

function openWindow(s: GameState, context: 'order' | 'attack' | 'sprint', stack: StackItem[]) {
  s.window = { context, stack, passed: [] };
  s.phase = { kind: 'reaction' };
  if (windowPlayers(s).length === 0) closeWindow(s);
}

function closeWindow(s: GameState) {
  const w = s.window!;
  s.phase = { kind: 'turn' };
  // Resolve newest first, with the window still set so contest boosts can see their contest.
  const context = w.context;
  while (w.stack.length) {
    const item = w.stack.pop()!;
    s.discard.push(item.cardId);
    resolveCard(s, item, context);
  }
  s.window = null;
  if (context === 'attack') resolveAttack(s);
  if (context === 'sprint') finishSprint(s);
  else if (s.phase.kind === 'turn') checkCaught(s);
}

type Ctx = 'order' | 'attack' | 'sprint';

function riderFor(s: GameState, id: string | undefined) {
  if (!id) throw new RuleError('Choose a rider.');
  return mustFindRider(s, id);
}

/** Checks a card can legally be played with these parameters right now. */
function validateCard(s: GameState, pid: string, c: Card, params: CardParams, ctx: Ctx) {
  const notImmune = (id: string | undefined) => {
    const f = riderFor(s, id);
    if (isImmuneTo(f.rider, f.owner, pid)) throw new RuleError(`${cardName(s, f.rider.cardId)} has Panache and is immune.`);
    return f;
  };
  const own = (id: string | undefined) => {
    const f = riderFor(s, id);
    if (f.owner.id !== pid) throw new RuleError('Choose one of your own riders.');
    return f;
  };
  const boost = () => {
    if (ctx === 'order') throw new RuleError('That bonus can only be used during an attack or the sprint.');
    const id = (params as { target?: string }).target;
    notImmune(id);
    if (!contestParticipants(s).has(id!)) throw new RuleError('That rider is not part of this contest.');
  };
  const mode = params.mode;
  switch (c.name) {
    case 'Empty Bottle': {
      const f = notImmune((params as { target?: string }).target);
      if (!s.rulings.bottlesStack && f.rider.bottles > 0) throw new RuleError('That rider already has an Empty Bottle.');
      return;
    }
    case 'Puncture': {
      const f = notImmune((params as { target?: string }).target);
      if (f.rider.group !== 'break') throw new RuleError('Puncture targets a rider in the Break.');
      return;
    }
    case 'Bridge the Gap': {
      const f = own((params as { target?: string }).target);
      if (!breakExists(s)) throw new RuleError('There is no Break to bridge to.');
      if (f.rider.group !== 'peloton') throw new RuleError('Choose a rider in the Peloton.');
      return;
    }
    case 'Feed Zone':
      if (s.finalKm) throw new RuleError("Feed Zone can't be played in the Final Kilometre.");
      return;
    case 'Race Radio': {
      const t = (params as { targetPlayer?: string }).targetPlayer;
      if (!t || t === pid) throw new RuleError('Choose another player.');
      if (player(s, t).hand.length === 0) throw new RuleError('That player has no cards.');
      return;
    }
    case 'Rain':
      return;
    case 'Wheelsucker': {
      const p = params as { target?: string; source?: string };
      const f = own(p.target);
      const src = riderFor(s, p.source);
      if (src.rider.cardId === f.rider.cardId) throw new RuleError('Choose a different rider to follow.');
      if (src.rider.group !== f.rider.group) throw new RuleError('Both riders must be in the same group.');
      return;
    }
    case 'Energy Gel':
      if (mode === 'boost') return boost();
      riderFor(s, (params as { target?: string }).target);
      return;
    case 'Domestique':
      if (mode === 'boost') return boost();
      if (mode !== 'swap') throw new RuleError('Choose swap or +1.');
      {
        const from = own(params.from);
        const to = own(params.to);
        if (from.rider === to.rider) throw new RuleError('Choose two different riders.');
        if (from.rider.group !== to.rider.group) throw new RuleError('Both riders must be in the same group.');
        if (params.what === 'exhaustion' && (!from.rider.exhausted || to.rider.exhausted || to.rider.panacheUntil))
          throw new RuleError('Move exhaustion from a tired rider to a fresh teammate.');
        if (params.what === 'bottle' && from.rider.bottles === 0) throw new RuleError('That rider has no Empty Bottle.');
      }
      return;
    case 'Tailwind':
    case 'Headwind':
      if (mode === 'boost') return boost();
      if (mode !== 'gap') throw new RuleError('Choose the gap or a rider bonus.');
      if (!breakExists(s)) throw new RuleError('There is no Break.');
      return;
    case 'Panache':
      own((params as { target?: string }).target);
      return;
  }
}

function resolveCard(s: GameState, item: StackItem, ctx: Ctx) {
  const c = s.cards[item.cardId];
  const actor = player(s, item.player);
  // Re-check legality: an earlier reaction (e.g. Panache) may have changed things.
  try {
    validateCard(s, item.player, c, item.params, ctx);
  } catch (e) {
    if (e instanceof RuleError) {
      log(s, `${c.name} has no effect. (${e.message})`);
      return;
    }
    throw e;
  }
  const p = item.params as Record<string, string>;
  const target = () => mustFindRider(s, p.target).rider;
  switch (c.name) {
    case 'Empty Bottle':
      target().bottles++;
      log(s, `${cardName(s, p.target)} is carrying an Empty Bottle (-1).`);
      break;
    case 'Puncture':
      target().group = 'peloton';
      log(s, `${cardName(s, p.target)} punctures and drops back to the Peloton.`);
      break;
    case 'Bridge the Gap': {
      const r = target();
      r.group = 'break';
      r.exhausted = false;
      log(s, `${cardName(s, p.target)} bridges across to the Break.`);
      break;
    }
    case 'Feed Zone':
      allRiders(s).forEach(({ rider }) => {
        rider.exhausted = false;
        rider.bottles = 0;
      });
      log(s, 'Feed zone! Every rider is refreshed and all Empty Bottles are gone.');
      break;
    case 'Race Radio':
      raceRadio(s, actor, p.targetPlayer);
      break;
    case 'Rain':
      rain(s, item.player);
      break;
    case 'Wheelsucker':
      target().wheelsucker = { copyOf: p.source, until: item.player };
      log(s, `${cardName(s, p.target)} sits on ${cardName(s, p.source)}'s wheel.`);
      break;
    case 'Energy Gel':
      if (item.params.mode === 'boost') addBoost(s, p.target, 1);
      else {
        const r = target();
        r.exhausted = false;
        r.bottles = 0;
        log(s, `${cardName(s, p.target)} takes a gel and is refreshed.`);
      }
      break;
    case 'Domestique':
      if (item.params.mode === 'boost') addBoost(s, p.target, 1);
      else {
        const from = mustFindRider(s, p.from).rider;
        const to = mustFindRider(s, p.to).rider;
        if (p.what === 'exhaustion') {
          from.exhausted = false;
          to.exhausted = true;
          to.tiredBy = 'took the strain for a teammate';
          from.tiredBy = undefined;
        } else {
          from.bottles--;
          to.bottles++;
        }
        log(s, `${cardName(s, p.to)} takes the ${p.what === 'exhaustion' ? 'strain' : 'Empty Bottle'} for ${cardName(s, p.from)}.`);
      }
      break;
    case 'Tailwind':
      if (item.params.mode === 'boost') addBoost(s, p.target, 2);
      else log(s, `Tailwind! The Break gains ${moveGap(s, 3)} (gap ${s.gap.length}).`);
      break;
    case 'Headwind':
      if (item.params.mode === 'boost') addBoost(s, p.target, -2);
      else log(s, `Headwind! The Break loses ${-moveGap(s, -3)} (gap ${s.gap.length}).`);
      break;
    case 'Panache':
      target().panacheUntil = item.player;
      log(s, `${cardName(s, p.target)} rides with Panache and is immune until ${actor.name}'s next turn.`);
      break;
  }
}

function addBoost(s: GameState, riderId: string, n: number) {
  s.boosts[riderId] = (s.boosts[riderId] ?? 0) + n;
  log(s, `${cardName(s, riderId)} ${n > 0 ? '+' : ''}${n}.`);
}

function raceRadio(s: GameState, actor: Player, targetId: string) {
  const t = player(s, targetId);
  const [r, n] = nextRandom(s.rngState);
  s.rngState = n;
  const cardId = t.hand.splice(Math.floor(r * t.hand.length), 1)[0];
  actor.hand.push(cardId);
  if (hasLegalPlay(s, actor.id, cardId)) {
    s.phase = { kind: 'forcedPlay', player: actor.id, cardId };
    log(s, `${actor.name} picks a card from ${t.name}'s hand and must play it now.`);
  } else {
    log(s, `${actor.name} picks ${cardName(s, cardId)} from ${t.name}'s hand. It can't be played, so it goes into their hand.`);
  }
}

/** Whether some legal play of this card exists for the player right now (used by Race Radio). */
export function hasLegalPlay(s: GameState, pid: string, cardId: string): boolean {
  const c = s.cards[cardId];
  if (c.kind === 'rider') return true;
  if (c.kind === 'road') return !s.finalKm;
  const riders = allRiders(s);
  const mine = riders.filter((x) => x.owner.id === pid);
  const tryParams: CardParams[] = [];
  for (const x of riders) {
    tryParams.push({ target: x.rider.cardId }, { mode: 'refresh', target: x.rider.cardId });
    for (const y of riders) tryParams.push({ target: x.rider.cardId, source: y.rider.cardId });
  }
  for (const x of mine)
    for (const y of mine) {
      tryParams.push({ mode: 'swap', from: x.rider.cardId, to: y.rider.cardId, what: 'exhaustion' });
      tryParams.push({ mode: 'swap', from: x.rider.cardId, to: y.rider.cardId, what: 'bottle' });
    }
  tryParams.push({}, { mode: 'gap' });
  for (const p of s.players) tryParams.push({ targetPlayer: p.id });
  return tryParams.some((params) => {
    try {
      validateCard(s, pid, c, params, 'order');
      return true;
    } catch {
      return false;
    }
  });
}

function doForcedPlay(s: GameState, pid: string, a: Action) {
  const ph = s.phase as Extract<GameState['phase'], { kind: 'forcedPlay' }>;
  const cardId = ph.cardId;
  s.phase = { kind: 'turn' };
  // Safety valve: if the card can no longer be played legally, it simply stays in the hand.
  if (!hasLegalPlay(s, pid, cardId)) {
    log(s, `${player(s, pid).name} can't play ${cardName(s, cardId)} after all, so it goes into their hand.`);
    return;
  }
  if (a.type === 'playRider' && a.cardId === cardId) playRider(s, pid, cardId, a.replace);
  else if (a.type === 'playRoad' && a.cardId === cardId) playRoad(s, pid, cardId);
  else if (a.type === 'playCard' && a.cardId === cardId) playCardAsOrder(s, pid, cardId, a.params ?? {});
  else {
    s.phase = ph;
    throw new RuleError(`You must play ${cardName(s, cardId)} now.`);
  }
}

function rain(s: GameState, actor: string) {
  const choices: Record<string, string[]> = {};
  for (const p of s.players) {
    const eligible = p.riders.filter((r) => !isImmuneTo(r, p, actor));
    if (!eligible.length) continue;
    const low = Math.min(...eligible.map((r) => ability(s, r)));
    const lowest = eligible.filter((r) => ability(s, r) === low).map((r) => r.cardId);
    if (lowest.length === 1) dropRider(s, p, lowest[0], 'in the rain');
    else choices[p.id] = lowest;
  }
  checkCaught(s);
  if (Object.keys(choices).length) s.phase = { kind: 'rainChoice', choices };
}

function doRainChoice(s: GameState, pid: string, riderId: string) {
  const ph = s.phase as Extract<GameState['phase'], { kind: 'rainChoice' }>;
  const options = ph.choices[pid];
  if (!options) throw new RuleError("You don't need to choose.");
  if (!options.includes(riderId)) throw new RuleError('Choose one of your lowest riders.');
  dropRider(s, player(s, pid), riderId, 'in the rain');
  delete ph.choices[pid];
  if (Object.keys(ph.choices).length === 0) {
    s.phase = { kind: 'turn' };
    checkCaught(s);
  }
}

function dropRider(s: GameState, p: Player, riderId: string, why: string) {
  p.riders = p.riders.filter((r) => r.cardId !== riderId);
  s.discard.push(riderId);
  log(s, `${p.name} loses ${cardName(s, riderId)} ${why}.`);
}

// --- End of turn, final kilometre and sprint ----------------------------------------

function endTurn(s: GameState) {
  const p = activePlayer(s);
  drawCards(s, p.id, 2);
  if (p.hand.length > HAND_LIMIT) {
    s.phase = { kind: 'handDiscard', player: p.id, count: p.hand.length - HAND_LIMIT };
    return;
  }
  startNextTurn(s);
}

function doHandDiscard(s: GameState, pid: string, ids: string[]) {
  const ph = s.phase as Extract<GameState['phase'], { kind: 'handDiscard' }>;
  if (ids.length !== ph.count) throw new RuleError(`Discard exactly ${ph.count} card${ph.count > 1 ? 's' : ''}.`);
  const p = player(s, pid);
  if (new Set(ids).size !== ids.length) throw new RuleError('Pick each card once.');
  ids.forEach((id) => takeFromHand(p, id));
  s.discard.push(...ids);
  startNextTurn(s);
}

function startNextTurn(s: GameState) {
  s.active = (s.active + 1) % s.players.length;
  const p = activePlayer(s);
  s.ordersUsed = 0;
  s.attackedThisTurn = false;
  s.refreshedThisTurn = false;
  s.gapChangedThisTurn = false;
  s.phase = { kind: 'turn' };
  for (const { rider } of allRiders(s)) {
    if (rider.panacheUntil === p.id) rider.panacheUntil = null;
    if (rider.wheelsucker?.until === p.id) rider.wheelsucker = null;
  }
  if (s.finalKm && s.finalKm.triggeredBy === p.id) {
    beginSprint(s);
    return;
  }
  log(s, `${p.name}'s turn.`);
}

function beginSprint(s: GameState) {
  const hasBreak = breakExists(s);
  if (hasBreak) log(s, `The Break stays away by ${s.gap} min! Riders still in the Peloton are out of the sprint.`);
  for (const p of s.players) {
    for (const r of [...p.riders]) {
      if (r.exhausted) dropRider(s, p, r.cardId, '(exhausted)');
      else if (hasBreak && r.group === 'peloton') dropRider(s, p, r.cardId, '(left behind in the Peloton)');
    }
  }
  s.boosts = {};
  const out = s.players.filter((p) => !p.riders.length).map((p) => p.name);
  const outText = out.length ? ` ${out.join(' and ')} ${out.length === 1 ? 'has' : 'have'} no riders left to sprint.` : '';
  log(s, `The sprint is on!${outText} Last chance to play reactions.`);
  openWindow(s, 'sprint', []);
}

function finishSprint(s: GameState) {
  const results = s.players.map((p) => {
    if (!p.riders.length) return { player: p.id, sprinter: null, total: -1, baseTotal: -1 };
    let best = p.riders[0];
    for (const r of p.riders) if (contestAbility(s, r) > contestAbility(s, best)) best = r;
    const total = contestAbility(s, best) + (p.riders.length - 1);
    const baseTotal = p.riders.reduce((t, r) => t + baseAbility(s, r), 0);
    return { player: p.id, sprinter: best.cardId, total, baseTotal };
  });
  const contenders = results.filter((r) => r.sprinter);
  let winners: string[] = [];
  if (contenders.length) {
    const top = Math.max(...contenders.map((r) => r.total));
    let tied = contenders.filter((r) => r.total === top);
    if (tied.length > 1) {
      const topBase = Math.max(...tied.map((r) => r.baseTotal));
      tied = tied.filter((r) => r.baseTotal === topBase);
    }
    winners = tied.map((r) => r.player);
  }
  s.sprintResults = results;
  s.winners = winners;
  s.phase = { kind: 'finished' };
  for (const r of results)
    if (r.sprinter) log(s, `${player(s, r.player).name} sprints with ${cardName(s, r.sprinter)}: ${r.total}.`);
  const names = winners.map((id) => player(s, id).name);
  log(s, winners.length === 1 ? `${names[0]} wins the race! Allez allez!` : winners.length ? `A dead heat between ${names.join(' and ')}! Settle it on the bike.` : 'Nobody finished the race.');
}

function log(s: GameState, msg: string) {
  s.log.push(msg);
}
