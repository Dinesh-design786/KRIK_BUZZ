'use strict';

function formatOvers(legalBalls) {
  const safe = Math.max(0, Math.floor(legalBalls || 0));
  return `${Math.floor(safe / 6)}.${safe % 6}`;
}

function calcRunRate(runs, legalBalls) {
  if (!legalBalls || legalBalls <= 0) return 0;
  return Number(((runs / legalBalls) * 6).toFixed(2));
}

function isLegalDelivery(ball) {
  if (typeof ball.isLegal === 'boolean') return ball.isLegal;
  return ball.extraType !== 'wide' && ball.extraType !== 'noball';
}

function getBallTotalRuns(ball) {
  if (typeof ball.totalRuns === 'number') return ball.totalRuns;
  return (Number(ball.runs) || 0) + (Number(ball.extras) || 0);
}

function buildInningsStats(balls, inningsNumber, battingTeam, bowlingTeam, oversPerInnings) {
  const inningsBalls = balls.filter((b) => (b.innings || 1) === inningsNumber);

  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let fours = 0;
  let sixes = 0;
  const extras = { total: 0, wides: 0, noballs: 0, byes: 0, legbyes: 0 };
  const battersMap = new Map();
  const bowlersMap = new Map();
  const overRuns = {}; // { [overNumber]: { over, runs, wickets, legalBalls, completed, balls: [] } }
  const fallOfWickets = [];

  const ensureBatter = (name) => {
    if (!name) return null;
    if (!battersMap.has(name)) {
      battersMap.set(name, {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
        dismissal: 'not out',
      });
    }
    return battersMap.get(name);
  };

  const ensureBowler = (name) => {
    if (!name) return null;
    if (!bowlersMap.has(name)) {
      bowlersMap.set(name, {
        name,
        legalBalls: 0,
        overs: '0.0',
        runsConceded: 0,
        wickets: 0,
        wides: 0,
        noballs: 0,
        economy: 0,
      });
    }
    return bowlersMap.get(name);
  };

  let lastBatter = null;
  let lastNonStriker = null;
  let lastBowler = null;

  for (const ball of inningsBalls) {
    const legal = isLegalDelivery(ball);
    const batRuns = Number(ball.runs) || 0;
    const extraRuns = Number(ball.extras) || 0;
    const total = getBallTotalRuns(ball);
    const overNum = Number(ball.over) || Math.floor(legalBalls / 6) + 1;

    runs += total;
    if (legal) legalBalls += 1;

    if (ball.extraType === 'wide') {
      extras.wides += extraRuns;
      extras.total += extraRuns;
    } else if (ball.extraType === 'noball') {
      extras.noballs += extraRuns;
      extras.total += extraRuns;
    } else if (ball.extraType === 'bye') {
      extras.byes += extraRuns;
      extras.total += extraRuns;
    } else if (ball.extraType === 'legbye') {
      extras.legbyes += extraRuns;
      extras.total += extraRuns;
    } else if (extraRuns > 0) {
      extras.total += extraRuns;
    }

    if (batRuns === 4) fours += 1;
    if (batRuns === 6) sixes += 1;

    const batter = ensureBatter(ball.batter);
    if (batter) {
      batter.runs += batRuns;
      if (ball.extraType !== 'wide') batter.balls += 1;
      if (batRuns === 4) batter.fours += 1;
      if (batRuns === 6) batter.sixes += 1;
    }
    if (ball.nonStriker) ensureBatter(ball.nonStriker);

    const bowler = ensureBowler(ball.bowler);
    if (bowler) {
      if (legal) bowler.legalBalls += 1;
      if (ball.extraType !== 'bye' && ball.extraType !== 'legbye') {
        bowler.runsConceded += total;
      }
      if (ball.extraType === 'wide') bowler.wides += 1;
      if (ball.extraType === 'noball') bowler.noballs += 1;
      if (ball.isWicket && ball.wicketType !== 'run out') {
        bowler.wickets += 1;
      }
    }

    if (!overRuns[overNum]) {
      overRuns[overNum] = {
        over: overNum,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        completed: false,
        balls: [],
      };
    }
    overRuns[overNum].runs += total;
    if (legal) overRuns[overNum].legalBalls += 1;
    if (ball.isWicket) overRuns[overNum].wickets += 1;
    overRuns[overNum].balls.push(ball.badge || formatBallBadge(ball));
    if (overRuns[overNum].legalBalls >= 6) {
      overRuns[overNum].completed = true;
    }

    if (ball.isWicket) {
      wickets += 1;
      if (batter) {
        batter.out = true;
        batter.dismissal = ball.wicketType || 'out';
      }
      fallOfWickets.push({
        wicket: wickets,
        score: runs,
        overs: formatOvers(legalBalls),
        batter: ball.batter || 'Batter',
        wicketType: ball.wicketType || 'out',
      });
    }

    lastBatter = ball.batter || lastBatter;
    lastNonStriker = ball.nonStriker || lastNonStriker;
    lastBowler = ball.bowler || lastBowler;
  }

  const maxBalls = oversPerInnings * 6;
  const completed =
    wickets >= 10 || (oversPerInnings > 0 && legalBalls >= maxBalls);

  const batting = Array.from(battersMap.values()).map((b) => ({
    ...b,
    strikeRate: b.balls > 0 ? Number(((b.runs / b.balls) * 100).toFixed(1)) : 0,
  }));

  const bowling = Array.from(bowlersMap.values()).map((bw) => ({
    ...bw,
    overs: formatOvers(bw.legalBalls),
    economy: bw.legalBalls > 0 ? Number(((bw.runsConceded / bw.legalBalls) * 6).toFixed(2)) : 0,
  }));

  return {
    innings: inningsNumber,
    battingTeam,
    bowlingTeam,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: calcRunRate(runs, legalBalls),
    fours,
    sixes,
    extras,
    completed,
    totalBallsRecorded: inningsBalls.length,
    batting,
    bowling,
    oversBreakdown: Object.values(overRuns).sort((a, b) => a.over - b.over),
    fallOfWickets,
    lastBatter,
    lastNonStriker,
    lastBowler,
  };
}

