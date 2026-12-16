export type Surface = 'mountain' | 'hill' | 'cobbles' | 'flat';
export const SURFACES: Surface[] = ['mountain', 'hill', 'cobbles', 'flat'];

export type ActionName =
  | 'Empty Bottle'
  | 'Puncture'
  | 'Bridge the Gap'
  | 'Feed Zone'
  | 'Race Radio'
  | 'Rain'
  | 'Wheelsucker';

export type ReactionName = 'Energy Gel' | 'Domestique' | 'Headwind' | 'Tailwind' | 'Panache';

export type RiderType = 'Climber' | 'Puncheur' | 'Rouleur' | 'Sprinter';

export type Card =
  | { id: string; kind: 'rider'; name: string; riderType: RiderType; abilities: Record<Surface, number> }
  | { id: string; kind: 'road'; name: string; surface: Surface }
  | { id: string; kind: 'action'; name: ActionName; text: string }
  | { id: string; kind: 'reaction'; name: ReactionName; text: string };

/** House rulings for cases the printed rules leave open. Each maps to an open question in the spec. */
export interface Rulings {
  /** Q3: a reaction may be answered by another reaction. */
  reactionChaining: boolean;
  /** Q2: when every player ends up in the break, gap = combined ability of the attacker's lead + supporters. */
  allInBreakGap: 'leadTrio' | 'result';
  /** Q4: defenders may come from either group. */
  defendersFromAnyGroup: boolean;
  /** Q6: a gap of 0 means the break is caught. */
  gapZeroCatches: boolean;
  /** Q8: multiple Empty Bottles on one rider stack. */
  bottlesStack: boolean;
  /** Q12: fraction of the draw deck removed in a 2-player game (rounded down). */
  twoPlayerDeckFraction: number;
}

export const DEFAULT_RULINGS: Rulings = {
  reactionChaining: true,
  allInBreakGap: 'leadTrio',
  defendersFromAnyGroup: true,
  gapZeroCatches: true,
  bottlesStack: true,
  twoPlayerDeckFraction: 1 / 3,
};

export type Group = 'peloton' | 'break';

export interface RiderInPlay {
  cardId: string;
  group: Group;
  exhausted: boolean;
  /** Why the rider is tired, for display. */
  tiredBy?: string;
  bottles: number;
  /** Panache: immune until the start of this player's next turn. */
  panacheUntil: string | null;
  /** Wheelsucker: copies another rider's base abilities until the start of `until`'s next turn. */
  wheelsucker: { copyOf: string; until: string } | null;
}

export interface Player {
  id: string;
  name: string;
  hand: string[];
  riders: RiderInPlay[];
}

/** Parameters for playing an action or reaction card. */
export type CardParams =
  | { mode?: undefined; target?: string; source?: string; targetPlayer?: string }
  | { mode: 'refresh'; target: string }
  | { mode: 'boost'; target: string }
  | { mode: 'gap' }
  | { mode: 'swap'; from: string; to: string; what: 'exhaustion' | 'bottle' };

export interface StackItem {
  player: string;
  cardId: string;
  params: CardParams;
}

export type WindowContext = 'order' | 'attack' | 'sprint';

export interface ReactionWindow {
  context: WindowContext;
  stack: StackItem[];
  passed: string[];
}

export interface AttackState {
  initiator: string;
  lead: string;
  supporters: string[];
  bridging: boolean;
  responders: string[]; // players still to respond, clockwise
  joiners: Record<string, string[]>;
  defenders: Record<string, string[]>;
}

export type Phase =
  | { kind: 'turn' }
  | { kind: 'attackResponse'; player: string }
  | { kind: 'reaction' }
  | { kind: 'handDiscard'; player: string; count: number }
  | { kind: 'rainChoice'; choices: Record<string, string[]> }
  | { kind: 'forcedPlay'; player: string; cardId: string }
  | { kind: 'finished' };

export interface SprintResult {
  player: string;
  sprinter: string | null;
  total: number;
  baseTotal: number;
}

export interface GameState {
  version: number;
  rulings: Rulings;
  cards: Record<string, Card>;
  players: Player[];
  deck: string[]; // index 0 = top
  gap: string[];
  discard: string[];
  road: Surface;
  roadCardId: string | null;
  active: number;
  ordersUsed: number;
  attackedThisTurn: boolean;
  refreshedThisTurn: boolean;
  gapChangedThisTurn: boolean;
  finalKm: { triggeredBy: string } | null;
  phase: Phase;
  window: ReactionWindow | null;
  attack: AttackState | null;
  boosts: Record<string, number>; // contest modifiers by rider id
  sprintResults: SprintResult[] | null;
  winners: string[] | null;
  rngState: number;
  /** Draw deck size when the race started: the race distance, for the profile. */
  startDeck?: number;
  log: string[];
}

export type Action =
  | { type: 'playRider'; cardId: string; replace?: string }
  | { type: 'playRoad'; cardId: string }
  | { type: 'playCard'; cardId: string; params?: CardParams }
  | { type: 'draw' }
  | { type: 'attack'; lead: string; supporters?: string[] }
  | { type: 'attackResponse'; mode: 'join' | 'defend' | 'pass'; riders?: string[] }
  | { type: 'pass' }
  | { type: 'refresh'; discard: string; rider: string }
  | { type: 'changeGap'; rider: string; direction: 'up' | 'down' }
  | { type: 'endTurn' }
  | { type: 'discard'; cardIds: string[] }
  | { type: 'rainChoice'; rider: string };

export class RuleError extends Error {}
