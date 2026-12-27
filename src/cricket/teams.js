'use strict';

const DEMO_TEAMS = {
  IND: {
    code: 'IND',
    name: 'India',
    color: '#2563eb',
    batters: [
      'Rohit Sharma',
      'Virat Kohli',
      'Suryakumar Yadav',
      'Hardik Pandya',
      'Rishabh Pant',
      'Ravindra Jadeja',
      'Axar Patel',
      'Jasprit Bumrah',
      'Arshdeep Singh',
      'Kuldeep Yadav',
      'Mohammed Siraj',
    ],
    bowlers: [
      'Jasprit Bumrah',
      'Arshdeep Singh',
      'Hardik Pandya',
      'Kuldeep Yadav',
      'Ravindra Jadeja',
      'Mohammed Siraj',
    ],
  },
  AUS: {
    code: 'AUS',
    name: 'Australia',
    color: '#eab308',
    batters: [
      'Travis Head',
      'Mitchell Marsh',
      'David Warner',
      'Glenn Maxwell',
      'Marcus Stoinis',
      'Tim David',
      'Matthew Wade',
      'Pat Cummins',
      'Mitchell Starc',
      'Adam Zampa',
      'Josh Hazlewood',
    ],
    bowlers: [
      'Mitchell Starc',
      'Josh Hazlewood',
      'Pat Cummins',
      'Adam Zampa',
      'Glenn Maxwell',
      'Marcus Stoinis',
    ],
  },
};

function createDemoMatch(oversPerInnings = 5) {
  const now = new Date().toISOString();
  return {
    id: 'demo',
    title: 'India vs Australia — Live T20 Blitz',
    shortTitle: 'IND vs AUS',
    venue: 'Wankhede Stadium, Mumbai',
    format: `T20 Blitz (${oversPerInnings} ov)`,
    status: 'live',
    oversPerInnings,
    cycle: 1,
    latestSeq: 0,
    teams: {
      first: { code: DEMO_TEAMS.IND.code, name: DEMO_TEAMS.IND.name, color: DEMO_TEAMS.IND.color },
      second: { code: DEMO_TEAMS.AUS.code, name: DEMO_TEAMS.AUS.name, color: DEMO_TEAMS.AUS.color },
    },
    createdAt: now,
    updatedAt: now,
  };
}

module.exports = {
  DEMO_TEAMS,
  createDemoMatch,
};
