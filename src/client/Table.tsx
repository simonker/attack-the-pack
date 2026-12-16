import { useEffect, useMemo, useState } from 'react';
import type { Action, Card, PlayerView, RiderInPlay, Surface } from '../engine';
import type { LobbyPlayer } from '../shared/protocol';
import { fieldsFor, paramsFrom } from './play';
import { currentTips } from './tips';

const SURFACES: Surface[] = ['mountain', 'hill', 'cobbles', 'flat'];
const SURFACE_LABEL: Record<Surface, string> = { mountain: 'Mountain', hill: 'Hill', cobbles: 'Cobbles', flat: 'Flat' };
const SURFACE_ICON: Record<Surface, string> = { mountain: '⛰', hill: '〰', cobbles: '▦', flat: '═' };

interface Props {
  view: PlayerView;
  me: string;
  players: LobbyPlayer[];
  deadline: number | null;
  act: (a: Action) => void;
  error: string | null;
  clearError: () => void;
  offline: boolean;
}

type ViewPlayer = PlayerView['players'][number];

export function Table({ view: v, me, players, deadline, act, error, clearError, offline }: Props) {
  const [sel, setSel] = useState<string[]>([]);
  const [card, setCard] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [discards, setDiscards] = useState<string[]>([]);
  const [tipsOn, setTipsOn] = useState(localStorage.getItem('atp.tips') !== 'off');
  const [seen, setSeen] = useState<string[]>(() => JSON.parse(localStorage.getItem('atp.tipsSeen') ?? '[]'));

  const mine = v.players.find((p) => p.id === me)!;
  const active = v.players[v.active];
  const myTurn = active.id === me && v.phase.kind === 'turn';
  const phase = v.phase;
  const forced = phase.kind === 'forcedPlay' && phase.player === me ? phase.cardId : null;
  const canReact = useMemo(() => {
    const w = v.window;
    if (!w || phase.kind !== 'reaction' || w.passed.includes(me)) return false;
    if (w.context !== 'order') return true;
    return w.stack[w.stack.length - 1]?.player !== me;
  }, [v, me, phase.kind]);

  // Reset local selections whenever the game moves on.
  useEffect(() => {
    setSel([]);
    setCard(forced);
    setAnswers({});
    setDiscards([]);
  }, [v.version, forced]);

  useEffect(() => localStorage.setItem('atp.tips', tipsOn ? 'on' : 'off'), [tipsOn]);
  const tip = tipsOn ? currentTips(v, me).find((t) => !seen.includes(t.id)) : undefined;
  const dismissTip = (id: string) => {
    const next = [...seen, id];
    setSeen(next);
    localStorage.setItem('atp.tipsSeen', JSON.stringify(next));
  };

  const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const myRider = (id: string) => mine.riders.find((r) => r.cardId === id);
  const selMine = sel.map(myRider).filter(Boolean) as RiderInPlay[];
  const ctx = v.window?.context ?? 'order';
  const fields = card ? fieldsFor(v, me, card, ctx === 'order' ? 'order' : ctx, answers) : [];
  const complete = fields.every((f) => answers[f.key] !== undefined && (answers[f.key] !== '' || f.key === 'replace'));
  const cardObj = card ? v.cards[card] : null;

  function playSelected() {
    if (!card || !cardObj) return;
    if (cardObj.kind === 'rider') act({ type: 'playRider', cardId: card, replace: answers.replace || undefined });
    else if (cardObj.kind === 'road') act({ type: 'playRoad', cardId: card });
    else act({ type: 'playCard', cardId: card, params: paramsFrom(answers) });
  }

  const breakRiders = v.players.map((p) => ({ p, riders: p.riders.filter((r) => r.group === 'break') }));
  const pelotonRiders = v.players.map((p) => ({ p, riders: p.riders.filter((r) => r.group === 'peloton') }));
  const hasBreak = breakRiders.some((x) => x.riders.length);
  const secondsLeft = useCountdown(deadline);

  const status = (() => {
    if (phase.kind === 'finished') return 'The race is over';
    if (phase.kind === 'reaction') return v.window?.context === 'sprint' ? 'Sprint: last reactions' : 'Reactions';
    if (phase.kind === 'attackResponse') return `${name(v, phase.player)} is responding to the attack`;
    if (phase.kind === 'handDiscard') return `${name(v, phase.player)} is discarding`;
    if (phase.kind === 'rainChoice') return 'Rain: dropping riders';
    if (phase.kind === 'forcedPlay') return `${name(v, phase.player)} must play a Race Radio card`;
    return myTurn ? `Your turn · ${3 - v.ordersUsed} order${3 - v.ordersUsed === 1 ? '' : 's'} left` : `${active.name}'s turn`;
  })();

  return (
    <div className="table">
      <header className="bar">
        <div className={`road road-${v.road}`}>
          <span className="icon">{SURFACE_ICON[v.road]}</span>
          {SURFACE_LABEL[v.road]}
        </div>
        <div className="stat">
          <b>{v.deck}</b> to go
        </div>
        {v.gap > 0 && (
          <div className="stat gap">
            Gap <b>{v.gap}′</b>
          </div>
        )}
        {v.finalKm && <div className="flamme">Final km</div>}
        <label className="tips-toggle">
          <input type="checkbox" checked={tipsOn} onChange={(e) => setTipsOn(e.target.checked)} /> Tips
        </label>
      </header>

      <div className="turn">
        {status}
        {offline && <span className="offline"> · reconnecting…</span>}
      </div>

      {tip && (
        <div className="tip" role="note">
          <span>{tip.text}</span>
          <button onClick={() => dismissTip(tip.id)}>Got it</button>
        </div>
      )}

      <section className={`group break ${hasBreak ? '' : 'empty'}`}>
        <h2>Break {hasBreak && <small>{v.gap} min ahead</small>}</h2>
        {hasBreak ? <Riders v={v} rows={breakRiders} me={me} sel={sel} onPick={toggle} /> : <p className="muted">No break yet. Attack to make one.</p>}
      </section>

      <section className="group peloton">
        <h2>Peloton</h2>
        <Riders v={v} rows={pelotonRiders} me={me} sel={sel} onPick={toggle} />
      </section>

      <section className="players">
        {v.players.map((p, i) => (
          <span key={p.id} className={`pchip ${i === v.active ? 'active' : ''}`}>
            <span className={`dot ${players.find((x) => x.id === p.id)?.connected ? 'on' : ''}`} />
            {p.name}
            {p.id === me ? ' (you)' : ''} · {p.handCount} cards
          </span>
        ))}
      </section>

      <section className="controls">
        {error && (
          <div className="error" onClick={clearError}>
            {error}
          </div>
        )}

        {phase.kind === 'reaction' && v.window && (
          <div className="panel">
            <div className="stack">
              {v.window.stack.length === 0 && <p>{v.window.context === 'sprint' ? 'Boost your sprinter or slow a rival.' : 'Boost or hinder riders in this attack.'}</p>}
              {v.window.stack.map((s, i) => (
                <p key={i}>
                  <b>{name(v, s.player)}</b> played <b>{v.cards[s.cardId].name}</b>
                  {describeTarget(v, s.params)}
                </p>
              ))}
            </div>
            {canReact ? (
              <>
                <p className="muted">
                  Pick a reaction card below, or pass. {secondsLeft !== null && <span className="clock">{secondsLeft}s</span>}
                </p>
                {!card && (
                  <button className="secondary" onClick={() => act({ type: 'pass' })}>
                    Pass
                  </button>
                )}
              </>
            ) : (
              <p className="muted">Waiting for other players… {secondsLeft !== null && <span className="clock">{secondsLeft}s</span>}</p>
            )}
          </div>
        )}

        {phase.kind === 'attackResponse' && phase.player === me && (
          <div className="panel">
            <p>
              <b>{name(v, v.attack!.initiator)}</b> attacks with{' '}
              {[v.attack!.lead, ...v.attack!.supporters].map((id) => v.cards[id].name).join(', ')}. Select up to 3 of your fresh riders.
            </p>
            <div className="buttons">
              <button disabled={!selMine.length || selMine.length > 3} onClick={() => act({ type: 'attackResponse', mode: 'join', riders: sel })}>
                Join
              </button>
              <button disabled={!selMine.length || selMine.length > 3} onClick={() => act({ type: 'attackResponse', mode: 'defend', riders: sel })}>
                Defend
              </button>
              <button className="secondary" onClick={() => act({ type: 'attackResponse', mode: 'pass' })}>
                Let them go
              </button>
            </div>
          </div>
        )}

        {phase.kind === 'rainChoice' && phase.choices[me] && (
          <div className="panel">
            <p>It's raining. Choose which of your riders to drop:</p>
            <div className="buttons">
              {phase.choices[me].map((id) => (
                <button key={id} onClick={() => act({ type: 'rainChoice', rider: id })}>
                  {v.cards[id].name}
                </button>
              ))}
            </div>
          </div>
        )}

        {phase.kind === 'handDiscard' && phase.player === me && (
          <div className="panel">
            <p>
              Too many cards. Select {phase.count} to discard ({discards.length} selected).
            </p>
            <button disabled={discards.length !== phase.count} onClick={() => act({ type: 'discard', cardIds: discards })}>
              Discard
            </button>
          </div>
        )}

        {myTurn && !card && (
          <div className="panel">
            <p className="muted">Tap riders to select them (first = attack leader), or tap a card in your hand.</p>
            <div className="buttons">
              <button
                disabled={v.attackedThisTurn || !selMine.length || selMine.length > 3 || selMine.some((r) => r.group !== 'peloton' || r.exhausted)}
                onClick={() => act({ type: 'attack', lead: sel[0], supporters: sel.slice(1) })}
              >
                Attack{selMine.length ? ` (${selMine.length})` : ''}
              </button>
              <button
                disabled={v.gapChangedThisTurn || !v.gap || selMine.length !== 1 || selMine[0].exhausted}
                onClick={() => act({ type: 'changeGap', rider: sel[0], direction: 'up' })}
              >
                Extend gap
              </button>
              <button
                disabled={v.gapChangedThisTurn || !v.gap || selMine.length !== 1 || selMine[0].exhausted}
                onClick={() => act({ type: 'changeGap', rider: sel[0], direction: 'down' })}
              >
                Cut gap
              </button>
              <button disabled={!v.deck} onClick={() => act({ type: 'draw' })}>
                Draw a card
              </button>
              <button className="secondary" onClick={() => act({ type: 'endTurn' })}>
                End turn
              </button>
            </div>
          </div>
        )}

        {card && cardObj && (myTurn || canReact || forced) && (
          <div className="panel play">
            <CardFace card={cardObj} />
            {fields.map((f) => (
              <label key={f.key} className="field">
                <span>{f.label}</span>
                <select value={answers[f.key] ?? '__'} onChange={(e) => setAnswers({ ...answers, [f.key]: e.target.value })}>
                  <option value="__" disabled>
                    Choose…
                  </option>
                  {f.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <div className="buttons">
              <button disabled={!complete} onClick={playSelected}>
                Play {cardObj.name}
              </button>
              {myTurn && !forced && selMine.length === 1 && selMine[0].exhausted && !v.refreshedThisTurn && (
                <button onClick={() => act({ type: 'refresh', discard: card, rider: sel[0] })}>Discard to refresh {v.cards[sel[0]].name}</button>
              )}
              {!forced && (
                <button className="secondary" onClick={() => setCard(null)}>
                  Cancel
                </button>
              )}
            </div>
            {myTurn && !forced && <p className="muted">To refresh a tired rider instead, select the rider and discard this card.</p>}
          </div>
        )}

        {phase.kind === 'finished' && <Results v={v} />}
      </section>

      <section className="hand">
        <h2>Your hand</h2>
        <div className="cards">
          {(mine.hand ?? []).map((id) => {
            const c = v.cards[id];
            const picked = phase.kind === 'handDiscard' ? discards.includes(id) : card === id;
            const usable =
              phase.kind === 'handDiscard' ? phase.player === me : forced ? id === forced : myTurn || (canReact && c.kind === 'reaction');
            return (
              <button
                key={id}
                className={`cardbtn ${picked ? 'picked' : ''}`}
                disabled={!usable}
                onClick={() => {
                  if (phase.kind === 'handDiscard') setDiscards((d) => (d.includes(id) ? d.filter((x) => x !== id) : [...d, id]));
                  else {
                    setCard(card === id ? null : id);
                    setAnswers({});
                  }
                }}
              >
                <CardFace card={c} small />
              </button>
            );
          })}
          {!mine.hand?.length && <p className="muted">No cards.</p>}
        </div>
      </section>

      <section className="log">
        {v.log.slice(-8).reverse().map((l, i) => (
          <p key={v.log.length - i}>{l}</p>
        ))}
      </section>
    </div>
  );
}

function Riders({
  v,
  rows,
  me,
  sel,
  onPick,
}: {
  v: PlayerView;
  rows: { p: ViewPlayer; riders: RiderInPlay[] }[];
  me: string;
  sel: string[];
  onPick: (id: string) => void;
}) {
  return (
    <div className="rows">
      {rows
        .filter((x) => x.riders.length)
        .map(({ p, riders }) => (
          <div key={p.id} className={`team ${p.id === me ? 'mine' : ''}`}>
            <div className="team-name">{p.id === me ? 'You' : p.name}</div>
            <div className="team-riders">
              {riders.map((r) => (
                <RiderCard key={r.cardId} v={v} r={r} picked={sel.indexOf(r.cardId)} onClick={() => onPick(r.cardId)} />
              ))}
            </div>
          </div>
        ))}
    </div>
  );
}

function RiderCard({ v, r, picked, onClick }: { v: PlayerView; r: RiderInPlay; picked: number; onClick: () => void }) {
  const c = v.cards[r.cardId];
  const src = v.cards[r.wheelsucker?.copyOf ?? r.cardId];
  if (c.kind !== 'rider' || src.kind !== 'rider') return null;
  return (
    <button className={`rider ${r.exhausted ? 'exhausted' : ''} ${picked >= 0 ? 'picked' : ''}`} onClick={onClick} title={r.exhausted ? 'Exhausted' : 'Fresh'}>
      {picked >= 0 && <span className="pick-n">{picked === 0 ? 'Lead' : picked + 1}</span>}
      <span className="rname">{c.name}</span>
      <span className="rtype">{c.riderType}</span>
      <span className="abilities">
        {SURFACES.map((s) => (
          <span key={s} className={`ab ${s === v.road ? 'now' : ''}`}>
            <i>{SURFACE_ICON[s]}</i>
            {Math.max(0, src.abilities[s] - r.bottles)}
          </span>
        ))}
      </span>
      <span className="badges">
        {r.exhausted && <em className="b-ex">Tired</em>}
        {r.bottles > 0 && <em className="b-bottle">Bottle ×{r.bottles}</em>}
        {r.panacheUntil && <em className="b-pan">Panache</em>}
        {r.wheelsucker && <em className="b-wheel">On {v.cards[r.wheelsucker.copyOf].name}'s wheel</em>}
        {(v.boosts[r.cardId] ?? 0) !== 0 && (
          <em className="b-boost">
            {v.boosts[r.cardId] > 0 ? '+' : ''}
            {v.boosts[r.cardId]}
          </em>
        )}
      </span>
    </button>
  );
}

export function CardFace({ card, small }: { card: Card; small?: boolean }) {
  return (
    <span className={`cardface k-${card.kind} ${small ? 'small' : ''}`}>
      <span className="ctag">{card.kind === 'rider' ? card.riderType : card.kind}</span>
      <span className="cname">{card.name}</span>
      {card.kind === 'rider' && (
        <span className="abilities">
          {SURFACES.map((s) => (
            <span key={s} className="ab">
              <i>{SURFACE_ICON[s]}</i>
              {card.abilities[s]}
            </span>
          ))}
        </span>
      )}
      {card.kind === 'road' && <span className="ctext">All riders use their {SURFACE_LABEL[card.surface]} ability.</span>}
      {(card.kind === 'action' || card.kind === 'reaction') && <span className="ctext">{card.text}</span>}
    </span>
  );
}

function Results({ v }: { v: PlayerView }) {
  return (
    <div className="panel results">
      <h2>{v.winners?.length === 1 ? `${name(v, v.winners[0])} wins!` : v.winners?.length ? 'Dead heat!' : 'Nobody finished'}</h2>
      <ol>
        {[...(v.sprintResults ?? [])]
          .sort((a, b) => b.total - a.total)
          .map((r) => (
            <li key={r.player}>
              {name(v, r.player)}: {r.sprinter ? `${v.cards[r.sprinter].name}, ${r.total}` : 'no riders left'}
            </li>
          ))}
      </ol>
      <a className="button" href="/">
        New race
      </a>
    </div>
  );
}

function name(v: PlayerView, id: string) {
  return v.players.find((p) => p.id === id)?.name ?? '?';
}

function describeTarget(v: PlayerView, params: Record<string, unknown>) {
  const t = (params.target ?? params.to) as string | undefined;
  if (params.mode === 'gap') return ' on the gap';
  if (t && v.cards[t]) return ` on ${v.cards[t].name}`;
  if (params.targetPlayer) return ` against ${name(v, params.targetPlayer as string)}`;
  return '';
}

function useCountdown(deadline: number | null) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!deadline) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [deadline]);
  return deadline ? Math.max(0, Math.ceil((deadline - now) / 1000)) : null;
}
