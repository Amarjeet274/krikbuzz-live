import React, { useEffect, useState, useRef, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  Radio,
  MessageCircle,
  Trophy,
  Sparkles,
  Mic,
  Send,
  LogOut,
  Bell,
  ChevronRight,
  Menu,
  X,
  Target,
  BarChart3,
  ShieldCheck,
  WifiOff,
} from "lucide-react";
import { api, connect, useMatch } from "./store";
import "./styles.css";
const base = "/matches/demo";
const fmt = (t: number | string) =>
  new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const errors = (e: unknown) =>
  e instanceof Error ? e.message : "Something went wrong";
function App() {
  const s = useMatch();
  const [tab, setTab] = useState("Overview"),
    [auth, setAuth] = useState<"login" | "signup" | null>(null),
    [menu, setMenu] = useState(false),
    [notice, setNotice] = useState("");
  useEffect(connect, []);
  useEffect(() => {
    if ("serviceWorker" in navigator && import.meta.env.PROD)
      navigator.serviceWorker.register("/sw.js").catch(() => {});
  }, []);
  const notify = async () => {
    try {
      if (!s.user) {
        setAuth("login");
        return;
      }
      if (!("PushManager" in window))
        throw Error("Push not supported on this browser");
      const { publicKey } = await api("/push/key");
      if (!publicKey) throw Error("Push notifications are not configured");
      if ((await Notification.requestPermission()) !== "granted")
        throw Error("Notification permission denied");
      const reg = await navigator.serviceWorker.ready;
      const key = Uint8Array.from(
        atob(
          publicKey
            .replace(/-/g, "+")
            .replace(/_/g, "/")
            .padEnd(Math.ceil(publicKey.length / 4) * 4, "="),
        ),
        (c) => c.charCodeAt(0),
      );
      const subscription =
        (await reg.pushManager.getSubscription()) ||
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key,
        }));
      await api("/push/subscribe", subscription.toJSON());
      setNotice("Wicket alerts enabled");
    } catch (e) {
      setNotice(errors(e));
    }
  };
  return (
    <>
      <header className="header">
        <div className="nav">
          <a className="logo" href="/" aria-label="Krikbuzz Live home">
            <span className="logo-mark">
              <Activity size={23} />
            </span>
            <span>
              krikbuzz<span className="green"> live</span>
              <small>THE MATCH CENTRE</small>
            </span>
          </a>
          <button
            className="iconbtn mobile-menu"
            aria-label="Toggle navigation"
            onClick={() => setMenu(!menu)}
          >
            <Menu />
          </button>
          <nav
            className={menu ? "navlinks open" : "navlinks"}
            aria-label="Main navigation"
          >
            {["Overview", "Scorecard", "Predictions", "Fan chat", "Ask AI"].map(
              (x) => (
                <button
                  key={x}
                  className={tab === x ? "navactive" : ""}
                  onClick={() => {
                    setTab(x);
                    setMenu(false);
                  }}
                >
                  {x}
                </button>
              ),
            )}
          </nav>
          <div className="header-actions">
            <button
              className="iconbtn"
              title="Enable wicket alerts"
              aria-label="Enable wicket alerts"
              onClick={notify}
            >
              <Bell size={18} />
            </button>
            {s.user ? (
              <>
                <span className="username">{s.user.name}</span>
                <button
                  className="iconbtn"
                  aria-label="Sign out"
                  onClick={() => s.setAuth(null, "")}
                >
                  <LogOut size={18} />
                </button>
              </>
            ) : (
              <button
                className="primary compact"
                onClick={() => setAuth("login")}
              >
                Sign in <ChevronRight size={15} />
              </button>
            )}
          </div>
        </div>
      </header>
      <main className="shell">
        <div className="eyebrow">
          <span className="breadcrumb">
            MATCH CENTRE <ChevronRight size={12} /> LIVE DEMO
          </span>
          <span
            className={`connection ${s.status === "Live" ? "online" : ""}`}
            role="status"
          >
            {s.status === "Live" ? <Radio size={14} /> : <WifiOff size={14} />}{" "}
            {s.status}
          </span>
        </div>
        <div className="page-heading">
          <div>
            <div className="subtle">T20 • SIMULATED CRICKET</div>
            <h1>
              Match centre<span className="green">.</span>
            </h1>
            <p>Every delivery. Every moment. Stay in the game.</p>
          </div>
          <span className="live-label">
            <span className="pulse" /> LIVE NOW
          </span>
        </div>
        {notice && (
          <div role="status" className="notice">
            {notice}
            <button
              onClick={() => setNotice("")}
              aria-label="Dismiss notification"
            >
              <X size={16} />
            </button>
          </div>
        )}
        {s.score ? (
          <Scoreboard />
        ) : (
          <section className="panel skeleton" role="status">
            Connecting to the demo match…{" "}
            {s.status === "Reconnecting" && "Retrying automatically."}
          </section>
        )}
        <div className="match-tabs" role="group" aria-label="Match sections">
          {["Overview", "Scorecard", "Predictions", "Fan chat", "Ask AI"].map(
            (x) => (
              <button
                className={tab === x ? "selected" : ""}
                key={x}
                onClick={() => setTab(x)}
              >
                {x}
              </button>
            ),
          )}
        </div>
        {tab === "Overview" ? (
          <div className="layout">
            <div className="stack">
              <Feed />
              <Scorecard compact />
              <Summaries />
            </div>
            <aside className="stack">
              <Prediction signIn={() => setAuth("login")} />
              <Leaderboard />
              <Ask compact />
              <Chat signIn={() => setAuth("login")} compact />
            </aside>
          </div>
        ) : tab === "Scorecard" ? (
          <div className="layout">
            <Scorecard />
            <Feed />
          </div>
        ) : tab === "Predictions" ? (
          <div className="layout">
            <Prediction signIn={() => setAuth("login")} />
            <Leaderboard />
          </div>
        ) : tab === "Fan chat" ? (
          <Chat signIn={() => setAuth("login")} />
        ) : (
          <Ask />
        )}
        {s.user?.role === "admin" && (
          <section className="panel admin">
            <ShieldCheck size={19} />
            <div>
              <h3>Admin controls</h3>
              <p>Generate an additional demo delivery.</p>
            </div>
            <button
              className="primary"
              onClick={() =>
                api(base + "/simulate", {})
                  .then(() => setNotice("Delivery generated"))
                  .catch((e) => setNotice(errors(e)))
              }
            >
              Simulate ball
            </button>
          </section>
        )}
        <footer>
          KRiKBUZZ LIVE{" "}
          <span>
            Independent simulated cricket experience · No real match data
          </span>
        </footer>
      </main>
      {auth && (
        <Auth mode={auth} change={setAuth} close={() => setAuth(null)} />
      )}
    </>
  );
}
function Scoreboard() {
  const { score: s, balls } = useMatch();
  if (!s) return null;
  return (
    <section className="scoreboard">
      <div className="score-top">
        <span>
          <span className="tiny-dot" /> LIVE MATCH <b>•</b> INNINGS {s.innings}
        </span>
        <span>DEMO / T20</span>
      </div>
      <div className="score-main">
        <div className="team">
          <div className="team-badge mumbai">{s.short}</div>
          <div>
            <span className="subtle">BATTING</span>
            <h2>{s.team}</h2>
            <div className="score-value">
              {s.runs}
              <span>/{s.wickets}</span>
              <small>
                {s.overs} <span>OV</span>
              </small>
            </div>
          </div>
        </div>
        <div className="versus">VS</div>
        <div className="team opponent">
          <div className="team-badge delhi">
            {s.opponent
              .split(" ")
              .map((x) => x[0])
              .join("")}
          </div>
          <div>
            <span className="subtle">BOWLING</span>
            <h2>{s.opponent}</h2>
            <span className="muted">
              {s.previous?.team === s.opponent
                ? `${s.previous.runs}/${s.previous.wickets} (${s.previous.overs} ov)`
                : "Yet to bat / fielding"}
            </span>
          </div>
        </div>
      </div>
      <div className="score-bottom">
        <div>
          <span>CURRENT RUN RATE</span>
          <strong>{s.runRate.toFixed(2)}</strong>
        </div>
        <div>
          <span>ON STRIKE</span>
          <strong>{s.striker || "—"}</strong>
        </div>
        <div>
          <span>NON-STRIKER</span>
          <strong>{s.nonStriker || "—"}</strong>
        </div>
        <div className="recent">
          <span>LAST 6 DELIVERIES</span>
          <div>
            {balls.slice(-6).map((b) => (
              <BallDot key={b.seq} b={b} />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
function BallDot({
  b,
}: {
  b: { wicket: boolean; kind: string; runs: number };
}) {
  return (
    <span
      className={`ball-dot ${b.wicket ? "wicket" : b.runs >= 4 ? "boundary" : b.kind !== "legal" ? "extra" : ""}`}
      title={
        b.wicket ? "Wicket" : b.kind === "legal" ? `${b.runs} runs` : b.kind
      }
    >
      {b.wicket
        ? "W"
        : b.kind === "wide"
          ? "Wd"
          : b.kind === "no-ball"
            ? "Nb"
            : b.runs}
    </span>
  );
}
function PanelTitle({
  icon,
  title,
  sub,
}: {
  icon: React.ReactNode;
  title: string;
  sub?: string;
}) {
  return (
    <div className="panel-title">
      <span className="panel-icon">{icon}</span>
      <div>
        <h2>{title}</h2>
        {sub && <p>{sub}</p>}
      </div>
    </div>
  );
}
function Feed() {
  const { balls, status } = useMatch();
  return (
    <section className="panel">
      <div className="panel-head">
        <PanelTitle
          icon={<Radio size={19} />}
          title="Ball by ball"
          sub="Live commentary & match events"
        />
        <span className="mini-live">
          {status === "Live" ? "LIVE" : "REPLAY"}
        </span>
      </div>
      <div className="feed" aria-live="off">
        {!balls.length ? (
          <p className="empty">Waiting for the first delivery…</p>
        ) : (
          [...balls]
            .reverse()
            .slice(0, 30)
            .map((b) => (
              <article key={b.seq} className="feed-row">
                <div className="over-label">
                  {b.over - 1}.{b.ballInOver}
                  <small>#{b.seq}</small>
                </div>
                <BallDot b={b} />
                <div className="feed-content">
                  <strong>
                    {b.wicket
                      ? "WICKET"
                      : b.kind === "wide"
                        ? "WIDE"
                        : b.kind === "no-ball"
                          ? "NO BALL"
                          : b.runs === 4
                            ? "FOUR"
                            : b.runs === 6
                              ? "SIX"
                              : `${b.runs} RUN${b.runs === 1 ? "" : "S"}`}
                  </strong>
                  <p>{b.commentary}</p>
                  <span>
                    {b.score.runs}/{b.score.wickets} · Innings {b.innings} ·{" "}
                    {fmt(b.createdAt)} {b.commentarySource === "ai" && " · AI"}
                  </span>
                </div>
              </article>
            ))
        )}
      </div>
    </section>
  );
}
function Scorecard({ compact = false }: { compact?: boolean }) {
  const s = useMatch((x) => x.score);
  const [bowling, setBowling] = useState(false);
  if (!s) return null;
  return (
    <section className="panel">
      <div className="panel-head">
        <PanelTitle
          icon={<BarChart3 size={19} />}
          title="Scorecard"
          sub={s.team}
        />
        <div className="toggle">
          <button
            className={!bowling ? "active" : ""}
            onClick={() => setBowling(false)}
          >
            Batting
          </button>
          <button
            className={bowling ? "active" : ""}
            onClick={() => setBowling(true)}
          >
            Bowling
          </button>
        </div>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {(bowling
                ? ["Bowler", "O", "R", "W", "Econ"]
                : ["Batter", "R", "B", "4s", "6s", "SR"]
              ).map((x) => (
                <th key={x}>{x}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {bowling
              ? s.bowlers.map((b) => (
                  <tr key={b.name}>
                    <td>{b.name}</td>
                    <td>
                      {Math.floor(b.balls / 6)}.{b.balls % 6}
                    </td>
                    <td>{b.runs}</td>
                    <td>{b.wickets}</td>
                    <td>
                      {b.balls ? ((b.runs * 6) / b.balls).toFixed(1) : "—"}
                    </td>
                  </tr>
                ))
              : s.batters
                  .filter(
                    (b) =>
                      !compact ||
                      b.balls ||
                      b.runs ||
                      [s.striker, s.nonStriker].includes(b.name),
                  )
                  .map((b) => (
                    <tr key={b.name}>
                      <td>
                        {b.name}
                        {b.name === s.striker && (
                          <span className="green"> *</span>
                        )}
                        <small>
                          {b.out
                            ? "out"
                            : [s.striker, s.nonStriker].includes(b.name)
                              ? "batting"
                              : "yet to bat"}
                        </small>
                      </td>
                      <td className="boldnum">{b.runs}</td>
                      <td>{b.balls}</td>
                      <td>{b.fours}</td>
                      <td>{b.sixes}</td>
                      <td>
                        {b.balls ? ((b.runs * 100) / b.balls).toFixed(0) : "—"}
                      </td>
                    </tr>
                  ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
function Prediction({ signIn }: { signIn: () => void }) {
  const { score, user, seq, leaderboard } = useMatch();
  const [selected, setSelected] = useState(""),
    [my, setMy] = useState<any[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const over = score ? score.over + (score.overStarted ? 1 : 0) : 1;
  const innings = score?.innings || 1;
  const existing = my.find((x) => x.innings === innings && x.over === over);
  useEffect(() => {
    if (user)
      api(base + "/predictions")
        .then((d) => setMy(d.predictions))
        .catch(() => {});
    else setMy([]);
  }, [user, innings, over, leaderboard]);
  useEffect(() => {
    setSelected("");
    setError("");
  }, [innings, over]);
  const submit = async () => {
    if (!user) {
      signIn();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api(base + "/predictions", { innings, over, bucket: selected });
      setMy((old) => [
        { innings, over, bucket: selected, status: "pending" },
        ...old,
      ]);
    } catch (e) {
      setError(errors(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel prediction">
      <PanelTitle
        icon={<Target size={20} />}
        title="Predict the next over"
        sub="Make your call. Climb the ranks."
      />
      <div className="prediction-meta">
        <span>
          INNINGS {innings} · OVER {Math.min(over, 20)}
        </span>
        <span className="green">
          {over > 20 ? "CLOSED" : existing ? "LOCKED IN" : "OPEN"}
        </span>
      </div>
      <p className="question">How many runs will be scored?</p>
      <div className="choices">
        {["0-5", "6-10", "11+"].map((x) => (
          <button
            key={x}
            disabled={!!existing || over > 20}
            aria-pressed={(existing?.bucket || selected) === x}
            className={(existing?.bucket || selected) === x ? "chosen" : ""}
            onClick={() => setSelected(x)}
          >
            <strong>{x}</strong>
            <small>RUNS</small>
          </button>
        ))}
      </div>
      <button
        className="primary full"
        onClick={submit}
        disabled={!selected || !!existing || busy || over > 20 || !score}
      >
        {existing
          ? "Prediction submitted"
          : busy
            ? "Submitting…"
            : "Lock prediction"}
      </button>
      <p className="hint">
        10 points for a correct pick · 3 for adjacent bucket
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {my.length > 0 && (
        <details>
          <summary>My predictions ({my.length})</summary>
          {my.slice(0, 5).map((p, i) => (
            <div className="my-pred" key={`${p.innings}-${p.over}-${i}`}>
              I{p.innings} / O{p.over} · {p.bucket}
              <span>{p.status === "settled" ? `+${p.points}` : p.status}</span>
            </div>
          ))}
        </details>
      )}
      <span className="sr-only">Current delivery {seq}</span>
    </section>
  );
}
function Leaderboard() {
  const rows = useMatch((x) => x.leaderboard);
  return (
    <section className="panel">
      <PanelTitle
        icon={<Trophy size={20} />}
        title="Fan leaderboard"
        sub="All-time prediction points"
      />
      {rows.length === 0 ? (
        <p className="empty">
          No predictions yet. Be the first to make a call.
        </p>
      ) : (
        <div className="ranks">
          {rows.map((r, i) => (
            <div className="rank" key={r.userId}>
              <span className={`rank-no ${i === 0 ? "gold" : ""}`}>
                {i + 1}
              </span>
              <span className="avatar">{r.name[0]?.toUpperCase()}</span>
              <div className="grow">
                <strong>{r.name}</strong>
                <small>
                  {r.correct}/{r.settled} correct
                </small>
              </div>
              <strong className="green">
                {r.points} <small>PTS</small>
              </strong>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
function Chat({
  signIn,
  compact = false,
}: {
  signIn: () => void;
  compact?: boolean;
}) {
  const { user, chat } = useMatch();
  const [text, setText] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function send(e: FormEvent) {
    e.preventDefault();
    if (!user) {
      signIn();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api(base + "/chat", { text });
      setText("");
    } catch (e) {
      setError(errors(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel">
      <PanelTitle
        icon={<MessageCircle size={19} />}
        title="Fan chat"
        sub="Respect the game. Respect each other."
      />
      <div
        className={`chat-list ${compact ? "short" : ""}`}
        role="log"
        aria-live="polite"
      >
        {!chat.length ? (
          <p className="empty">No messages yet. Say hello!</p>
        ) : (
          chat.slice(-30).map((m) => (
            <div className="chat-row" key={m.id}>
              <span className="avatar">{m.name[0]?.toUpperCase()}</span>
              <div>
                <strong>{m.name}</strong>
                <time>{fmt(m.createdAt)}</time>
                <p>{m.text}</p>
              </div>
            </div>
          ))
        )}
      </div>
      <form onSubmit={send} className="input-row">
        <input
          aria-label="Chat message"
          placeholder={user ? "Write a message…" : "Sign in to chat"}
          maxLength={300}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          className="primary icononly"
          aria-label="Send chat"
          disabled={busy || !text.trim()}
        >
          <Send size={17} />
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
function Ask({ compact = false }: { compact?: boolean }) {
  const [q, setQ] = useState(""),
    [items, setItems] = useState<{ q: string; a: string }[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function ask(question: string) {
    if (!question.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const { answer } = await api(base + "/ask", { question });
      setItems((old) => [...old, { q: question, a: answer }]);
      setQ("");
    } catch (e) {
      setError(errors(e));
    } finally {
      setBusy(false);
    }
  }
  function voice() {
    const SR =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition;
    if (!SR) {
      setError(
        "Voice recognition is not supported in this browser. Type your question instead.",
      );
      return;
    }
    const speech = new SR();
    speech.lang = "en-IN";
    speech.onresult = (e: any) => setQ(e.results[0][0].transcript);
    speech.onerror = () =>
      setError("Could not capture voice. Check microphone permissions.");
    speech.start();
  }
  return (
    <section className="panel ask">
      <PanelTitle
        icon={<Sparkles size={20} />}
        title="Ask the match"
        sub="AI insights grounded in match data"
      />
      <div className={`answers ${compact ? "short" : ""}`} aria-live="polite">
        <div className="assistant-msg">
          Ask me about the current score, top scorer, wickets or run rate.
        </div>
        {items.map((x, i) => (
          <React.Fragment key={i}>
            <div className="user-msg">{x.q}</div>
            <div className="assistant-msg">{x.a}</div>
          </React.Fragment>
        ))}
        {busy && <p className="muted">Checking match data…</p>}
      </div>
      <div className="suggestions">
        {["Who is the top scorer?", "Current run rate?"].map((x) => (
          <button key={x} onClick={() => ask(x)} disabled={busy}>
            {x}
          </button>
        ))}
      </div>
      <form
        className="input-row"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(q);
        }}
      >
        <input
          aria-label="Ask about match"
          value={q}
          maxLength={500}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Ask a question…"
        />
        <button
          type="button"
          className="iconbtn"
          onClick={voice}
          aria-label="Voice input"
        >
          <Mic size={18} />
        </button>
        <button
          className="primary icononly"
          aria-label="Ask"
          disabled={busy || !q.trim()}
        >
          <Send size={17} />
        </button>
      </form>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}
function Summaries() {
  const s = useMatch((x) => x.summaries);
  return (
    <section className="panel">
      <PanelTitle
        icon={<Sparkles size={19} />}
        title="Innings highlights"
        sub="Three key moments after every innings"
      />
      {!s.length ? (
        <p className="empty">
          Highlights appear when the first innings finishes.
        </p>
      ) : (
        s.slice(0, 2).map((x) => (
          <div key={x.innings} className="summary">
            <strong>
              Innings {x.innings} · {x.source === "ai" ? "AI" : "Match data"}
            </strong>
            <ul>
              {x.highlights.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
function Auth({
  mode,
  change,
  close,
}: {
  mode: "login" | "signup";
  change: (x: "login" | "signup") => void;
  close: () => void;
}) {
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [name, setName] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const fn = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current();
      if (e.key === "Tab") {
        const elements = Array.from(
          dialog.current?.querySelectorAll<HTMLElement>(
            "button:not(:disabled),input:not(:disabled),a[href]",
          ) || [],
        );
        const first = elements[0],
          last = elements.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    window.addEventListener("keydown", fn);
    return () => {
      window.removeEventListener("keydown", fn);
      previous?.focus();
    };
  }, []);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const d = await api("/auth/" + mode, {
        email,
        password,
        ...(mode === "signup" ? { name } : {}),
      });
      useMatch.getState().setAuth(d.user, d.token);
      close();
    } catch (e) {
      setError(errors(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="overlay" onClick={close}>
      <section
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-title"
        className="auth-panel"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          className="iconbtn close"
          onClick={close}
          aria-label="Close sign in"
        >
          <X />
        </button>
        <span className="logo-mark">
          <Activity />
        </span>
        <h2 id="auth-title">
          {mode === "login" ? "Welcome back" : "Join the game"}
        </h2>
        <p className="muted">Predict, chat and follow the action.</p>
        <form onSubmit={submit}>
          {mode === "signup" && (
            <label>
              Name
              <input
                autoFocus
                required
                maxLength={60}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          )}
          <label>
            Email
            <input
              autoFocus={mode === "login"}
              required
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label>
            Password
            <input
              required
              type="password"
              minLength={8}
              maxLength={72}
              autoComplete={
                mode === "login" ? "current-password" : "new-password"
              }
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="primary full" disabled={busy}>
            {busy
              ? "Please wait…"
              : mode === "login"
                ? "Sign in"
                : "Create account"}
          </button>
        </form>
        <button
          className="switch"
          onClick={() => {
            change(mode === "login" ? "signup" : "login");
            setError("");
          }}
        >
          {mode === "login"
            ? "New fan? Create an account"
            : "Already registered? Sign in"}
        </button>
      </section>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
