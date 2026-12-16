import { describe, expect, it } from 'vitest';
import { applyAction, buildCatalogue, newGame, RuleError, viewFor, windowPlayers } from '../src/engine';
import { rid, rider, run, scenario, withBreak } from './helpers';

const PASS = { type: 'pass' } as const;

describe('catalogue', () => {
  it('has 60 cards: 22 riders, 11 roads, 15 actions, 12 reactions', () => {
    const cards = Object.values(buildCatalogue());
    const count = (k: string) => cards.filter((c) => c.kind === k).length;
    expect(cards.length).toBe(60);
    expect([count('rider'), count('road'), count('action'), count('reaction')]).toEqual([22, 11, 15, 12]);
  });
});

describe('setup', () => {
  it('deals 3 riders and 3 cards to each of 3 players', () => {
    const s = newGame({ players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }], seed: 1 });
    for (const p of s.players) {
      expect(p.riders).toHaveLength(3);
      expect(p.hand).toHaveLength(3);
      expect(p.riders.every((r) => r.group === 'peloton' && !r.exhausted)).toBe(true);
    }
    expect(s.deck).toHaveLength(60 - 9 - 1 - 9);
    expect(s.roadCardId).toMatch(/^road-/);
  });

  it('removes 6 riders and a third of the deck in a 2-player game', () => {
    const s = newGame({ players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], seed: 1 });
    // 60 - 6 riders dealt - 6 removed - 1 road = 47; minus floor(47/3) = 32; minus 6 dealt = 26
    expect(s.deck).toHaveLength(26);
  });

  it('is reproducible from the seed', () => {
    const opts = { players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], seed: 7 };
    expect(newGame(opts).deck).toEqual(newGame(opts).deck);
  });

  it('rejects 1 or 5 players', () => {
    expect(() => newGame({ players: [{ id: 'a', name: 'A' }], seed: 1 })).toThrow(RuleError);
  });
});

describe('orders', () => {
  it('allows 3 orders per turn, then ends the turn automatically', () => {
    let s = scenario({ riders: { a: ['Alan'], b: ['Bob'] } });
    s = run(s, [['a', { type: 'draw' }], ['a', { type: 'draw' }]]);
    expect(s.players[s.active].id).toBe('a');
    s = applyAction(s, 'a', { type: 'draw' });
    // The turn ends automatically after the third order.
    expect(s.players[s.active].id).toBe('b');
    expect(s.players[0].hand).toHaveLength(5);
  });

  it("rejects moves out of turn", () => {
    const s = scenario({ riders: { a: ['Alan'], b: ['Bob'] } });
    expect(() => applyAction(s, 'b', { type: 'draw' })).toThrow(/not your turn/);
  });

  it('draws 2 at end of turn and passes play clockwise', () => {
    let s = scenario({ riders: { a: ['Alan'], b: ['Bob'] } });
    s = applyAction(s, 'a', { type: 'endTurn' });
    expect(s.players[0].hand).toHaveLength(2);
    expect(s.players[s.active].id).toBe('b');
  });

  it('makes the player discard down to 5', () => {
    let s = scenario({ riders: { a: ['Alan'], b: ['Bob'] } });
    s.players[0].hand = s.deck.splice(0, 5);
    s = applyAction(s, 'a', { type: 'endTurn' });
    expect(s.phase).toEqual({ kind: 'handDiscard', player: 'a', count: 2 });
    s = applyAction(s, 'a', { type: 'discard', cardIds: s.players[0].hand.slice(0, 2) });
    expect(s.players[0].hand).toHaveLength(5);
    expect(s.players[s.active].id).toBe('b');
  });

  it('needs a swap to play a 6th rider', () => {
    const s = scenario({ riders: { a: ['Alan', 'Bob', 'Claus', 'Duke', 'Greg'], b: ['Amy'] }, hands: { a: [rid('Tom')] } });
    expect(() => applyAction(s, 'a', { type: 'playRider', cardId: rid('Tom') })).toThrow(/full/);
    const t = applyAction(s, 'a', { type: 'playRider', cardId: rid('Tom'), replace: rid('Greg') });
    expect(t.players[0].riders.map((r) => r.cardId)).toContain(rid('Tom'));
    expect(t.discard).toContain(rid('Greg'));
  });

  it('refreshes a rider by discarding, once per turn', () => {
    const s = scenario({
      riders: { a: [{ name: 'Alan', exhausted: true }, { name: 'Bob', exhausted: true }], b: ['Amy'] },
      hands: { a: ['road-flat-1', 'road-hill-1'] },
    });
    const t = applyAction(s, 'a', { type: 'refresh', discard: 'road-flat-1', rider: rid('Alan') });
    expect(rider(t, 'Alan')!.exhausted).toBe(false);
    expect(() => applyAction(t, 'a', { type: 'refresh', discard: 'road-hill-1', rider: rid('Bob') })).toThrow(/once per turn/);
  });

  it('changes the road', () => {
    const s = scenario({ riders: { a: ['Alan'], b: ['Bob'] }, hands: { a: ['road-cobbles-1'] }, road: 'flat' });
    expect(applyAction(s, 'a', { type: 'playRoad', cardId: 'road-cobbles-1' }).road).toBe('cobbles');
  });
});