function formatBallBadge(ball) {
  if (ball.isWicket) return 'W';
  if (ball.extraType === 'wide') return ball.extras > 1 ? `${ball.extras}wd` : 'Wd';
  if (ball.extraType === 'noball') return ball.runs > 0 ? `${ball.runs + ball.extras}nb` : 'Nb';
  if (ball.extraType === 'bye') return `${ball.extras}b`;
  if (ball.extraType === 'legbye') return `${ball.extras}lb`;
  if (ball.runs === 4) return '4';
  if (ball.runs === 6) return '6';
  return String(ball.runs || 0);
}

function computeScorecard(match, allBalls) {
  const cycle = match.cycle || 1;
  const oversPerInnings = match.oversPerInnings || 5;
  const cycleBalls = allBalls.filter((b) => (b.cycle || 1) === cycle);

  const firstTeam = match.teams?.first || { code: 'IND', name: 'India', color: '#2563eb' };
  const secondTeam = match.teams?.second || { code: 'AUS', name: 'Australia', color: '#eab308' };

  const inn1 = buildInningsStats(cycleBalls, 1, firstTeam, secondTeam, oversPerInnings);
  const inn2BallsExist = cycleBalls.some((b) => (b.innings || 1) === 2);
  const inn2 = buildInningsStats(cycleBalls, 2, secondTeam, firstTeam, oversPerInnings);

  const target = inn1.completed ? inn1.runs + 1 : null;
  const chasedDown = target !== null && inn2.runs >= target;
  if (chasedDown) inn2.completed = true;

  let currentInnings = 1;
  let status = 'live';
  let result = null;

  if (inn2BallsExist || inn1.completed) {
    if (!inn2BallsExist && inn1.completed) {
      currentInnings = 1;
      status = 'innings_break';
    } else {
      currentInnings = 2;
      if (inn2.completed || chasedDown) {
        status = 'completed';
        if (chasedDown) {
          const wicketsLeft = 10 - inn2.wickets;
          result = `${secondTeam.name} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}`;
        } else if (inn2.runs < inn1.runs) {
          const margin = inn1.runs - inn2.runs;
          result = `${firstTeam.name} won by ${margin} run${margin === 1 ? '' : 's'}`;
        } else {
          result = 'Match tied!';
        }
      } else {
        status = 'live';
      }
    }
  }

  const active = currentInnings === 2 ? inn2 : inn1;
  const ballsRemaining = Math.max(0, oversPerInnings * 6 - active.legalBalls);
  const runsNeeded = target !== null && currentInnings === 2 ? Math.max(0, target - inn2.runs) : null;
  const requiredRunRate =
    runsNeeded !== null && ballsRemaining > 0
      ? Number(((runsNeeded / ballsRemaining) * 6).toFixed(2))
      : null;

  const recentBalls = cycleBalls.slice(-12);

  // Current over & next predictable over
  const currentOverNumber = Math.floor(active.legalBalls / 6) + 1;
  const predictableInnings = inn1.completed && !inn2BallsExist ? 2 : currentInnings;
  const predictableBase = predictableInnings === 2 ? inn2 : inn1;
  // An over k is open for predictions ONLY before its first legal ball is bowled (legalBalls < (k - 1) * 6)
  // So the earliest open over is floor(legalBalls / 6) + 1 if legalBalls === 0 else floor(legalBalls / 6) + 2
  const nextPredictableOver =
    status === 'completed'
      ? null
      : predictableBase.legalBalls === 0
      ? 1
      : Math.floor(predictableBase.legalBalls / 6) + 2 <= oversPerInnings
      ? Math.floor(predictableBase.legalBalls / 6) + 2
      : null;

  return {
    matchId: match.id,
    title: match.title,
    shortTitle: match.shortTitle,
    venue: match.venue,
    format: match.format,
    oversPerInnings,
    cycle,
    status,
    result,
    currentInnings,
    runs: active.runs,
    wickets: active.wickets,
    legalBalls: active.legalBalls,
    overs: active.overs,
    runRate: active.runRate,
    target,
    runsNeeded,
    ballsRemaining,
    requiredRunRate,
    battingTeam: active.battingTeam,
    bowlingTeam: active.bowlingTeam,
    innings: [inn1, inn2],
    recentBalls,
    lastBall: cycleBalls.length ? cycleBalls[cycleBalls.length - 1] : null,
    latestSeq: allBalls.length ? allBalls[allBalls.length - 1].seq : 0,
    predictionWindow: {
      innings: predictableInnings,
      openOver: nextPredictableOver,
      currentOver: currentOverNumber,
      locked: nextPredictableOver === null,
    },
  };
}

