'use strict';

const config = require('../config');

// Fast, high-precision moderation patterns for abuse/hate/harassment/spam
const ABUSE_PATTERNS = [
  /\b(fuck|fucker|fucking|shit|bitch|asshole|bastard|dickhead|cunt|slut|whore)\b/i,
  /\b(kill yourself|kys|die in a fire|i will kill you|murder you|go die)\b/i,
  /\b(idiot|moron|stupid bastard|loser idiot|dumbass|retard|retarded)\b/i,
  /\b(madarchod|behenchod|bhosdike|chutiya|gaandu|harami|randi|mc\b|bc\b)\b/i,
  /\b(nigger|faggot|kike|chink|paki)\b/i,
  /(https?:\/\/\S+){2,}/i, // spam links
];

// Topics our match dataset definitely CANNOT answer
const OUT_OF_SCOPE_PATTERNS = [
  /\b(weather|rain|temperature|humidity|forecast|climate)\b/i,
  /\b(salary|net worth|contract|auction price|money|paid|wife|girlfriend|married|age|birthday|height)\b/i,
  /\b(who will win|predict|next ball|tomorrow|next match|world cup 2023|ipl 2024|history of cricket|rules of cricket)\b/i,
  /\b(president|prime minister|stock|bitcoin|crypto|recipe|python|javascript|movie|song|poem|joke)\b/i,
  /\b(pitch report|toss|umpire name|crowd attendance|ticket price|stadium capacity|tv channel|streaming)\b/i,
];

function extractNumbersFromObject(obj, set = new Set()) {
  if (obj === null || obj === undefined) return set;
  if (typeof obj === 'number' && Number.isFinite(obj)) {
    set.add(String(obj));
    set.add(String(Math.round(obj)));
    return set;
  }
  if (typeof obj === 'string') {
    const matches = obj.match(/\d+(?:\.\d+)?/g);
    if (matches) {
      for (const m of matches) set.add(m);
    }
    return set;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) extractNumbersFromObject(item, set);
    return set;
  }
  if (typeof obj === 'object') {
    for (const val of Object.values(obj)) extractNumbersFromObject(val, set);
  }
  return set;
}

function verifyNumericGrounding(answer, facts) {
  const allowed = extractNumbersFromObject(facts);
  // Allow small ordinal/count numbers commonly used in phrasing (0,1,2,3,4,6,10)
  for (const common of ['0', '1', '2', '3', '4', '5', '6', '10']) {
    allowed.add(common);
  }
  const mentioned = String(answer || '').match(/\d+(?:\.\d+)?/g) || [];
  for (const num of mentioned) {
    if (!allowed.has(num)) {
      return { grounded: false, badNumber: num };
    }
  }
  return { grounded: true };
}

class AIService {
  constructor(aiConfig = config.ai) {
    this.aiConfig = aiConfig || {};
  }

  _activeProvider() {
    const cfg = this.aiConfig;
    const explicit = cfg.provider;
    if (explicit === 'gemini' && cfg.geminiApiKey) return 'gemini';
    if (explicit === 'groq' && cfg.groqApiKey) return 'groq';
    if (explicit === 'openai' && cfg.openaiApiKey) return 'openai';
    if (explicit === 'openrouter' && cfg.openrouterApiKey) return 'openrouter';
    if (cfg.geminiApiKey) return 'gemini';
    if (cfg.groqApiKey) return 'groq';
    if (cfg.openaiApiKey) return 'openai';
    if (cfg.openrouterApiKey) return 'openrouter';
    return null;
  }