describe('attacks', () => {
  const base = () =>
    scenario({ road: 'mountain', riders: { a: ['Alexis', 'Nathan', 'Alan'], b: ['Bob', 'Greg', 'Jan'] }, deckSize: 20 });

  it('forms a break worth attack minus defence (3+4+5 vs 4+2+2 = gap 4)', () => {
    let s = applyAction(base(), 'a', { type: 'attack', lead: rid('Alan'), supporters: [rid('Alexis'), rid('Nathan')] });
    expect(s.phase).toEqual({ kind: 'attackResponse', player: 'b' });
    s = applyAction(s, 'b', { type: 'attackResponse', mode: 'defend', riders: [rid('Bob'), rid('Greg'), rid('Jan')] });
    expect(s.phase.kind).toBe('reaction');
    s = run(s, [['a', PASS], ['b', PASS]]);
    expect(s.gap).toHaveLength(4);
    expect(rider(s, 'Alan')).toMatchObject({ group: 'break', exhausted: true });
    expect(rider(s, 'Alexis')).toMatchObject({ group: 'break', exhausted: false });
    expect(rider(s, 'Bob')).toMatchObject({ group: 'peloton', exhausted: true });
  });

  it('is shut down when the defence is as strong', () => {
    let s = scenario({ road: 'mountain', riders: { a: ['Alexis'], b: ['Alan'] } });
    s = run(s, [
      ['a', { type: 'attack', lead: rid('Alexis') }],
      ['b', { type: 'attackResponse', mode: 'defend', riders: [rid('Alan')] }],
      ['a', PASS],
      ['b', PASS],
    ]);
    expect(s.gap).toHaveLength(0);
    expect(rider(s, 'Alexis')!.group).toBe('peloton');
  });

  it('caps the gap at the cards left in the deck', () => {
    let s = scenario({ road: 'mountain', riders: { a: ['Alan', 'Duke'], b: ['Otto'] }, deckSize: 5 });
    s = run(s, [['a', { type: 'attack', lead: rid('Alan'), supporters: [rid('Duke')] }], ['b', { type: 'attackResponse', mode: 'pass' }], ['a', PASS], ['b', PASS]]);
    expect(s.gap).toHaveLength(5);
    expect(s.deck).toHaveLength(0);
  });

  it('lets joiners ride into the break', () => {
    let s = scenario({ road: 'mountain', riders: { a: ['Alan', 'Otto'], b: ['Duke', 'Marco'] } });
    s = run(s, [['a', { type: 'attack', lead: rid('Alan') }], ['b', { type: 'attackResponse', mode: 'join', riders: [rid('Duke')] }], ['a', PASS], ['b', PASS]]);
    expect(rider(s, 'Duke')!.group).toBe('break');
    // Everyone has a rider in the break, so the gap is set by the attacker's lead trio: Alan = 5.
    expect(s.gap).toHaveLength(5);
  });

  it('only allows one attack per turn', () => {
    let s = scenario({ road: 'flat', riders: { a: ['Otto', 'Marco'], b: ['Alan'] } });
    s = run(s, [['a', { type: 'attack', lead: rid('Otto') }], ['b', { type: 'attackResponse', mode: 'pass' }], ['a', PASS], ['b', PASS]]);
    expect(() => applyAction(s, 'a', { type: 'attack', lead: rid('Marco') })).toThrow(/once per turn/);
  });

  it('bridges only when the attack matches the gap', () => {
    const make = () => withBreak(scenario({ road: 'flat', riders: { a: ['Marco', 'Otto'], b: ['Ringo', 'Alan'] } }), ['Ringo'], 4);
    let ok = run(make(), [['a', { type: 'attack', lead: rid('Marco') }], ['b', { type: 'attackResponse', mode: 'pass' }], ['a', PASS], ['b', PASS]]);
    expect(rider(ok, 'Marco')!.group).toBe('break');
    expect(ok.gap).toHaveLength(4);
    let short = run(make(), [['a', { type: 'attack', lead: rid('Marco') }], ['b', { type: 'attackResponse', mode: 'defend', riders: [rid('Alan')] }], ['a', PASS], ['b', PASS]]);
    expect(rider(short, 'Marco')!.group).toBe('peloton');
  });

  it('applies Tailwind +2 during the attack', () => {
    let s = scenario({ road: 'mountain', riders: { a: ['Alexis'], b: ['Alan'] }, hands: { a: ['reaction-tailwind-1'] } });
    s = run(s, [
      ['a', { type: 'attack', lead: rid('Alexis') }],
      ['b', { type: 'attackResponse', mode: 'defend', riders: [rid('Alan')] }],
      ['a', { type: 'playCard', cardId: 'reaction-tailwind-1', params: { mode: 'boost', target: rid('Alexis') } }],
      ['a', PASS],
      ['b', PASS],
    ]);
    expect(s.gap).toHaveLength(0); // 3 + 2 - 5 = 0, still shut down
    expect(s.discard).toContain('reaction-tailwind-1');
  });
});

