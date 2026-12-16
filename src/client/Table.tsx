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
  useEffect(() => {
    const single = fields.find((f) => answers[f.key] === undefined && f.options.length === 1 && f.key !== 'replace');
    if (single) setAnswers((a) => ({ ...a, [single.key]: single.options[0].value }));
  }, [fields, answers]);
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
    return myTurn ? `Your turn · ${3 - v.ordersUsed} team order${3 - v.ordersUsed === 1 ? '' : 's'} left` : `${active.name}'s turn`;
  })();

  // Out of the sprint with no riders: reactions can't help you win, so treat it like having none.
  const outOfSprint = v.window?.context === 'sprint' && !mine.riders.length;
  const noReactions = outOfSprint || !(mine.hand ?? []).some((c) => v.cards[c].kind === 'reaction');
  // With no reaction cards there's nothing to decide, so pass after a short, slightly random pause.
  // The pause keeps opponents from reading your hand from how fast you pass.
  useEffect(() => {
    if (!canReact || !noReactions) return;
    const t = setTimeout(() => act({ type: 'pass' }), 1500 + Math.random() * 2000);
    return () => clearTimeout(t);
  }, [canReact, noReactions, v.version]);
  const [drawerOpen, setDrawerOpenState] = useState(() => {
    const saved = localStorage.getItem('atp.drawer');
    return saved ? saved === 'open' : window.innerWidth >= 1000;
  });
  const setDrawerOpen = (o: boolean) => {
    setDrawerOpenState(o);
    localStorage.setItem('atp.drawer', o ? 'open' : 'closed');
  };
  const lastMove = lastMoveText(v);
  const needsMe =
    myTurn ||
    canReact ||
    !!forced ||
    (phase.kind === 'attackResponse' && phase.player === me) ||
    (phase.kind === 'handDiscard' && phase.player === me) ||
    (phase.kind === 'rainChoice' && !!phase.choices[me]);
  const [soundOn, setSoundOn] = useState(localStorage.getItem('atp.sound') !== 'off');
  useEffect(() => localStorage.setItem('atp.sound', soundOn ? 'on' : 'off'), [soundOn]);
  const [wasNeeded, setWasNeeded] = useState(false);
  useEffect(() => {
    if (needsMe && !wasNeeded && soundOn) ping();
    setWasNeeded(needsMe);
  }, [needsMe]);
  const yourMove = yourMoveText(v, me, canReact, !!forced);

  // Rider-specific moves for the current selection (one of your fresh riders).
  const one = selMine.length === 1 ? selMine[0] : null;
  const oneAb = one ? Math.max(0, abilityOf(v, one)) : 0;
  const iAmUpTheRoad = mine.riders.some((r) => r.group === 'break');
  const canGap = myTurn && !v.gapChangedThisTurn && v.gap > 0 && one && !one.exhausted;
  const attackLabel = hasBreakNow(v) ? 'Bridge to the Break' : 'Attack';

  return (
    <div className={`table ${drawerOpen ? 'with-drawer' : ''}`}>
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
        <span className={`hstatus ${needsMe ? 'me' : ''}`}>
          {myTurn ? `Your turn · ${3 - v.ordersUsed} order${3 - v.ordersUsed === 1 ? '' : 's'} left` : needsMe ? 'Your move' : status}
          {offline && ' · reconnecting…'}
        </span>
        <button className="sound" onClick={() => setSoundOn(!soundOn)} title={soundOn ? 'Mute' : 'Sound on'}>
          {soundOn ? '🔔' : '🔕'}
        </button>
        <button className={`drawer-btn ${drawerOpen ? 'on' : ''}`} onClick={() => setDrawerOpen(!drawerOpen)}>
          Race info
        </button>
      </header>

      <aside className={`drawer ${drawerOpen ? 'open' : ''}`} aria-label="Race info">
        <div className="drawer-head">
          <b>Race info</b>
          <label className="tips-toggle">
            <input type="checkbox" checked={tipsOn} onChange={(e) => setTipsOn(e.target.checked)} /> Tips
          </label>
          <button className="secondary close" onClick={() => setDrawerOpen(false)}>
            Close
          </button>
        </div>
        {yourMove && (
          <div className="yourmove">
            <span className="label">Your move</span>
            {yourMove}
          </div>
        )}
        {lastMove && (
          <div className="lastmove">
            <span className="label">Last move</span>
            {lastMove}
          </div>
        )}
        {tip && (
          <div className="tip" role="note">
            <span>{tip.text}</span>
            <button onClick={() => dismissTip(tip.id)}>Got it</button>
          </div>
        )}
        <div className="log">
          <span className="label">Race log</span>
          {v.log.slice(-12).reverse().map((l, i) => (
            <p key={v.log.length - i}>{l}</p>
          ))}
        </div>
      </aside>

      <RaceProfile v={v} />
      {!drawerOpen && lastMove && (
        <button className="lastline" onClick={() => setDrawerOpen(true)}>
          <span className="label">Last move</span> {lastMove}
        </button>
      )}

      <section className={`group break ${hasBreak ? '' : 'empty'}`}>
        <h2>Break {hasBreak && <small>{v.gap} min ahead</small>}</h2>
        {hasBreak ? <Riders v={v} rows={breakRiders} me={me} sel={sel} onPick={toggle} /> : <p className="muted">No break yet. Attack to make one.</p>}
      </section>

      <section className="group peloton">
        <h2>Peloton</h2>
        {pelotonRiders.length || !v.finalKm || !hasBreak ? (
          <Riders v={v} rows={pelotonRiders} me={me} sel={sel} onPick={toggle} />
        ) : (
          <p className="muted">The Break stayed away, so every rider left in the Peloton was dropped from the sprint.</p>
        )}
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
              {v.window.stack.length === 0 && <p>{outOfSprint ? "You're out of the sprint: all your riders were dropped because they were left behind in the Peloton or exhausted. Passing for you." : v.window.context === 'sprint' ? 'Boost your sprinter or slow a rival.' : 'Boost or hinder riders in this attack.'}</p>}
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
                  {noReactions ? 'You have no reaction cards, so you pass automatically.' : 'Pick a reaction card below, or pass.'}{' '}
                  {secondsLeft !== null && <span className="clock">{secondsLeft}s</span>}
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
            <div className="buttons">
              {(!selMine.length || selMine.every((r) => r.group === 'peloton')) && (
                <button
                  disabled={v.attackedThisTurn || !selMine.length || selMine.length > 3 || selMine.some((r) => r.exhausted)}
                  onClick={() => act({ type: 'attack', lead: sel[0], supporters: sel.slice(1) })}
                  title="Your selected riders go off the front. The first one leads and gets tired; up to 2 supporters stay fresh."
                >
                  {attackLabel}
                  {selMine.length ? ` with ${selMine.length}` : ''}
                </button>
              )}
              {myTurn && selMine.length > 0 && selMine.every((r) => r.group === 'peloton') && !v.attackedThisTurn && (
                <p className="odds">
                  Your riders: <b>{selMine.reduce((t, r) => t + abilityOf(v, r), 0)}</b>.{' '}
                  {hasBreakNow(v) ? (
                    <>
                      To bridge you need at least the gap (<b>{v.gap}</b>) after defence.
                    </>
                  ) : (
                    <>Anything above their defence makes a Break.</>
                  )}{' '}
                  Best possible defence: <b>{bestDefence(v, me)}</b>.
                </p>
              )}
              {canGap && one!.group === 'break' && (
                <button onClick={() => act({ type: 'changeGap', rider: sel[0], direction: 'up' })}>
                  Pull on the front: +{oneAb} min (tires {v.cards[one!.cardId].name})
                </button>
              )}
              {canGap && one!.group === 'peloton' && !iAmUpTheRoad && (
                <button onClick={() => act({ type: 'changeGap', rider: sel[0], direction: 'down' })}>
                  Chase: −{Math.min(oneAb, v.gap)} min (tires {v.cards[one!.cardId].name})
                </button>
              )}
              {canGap && one!.group === 'peloton' && iAmUpTheRoad && (
                <button onClick={() => act({ type: 'changeGap', rider: sel[0], direction: 'up' })}>
                  Block the chase: +{oneAb} min (tires {v.cards[one!.cardId].name})
                </button>
              )}
              <button disabled={!v.deck || v.ordersUsed >= 3} onClick={() => act({ type: 'draw' })}>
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
              <div key={f.key} className="field">
                <span>{f.label}</span>
                <div className="chips">
                  {f.options.map((o) => (
                    <button
                      key={o.value}
                      className={`chip ${answers[f.key] === o.value ? 'on' : ''}`}
                      onClick={() => setAnswers(trimAnswers(fields, { ...answers, [f.key]: o.value }, f.key))}
                    >
                      {o.label}
                    </button>
                  ))}
                  {!f.options.length && <em className="muted">No legal choice right now.</em>}
                </div>
              </div>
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
    <button
      className={`rider ${r.exhausted ? 'exhausted' : ''} ${picked >= 0 ? 'picked' : ''}`}
      onClick={onClick}
      title={`${c.name}, ${c.riderType}${r.exhausted ? ' (tired)' : ''}\n${SURFACES.map((s) => `${SURFACE_LABEL[s]} ${Math.max(0, src.abilities[s] - r.bottles)}`).join(' · ')}\nRiding on ${SURFACE_LABEL[v.road]}: ${Math.max(0, src.abilities[v.road] - r.bottles)}`}
    >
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
        {r.exhausted && <em className="b-ex">Tired{r.tiredBy ? `: ${r.tiredBy}` : ''}</em>}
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

/** Clears answers that depend on a field the player just changed. */
function trimAnswers(fields: { key: string }[], answers: Record<string, string>, changed: string) {
  const idx = fields.findIndex((f) => f.key === changed);
  const keep = new Set(fields.slice(0, idx + 1).map((f) => f.key));
  return Object.fromEntries(Object.entries(answers).filter(([k]) => keep.has(k) || !fields.some((f) => f.key === k)));
}

let audio: AudioContext | null = null;
/** A short two-note ping when it's your move. */
function ping() {
  try {
    audio ??= new AudioContext();
    const t = audio.currentTime;
    [880, 1320].forEach((f, i) => {
      const o = audio!.createOscillator();
      const g = audio!.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + i * 0.12);
      g.gain.exponentialRampToValueAtTime(0.2, t + i * 0.12 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.12 + 0.18);
      o.connect(g).connect(audio!.destination);
      o.start(t + i * 0.12);
      o.stop(t + i * 0.12 + 0.2);
    });
  } catch {
    /* audio not available */
  }
}

