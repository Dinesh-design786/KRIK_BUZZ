const buckets = ["0-5", "6-10", "11+"];
const bucket = (r) => +(r > 5) + +(r > 10);
const points = (r, p) => [10, 3, 0][Math.abs(bucket(r) - buckets.indexOf(p))];
const teams = ["India", "Australia"];
const players = [
  "Sharma Gill Kohli Iyer Rahul Pandya Jadeja Patel Kuldeep Bumrah Siraj",
  "Head Warner Marsh Smith Green Maxwell Carey Starc Cummins Zampa Hazlewood",
].map((x) => x.split(" "));
function deliver(prev, outcome) {
  const fresh = !prev || prev.end;
  const innings = fresh ? (prev?.innings || 0) + 1 : prev.innings;
  const side = (innings - 1) % 2;
  const s = fresh
    ? {
        innings,
        team: teams[side],
        runs: 0,
        wickets: 0,
        legal: 0,
        extras: 0,
        striker: 0,
        partner: 1,
        batters: {},
        recent: [],
        overRuns: 0,
        target: side ? prev.runs + 1 : null,
      }
    : structuredClone(prev);
  if (s.complete) {
    s.recent = [];
    s.overRuns = 0;
  }
  const over = Math.floor(s.legal / 6) + 1;
  const wide = outcome === "Wd",
    wicket = outcome === "W",
    runs = wide ? 1 : wicket ? 0 : outcome;
  const batter = players[side][s.striker],
    bowler = players[1 - side][10 - ((over - 1) % 5)];
  const stats = (s.batters[batter] ??= { runs: 0, balls: 0, out: false });
  if (wide) s.extras++;
  else {
    s.legal++;
    stats.balls++;
    stats.runs += runs;
  }
  if (wicket) {
    stats.out = true;
    s.striker = ++s.wickets + 1;
  }
  s.runs += runs;
  s.overRuns += runs;
  s.recent.push(outcome);
  const complete = !wide && s.legal % 6 === 0;
  const swap = () => {
    [s.striker, s.partner] = [s.partner, s.striker];
  };
  if (!wide && runs % 2) swap();
  if (complete) swap();
  return Object.assign(s, {
    seq: (prev?.seq || 0) + 1,
    over,
    complete,
    outcome,
    batter,
    bowler,
    overs: Math.floor(s.legal / 6) + "." + (s.legal % 6),
    runRate: s.legal ? +((6 * s.runs) / s.legal).toFixed(2) : 0,
    end:
      s.legal === 120 || s.wickets === 10 || !!(s.target && s.runs >= s.target),
    commentary:
      bowler +
      " to " +
      batter +
      ", " +
      {
        W: "OUT! A breakthrough for the fielding side.",
        Wd: "wide, one extra.",
        0: "no run.",
        1: "a single.",
        2: "two runs.",
        3: "three runs.",
        4: "FOUR! Finds the boundary.",
        6: "SIX! Over the rope.",
      }[outcome],
    time: Date.now(),
    type: "ball",
  });
}
module.exports = { deliver, buckets, points };