  async _callLLM(systemPrompt, userPrompt, { maxTokens = 120, temperature = 0.2, timeoutMs = 4500 } = {}) {
    const provider = this._activeProvider();
    if (!provider) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      if (provider === 'gemini') {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          this.aiConfig.geminiModel
        )}:generateContent?key=${encodeURIComponent(this.aiConfig.geminiApiKey)}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            system_instruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig: { maxOutputTokens: maxTokens, temperature },
          }),
        });
        if (!res.ok) return null;
        const json = await res.json();
        return json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
      }

      const endpoints = {
        openai: {
          url: 'https://api.openai.com/v1/chat/completions',
          key: this.aiConfig.openaiApiKey,
          model: this.aiConfig.openaiModel,
        },
        groq: {
          url: 'https://api.groq.com/openai/v1/chat/completions',
          key: this.aiConfig.groqApiKey,
          model: this.aiConfig.groqModel,
        },
        openrouter: {
          url: 'https://openrouter.ai/api/v1/chat/completions',
          key: this.aiConfig.openrouterApiKey,
          model: this.aiConfig.openrouterModel,
        },
      };
      const ep = endpoints[provider];
      const res = await fetch(ep.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ep.key}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: ep.model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          max_tokens: maxTokens,
          temperature,
        }),
      });
      if (!res.ok) return null;
      const json = await res.json();
      return json?.choices?.[0]?.message?.content?.trim() || null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // ---------- M6a: Grounded 1-line Ball Commentary ----------
  _fallbackCommentary(ball) {
    const overLabel = `${ball.over - 1}.${ball.ballInOver}`;
    const batter = ball.batter || 'The batter';
    const bowler = ball.bowler || 'The bowler';
    if (ball.isWicket) {
      return `OUT! ${ball.wicketType ? ball.wicketType.toUpperCase() + '! ' : ''}${bowler} removes ${batter} at ${overLabel}.`;
    }
    if (ball.extraType === 'wide') {
      return `Wide ball from ${bowler}, ${ball.extras} extra run added to the total.`;
    }
    if (ball.extraType === 'noball') {
      return `No-ball by ${bowler}! ${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'} conceded and a free delivery coming up.`;
    }
    if (ball.extraType === 'legbye' || ball.extraType === 'bye') {
      return `${ball.extras} ${ball.extraType} taken off ${bowler} at ${overLabel}.`;
    }
    if (ball.runs === 6) {
      return `SIX! ${batter} launches ${bowler} cleanly over the ropes!`;
    }
    if (ball.runs === 4) {
      return `FOUR! Crisp stroke from ${batter} off ${bowler} to the boundary.`;
    }
    if (ball.runs === 3) {
      return `Good running! ${batter} pushes ${bowler} into the gap for 3 runs.`;
    }
    if (ball.runs === 2) {
      return `Two runs picked up by ${batter} off ${bowler}.`;
    }
    if (ball.runs === 1) {
      return `${batter} rotates strike with a single off ${bowler}.`;
    }
    return `Dot ball! Tidy line from ${bowler} to ${batter} at ${overLabel}.`;
  }

  async generateBallCommentary(ball, scorecard) {
    const fallback = this._fallbackCommentary(ball);
    if (!this._activeProvider()) {
      return { commentary: fallback, source: 'grounded-template' };
    }
    const ballFacts = {
      over: `${ball.over - 1}.${ball.ballInOver}`,
      bowler: ball.bowler,
      batter: ball.batter,
      runs: ball.runs,
      extras: ball.extras,
      extraType: ball.extraType,
      isWicket: ball.isWicket,
      wicketType: ball.wicketType,
      teamScore: `${scorecard.runs}/${scorecard.wickets}`,
    };
    const text = await this._callLLM(
      'You are a concise cricket commentator. Write exactly ONE punchy sentence (max 22 words) using ONLY the facts provided. Never invent shot types, speeds, stadium events, or stats not given.',
      JSON.stringify(ballFacts),
      { maxTokens: 60, temperature: 0.4, timeoutMs: 3500 }
    );
    if (text && text.length <= 200) {
      const check = verifyNumericGrounding(text, ballFacts);
      if (check.grounded) {
        return { commentary: text.replace(/\s+/g, ' ').trim(), source: this._activeProvider() };
      }
    }
    return { commentary: fallback, source: 'grounded-template' };
  }

  // ---------- M5: Chat AI Moderation ----------
  async moderateChatMessage(text) {
    const cleaned = String(text || '').trim();
    if (!cleaned) {
      return { allowed: false, reason: 'Message cannot be empty.', source: 'validator' };
    }
    for (const pattern of ABUSE_PATTERNS) {
      if (pattern.test(cleaned)) {
        return {
          allowed: false,
          reason: 'Message blocked by AI moderation: abusive, hateful, or spam content detected.',
          source: 'guardrail',
        };
      }
    }
    // Optional LLM secondary moderation check when configured
    if (this._activeProvider()) {
      const verdict = await this._callLLM(
        'You are a strict chat moderator for a family-friendly live cricket chat. Reply ONLY with "ALLOW" or "BLOCK: <short reason>" if the message contains abuse, harassment, slurs, threats, profanity, or spam.',
        cleaned,
        { maxTokens: 30, temperature: 0, timeoutMs: 2500 }
      );
      if (verdict && verdict.toUpperCase().startsWith('BLOCK')) {
        return {
          allowed: false,
          reason: verdict.replace(/^BLOCK:?\s*/i, '') || 'Blocked by AI moderation policy.',
          source: this._activeProvider(),
        };
      }
    }
    return { allowed: true, reason: null, source: 'guardrail' };
  }

  // ---------- M6b: Grounded "Ask the Match" Q&A ----------
  _answerFromFactsDeterministic(question, facts) {
    const q = String(question || '').toLowerCase().trim();
    if (!q) {
      return {
        answer: 'Please ask a question about the match score, top scorer, bowlers, wickets, boundaries, run rate, or recent balls.',
        grounded: false,
        refused: true,
      };
    }

    // Explicit out-of-scope refusal
    for (const pattern of OUT_OF_SCOPE_PATTERNS) {
      if (pattern.test(q)) {
        return {
          answer:
            "I can't answer that from the stored match data. I can only answer questions about the live score, overs, run rate, top scorer, top bowler, wickets, extras, boundaries, recent balls, target, and prediction leaderboard.",
          grounded: true,
          refused: true,
        };
      }
    }

    // No balls bowled yet
    if (facts.totalRuns === 0 && facts.recentBalls.length === 0) {
      return {
        answer: 'No deliveries have been bowled yet in this match cycle, so there are no match stats to report.',
        grounded: true,
        refused: false,
      };
    }

    // Top scorer / batting leader
    if (/(top\s*scorer|highest\s*scorer|most\s*runs|leading\s*run|best\s*bat|who\s+is\s+scoring)/.test(q)) {
      if (!facts.topScorer) {
        return { answer: 'No batting data is available yet.', grounded: true, refused: false };
      }
      const ts = facts.topScorer;
      return {
        answer: `The top scorer is ${ts.name} (${ts.teamCode}) with ${ts.runs} run${ts.runs === 1 ? '' : 's'} off ${ts.balls} ball${ts.balls === 1 ? '' : 's'} (${ts.fours} fours, ${ts.sixes} sixes, SR ${ts.strikeRate}).`,
        grounded: true,
        refused: false,
      };
    }

    // Top bowler / most wickets
    if (/(top\s*bowler|best\s*bowler|most\s*wickets|leading\s*wicket|who\s+took\s+the\s+most)/.test(q)) {
      if (!facts.topBowler) {
        return { answer: 'No bowling data is available yet.', grounded: true, refused: false };
      }
      const tb = facts.topBowler;
      return {
        answer: `The leading bowler is ${tb.name} (${tb.teamCode}) with ${tb.wickets} wicket${tb.wickets === 1 ? '' : 's'} for ${tb.runsConceded} runs in ${tb.overs} overs (economy ${tb.economy}).`,
        grounded: true,
        refused: false,
      };
    }

    // Score / status / winning
    if (/(score|what('s| is) the score|who won|result|status|overs|target|chase|need)/.test(q)) {
      if (facts.status === 'completed' && facts.result) {
        const s1 = facts.inningsSummaries[0];
        const s2 = facts.inningsSummaries[1];
        return {
          answer: `${facts.result}. Final scores: ${s1.team} ${s1.runs}/${s1.wickets} (${s1.overs} ov) and ${s2.team} ${s2.runs}/${s2.wickets} (${s2.overs} ov).`,
          grounded: true,
          refused: false,
        };
      }
      let msg = `${facts.battingTeam} are ${facts.score} after ${facts.overs} overs (run rate ${facts.runRate}).`;
      if (facts.target !== null && facts.currentInnings === 2) {
        msg += ` Target is ${facts.target}; they need ${facts.runsNeeded} runs from ${facts.ballsRemaining} balls (RRR ${facts.requiredRunRate}).`;
      }
      return { answer: msg, grounded: true, refused: false };
    }

    // Run rate
    if (/(run\s*rate|rr|rrr|required)/.test(q)) {
      let msg = `Current run rate for ${facts.battingTeam} is ${facts.runRate} (${facts.score} in ${facts.overs} overs).`;
      if (facts.requiredRunRate !== null) {
        msg += ` Required run rate is ${facts.requiredRunRate}.`;
      }
      return { answer: msg, grounded: true, refused: false };
    }

    // Boundaries / sixes / fours
    if (/(six|four|boundar)/.test(q)) {
      return {
        answer: `So far in this match cycle there have been ${facts.totalFours} four${facts.totalFours === 1 ? '' : 's'} and ${facts.totalSixes} six${facts.totalSixes === 1 ? '' : 'es'}.`,
        grounded: true,
        refused: false,
      };
    }

    // Extras
    if (/extra|wide|no.?ball|bye/.test(q)) {
      const inn = facts.inningsSummaries[facts.currentInnings - 1];
      return {
        answer: `Total extras across the match: ${facts.totalExtras}. In the current innings (${inn.team}): ${inn.extras.total} extras (${inn.extras.wides} wides, ${inn.extras.noballs} no-balls, ${inn.extras.byes} byes, ${inn.extras.legbyes} leg-byes).`,
        grounded: true,
        refused: false,
      };
    }

    // Wickets
    if (/wicket|out|fall of/.test(q)) {
      const inn = facts.inningsSummaries[facts.currentInnings - 1];
      if (inn.fallOfWickets.length === 0) {
        return { answer: `No wickets have fallen yet in ${inn.team}'s innings (${facts.score}).`, grounded: true, refused: false };
      }
      const list = inn.fallOfWickets.map((f) => `${f.wicket}-${f.score} (${f.batter}, ${f.overs} ov)`).join(', ');
      return {
        answer: `${facts.totalWickets} total wicket${facts.totalWickets === 1 ? '' : 's'} in the match. Current innings fall of wickets: ${list}.`,
        grounded: true,
        refused: false,
      };
    }

    // Leaderboard
    if (/leaderboard|prediction|top fan|winner of predictions/.test(q)) {
      if (!facts.leaderboardTop.length) {
        return { answer: 'No prediction leaderboard entries exist yet for this match.', grounded: true, refused: false };
      }
      const top = facts.leaderboardTop[0];
      return {
        answer: `${top.name} leads the prediction leaderboard with ${top.points} points (${top.exactHits} exact, ${top.adjacentHits} adjacent).`,
        grounded: true,
        refused: false,
      };
    }

    // Last / recent balls
    if (/last\s*ball|recent|latest/.test(q)) {
      const summary = facts.recentBalls.map((b) => `${b.over}: ${b.badge} (${b.batter} off ${b.bowler})`).join('; ');
      return {
        answer: `Recent deliveries: ${summary}.`,
        grounded: true,
        refused: false,
      };
    }

    // Specific player name lookup in batting/bowling cards
    const matchedBatter = facts.topScorers.find((b) =>
      q.includes(b.name.toLowerCase()) || q.includes(b.name.toLowerCase().split(' ').slice(-1)[0])
    );
    if (matchedBatter) {
      return {
        answer: `${matchedBatter.name} (${matchedBatter.teamCode}) has scored ${matchedBatter.runs} runs off ${matchedBatter.balls} balls (${matchedBatter.fours}x4, ${matchedBatter.sixes}x6, SR ${matchedBatter.strikeRate}, ${matchedBatter.dismissal}).`,
        grounded: true,
        refused: false,
      };
    }

    const matchedBowler = facts.topBowlers.find((bw) =>
      q.includes(bw.name.toLowerCase()) || q.includes(bw.name.toLowerCase().split(' ').slice(-1)[0])
    );
    if (matchedBowler) {
      return {
        answer: `${matchedBowler.name} (${matchedBowler.teamCode}) has taken ${matchedBowler.wickets} wicket${matchedBowler.wickets === 1 ? '' : 's'} for ${matchedBowler.runsConceded} runs in ${matchedBowler.overs} overs (economy ${matchedBowler.economy}).`,
        grounded: true,
        refused: false,
      };
    }

    // Default honest refusal so AI NEVER invents stats
    return {
      answer:
        "I don't have enough stored match data to answer that specific question. Try asking about the current score, top scorer, top bowler, run rate, wickets, boundaries, extras, recent balls, or the prediction leaderboard.",
      grounded: true,
      refused: true,
    };
  }

  async answerMatchQuestion(question, facts) {
    const det = this._answerFromFactsDeterministic(question, facts);
    // If out-of-scope or no LLM configured, return exact grounded deterministic answer
    if (det.refused || !this._activeProvider()) {
      return {
        answer: det.answer,
        grounded: det.grounded,
        refused: det.refused,
        source: 'grounded-facts',
      };
    }

    const systemPrompt = [
      'You are Krikbuzz Live Match Analyst.',
      'Answer the user question using ONLY the JSON match facts provided.',
      'STRICT RULES:',
      '1. Never invent, estimate, or alter any number, player, or event.',
      '2. If the JSON facts cannot answer the question, explicitly say you cannot answer from the stored match data.',
      '3. Keep the answer concise (1-2 sentences).',
    ].join('\n');

    const llmAnswer = await this._callLLM(
      systemPrompt,
      `Question: ${question}\n\nMatch Facts JSON:\n${JSON.stringify(facts)}`,
      { maxTokens: 120, temperature: 0, timeoutMs: 4500 }
    );

    if (llmAnswer) {
      const check = verifyNumericGrounding(llmAnswer, facts);
      if (check.grounded) {
        return {
          answer: llmAnswer,
          grounded: true,
          refused: false,
          source: this._activeProvider(),
        };
      }
      // Hallucinated number detected -> fall back to deterministic answer!
      return {
        answer: det.answer,
        grounded: true,
        refused: false,
        source: 'grounded-facts-guardrail-fallback',
      };
    }

    return {
      answer: det.answer,
      grounded: det.grounded,
      refused: det.refused,
      source: 'grounded-facts',
    };
  }

  // ---------- G2: Innings Summary with 3 Grounded Highlights ----------
  async generateInningsSummary(inningsData, facts) {
    const topBat = inningsData.batting.slice().sort((a, b) => b.runs - a.runs)[0];
    const topBowl = inningsData.bowling.slice().sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0];
    const highlights = [
      `${inningsData.battingTeam.name} posted ${inningsData.runs}/${inningsData.wickets} in ${inningsData.overs} overs at a run rate of ${inningsData.runRate}.`,
      topBat
        ? `Top batting effort: ${topBat.name} scored ${topBat.runs} off ${topBat.balls} balls (${topBat.fours} fours, ${topBat.sixes} sixes).`
        : `Boundary count: ${inningsData.fours} fours and ${inningsData.sixes} sixes.`,
      topBowl
        ? `Best bowling return: ${topBowl.name} took ${topBowl.wickets}/${topBowl.runsConceded} in ${topBowl.overs} overs (econ ${topBowl.economy}).`
        : `Extras conceded: ${inningsData.extras.total} total runs.`,
    ];

    if (!this._activeProvider()) {
      return { highlights, source: 'grounded-template' };
    }

    const text = await this._callLLM(
      'Summarize the completed cricket innings as exactly 3 short bullet highlights using ONLY the JSON facts provided. Never invent numbers.',
      JSON.stringify({
        team: inningsData.battingTeam.name,
        runs: inningsData.runs,
        wickets: inningsData.wickets,
        overs: inningsData.overs,
        runRate: inningsData.runRate,
        fours: inningsData.fours,
        sixes: inningsData.sixes,
        extras: inningsData.extras.total,
        topBat,
        topBowl,
      }),
      { maxTokens: 160, temperature: 0.2, timeoutMs: 4500 }
    );

    if (text) {
      const lines = text
        .split('\n')
        .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
        .filter(Boolean)
        .slice(0, 3);
      if (lines.length === 3 && verifyNumericGrounding(lines.join(' '), facts).grounded) {
        return { highlights: lines, source: this._activeProvider() };
      }
    }
    return { highlights, source: 'grounded-template' };
  }
}

module.exports = {
  AIService,
  verifyNumericGrounding,
  extractNumbersFromObject,
};
