import type { GameState } from './types';

/** What one player is allowed to see: their own hand, never anyone else's or the deck order. */
export function viewFor(s: GameState, playerId: string | null) {
  return {
    ...s,
    rngState: undefined,
    deck: s.deck.length,
    gap: s.gap.length,
    players: s.players.map((p) => ({
      ...p,
      hand: p.id === playerId ? p.hand : undefined,
      handCount: p.hand.length,
    })),
    phase:
      s.phase.kind === 'forcedPlay' && s.phase.player !== playerId
        ? { kind: 'forcedPlay' as const, player: s.phase.player, cardId: null }
        : s.phase,
  };
}

export type PlayerView = ReturnType<typeof viewFor>;
