export const buckets = ["0-5", "6-10", "11+"] as const;
export type Bucket = (typeof buckets)[number];
export const bucketFor = (runs: number): Bucket =>
  runs <= 5 ? "0-5" : runs <= 10 ? "6-10" : "11+";
export const points = (guess: Bucket, actual: Bucket) =>
  Math.max(
    0,
    [10, 3, 0][Math.abs(buckets.indexOf(guess) - buckets.indexOf(actual))],
  );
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
export type State = {
  matchId: string;
  seq: number;
  innings: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  overRuns: number;
  overStarted: boolean;
  striker: number;
  nonStriker: number;
  nextBatter: number;
  batters: Batter[];
  bowlers: Bowler[];
  lastBallAt: number;
  previous?: {
    innings: number;
    team: string;
    runs: number;
    wickets: number;
    overs: string;
  };
};
export type Delivery = {
  kind: "legal" | "wide" | "no-ball";
  batRuns: number;
  wicket: boolean;
};
export const teams = [
  {
    name: "Mumbai Meteors",
    short: "MM",
    players: [
      "Aarav Sharma",
      "Dev Patel",
      "Kabir Rao",
      "Rohan Mehta",
      "Ishaan Singh",
      "Vihaan Shah",
      "Arjun Nair",
      "Aditya Das",
      "Yash Verma",
      "Krish Joshi",
      "Neil Kapoor",
    ],
  },
  {
    name: "Delhi Falcons",
    short: "DF",
    players: [
      "Dhruv Gill",
      "Aryan Saini",
      "Reyansh Bhat",
      "Kunal Malik",
      "Laksh Yadav",
      "Manav Roy",
      "Sahil Jain",
      "Pranav Reddy",
      "Om Gupta",
      "Ved Menon",
      "Rishi Kumar",
    ],
  },
];
export const battingTeam = (innings: number) => teams[(innings - 1) % 2];
export const bowlingTeam = (innings: number) => teams[innings % 2];
export const overs = (n: number) => `${Math.floor(n / 6)}.${n % 6}`;
export const rate = (runs: number, balls: number) =>
  balls ? Number(((runs * 6) / balls).toFixed(2)) : 0;
