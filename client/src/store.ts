import { create } from "zustand";
export type Batter = {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
};
export type Bowler = {
  name: string;
  balls: number;
  runs: number;
  wickets: number;
};
export type Score = {
  innings: number;
  team: string;
  short: string;
  opponent: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  over: number;
  overStarted: boolean;
  striker: string;
  nonStriker: string;
  batters: Batter[];
  bowlers: Bowler[];
  previous?: { team: string; runs: number; wickets: number; overs: string };
};
export type Ball = {
  type: "ball";
  seq: number;
  innings: number;
  over: number;
  ballInOver: number;
  runs: number;
  wicket: boolean;
  kind: string;
  score: Score;
  nextScore: Score;
  commentary: string;
  commentarySource: string;
  createdAt: number;
};
export type Message = {
  id: string;
  name: string;
  text: string;
  createdAt: string;
};
export type Standing = {
  userId: string;
  name: string;
  points: number;
  settled: number;
  correct: number;
};
export type User = { id: string; name: string; email: string; role: string };
export type Summary = { innings: number; highlights: string[]; source: string };
const read = <T>(key: string, fallback: T): T => {
  try {
    return JSON.parse(localStorage.getItem(key) || "null") ?? fallback;
  } catch {
    return fallback;
  }
};
export const useMatch = create<{
  score: Score | null;
  seq: number;
  balls: Ball[];
  status: string;
  user: User | null;
  token: string;
  chat: Message[];
  leaderboard: Standing[];
  summaries: Summary[];
  setAuth: (user: User | null, token: string) => void;
  accept: (ball: Ball) => void;
  applyCommentary: (seq: number, commentary: string, source: string) => void;
}>((set, get) => ({
  score: read("krik-score", null),
  seq: read("krik-seq", 0),
  balls: read("krik-balls", []),
  status: "Connecting",
  user: read("krik-user", null),
  token: read("krik-token", ""),
  chat: [],
  leaderboard: [],
  summaries: [],
  setAuth: (user, token) => {
    localStorage.setItem("krik-user", JSON.stringify(user));
    localStorage.setItem("krik-token", JSON.stringify(token));
    set({ user, token });
  },
  accept: (b) => {
    if (b.seq <= get().seq) return;
    const next = [...get().balls, b].slice(-100);
    set({ score: b.nextScore, seq: b.seq, balls: next });
    try {
      localStorage.setItem("krik-score", JSON.stringify(b.nextScore));
      localStorage.setItem("krik-seq", JSON.stringify(b.seq));
      localStorage.setItem("krik-balls", JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  },
  applyCommentary: (seq, commentary, source) =>
    set((s) => ({
      balls: s.balls.map((b) =>
        b.seq === seq ? { ...b, commentary, commentarySource: source } : b,
      ),
    })),
}));
export async function api<T = any>(path: string, body?: unknown): Promise<T> {
  const token = useMatch.getState().token;
  const res = await fetch(`/api${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error || `Request failed (${res.status})`);
  return data;
}
const base = "/matches/demo";
export async function refresh() {
  const [chat, board, summaries] = await Promise.all([
    api(base + "/chat"),
    api(base + "/leaderboard"),
    api(base + "/summaries"),
  ]);
  useMatch.setState({
    chat: chat.messages,
    leaderboard: board.leaderboard,
    summaries: summaries.summaries,
  });
}
export function connect() {
  let stopped = false,
    socket: WebSocket | undefined,
    timer: number | undefined,
    attempt = 0;
  async function start() {
    try {
      const matches =
        await api<{ id: string; seq: number; score: Score }[]>("/matches");
      const m = matches.find((m) => m.id === "demo");
      if (!m) throw Error("Demo not found");
      if (stopped) return;
      const store = useMatch.getState();
      if (!store.seq || store.seq > m.seq) {
        const recent = await api<{ balls: Ball[] }>(base + "/recent");
        if (stopped) return;
        const latest = recent.balls.at(-1);
        useMatch.setState({
          balls: recent.balls,
          seq: latest?.seq || 0,
          score: latest?.nextScore || m.score,
        });
      } else {
        const recent = await api<{ balls: Ball[] }>(base + "/recent");
        if (stopped) return;
        const known = recent.balls.filter(
          (b) => b.seq <= useMatch.getState().seq,
        );
        if (known.length) useMatch.setState({ balls: known });
      }
      try {
        const current = useMatch.getState();
        localStorage.setItem("krik-score", JSON.stringify(current.score));
        localStorage.setItem("krik-seq", JSON.stringify(current.seq));
        localStorage.setItem("krik-balls", JSON.stringify(current.balls));
      } catch {
        /* storage unavailable */
      }
      void refresh().catch(() => {});
      // Vercel forwards HTTP API calls only. Connect to Render for live events.
      const ws = new URL("/ws", location.origin);
      if (location.hostname.endsWith(".vercel.app")) {
        ws.host = "krikbuzz-live-u1vo.onrender.com";
      }
      ws.protocol = location.protocol === "https:" ? "wss:" : "ws:";
      ws.searchParams.set("matchId", "demo");
      ws.searchParams.set("since", String(useMatch.getState().seq));
      socket = new WebSocket(ws.href);
      socket.onmessage = (e) => {
        try {
          const m = JSON.parse(e.data);
          const s = useMatch.getState();
          if (m.type === "ball") {
            if (m.seq > s.seq + 1) {
              socket?.close();
              return;
            }
            s.accept(m);
          } else if (m.type === "ready") {
            attempt = 0;
            useMatch.setState({ status: "Live" });
            void refresh().catch(() => {});
          } else if (m.type === "chat") {
            useMatch.setState({
              chat: [
                ...s.chat.filter((x) => x.id !== m.message.id),
                m.message,
              ].slice(-100),
            });
          } else if (m.type === "leaderboard")
            useMatch.setState({ leaderboard: m.leaderboard });
          else if (m.type === "commentary")
            s.applyCommentary(m.seq, m.commentary, m.commentarySource);
          else if (m.type === "summary")
            useMatch.setState({
              summaries: [
                m.summary,
                ...s.summaries.filter((x) => x.innings !== m.summary.innings),
              ].slice(0, 10),
            });
        } catch {
          /* malformed message */
        }
      };
      socket.onclose = retry;
      socket.onerror = () => socket?.close();
    } catch {
      retry();
    }
  }
  function retry() {
    if (stopped) return;
    useMatch.setState({ status: "Reconnecting" });
    clearTimeout(timer);
    timer = window.setTimeout(start, Math.min(10000, 500 * 2 ** attempt++));
  }
  void start();
  const online = () => {
    if (!socket || socket.readyState === WebSocket.CLOSED) {
      clearTimeout(timer);
      void start();
    }
  };
  window.addEventListener("online", online);
  return () => {
    stopped = true;
    clearTimeout(timer);
    socket?.close();
    window.removeEventListener("online", online);
  };
}
