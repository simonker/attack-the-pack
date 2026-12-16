import { Action, GameState, RuleError, applyAction, newGame, viewFor, windowPlayers } from '../src/engine';
import type { ClientMessage, LobbyPlayer, ServerMessage } from '../src/shared/protocol';

/** Seconds each reaction window stays open before everyone still deciding auto-passes. */
const REACTION_SECONDS = 25;

interface Seat {
  id: string;
  name: string;
  token: string;
}

interface Stored {
  seats: Seat[];
  hostId: string | null;
  game: GameState | null;
  reactionDeadline: number | null;
}

type Socket = WebSocket & {
  serializeAttachment(v: unknown): void;
  deserializeAttachment(): { id?: string } | null;
};

/** One Durable Object per race: holds the lobby and the game, and talks to players over WebSockets. */
export class GameRoom implements DurableObject {
  private data: Stored | null = null;

  constructor(private ctx: DurableObjectState) {}

  private async load(): Promise<Stored> {
    this.data ??= (await this.ctx.storage.get<Stored>('room')) ?? { seats: [], hostId: null, game: null, reactionDeadline: null };
    return this.data;
  }

  private async save() {
    await this.ctx.storage.put('room', this.data!);
  }

  async fetch(): Promise<Response> {
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const d = await this.load();
    let msg: ClientMessage;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    } catch {
      return send(ws, { t: 'error', message: 'Bad message.' });
    }
    try {
      if (msg.t === 'hello') return await this.hello(ws as Socket, d, msg.token, msg.name);
      const id = seatId(ws);
      const seat = d.seats.find((s) => s.id === id);
      if (!seat) return send(ws, { t: 'error', message: 'Join the race first.' });
      if (msg.t === 'start') return await this.start(d, seat);
      if (msg.t === 'action') return await this.act(d, seat.id, msg.action);
    } catch (e) {
      send(ws, { t: 'error', message: e instanceof RuleError ? e.message : 'Something went wrong.' });
      if (!(e instanceof RuleError)) console.error(e);
    }
  }

  async webSocketClose(ws: WebSocket) {
    const d = await this.load();
    try {
      ws.close();
    } catch {
      /* already closed */
    }
    this.broadcast(d, ws);
  }

  private async hello(ws: Socket, d: Stored, token: string, name: string) {
    if (typeof token !== 'string' || token.length < 16) return send(ws, { t: 'error', message: 'Bad token.' });
    let seat = d.seats.find((s) => s.token === token);
    if (!seat) {
      if (d.game) return send(ws, { t: 'error', message: 'This race has already started.' });
      if (d.seats.length >= 4) return send(ws, { t: 'error', message: 'This race is full (4 players max).' });
      const clean = String(name ?? '').trim().slice(0, 24) || 'Rider';
      seat = { id: crypto.randomUUID(), token, name: clean };
      d.seats.push(seat);
      d.hostId ??= seat.id;
      await this.save();
    }
    // Only one live connection per seat: close older tabs.
    for (const other of this.ctx.getWebSockets()) {
      if (other !== ws && seatId(other) === seat.id) other.close(4000, 'Opened somewhere else');
    }
    ws.serializeAttachment({ id: seat.id });
    this.broadcast(d);
  }

  private async start(d: Stored, seat: Seat) {
    if (d.game) throw new RuleError('The race has already started.');
    if (seat.id !== d.hostId) throw new RuleError('Only the host can start the race.');
    if (d.seats.length < 2) throw new RuleError('You need at least 2 players.');
    const seed = crypto.getRandomValues(new Uint32Array(1))[0];
    d.game = newGame({ players: d.seats.map((s) => ({ id: s.id, name: s.name })), seed });
    await this.afterChange(d);
  }

  private async act(d: Stored, playerId: string, action: Action) {
    if (!d.game) throw new RuleError('The race has not started yet.');
    const before = d.game.window;
    d.game = applyAction(d.game, playerId, action);
    // A new card on the stack restarts the clock; passes don't.
    const restart = !before || (d.game.window?.stack.length ?? 0) !== before.stack.length;
    await this.afterChange(d, restart);
  }

  private async afterChange(d: Stored, restartClock = true) {
    const g = d.game!;
    if (g.phase.kind === 'reaction') {
      if (restartClock || !d.reactionDeadline) d.reactionDeadline = Date.now() + REACTION_SECONDS * 1000;
      await this.ctx.storage.setAlarm(d.reactionDeadline);
    } else {
      d.reactionDeadline = null;
      await this.ctx.storage.deleteAlarm();
    }
    await this.save();
    this.broadcast(d);
  }

  /** Reaction window timed out: everyone still deciding passes. */
  async alarm() {
    const d = await this.load();
    let g = d.game;
    if (!g || g.phase.kind !== 'reaction') return;
    for (const pid of windowPlayers(g)) {
      if (g.phase.kind !== 'reaction') break;
      g = applyAction(g, pid, { type: 'pass' });
    }
    d.game = g;
    await this.afterChange(d, true);
  }

  private broadcast(d: Stored, closing?: WebSocket) {
    const sockets = this.ctx.getWebSockets().filter((ws) => ws !== closing);
    const live = new Set(sockets.map(seatId));
    const players: LobbyPlayer[] = d.seats.map((s) => ({ id: s.id, name: s.name, connected: live.has(s.id) }));
    for (const ws of sockets) {
      const id = seatId(ws);
      if (!id) continue;
      send(ws, {
        t: 'room',
        you: id,
        hostId: d.hostId,
        players,
        view: d.game ? viewFor(d.game, id) : null,
        reactionDeadline: d.reactionDeadline,
      });
    }
  }
}

function seatId(ws: WebSocket): string | undefined {
  return (ws as Socket).deserializeAttachment()?.id;
}

function send(ws: WebSocket, m: ServerMessage) {
  try {
    ws.send(JSON.stringify(m));
  } catch {
    /* socket already closed */
  }
}