export function fresh(innings = 1, seq = 0): State {
  return {
    matchId: "demo",
    seq,
    innings,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overRuns: 0,
    overStarted: false,
    striker: 0,
    nonStriker: 1,
    nextBatter: 2,
    batters: battingTeam(innings).players.map((name) => ({
      name,
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      out: false,
    })),
    bowlers: bowlingTeam(innings)
      .players.slice(6)
      .map((name) => ({ name, balls: 0, runs: 0, wickets: 0 })),
    lastBallAt: 0,
  };
}
export const snapshot = (s: State) => ({
  innings: s.innings,
  team: battingTeam(s.innings).name,
  short: battingTeam(s.innings).short,
  opponent: bowlingTeam(s.innings).name,
  runs: s.runs,
  wickets: s.wickets,
  legalBalls: s.legalBalls,
  overs: overs(s.legalBalls),
  runRate: rate(s.runs, s.legalBalls),
  over: Math.floor(s.legalBalls / 6) + 1,
  overStarted: s.overStarted,
  batters: s.batters,
  bowlers: s.bowlers,
  striker: s.batters[s.striker]?.name,
  nonStriker: s.batters[s.nonStriker]?.name,
  previous: s.previous,
});
export function applyDelivery(old: State, d: Delivery, now = Date.now()) {
  const s: State = structuredClone(old);
  const inning = s.innings,
    over = Math.floor(s.legalBalls / 6) + 1,
    ballInOver = (s.legalBalls % 6) + 1;
  const batter = s.batters[s.striker],
    bowler = s.bowlers[(over - 1) % s.bowlers.length];
  const legal = d.kind === "legal";
  const wicket = legal && d.wicket;
  const extras = legal ? 0 : 1;
  const batRuns = d.kind === "wide" ? 0 : d.batRuns;
  const total = batRuns + extras;
  s.seq++;
  s.lastBallAt = now;
  s.runs += total;
  s.overRuns += total;
  s.overStarted = true;
  batter.runs += batRuns;
  bowler.runs += total;
  if (batRuns === 4) batter.fours++;
  if (batRuns === 6) batter.sixes++;
  if (legal) {
    s.legalBalls++;
    batter.balls++;
    bowler.balls++;
  }
  const name = batter.name;
  if (wicket) {
    s.wickets++;
    batter.out = true;
    bowler.wickets++;
    if (s.nextBatter < 11) s.striker = s.nextBatter++;
  } else if (batRuns % 2 === 1) {
    [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
  }
  const overComplete = legal && s.legalBalls % 6 === 0;
  const inningsEnd = s.wickets === 10 || s.legalBalls === 120;
  const completedRuns = s.overRuns;
  if (overComplete) {
    [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
    s.overRuns = 0;
    s.overStarted = false;
  }
  const score = snapshot(s);
  const ball = {
    type: "ball" as const,
    matchId: s.matchId,
    seq: s.seq,
    innings: inning,
    over,
    ballInOver,
    kind: d.kind,
    legal,
    batRuns,
    extras,
    runs: total,
    wicket,
    batter: name,
    bowler: bowler.name,
    score,
    overComplete,
    inningsEnd,
    createdAt: now,
    commentary: wicket
      ? `${name} is out!`
      : d.kind === "wide"
        ? `Wide from ${bowler.name}.`
        : d.kind === "no-ball"
          ? `No-ball from ${bowler.name}; ${total} added.`
          : `${name} ${batRuns === 0 ? "plays a dot ball" : `scores ${batRuns} run${batRuns === 1 ? "" : "s"}`}.`,
    commentarySource: "fallback",
  };
  const next = inningsEnd
    ? {
        ...fresh(inning + 1, s.seq),
        lastBallAt: now,
        previous: {
          innings: inning,
          team: score.team,
          runs: score.runs,
          wickets: score.wickets,
          overs: score.overs,
        },
      }
    : s;
  return {
    next,
    ball: { ...ball, nextScore: snapshot(next) },
    settle: overComplete || inningsEnd,
    completedRuns,
  };
}
export type Ball = ReturnType<typeof applyDelivery>["ball"];
export function randomDelivery(): Delivery {
  const r = Math.random();
  if (r < 0.035) return { kind: "wide", batRuns: 0, wicket: false };
  if (r < 0.055)
    return {
      kind: "no-ball",
      batRuns: Math.random() < 0.3 ? 4 : 0,
      wicket: false,
    };
  if (r < 0.1) return { kind: "legal", batRuns: 0, wicket: true };
  const values = [0, 0, 0, 1, 1, 1, 2, 2, 3, 4, 4, 6];
  return {
    kind: "legal",
    batRuns: values[Math.floor(Math.random() * values.length)],
    wicket: false,
  };
}
export function canPredict(s: State, innings: number, over: number) {
  const current = Math.floor(s.legalBalls / 6) + 1;
  return (
    innings === s.innings &&
    over >= 1 &&
    over <= 20 &&
    ((over === current && !s.overStarted) ||
      (over === current + 1 && s.overStarted))
  );
}
export const abusive = (text: string) =>
  /\b(fuck(?:ing)?|shit|bitch|idiot|moron|asshole|kill yourself|racist|chutiya|madarchod|bhosdike|bastard|stupid|hate you)\b/i.test(
    text,
  );
export function factAnswer(s: State, q: string): string | null {
  const query = q.toLowerCase();
  if (
    /world cup|career|yesterday|tomorrow|real match|future|will |predict|historical|ipl|international|test match|all.time|highest ever/.test(
      query,
    )
  )
    return null;
  const team = battingTeam(s.innings).name;
  const active = s.batters.filter((b) => b.balls || b.runs);
  if (/top scor|highest scor|most runs|best batter/.test(query)) {
    const b = [...active].sort((a, b) => b.runs - a.runs)[0];
    return b
      ? `${b.name} is the current innings top scorer with ${b.runs} runs from ${b.balls} legal deliveries faced.`
      : "No batter has faced a delivery or scored yet.";
  }
  if (/run rate|runrate/.test(query))
    return `${team}'s current run rate is ${rate(s.runs, s.legalBalls).toFixed(2)}.`;
  if (/most wicket|top bowl|best bowl/.test(query)) {
    const b = [...s.bowlers].sort((a, b) => b.wickets - a.wickets)[0];
    return b.wickets
      ? `${b.name} has the most wickets (${b.wickets}) this innings.`
      : "No wickets have fallen this innings.";
  }
  if (/previous innings|last innings/.test(query))
    return s.previous
      ? `${s.previous.team} scored ${s.previous.runs}/${s.previous.wickets} in ${s.previous.overs} overs.`
      : "No previous innings has finished.";
  if (/who.*batting|striker|at the crease/.test(query))
    return `${s.batters[s.striker].name} and ${s.batters[s.nonStriker].name} are at the crease.`;
  if (
    /score|wickets|overs|how many runs/.test(query) &&
    !/will|predict|future|career|yesterday|tomorrow|world cup|win|target|history|last ball|last over|first over|highest ever/.test(
      query,
    )
  )
    return `${team} are ${s.runs}/${s.wickets} after ${overs(s.legalBalls)} overs in innings ${s.innings}.`;
  return null;
}