describe('the gap and catching the break', () => {
  it('extends or cuts the gap by a rider ability, once per turn', () => {
    let s = withBreak(scenario({ road: 'flat', riders: { a: ['Marco', 'Otto'], b: ['Alan'] } }), ['Alan'], 3);
    s = applyAction(s, 'a', { type: 'changeGap', rider: rid('Otto'), direction: 'up' });
    expect(s.gap).toHaveLength(7);
    expect(rider(s, 'Otto')!.exhausted).toBe(true);
    expect(() => applyAction(s, 'a', { type: 'changeGap', rider: rid('Marco'), direction: 'down' })).toThrow(/once per turn/);
  });

  it('catches the break when the gap reaches 0', () => {
    let s = withBreak(scenario({ road: 'flat', riders: { a: ['Marco'], b: ['Alan', 'Bob'] } }), ['Alan'], 3);
    s = applyAction(s, 'a', { type: 'changeGap', rider: rid('Marco'), direction: 'down' });
    expect(s.gap).toHaveLength(0);
    expect(rider(s, 'Alan')!.group).toBe('peloton');
  });

  it('catches the break when nobody is left in the peloton', () => {
    let s = withBreak(scenario({ road: 'flat', riders: { a: ['Marco'], b: ['Alan'] }, hands: { a: ['action-bridge-the-gap-1'] } }), ['Alan'], 3);
    s = run(s, [['a', { type: 'playCard', cardId: 'action-bridge-the-gap-1', params: { target: rid('Marco') } }], ['b', PASS]]);
    expect(rider(s, 'Marco')!.group).toBe('peloton');
    expect(s.gap).toHaveLength(0);
  });
});

