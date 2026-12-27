'use strict';

const { DEMO_TEAMS } = require('./teams');
const { computeScorecard, formatBallBadge, isLegalDelivery, extractMatchFacts } = require('./scorecard');

const WICKET_TYPES = ['caught', 'bowled', 'lbw', 'caught behind', 'run out'];

function weightedPick(items) {
  const total = items.reduce((s, i) => s + i.weight, 0);
  let r = Math.random() * total;
  for (const item of items) {
    r -= item.weight;
    if (r <= 0) return item.value;
  }
  return items[items.length - 1].value;
}

class MatchSimulator {
  constructor({ store, pubsub, aiService, intervalMs = 2500 }) {
    this.store = store;
    this.pubsub = pubsub;
    this.aiService = aiService;
    this.intervalMs = intervalMs;
    this.timer = null;
    this.paused = false;
    this._stateByMatch = new Map(); // tracks striker/nonStriker/nextBatterIndex/bowler
    this._breakTicksLeft = new Map();
  }

  _getTeamRoster(code) {
    return DEMO_TEAMS[code] || DEMO_TEAMS.IND;
  }

  _ensureState(match, scorecard) {
    const key = `${match.id}:${match.cycle}:${scorecard.currentInnings}`;
    if (this._stateByMatch.has(key)) return this._stateByMatch.get(key);

    const inn = scorecard.innings[scorecard.currentInnings - 1];
    const batRoster = this._getTeamRoster(inn.battingTeam.code);
    const bowlRoster = this._getTeamRoster(inn.bowlingTeam.code);

    const outCount = inn.wickets || 0;
    const state = {
      striker: batRoster.batters[Math.min(outCount, batRoster.batters.length - 1)],
      nonStriker: batRoster.batters[Math.min(outCount + 1, batRoster.batters.length - 1)],
      nextBatterIdx: Math.min(outCount + 2, batRoster.batters.length - 1),
      bowlerIdx: Math.floor(inn.legalBalls / 6) % bowlRoster.bowlers.length,
      batRoster,
      bowlRoster,
    };
    this._stateByMatch.set(key, state);
    return state;
  }