function isOverLocked(scorecard, innings, over) {
  if (scorecard.status === 'completed') return { locked: true, reason: 'Match has already completed.' };
  if (innings < 1 || innings > 2) return { locked: true, reason: 'Invalid innings number.' };
  if (over < 1 || over > scorecard.oversPerInnings) {
    return { locked: true, reason: `Over must be between 1 and ${scorecard.oversPerInnings}.` };
  }
  const inn = scorecard.innings[innings - 1];
  if (!inn) return { locked: true, reason: 'Innings not found.' };

  if (scorecard.currentInnings > innings) {
    return { locked: true, reason: `Innings ${innings} is already finished.` };
  }
  if (inn.completed) {
    return { locked: true, reason: `Innings ${innings} is already completed.` };
  }
  // Over k starts when legalBalls >= (k - 1) * 6 AND at least one ball of that over has been bowled.
  // For over 1, lock as soon as 1 ball is bowled (totalBallsRecorded > 0).
  // For over k >= 2, lock as soon as the over has started (legalBalls >= (k - 1) * 6, wait: once over k-1 finishes,
  // over k is immediately the next over — lock when ANY delivery of over k has been bowled!).
  const overEntry = inn.oversBreakdown.find((o) => o.over === over);
  if (overEntry && overEntry.balls.length > 0) {
    return { locked: true, reason: `Over ${over} of innings ${innings} has already started.` };
  }
  if (inn.legalBalls >= over * 6) {
    return { locked: true, reason: `Over ${over} of innings ${innings} has already finished.` };
  }
  return { locked: false };
}