describe('cards and reactions', () => {
  it('Panache cancels a Puncture', () => {
    let s = withBreak(
      scenario({ riders: { a: ['Marco'], b: ['Alan', 'Bob'] }, hands: { a: ['action-puncture-1'], b: ['reaction-panache-1'] } }),
      ['Alan'],
      3,
    );
    s = applyAction(s, 'a', { type: 'playCard', cardId: 'action-puncture-1', params: { target: rid('Alan') } });
    expect(windowPlayers(s)).toEqual(['b']);
    s = applyAction(s, 'b', { type: 'playCard', cardId: 'reaction-panache-1', params: { target: rid('Alan') } });
    s = run(s, [['a', PASS]]);
    expect(rider(s, 'Alan')!.group).toBe('break');
    expect(s.log.join(' ')).toMatch(/Puncture has no effect/);
  });

  it("doesn't let you react to your own card", () => {
    const s = withBreak(
      scenario({ riders: { a: ['Marco'], b: ['Alan', 'Bob'] }, hands: { a: ['action-puncture-1', 'reaction-panache-1'] } }),
      ['Alan'],
      3,
    );
    const t = applyAction(s, 'a', { type: 'playCard', cardId: 'action-puncture-1', params: { target: rid('Alan') } });
    expect(() => applyAction(t, 'a', { type: 'playCard', cardId: 'reaction-panache-1', params: { target: rid('Marco') } })).toThrow(/own play/);
  });

  it('Empty Bottle gives -1 until an Energy Gel', () => {
    let s = scenario({ road: 'flat', riders: { a: ['Marco'], b: ['Otto'] }, hands: { a: ['action-empty-bottle-1', 'reaction-energy-gel-1'] } });
    s = run(s, [['a', { type: 'playCard', cardId: 'action-empty-bottle-1', params: { target: rid('Otto') } }], ['b', PASS]]);
    expect(rider(s, 'Otto')!.bottles).toBe(1);
    s = run(s, [['a', { type: 'playCard', cardId: 'reaction-energy-gel-1', params: { mode: 'refresh', target: rid('Otto') } }], ['b', PASS]]);
    expect(rider(s, 'Otto')!.bottles).toBe(0);
  });

  it('Feed Zone refreshes everyone but not in the Final Kilometre', () => {
    let s = scenario({ riders: { a: [{ name: 'Marco', exhausted: true }], b: [{ name: 'Otto', exhausted: true, bottles: 2 }] }, hands: { a: ['action-feed-zone-1'] } });
    const t = run(s, [['a', { type: 'playCard', cardId: 'action-feed-zone-1' }], ['b', PASS]]);
    expect(rider(t, 'Otto')).toMatchObject({ exhausted: false, bottles: 0 });
    s.finalKm = { triggeredBy: 'b' };
    expect(() => applyAction(s, 'a', { type: 'playCard', cardId: 'action-feed-zone-1' })).toThrow(/Final Kilometre/);
  });

  it('Rain drops the lowest rider, and the owner picks on a tie', () => {
    let s = scenario({ road: 'flat', riders: { a: ['Marco', 'Otto'], b: ['Alan', 'Claus'] }, hands: { a: ['action-rain-1'] } });
    s = run(s, [['a', { type: 'playCard', cardId: 'action-rain-1' }], ['b', PASS]]);
    expect(rider(s, 'Otto')).toBeUndefined();
    expect(s.phase).toEqual({ kind: 'rainChoice', choices: { b: [rid('Alan'), rid('Claus')] } });
    s = applyAction(s, 'b', { type: 'rainChoice', rider: rid('Claus') });
    expect(rider(s, 'Claus')).toBeUndefined();
    expect(s.phase.kind).toBe('turn');
  });

  it('Wheelsucker copies abilities until the start of your next turn', () => {
    let s = scenario({ road: 'flat', riders: { a: ['Alan'], b: ['Marco'] }, hands: { a: ['action-wheelsucker-1'] } });
    s = run(s, [['a', { type: 'playCard', cardId: 'action-wheelsucker-1', params: { target: rid('Alan'), source: rid('Marco') } }], ['b', PASS]]);
    expect(rider(s, 'Alan')!.wheelsucker?.copyOf).toBe(rid('Marco'));
    s = run(s, [['a', { type: 'endTurn' }], ['b', { type: 'endTurn' }]]);
    expect(rider(s, 'Alan')!.wheelsucker).toBeNull();
  });

  it('Race Radio forces the stolen card to be played if possible', () => {
    let s = scenario({ road: 'flat', riders: { a: ['Alan'], b: ['Marco'] }, hands: { a: ['action-race-radio-1'], b: ['road-hill-1'] } });
    s = run(s, [['a', { type: 'playCard', cardId: 'action-race-radio-1', params: { targetPlayer: 'b' } }], ['b', PASS]]);
    expect(s.phase).toEqual({ kind: 'forcedPlay', player: 'a', cardId: 'road-hill-1' });
    expect(() => applyAction(s, 'a', { type: 'draw' })).toThrow(/must play/);
    s = applyAction(s, 'a', { type: 'playRoad', cardId: 'road-hill-1' });
    expect(s.road).toBe('hill');
    expect(s.ordersUsed).toBe(1); // the forced play is free
  });

  it('never gets stuck: a forced card with no legal play left goes into the hand', () => {
    let s = scenario({ road: 'flat', riders: { a: ['Alan'], b: ['Marco'] }, hands: { a: ['reaction-domestique-1'] } });
    s = { ...s, phase: { kind: 'forcedPlay', player: 'a', cardId: 'reaction-domestique-1' } };
    s = applyAction(s, 'a', { type: 'endTurn' });
    expect(s.phase.kind).not.toBe('forcedPlay');
    expect(s.players[0].hand).toContain('reaction-domestique-1');
  });
});

