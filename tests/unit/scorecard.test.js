'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDemoMatch } = require('../../src/cricket/teams');
const {
  formatOvers,
  calcRunRate,
  computeScorecard,
  isOverLocked,
  extractMatchFacts,
} = require('../../src/cricket/scorecard');
const { scorePrediction, bucketForRuns } = require('../../src/db/store');

test('formatOvers counts legal balls accurately', () => {
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(5), '0.5');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(13), '2.1');
});

test('calcRunRate handles zero legal balls and rounds to 2 decimals', () => {
  assert.equal(calcRunRate(5, 0), 0);
  assert.equal(calcRunRate(12, 6), 12);
  assert.equal(calcRunRate(10, 4), 15);
});

test('computeScorecard excludes wides and noballs from legal ball count', () => {
  const match = createDemoMatch(5);
  const balls = [
    { seq: 1, cycle: 1, innings: 1, over: 1, ballInOver: 1, isLegal: true, batter: 'Rohit', bowler: 'Starc', runs: 4, extras: 0, extraType: null, totalRuns: 4, isWicket: false },
    { seq: 2, cycle: 1, innings: 1, over: 1, ballInOver: 1, isLegal: false, batter: 'Rohit', bowler: 'Starc', runs: 0, extras: 1, extraType: 'wide', totalRuns: 1, isWicket: false },
    { seq: 3, cycle: 1, innings: 1, over: 1, ballInOver: 1, isLegal: false, batter: 'Rohit', bowler: 'Starc', runs: 2, extras: 1, extraType: 'noball', totalRuns: 3, isWicket: false },
    { seq: 4, cycle: 1, innings: 1, over: 1, ballInOver: 2, isLegal: true, batter: 'Rohit', bowler: 'Starc', runs: 0, extras: 0, extraType: null, totalRuns: 0, isWicket: true, wicketType: 'bowled' },
  ];

  const sc = computeScorecard(match, balls);
  assert.equal(sc.runs, 8);
  assert.equal(sc.wickets, 1);
  assert.equal(sc.legalBalls, 2);
  assert.equal(sc.overs, '0.2');
  assert.equal(sc.runRate, 24);
  assert.equal(sc.innings[0].extras.wides, 1);
  assert.equal(sc.innings[0].extras.noballs, 1);

  const facts = extractMatchFacts(sc);
  assert.equal(facts.topScorer.name, 'Rohit');
  assert.equal(facts.topScorer.runs, 6);
  assert.equal(facts.topBowler.wickets, 1);
});

test('isOverLocked locks started overs and keeps upcoming overs open', () => {
  const match = createDemoMatch(5);
  const emptySc = computeScorecard(match, []);
  assert.equal(isOverLocked(emptySc, 1, 1).locked, false);

  const balls = [
    { seq: 1, cycle: 1, innings: 1, over: 1, ballInOver: 1, isLegal: true, batter: 'Rohit', bowler: 'Starc', runs: 1, extras: 0, extraType: null, totalRuns: 1, isWicket: false },
  ];
  const startedSc = computeScorecard(match, balls);
  assert.equal(isOverLocked(startedSc, 1, 1).locked, true);
  assert.equal(isOverLocked(startedSc, 1, 2).locked, false);
});

test('prediction bucket scoring awards 10 exact, 3 adjacent, 0 miss', () => {
  assert.equal(bucketForRuns(0), '0-5');
  assert.equal(bucketForRuns(5), '0-5');
  assert.equal(bucketForRuns(6), '6-10');
  assert.equal(bucketForRuns(10), '6-10');
  assert.equal(bucketForRuns(11), '11+');

  assert.deepEqual(scorePrediction('6-10', 8), { points: 10, outcome: 'exact', actualBucket: '6-10' });
  assert.deepEqual(scorePrediction('0-5', 7), { points: 3, outcome: 'adjacent', actualBucket: '6-10' });
  assert.deepEqual(scorePrediction('11+', 9), { points: 3, outcome: 'adjacent', actualBucket: '6-10' });
  assert.deepEqual(scorePrediction('0-5', 14), { points: 0, outcome: 'miss', actualBucket: '11+' });
});
