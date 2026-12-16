import type { Action, PlayerView } from '../engine';

export interface LobbyPlayer {
  id: string;
  name: string;
  connected: boolean;
}

export type ClientMessage =
  | { t: 'hello'; token: string; name: string }
  | { t: 'start' }
  | { t: 'action'; action: Action };

export type ServerMessage =
  | {
      t: 'room';
      you: string;
      hostId: string | null;
      players: LobbyPlayer[];
      view: PlayerView | null;
      /** When the open reaction window auto-passes, in ms since epoch. */
      reactionDeadline: number | null;
    }
  | { t: 'error'; message: string };