  _generateRandomOutcome() {
    return weightedPick([
      { value: { runs: 0, extras: 0, extraType: null, isWicket: false }, weight: 28 },
      { value: { runs: 1, extras: 0, extraType: null, isWicket: false }, weight: 32 },
      { value: { runs: 2, extras: 0, extraType: null, isWicket: false }, weight: 12 },
      { value: { runs: 3, extras: 0, extraType: null, isWicket: false }, weight: 2 },
      { value: { runs: 4, extras: 0, extraType: null, isWicket: false }, weight: 11 },
      { value: { runs: 6, extras: 0, extraType: null, isWicket: false }, weight: 6 },
      { value: { runs: 0, extras: 1, extraType: 'wide', isWicket: false }, weight: 3 },
      { value: { runs: 0, extras: 1, extraType: 'noball', isWicket: false }, weight: 1 },
      { value: { runs: 0, extras: 1, extraType: 'legbye', isWicket: false }, weight: 1 },
      { value: { runs: 0, extras: 0, extraType: null, isWicket: true, wicketType: WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)] }, weight: 4 },
    ]);
  }

  step(matchId, customOutcome = null) {
    const match = this.store.getMatch(matchId);
    if (!match) return null;

    const existingBalls = this.store.getBalls(matchId, 0);
    let scorecard = computeScorecard(match, existingBalls);

    // Handle innings break or match completed transitions smoothly
    if (!customOutcome && scorecard.status === 'completed') {
      match.cycle = (match.cycle || 1) + 1;
      match.updatedAt = new Date().toISOString();
      this.store.upsertMatch(match);
      scorecard = computeScorecard(match, this.store.getBalls(matchId, 0));
      this.pubsub.publish({
        type: 'match_cycle',
        matchId,
        cycle: match.cycle,
        scorecard,
      });
    }

    let targetInnings = scorecard.currentInnings;
    if (scorecard.status === 'innings_break') {
      targetInnings = 2;
    }

    // Recompute active innings object cleanly
    const inn = scorecard.innings[targetInnings - 1];
    const state = this._ensureState(match, { ...scorecard, currentInnings: targetInnings });
    const outcome = customOutcome ? this._normalizeCustomOutcome(customOutcome) : this._generateRandomOutcome();

    const legal = outcome.extraType !== 'wide' && outcome.extraType !== 'noball';
    const currentOver = Math.floor(inn.legalBalls / 6) + 1;
    const ballInOver = legal ? (inn.legalBalls % 6) + 1 : inn.legalBalls % 6;
    const bowler = state.bowlRoster.bowlers[state.bowlerIdx % state.bowlRoster.bowlers.length];
    const totalRuns = outcome.runs + outcome.extras;

    const ballPayload = {
      cycle: match.cycle || 1,
      innings: targetInnings,
      over: currentOver,
      ballInOver,
      isLegal: legal,
      battingTeam: inn.battingTeam.code,
      bowlingTeam: inn.bowlingTeam.code,
      batter: state.striker,
      nonStriker: state.nonStriker,
      bowler,
      runs: outcome.runs,
      extras: outcome.extras,
      extraType: outcome.extraType,
      totalRuns,
      isWicket: outcome.isWicket,
      wicketType: outcome.isWicket ? outcome.wicketType || 'caught' : null,
      commentary: null,
      commentarySource: 'pending',
    };
    ballPayload.badge = formatBallBadge(ballPayload);

    // 1. Persist ball with strictly monotonic seq
    const savedBall = this.store.appendBall(matchId, ballPayload);

    // 2. Recompute scorecard with new ball included
    const updatedBalls = this.store.getBalls(matchId, 0);
    const updatedScorecard = computeScorecard(match, updatedBalls);
    const updatedInn = updatedScorecard.innings[targetInnings - 1];

    // 3. Rotate strike / handle wicket / change bowler at end of over
    if (outcome.isWicket) {
      if (state.nextBatterIdx < state.batRoster.batters.length) {
        state.striker = state.batRoster.batters[state.nextBatterIdx];
        state.nextBatterIdx += 1;
      }
    } else if (outcome.runs % 2 === 1) {
      const tmp = state.striker;
      state.striker = state.nonStriker;
      state.nonStriker = tmp;
    }

    const overCompleted = legal && updatedInn.legalBalls % 6 === 0 && updatedInn.legalBalls > 0;
    if (overCompleted) {
      // Swap strike at end of over
      const tmp = state.striker;
      state.striker = state.nonStriker;
      state.nonStriker = tmp;
      // Rotate bowler
      state.bowlerIdx = (state.bowlerIdx + 1) % state.bowlRoster.bowlers.length;
    }

    // 4. Immediately publish ball to WS hub (NEVER blocked by AI!)
    this.pubsub.publish({
      type: 'ball',
      matchId,
      seq: savedBall.seq,
      ball: savedBall,
      scorecard: updatedScorecard,
    });

    // 5. If over completed, automatically score predictions & broadcast leaderboard
    if (overCompleted) {
      const completedOver = updatedInn.oversBreakdown.find((o) => o.over === currentOver);
      const actualRuns = completedOver ? completedOver.runs : totalRuns;
      const scored = this.store.scoreOverPredictions(matchId, {
        cycle: match.cycle || 1,
        innings: targetInnings,
        over: currentOver,
        actualRuns,
      });
      if (scored.length > 0) {
        const leaderboard = this.store.getLeaderboard(matchId);
        this.pubsub.publish({
          type: 'prediction_scored',
          matchId,
          innings: targetInnings,
          over: currentOver,
          actualRuns,
          scoredCount: scored.length,
          leaderboard,
        });
        this.pubsub.publish({
          type: 'leaderboard',
          matchId,
          leaderboard,
        });
      }
    }

    // 6. Fire-and-forget async AI commentary (M6a — never blocks live feed!)
    this._generateCommentaryAsync(matchId, savedBall, updatedScorecard);

    // 7. If innings just completed, fire-and-forget G2 AI innings summary with 3 highlights
    const prevInnCompleted = inn.completed;
    if (!prevInnCompleted && updatedInn.completed) {
      this._generateInningsSummaryAsync(matchId, match.cycle || 1, updatedInn, updatedScorecard);
    }

    return { ball: savedBall, scorecard: updatedScorecard };
  }

  _normalizeCustomOutcome(input) {
    const extraType = ['wide', 'noball', 'bye', 'legbye'].includes(input.extraType)
      ? input.extraType
      : null;
    const runs = Math.max(0, Math.min(6, Number(input.runs) || 0));
    const extras =
      input.extras !== undefined
        ? Math.max(0, Number(input.extras) || 0)
        : extraType
        ? 1
        : 0;
    const isWicket = Boolean(input.isWicket);
    const wicketType = isWicket ? input.wicketType || 'caught' : null;
    return { runs, extras, extraType, isWicket, wicketType };
  }

  _generateCommentaryAsync(matchId, ball, scorecard) {
    Promise.resolve()
      .then(() => this.aiService.generateBallCommentary(ball, scorecard))
      .then(({ commentary, source }) => {
        if (!commentary) return;
        this.store.updateBallCommentary(matchId, ball.seq, commentary, source);
        this.pubsub.publish({
          type: 'commentary',
          matchId,
          seq: ball.seq,
          commentary,
          source,
        });
      })
      .catch((err) => {
        console.error('[simulator] Commentary generation failed:', err.message);
      });
  }

  _generateInningsSummaryAsync(matchId, cycle, inningsData, scorecard) {
    const facts = extractMatchFacts(scorecard, this.store.getLeaderboard(matchId));
    Promise.resolve()
      .then(() => this.aiService.generateInningsSummary(inningsData, facts))
      .then((summary) => {
        const saved = this.store.saveInningsSummary(matchId, {
          cycle,
          innings: inningsData.innings,
          team: inningsData.battingTeam.name,
          teamCode: inningsData.battingTeam.code,
          score: `${inningsData.runs}/${inningsData.wickets}`,
          overs: inningsData.overs,
          ...summary,
        });
        this.pubsub.publish({
          type: 'innings_summary',
          matchId,
          summary: saved,
        });
      })
      .catch((err) => {
        console.error('[simulator] Innings summary generation failed:', err.message);
      });
  }

  start(matchId = 'demo') {
    if (this.timer) return;
    this.paused = false;
    this.timer = setInterval(() => {
      if (this.paused) return;
      try {
        const match = this.store.getMatch(matchId);
        if (!match) return;
        const sc = computeScorecard(match, this.store.getBalls(matchId, 0));
        // Brief pause on innings break (2 ticks) and match end (3 ticks) for readability
        const key = `${matchId}:${sc.status}`;
        if (sc.status === 'innings_break' || sc.status === 'completed') {
          const remaining = this._breakTicksLeft.get(key);
          if (remaining === undefined) {
            this._breakTicksLeft.set(key, sc.status === 'completed' ? 3 : 2);
            return;
          }
          if (remaining > 1) {
            this._breakTicksLeft.set(key, remaining - 1);
            return;
          }
          this._breakTicksLeft.delete(key);
        }
        this.step(matchId);
      } catch (err) {
        console.error('[simulator] Tick error:', err.message);
      }
    }, this.intervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

module.exports = { MatchSimulator };
