import { newGame, GameState, Surface, RiderInPlay, applyAction, Action } from '../src/engine';

export const rid = (name: string) => `rider-${name.toLowerCase()}`;

export interface Scenario {
  riders: Record<string, (string | Partial<RiderInPlay> & { name: string })[]>;
  hands?: Record<string, string[]>;
  road?: Surface;
  deckSize?: number;
  active?: string;
}

/** Builds a game, then replaces riders, hands, road and deck with a controlled scenario. */
export function scenario(sc: Scenario): GameState {
  const ids = Object.keys(sc.riders);
  const s = newGame({ players: ids.map((id) => ({ id, name: id.toUpperCase() })), seed: 42, firstPlayer: sc.active ?? ids[0] });
  const used = new Set<string>();
  for (const p of s.players) {
    p.riders = sc.riders[p.id].map((r) => {
      const spec = typeof r === 'string' ? { name: r } : r;
      const cardId = rid(spec.name);
      used.add(cardId);
      return { cardId, group: 'peloton', exhausted: false, bottles: 0, panacheUntil: null, wheelsucker: null, ...spec, name: undefined } as unknown as RiderInPlay;
    });
    p.hand = sc.hands?.[p.id] ?? [];
    p.hand.forEach((c) => used.add(c));
  }
  if (sc.road) s.road = sc.road;
  const pool = Object.keys(s.cards).filter((id) => !used.has(id));
  s.deck = pool.slice(0, sc.deckSize ?? 20);
  s.gap = [];
  s.discard = [];
  s.log = [];
  return s;
}

export function run(s: GameState, steps: [string, Action][]): GameState {
  return steps.reduce((st, [pid, a]) => applyAction(st, pid, a), s);
}

export function rider(s: GameState, name: string) {
  for (const p of s.players) {
    const r = p.riders.find((x) => x.cardId === rid(name));
    if (r) return r;
  }
  return undefined;
}

/** Makes a break exist with the given riders and gap. */
export function withBreak(s: GameState, names: string[], gap: number): GameState {
  for (const n of names) rider(s, n)!.group = 'break';
  s.gap = s.deck.splice(0, gap);
  return s;
}
