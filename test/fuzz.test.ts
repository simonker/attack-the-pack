import { describe, expect, it } from 'vitest';
import { Action, GameState, RuleError, allRiders, applyAction, newGame, windowPlayers } from '../src/engine';

/** Every action a player might try right now; the engine decides which are legal. */
function candidates(s: GameState, pid: string): Action[] {
  const me = s.players.find((p) => p.id === pid)!;
  const riders = allRiders(s).map((x) => x.rider.cardId);
  const mine = me.riders.map((r) => r.cardId);
  const out: Action[] = [];
  for (const c of me.hand) {
    out.push({ type: 'playRider', cardId: c }, { type: 'playRoad', cardId: c }, { type: 'playCard', cardId: c, params: {} });
    if (mine[0]) out.push({ type: 'playRider', cardId: c, replace: mine[0] });
    out.push({ type: 'playCard', cardId: c, params: { mode: 'gap' } });
    for (const t of riders) {
      out.push({ type: 'playCard', cardId: c, params: { target: t } });
      out.push({ type: 'playCard', cardId: c, params: { mode: 'boost', target: t } });
      out.push({ type: 'playCard', cardId: c, params: { mode: 'refresh', target: t } });
      for (const u of riders) out.push({ type: 'playCard', cardId: c, params: { target: t, source: u } });
    }
    for (const p of s.players) out.push({ type: 'playCard', cardId: c, params: { targetPlayer: p.id } });
    for (const r of mine) out.push({ type: 'refresh', discard: c, rider: r });
    for (const f of mine)
      for (const t of mine)
        for (const what of ['exhaustion', 'bottle'] as const)
          out.push({ type: 'playCard', cardId: c, params: { mode: 'swap', from: f, to: t, what } });
  }
  for (const r of mine) {
    out.push({ type: 'attack', lead: r, supporters: mine.filter((x) => x !== r).slice(0, 2) });
    out.push({ type: 'attack', lead: r });
    out.push({ type: 'changeGap', rider: r, direction: 'up' }, { type: 'changeGap', rider: r, direction: 'down' });
    out.push({ type: 'rainChoice', rider: r });
  }
  out.push({ type: 'attackResponse', mode: 'join', riders: mine.slice(0, 3) });
  out.push({ type: 'attackResponse', mode: 'defend', riders: mine.slice(0, 2) });
  out.push({ type: 'attackResponse', mode: 'pass' });
  out.push({ type: 'draw' }, { type: 'pass' });
  if (s.phase.kind === 'handDiscard') out.push({ type: 'discard', cardIds: me.hand.slice(0, s.phase.count) });
  out.push({ type: 'endTurn' });
  return out;
}

function whoActs(s: GameState): string[] {
  switch (s.phase.kind) {
    case 'turn':
      return [s.players[s.active].id];
    case 'reaction':
      return windowPlayers(s);
    case 'rainChoice':
      return Object.keys(s.phase.choices);
    case 'finished':
      return [];
    default:
      return [s.phase.player];
  }
}

function playRandomGame(seed: number, n: number): GameState {
  let rnd = seed;
  const rand = () => ((rnd = (rnd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  let s = newGame({ players: Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}` })), seed });
  for (let step = 0; step < 20000 && s.phase.kind !== 'finished'; step++) {
    const actors = whoActs(s);
    const pid = actors[Math.floor(rand() * actors.length)];
    const cands = candidates(s, pid).sort(() => rand() - 0.5);
    // Bias towards ending turns sometimes so games progress.
    if (s.phase.kind === 'turn' && rand() < 0.25) cands.unshift({ type: 'endTurn' });
    let moved = false;
    for (const a of cands) {
      try {
        s = applyAction(s, pid, a);
        moved = true;
        break;
      } catch (e) {
        if (!(e instanceof RuleError)) throw e;
      }
    }
    if (!moved) throw new Error(`Stuck: ${pid} has no legal move in phase ${JSON.stringify(s.phase)}`);
    try { checkInvariants(s); } catch (e) { console.log(s.log.slice(-6).join("\n"), JSON.stringify(s.phase)); throw e; }
  }
  return s;
}

function checkInvariants(s: GameState) {
  const all = [
    ...s.deck,
    ...s.gap,
    ...s.discard,
    ...(s.roadCardId ? [s.roadCardId] : []),
    ...s.players.flatMap((p) => [...p.hand, ...p.riders.map((r) => r.cardId)]),
  ];
  // Cards are never duplicated (2-player games remove some cards, so <= 60).
  expect(new Set(all).size).toBe(all.length);
  for (const p of s.players) expect(p.riders.length).toBeLessThanOrEqual(5);
  const inBreak = allRiders(s).some((x) => x.rider.group === 'break');
  if (!inBreak && s.phase.kind !== 'finished' && s.window?.context !== 'sprint') expect(s.gap.length).toBe(0);
}

describe('random full games', () => {
  for (const n of [2, 3, 4]) {
    it(`finishes 12 random ${n}-player races without breaking a rule`, () => {
      for (let seed = 1; seed <= 12; seed++) {
        const s = playRandomGame(seed * 97 + n, n);
        if (s.phase.kind !== 'finished') console.log('unfinished', seed, s.deck.length, s.gap.length, s.log.slice(-8).join(' | '));
        expect(s.phase.kind).toBe('finished');
        expect(s.winners).not.toBeNull();
      }
    }, 120_000);
  }
});
