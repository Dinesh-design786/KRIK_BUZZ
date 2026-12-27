'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { AIService, verifyNumericGrounding } = require('../../src/ai/aiService');

const ai = new AIService({}); // deterministic grounded mode (no external key required)

const sampleFacts = {
  matchTitle: 'India vs Australia',
  status: 'live',
  result: null,
  currentInnings: 1,
  battingTeam: 'India',
  bowlingTeam: 'Australia',
  score: '42/1',
  runs: 42,
  wickets: 1,
  overs: '3.2',
  runRate: 12.6,
  target: null,
  runsNeeded: null,
  ballsRemaining: 10,
  requiredRunRate: null,
  totalRuns: 42,
  totalWickets: 1,
  totalFours: 4,
  totalSixes: 2,
  totalExtras: 3,
  inningsSummaries: [
    {
      innings: 1,
      team: 'India',
      runs: 42,
      wickets: 1,
      overs: '3.2',
      runRate: 12.6,
      extras: { total: 3, wides: 2, noballs: 1, byes: 0, legbyes: 0 },
      fallOfWickets: [{ wicket: 1, score: 15, overs: '1.3', batter: 'Rohit Sharma' }],
    },
  ],
  topScorer: { name: 'Virat Kohli', teamCode: 'IND', runs: 27, balls: 11, fours: 3, sixes: 2, strikeRate: 245.5 },
  topScorers: [{ name: 'Virat Kohli', teamCode: 'IND', runs: 27, balls: 11, fours: 3, sixes: 2, strikeRate: 245.5, dismissal: 'not out' }],
  topBowler: { name: 'Mitchell Starc', teamCode: 'AUS', wickets: 1, runsConceded: 14, overs: '1.2', economy: 10.5 },
  topBowlers: [{ name: 'Mitchell Starc', teamCode: 'AUS', wickets: 1, runsConceded: 14, overs: '1.2', economy: 10.5 }],
  recentBalls: [{ seq: 20, over: '3.2', batter: 'Virat Kohli', bowler: 'Mitchell Starc', badge: '6', totalRuns: 6, isWicket: false }],
  leaderboardTop: [{ rank: 1, name: 'Aarav', points: 13, exactHits: 1, adjacentHits: 1 }],
};

test('answerMatchQuestion returns exact grounded top scorer stats', async () => {
  const res = await ai.answerMatchQuestion('Who is the top scorer?', sampleFacts);
  assert.equal(res.refused, false);
  assert.match(res.answer, /Virat Kohli/);
  assert.match(res.answer, /27/);
});

test('answerMatchQuestion refuses out-of-scope questions honestly', async () => {
  const res = await ai.answerMatchQuestion('What is the weather forecast tomorrow?', sampleFacts);
  assert.equal(res.refused, true);
  assert.match(res.answer, /can't answer/i);
});

test('verifyNumericGrounding catches hallucinated numbers', () => {
  assert.equal(verifyNumericGrounding('Virat Kohli has 27 runs off 11 balls.', sampleFacts).grounded, true);
  const bad = verifyNumericGrounding('Virat Kohli has 99 runs off 11 balls.', sampleFacts);
  assert.equal(bad.grounded, false);
  assert.equal(bad.badNumber, '99');
});

test('moderateChatMessage blocks abusive messages and allows normal cheers', async () => {
  const blocked = await ai.moderateChatMessage('you are a fucking idiot');
  assert.equal(blocked.allowed, false);

  const ok = await ai.moderateChatMessage('What a massive six by Kohli! Go India!');
  assert.equal(ok.allowed, true);
});