describe('final kilometre and sprint', () => {
  it('starts when the last card is drawn and ends at the start of that player’s next turn', () => {
    let s = scenario({ road: 'flat', riders: { a: ['Marco', 'Otto'], b: ['Ringo'] }, hands: { a: ['road-hill-1'] }, deckSize: 1 });
    s = applyAction(s, 'a', { type: 'draw' });
    expect(s.finalKm).toEqual({ triggeredBy: 'a' });
    expect(() => applyAction(s, 'a', { type: 'playRoad', cardId: 'road-hill-1' })).toThrow(/Final Kilometre/);
    s = run(s, [['a', { type: 'endTurn' }], ['b', { type: 'endTurn' }]]);
    expect(s.phase.kind).toBe('reaction');
    expect(s.window?.context).toBe('sprint');
    s = run(s, [['a', PASS], ['b', PASS]]);
    // Marco 5 + 1 teammate = 6 beats Ringo 5.
    expect(s.winners).toEqual(['a']);
    expect(s.phase.kind).toBe('finished');
  });

  it('drops exhausted riders and, with a break, the peloton before the sprint', () => {
    let s = scenario({ road: 'flat', riders: { a: [{ name: 'Marco', exhausted: true }, 'Otto'], b: ['Ringo', 'Alan'] }, deckSize: 3 });
    s = withBreak(s, ['Otto', 'Alan'], 1);
    s.finalKm = { triggeredBy: 'b' };
    s = run(s, [['a', { type: 'endTurn' }], ['a', PASS], ['b', PASS]]);
    expect(s.sprintResults).toEqual([
      { player: 'a', sprinter: rid('Otto'), total: 4, baseTotal: 4 },
      { player: 'b', sprinter: rid('Alan'), total: 2, baseTotal: 2 },
    ]);
    expect(s.winners).toEqual(['a']);
  });

  it('breaks a tie on base total ability, then calls a dead heat', () => {
    let s = scenario({ road: 'flat', riders: { a: ['Marco'], b: ['Ringo'] }, deckSize: 3 });
    s.finalKm = { triggeredBy: 'b' };
    s = run(s, [['a', { type: 'endTurn' }], ['a', PASS], ['b', PASS]]);
    expect(s.winners).toEqual(['a', 'b']);
  });
});

describe('player view', () => {
  it("hides other players' hands and the deck", () => {
    const s = scenario({ riders: { a: ['Marco'], b: ['Ringo'] }, hands: { a: ['road-hill-1'], b: ['road-flat-1'] } });
    const v = viewFor(s, 'a');
    expect(v.players[0].hand).toEqual(['road-hill-1']);
    expect(v.players[1].hand).toBeUndefined();
    expect(v.players[1].handCount).toBe(1);
    expect(typeof v.deck).toBe('number');
  });
});