function abilityOf(v: PlayerView, r: RiderInPlay) {
  const src = v.cards[r.wheelsucker?.copyOf ?? r.cardId];
  return src.kind === 'rider' ? Math.max(0, src.abilities[v.road] - r.bottles) : 0;
}

/** The strongest defence any single rival could make: their 3 best fresh riders on this road. */
function bestDefence(v: PlayerView, me: string) {
  return Math.max(
    0,
    ...v.players
      .filter((p) => p.id !== me)
      .map((p) =>
        p.riders
          .filter((r) => !r.exhausted)
          .map((r) => abilityOf(v, r))
          .sort((a, b) => b - a)
          .slice(0, 3)
          .reduce((t, n) => t + n, 0),
      ),
  );
}

function hasBreakNow(v: PlayerView) {
  return v.players.some((p) => p.riders.some((r) => r.group === 'break'));
}

/** The latest meaningful event, skipping "X's turn." markers. */
function lastMoveText(v: PlayerView): string | null {
  const lines = v.log.filter((l) => !/'s turn\.$/.test(l));
  if (!lines.length) return null;
  const last = lines[lines.length - 1];
  // Pair an attack's result with its outcome line for context.
  const prev = lines[lines.length - 2];
  return prev && /^Attack \d+ vs/.test(last) ? `${prev} ${last}` : last;
}

/** What this player can do right now, in plain words. */
function yourMoveText(v: PlayerView, me: string, canReact: boolean, forced: boolean): string | null {
  const ph = v.phase;
  const myTurn = v.players[v.active].id === me;
  if (ph.kind === 'finished') return null;
  if (forced) return 'Race Radio: you must play the card you picked up. Choose its target below.';
  if (ph.kind === 'attackResponse' && ph.player === me)
    return 'Select up to 3 of your fresh riders, then Join the attack or Defend against it. Or let them go.';
  if (ph.kind === 'reaction' && v.window?.context === 'sprint' && !v.players.find((p) => p.id === me)?.riders.length)
    return "You're out of the sprint: your riders were all left behind in the Peloton (or exhausted), so they were dropped. Passing for you.";
  if (ph.kind === 'reaction' && canReact)
    return 'You can play a reaction card from your hand for free right now, or pass.';
  if (ph.kind === 'handDiscard' && ph.player === me) return `You have too many cards. Pick ${ph.count} to discard.`;
  if (ph.kind === 'rainChoice' && ph.choices[me]) return "It's raining. Choose which of your riders to drop.";
  if (ph.kind === 'turn' && myTurn) {
    const left = 3 - v.ordersUsed;
    return `You're the DS in the team car: give up to ${left} more team order${left === 1 ? '' : 's'}. Tap riders to attack${
      v.gap ? ', chase or pull' : ''
    }, tap a card to play it, draw a card, or end your turn.`;
  }
  return null;
}

const edge = (pct: number) => (pct < 18 ? 'edge-left' : pct > 82 ? 'edge-right' : '');

/** A strip from start to finish showing the Peloton, the Break, the gap and the distance left. */
function RaceProfile({ v }: { v: PlayerView }) {
  const total = Math.max(v.startDeck ?? 0, v.deck + v.gap, 1);
  const done = total - v.deck - v.gap;
  const pel = (done / total) * 100;
  const brk = ((done + v.gap) / total) * 100;
  const breakOn = hasBreakNow(v);
  const counts = (group: 'break' | 'peloton') => v.players.reduce((t, p) => t + p.riders.filter((r) => r.group === group).length, 0);
  return (
    <div className={`profile road-${v.road}`} aria-label="Race profile">
      <div className="track">
        <div className="done" style={{ width: `${pel}%` }} />
        {breakOn && <div className="gapband" style={{ left: `${pel}%`, width: `${brk - pel}%` }} />}
        <div className={`marker pel ${edge(pel)}`} style={{ left: `${pel}%` }} title="Peloton">
          <span>Peloton ({counts('peloton')})</span>
        </div>
        {breakOn && (
          <div className={`marker brk ${edge(brk)}`} style={{ left: `${brk}%` }} title="Break">
            <span>
              Break ({counts('break')}) +{v.gap}′
            </span>
          </div>
        )}
        <div className="finish" title="Finish" />
      </div>
      <div className="profile-legend">
        <span>
          {SURFACE_ICON[v.road]} {SURFACE_LABEL[v.road]}
        </span>
        <span>{v.finalKm ? 'Final kilometre!' : `${v.deck} cards to the finish`}</span>
      </div>
      <div className="ab-legend">
        Rider skills:{' '}
        {SURFACES.map((s) => (
          <span key={s} className={s === v.road ? 'now' : ''}>
            {SURFACE_ICON[s]} {SURFACE_LABEL[s]}
          </span>
        ))}
        <em>The highlighted number is the one that counts on this road.</em>
      </div>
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