function extractMatchFacts(scorecard, leaderboard = []) {
  const allBatters = [];
  const allBowlers = [];
  for (const inn of scorecard.innings) {
    for (const b of inn.batting) {
      allBatters.push({ ...b, team: inn.battingTeam.name, teamCode: inn.battingTeam.code, innings: inn.innings });
    }
    for (const bw of inn.bowling) {
      allBowlers.push({ ...bw, team: inn.bowlingTeam.name, teamCode: inn.bowlingTeam.code, innings: inn.innings });
    }
  }

  const topScorers = allBatters
    .slice()
    .sort((a, b) => b.runs - a.runs || a.balls - b.balls);
  const topBowlers = allBowlers
    .slice()
    .sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded);

  const totalSixes = scorecard.innings.reduce((acc, i) => acc + i.sixes, 0);
  const totalFours = scorecard.innings.reduce((acc, i) => acc + i.fours, 0);
  const totalExtras = scorecard.innings.reduce((acc, i) => acc + i.extras.total, 0);
  const totalWickets = scorecard.innings.reduce((acc, i) => acc + i.wickets, 0);
  const totalRuns = scorecard.innings.reduce((acc, i) => acc + i.runs, 0);

  return {
    matchTitle: scorecard.title,
    venue: scorecard.venue,
    status: scorecard.status,
    result: scorecard.result,
    cycle: scorecard.cycle,
    currentInnings: scorecard.currentInnings,
    battingTeam: scorecard.battingTeam.name,
    bowlingTeam: scorecard.bowlingTeam.name,
    score: `${scorecard.runs}/${scorecard.wickets}`,
    runs: scorecard.runs,
    wickets: scorecard.wickets,
    overs: scorecard.overs,
    runRate: scorecard.runRate,
    target: scorecard.target,
    runsNeeded: scorecard.runsNeeded,
    ballsRemaining: scorecard.ballsRemaining,
    requiredRunRate: scorecard.requiredRunRate,
    totalRuns,
    totalWickets,
    totalFours,
    totalSixes,
    totalExtras,
    inningsSummaries: scorecard.innings.map((inn) => ({
      innings: inn.innings,
      team: inn.battingTeam.name,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: inn.overs,
      runRate: inn.runRate,
      fours: inn.fours,
      sixes: inn.sixes,
      extras: inn.extras,
      completed: inn.completed,
      topBatter: inn.batting.slice().sort((a, b) => b.runs - a.runs)[0] || null,
      topBowler: inn.bowling.slice().sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0] || null,
      fallOfWickets: inn.fallOfWickets,
    })),
    topScorer: topScorers[0] || null,
    topScorers: topScorers.slice(0, 5),
    topBowler: topBowlers[0] || null,
    topBowlers: topBowlers.slice(0, 5),
    recentBalls: scorecard.recentBalls.slice(-6).map((b) => ({
      seq: b.seq,
      over: `${b.over - 1}.${b.ballInOver}`,
      batter: b.batter,
      bowler: b.bowler,
      badge: b.badge || formatBallBadge(b),
      totalRuns: getBallTotalRuns(b),
      isWicket: Boolean(b.isWicket),
    })),
    leaderboardTop: leaderboard.slice(0, 5),
  };
}

module.exports = {
  formatOvers,
  calcRunRate,
  isLegalDelivery,
  getBallTotalRuns,
  formatBallBadge,
  computeScorecard,
  isOverLocked,
  extractMatchFacts,
};
