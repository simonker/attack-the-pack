import { useEffect, useRef, useState } from 'react';
import type { Action } from '../engine';
import type { ClientMessage, ServerMessage } from '../shared/protocol';
import { Table } from './Table';

type Room = Extract<ServerMessage, { t: 'room' }>;

const NAME_KEY = 'atp.name';

function tokenFor(code: string): string {
  const key = `atp.token.${code}`;
  let t = localStorage.getItem(key);
  if (!t) {
    t = crypto.randomUUID() + crypto.randomUUID();
    localStorage.setItem(key, t);
  }
  return t;
}

export function App() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    addEventListener('popstate', on);
    return () => removeEventListener('popstate', on);
  }, []);
  const go = (p: string) => {
    history.pushState(null, '', p);
    setPath(p);
  };
  const m = path.match(/^\/race\/([A-Z0-9]{6})$/i);
  return m ? <Race code={m[1].toUpperCase()} /> : <Home go={go} />;
}

function Logo() {
  return (
    <h1 className="logo">
      <span>Attack</span>
      <span>the</span>
      <span>Pack</span>
    </h1>
  );
}

function Home({ go }: { go: (p: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [join, setJoin] = useState('');
  async function create() {
    setBusy(true);
    const r = await fetch('/api/games', { method: 'POST' });
    const { code } = await r.json();
    go(`/race/${code}`);
  }
  return (
    <main className="home">
      <Logo />
      <p className="tagline">The cycling card game, online with your mates.</p>
      <button className="big" onClick={create} disabled={busy}>
        Start a new race
      </button>
      <form
        className="join"
        onSubmit={(e) => {
          e.preventDefault();
          if (join.trim().length === 6) go(`/race/${join.trim().toUpperCase()}`);
        }}
      >
        <input placeholder="Race code" value={join} maxLength={6} onChange={(e) => setJoin(e.target.value.toUpperCase())} />
        <button type="submit">Join</button>
      </form>
    </main>
  );
}

function Race({ code }: { code: string }) {
  const [name, setName] = useState(localStorage.getItem(NAME_KEY) ?? '');
  const [ready, setReady] = useState(!!localStorage.getItem(`atp.token.${code}`) && !!name);
  const [room, setRoom] = useState<Room | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<'connecting' | 'open' | 'closed'>('connecting');
  const ws = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (!ready) return;
    let stop = false;
    let retry = 0;
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const sock = new WebSocket(`${proto}://${location.host}/api/games/${code}/ws`);
      ws.current = sock;
      setStatus('connecting');
      sock.onopen = () => {
        retry = 0;
        setStatus('open');
        sock.send(JSON.stringify({ t: 'hello', token: tokenFor(code), name } satisfies ClientMessage));
      };
      sock.onmessage = (e) => {
        const m: ServerMessage = JSON.parse(e.data);
        if (m.t === 'room') {
          setRoom(m);
          setError(null);
        } else setError(m.message);
      };
      sock.onclose = (e) => {
        setStatus('closed');
        if (stop || e.code === 4000) return;
        setTimeout(connect, Math.min(8000, 500 * 2 ** retry++));
      };
    };
    connect();
    return () => {
      stop = true;
      ws.current?.close();
    };
  }, [ready, code, name]);

  const send = (m: ClientMessage) => ws.current?.readyState === WebSocket.OPEN && ws.current.send(JSON.stringify(m));
  const act = (action: Action) => send({ t: 'action', action });

  if (!ready) {
    return (
      <main className="home">
        <Logo />
        <p className="tagline">Race {code}</p>
        <form
          className="join"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            localStorage.setItem(NAME_KEY, name.trim());
            tokenFor(code);
            setReady(true);
          }}
        >
          <input placeholder="Your name" value={name} maxLength={24} onChange={(e) => setName(e.target.value)} autoFocus />
          <button type="submit">Join the race</button>
        </form>
      </main>
    );
  }

  if (!room) return <main className="home"><Logo /><p className="tagline">{error ?? 'Connecting…'}</p></main>;

  if (!room.view) {
    const link = `${location.origin}/race/${code}`;
    const isHost = room.you === room.hostId;
    return (
      <main className="home lobby">
        <Logo />
        <p className="tagline">Race {code}</p>
        <div className="share">
          <input readOnly value={link} onFocus={(e) => e.target.select()} />
          <button onClick={() => navigator.clipboard?.writeText(link)}>Copy link</button>
        </div>
        <ul className="riders-list">
          {room.players.map((p) => (
            <li key={p.id}>
              <span className={`dot ${p.connected ? 'on' : ''}`} />
              {p.name}
              {p.id === room.hostId && <em> host</em>}
              {p.id === room.you && <em> you</em>}
            </li>
          ))}
        </ul>
        <p className="muted">{room.players.length} of 4 riders. Races need 2 to 4.</p>
        {isHost ? (
          <button className="big" disabled={room.players.length < 2} onClick={() => send({ t: 'start' })}>
            Start the race
          </button>
        ) : (
          <p className="muted">Waiting for the host to start.</p>
        )}
        {error && <p className="error">{error}</p>}
      </main>
    );
  }

  return (
    <Table
      view={room.view}
      me={room.you}
      players={room.players}
      deadline={room.reactionDeadline}
      act={act}
      error={error}
      clearError={() => setError(null)}
      offline={status !== 'open'}
    />
  );
}
