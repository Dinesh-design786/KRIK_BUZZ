/* Krikbuzz Live — Mobile-First Realtime Match Centre Client (Component-Driven) */

import { initAuroraBackground, triggerEventBurst } from './components/background.js';
import { PitchStage } from './components/pitchStage.js';
import {
  escapeHtml,
  initSpotlightCards,
  animateNumber,
  bumpElement,
  renderBallPillHtml,
  renderBallFeedItemHtml,
  renderSummaryCardHtml,
  renderLeaderboardRowHtml,
  renderPredictionItemHtml,
  renderChatMessageHtml,
} from './components/ui.js';

const MATCH_ID = 'demo';
const STORAGE_TOKEN = 'krikbuzz_token';
const STORAGE_USER = 'krikbuzz_user';
const STORAGE_SCORECARD = 'krikbuzz_cached_scorecard';
const STORAGE_ALERTS = 'krikbuzz_wicket_alerts';

const state = {
  token: localStorage.getItem(STORAGE_TOKEN) || null,
  user: JSON.parse(localStorage.getItem(STORAGE_USER) || 'null'),
  scorecard: null,
  ballsBySeq: new Map(),
  latestSeq: 0,
  newestRenderedSeq: 0,
  chatMessages: [],
  leaderboard: [],
  summaries: [],
  myPredictions: [],
  authMode: 'login',
  ws: null,
  reconnectAttempts: 0,
  reconnectTimer: null,
  alertsEnabled: localStorage.getItem(STORAGE_ALERTS) === 'true',
  toastTimer: null,
  pitchStage: null,
  lastVictoryCycle: 0,
};

const $ = (id) => document.getElementById(id);

function showToast(text, durationMs = 3500) {
  const el = $('toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.classList.add('hidden'), durationMs);
}

function setError(msg) {
  const el = $('error-banner');
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.classList.remove('hidden');
}

async function apiFetch(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await fetch(path, { ...options, headers });
  let body = {};
  try {
    body = await res.json();
  } catch {
    body = {};
  }
  return { ok: res.ok, status: res.status, body };
}

// ---------- Connection Status ----------
function setConnStatus(status) {
  const pill = $('conn-pill');
  const txt = $('conn-text');
  pill.className = 'conn-pill';
  if (status === 'live') {
    pill.classList.add('conn-live');
    txt.textContent = 'LIVE';
  } else if (status === 'connecting') {
    pill.classList.add('conn-connecting');
    txt.textContent = 'Connecting';
  } else {
    pill.classList.add('conn-offline');
    txt.textContent = 'Offline';
  }
}

// ---------- Rendering ----------
function renderScoreboard(sc, flashType = null) {
  if (!sc) return;
  const prevScore = state.scorecard ? `${state.scorecard.runs}/${state.scorecard.wickets}` : null;
  state.scorecard = sc;
  try {
    localStorage.setItem(STORAGE_SCORECARD, JSON.stringify(sc));
  } catch {
    // Quota full
  }

  $('match-title').textContent = sc.title || 'Live Match';
  $('match-format').textContent = sc.format || 'T20 Blitz';
  $('match-venue').textContent = sc.venue || '';
  $('cycle-pill').textContent = `Cycle #${sc.cycle || 1}`;

  const badge = $('match-status-badge');
  badge.className = 'badge';
  if (sc.status === 'live') {
    badge.classList.add('badge-live');
    badge.textContent = 'LIVE';
  } else if (sc.status === 'innings_break') {
    badge.classList.add('badge-break');
    badge.textContent = 'INNINGS BREAK';
  } else {
    badge.classList.add('badge-done');
    badge.textContent = 'RESULT';
  }

  const teamChip = $('batting-team-code');
  teamChip.textContent = sc.battingTeam?.code || 'BAT';
  teamChip.className = `team-chip ${sc.battingTeam?.code === 'AUS' ? 'aus' : ''}`;

  const nextScore = `${sc.runs}/${sc.wickets}`;
  const scoreEl = $('score-value');
  scoreEl.textContent = nextScore;
  if (prevScore && prevScore !== nextScore) bumpElement(scoreEl);

  $('overs-value').textContent = `(${sc.overs} ov)`;
  animateNumber($('crr-value'), sc.runRate || 0, { decimals: 2 });
  animateNumber($('seq-value'), state.latestSeq || sc.latestSeq || 0, { prefix: '#', decimals: 0, duration: 280 });

  if (sc.target !== null && sc.currentInnings === 2) {
    $('target-box').classList.remove('hidden');
    $('target-value').textContent = sc.target;
    $('rrr-box').classList.remove('hidden');
    if (sc.requiredRunRate !== null) {
      animateNumber($('rrr-value'), sc.requiredRunRate, { decimals: 2 });
    } else {
      $('rrr-value').textContent = '—';
    }
  } else {
    $('target-box').classList.add('hidden');
    $('rrr-box').classList.add('hidden');
  }

  const eq = $('match-equation');
  if (sc.status === 'completed' && sc.result) {
    eq.textContent = `${sc.result} — next demo cycle starting shortly.`;
  } else if (sc.status === 'innings_break') {
    eq.textContent = `Innings break! ${sc.innings[1].battingTeam.name} need ${sc.target} runs to win.`;
  } else if (sc.currentInnings === 2 && sc.target !== null) {
    eq.textContent = `${sc.battingTeam.name} need ${sc.runsNeeded} runs in ${sc.ballsRemaining} ball${sc.ballsRemaining === 1 ? '' : 's'}.`;
  } else {
    eq.textContent = `${sc.battingTeam.name} batting first vs ${sc.bowlingTeam.name}.`;
  }

  const strip = $('innings-strip');
  strip.innerHTML = (sc.innings || [])
    .map(
      (inn) =>
        `<span class="inn-chip"><strong>${escapeHtml(inn.battingTeam.code)}</strong> ${inn.runs}/${inn.wickets} (${inn.overs})</span>`
    )
    .join('');

  // Live batters & bowler strip (strictly from stored scorecard!)
  const creaseEl = $('crease-strip');
  if (creaseEl) {
    const activeInn = sc.innings?.[sc.currentInnings - 1];
    const notOut = (activeInn?.batting || []).filter((b) => !b.out).slice(-2);
    const curBowler = (activeInn?.bowling || []).find((bw) => bw.name === activeInn.lastBowler);
    const chips = notOut.map(
      (b) => `<span class="crease-chip"><strong>${escapeHtml(b.name)}</strong> ${b.runs} (${b.balls})</span>`
    );
    if (curBowler) {
      chips.push(
        `<span class="crease-chip bowler"><strong>${escapeHtml(curBowler.name)}</strong> ${curBowler.wickets}/${curBowler.runsConceded} (${curBowler.overs})</span>`
      );
    }
    creaseEl.innerHTML = chips.join('');
  }

  const recent = $('recent-balls');
  const recentList = sc.recentBalls || [];
  recent.innerHTML = recentList.length
    ? recentList.map((b) => renderBallPillHtml(b.badge, `${b.batter} off ${b.bowler}`)).join('')
    : '<span class="muted small">Waiting for first ball…</span>';

  if (state.pitchStage) {
    state.pitchStage.updateOverProgress(sc);
    if (sc.status === 'completed' && sc.result && state.lastVictoryCycle !== sc.cycle) {
      state.lastVictoryCycle = sc.cycle;
      state.pitchStage.playVictory(sc.result);
    }
  }

  if (flashType) {
    const card = $('scoreboard-card');
    card.classList.remove('flash-wicket', 'flash-boundary');
    void card.offsetWidth;
    card.classList.add(flashType === 'wicket' ? 'flash-wicket' : 'flash-boundary');
    triggerEventBurst(flashType);
    setTimeout(() => card.classList.remove('flash-wicket', 'flash-boundary'), 950);
  }

  renderPredictionWindow(sc);
}

function renderPredictionWindow(sc) {
  const win = sc.predictionWindow;
  const label = $('predict-over-label');
  const btns = document.querySelectorAll('.bucket-btn');

  if (!win || win.locked || !win.openOver) {
    label.textContent = 'All overs in this innings are locked or complete.';
    btns.forEach((b) => (b.disabled = true));
    return;
  }

  label.textContent = `Open: Innings ${win.innings} · Over ${win.openOver}`;
  const alreadyPredicted = state.myPredictions.some(
    (p) => (p.cycle || 1) === (sc.cycle || 1) && p.innings === win.innings && p.over === win.openOver
  );
  // Keep buckets vivid and clickable when signed out (clicking opens sign-in modal)
  btns.forEach((b) => (b.disabled = alreadyPredicted));
  if (alreadyPredicted) {
    label.textContent += ' · ✓ Locked in';
  } else if (!state.user) {
    label.textContent += ' · Tap a bucket to sign in';
  } else {
    label.textContent += ' · Locks on first ball';
  }
}

function renderBallFeed() {
  const list = $('ball-feed');
  const balls = Array.from(state.ballsBySeq.values())
    .sort((a, b) => b.seq - a.seq)
    .slice(0, 40);

  if (!balls.length) {
    list.innerHTML = '<li class="empty-state">Waiting for deliveries…</li>';
    return;
  }

  const topSeq = balls[0].seq;
  const isNewTop = topSeq > state.newestRenderedSeq;
  if (isNewTop) state.newestRenderedSeq = topSeq;

  list.innerHTML = balls
    .map((b, idx) => renderBallFeedItemHtml(b, idx === 0 && isNewTop))
    .join('');
}

function renderSummaries() {
  const container = $('summaries-container');
  const latest = state.summaries.slice(-2).reverse();
  container.innerHTML = latest.map(renderSummaryCardHtml).join('');
}

function renderLeaderboard() {
  const tbody = $('leaderboard-body');
  if (!state.leaderboard.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="empty-state">No scored predictions yet.</td></tr>';
    return;
  }
  tbody.innerHTML = state.leaderboard.map(renderLeaderboardRowHtml).join('');
}

function renderMyPredictions() {
  const list = $('my-predictions-list');
  if (!state.user) {
    list.innerHTML = '<li class="empty-state">Sign in to predict the next over.</li>';
    return;
  }
  if (!state.myPredictions.length) {
    list.innerHTML = '<li class="empty-state">No predictions submitted yet.</li>';
    return;
  }
  list.innerHTML = state.myPredictions
    .slice()
    .reverse()
    .slice(0, 10)
    .map(renderPredictionItemHtml)
    .join('');
}

function renderChat() {
  const ul = $('chat-messages');
  if (!state.chatMessages.length) {
    ul.innerHTML = '<li class="empty-state">Be the first fan to cheer!</li>';
    return;
  }
  ul.innerHTML = state.chatMessages.map(renderChatMessageHtml).join('');
  ul.scrollTop = ul.scrollHeight;
}

// ---------- Wicket Notification (Bonus) ----------
function maybeNotifyWicket(ball) {
  if (!state.alertsEnabled || !ball || !ball.isWicket) return;
  const title = `WICKET! ${ball.batter} is OUT!`;
  const body = `${ball.bowler} struck (${ball.wicketType || 'out'}) at ${ball.over - 1}.${ball.ballInOver}.`;
  showToast(`🏏 ${title} ${body}`, 4500);
  if ('Notification' in window && Notification.permission === 'granted') {
    if (navigator.serviceWorker?.controller) {
      navigator.serviceWorker.ready.then((reg) => {
        reg.showNotification(title, { body, icon: '/icon.svg', tag: `wicket-${ball.seq}` });
      });
    } else {
      new Notification(title, { body, icon: '/icon.svg' });
    }
  }
}

// ---------- WebSocket with Reconnect + Seq Replay ----------
function connectWebSocket() {
  clearTimeout(state.reconnectTimer);
  if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = `${proto}//${location.host}/ws?matchId=${encodeURIComponent(MATCH_ID)}&since=${state.latestSeq}`;
  setConnStatus('connecting');

  const ws = new WebSocket(url);
  state.ws = ws;

  ws.addEventListener('open', () => {
    state.reconnectAttempts = 0;
    setConnStatus('live');
    $('offline-banner').classList.add('hidden');
    setError(null);
  });

  ws.addEventListener('message', (evt) => {
    let msg;
    try {
      msg = JSON.parse(evt.data);
    } catch {
      return;
    }

    if (msg.type === 'ball' && msg.ball) {
      const seq = Number(msg.seq || msg.ball.seq);
      const isNew = !state.ballsBySeq.has(seq);
      state.ballsBySeq.set(seq, msg.ball);
      if (seq > state.latestSeq) state.latestSeq = seq;

      renderBallFeed();
      if (msg.scorecard) {
        let flash = null;
        if (isNew && !msg.replayed) {
          if (state.pitchStage) state.pitchStage.playBall(msg.ball);
          if (msg.ball.isWicket) {
            flash = 'wicket';
            maybeNotifyWicket(msg.ball);
          } else if (msg.ball.runs === 6) {
            flash = 'six';
          } else if (msg.ball.runs === 4) {
            flash = 'four';
          }
        }
        renderScoreboard(msg.scorecard, flash);
      } else {
        animateNumber($('seq-value'), state.latestSeq, { prefix: '#', decimals: 0, duration: 240 });
      }
    } else if (msg.type === 'commentary') {
      const existing = state.ballsBySeq.get(Number(msg.seq));
      if (existing) {
        existing.commentary = msg.commentary;
        existing.commentarySource = msg.source;
        // Patch ONLY this ball row in place instead of rebuilding the whole feed DOM
        const rowComm = document.querySelector(`.ball-row[data-seq="${msg.seq}"] .ball-comm`);
        if (rowComm) {
          rowComm.textContent = msg.commentary;
          rowComm.className = 'ball-comm';
        }
      }
    } else if (msg.type === 'chat' && msg.message) {
      if (!state.chatMessages.some((m) => m.id === msg.message.id)) {
        state.chatMessages.push(msg.message);
        if (state.chatMessages.length > 100) state.chatMessages.shift();
        renderChat();
      }
    } else if (msg.type === 'leaderboard' || msg.type === 'prediction_scored') {
      if (Array.isArray(msg.leaderboard)) {
        state.leaderboard = msg.leaderboard;
        renderLeaderboard();
      }
      if (msg.type === 'prediction_scored' && state.user) {
        loadMyPredictions();
        showToast(`Over ${msg.over} scored (${msg.actualRuns} runs)! Leaderboard updated.`);
      }
    } else if (msg.type === 'innings_summary' && msg.summary) {
      state.summaries.push(msg.summary);
      renderSummaries();
      showToast(`Innings ${msg.summary.innings} AI summary ready!`);
    } else if (msg.type === 'match_cycle' && msg.scorecard) {
      renderScoreboard(msg.scorecard);
      showToast(`New demo match cycle #${msg.cycle} started!`);
    } else if (msg.type === 'sync_complete') {
      if (typeof msg.latestSeq === 'number' && msg.latestSeq > state.latestSeq) {
        state.latestSeq = msg.latestSeq;
      }
      if (msg.scorecard) renderScoreboard(msg.scorecard);
      if (Array.isArray(msg.leaderboard)) {
        state.leaderboard = msg.leaderboard;
        renderLeaderboard();
      }
      if (Array.isArray(msg.summaries)) {
        state.summaries = msg.summaries;
        renderSummaries();
      }
    }
  });

  ws.addEventListener('close', () => {
    setConnStatus('offline');
    scheduleReconnect();
  });

  ws.addEventListener('error', () => {
    ws.close();
  });
}

function scheduleReconnect() {
  clearTimeout(state.reconnectTimer);
  const delay = Math.min(10000, 1000 * Math.pow(1.6, state.reconnectAttempts));
  state.reconnectAttempts += 1;
  state.reconnectTimer = setTimeout(() => {
    if (navigator.onLine) connectWebSocket();
  }, delay);
}

// ---------- Initial Data Load ----------
async function loadInitialData() {
  const cached = localStorage.getItem(STORAGE_SCORECARD);
  if (cached) {
    try {
      renderScoreboard(JSON.parse(cached));
    } catch {
      // Ignore invalid cache
    }
  }

  try {
    const [matchRes, chatRes, lbRes] = await Promise.all([
      apiFetch(`/api/matches/${MATCH_ID}`),
      apiFetch(`/api/matches/${MATCH_ID}/chat?limit=50`),
      apiFetch(`/api/matches/${MATCH_ID}/leaderboard`),
    ]);

    if (matchRes.ok && matchRes.body.scorecard) {
      renderScoreboard(matchRes.body.scorecard);
      state.summaries = matchRes.body.summaries || [];
      renderSummaries();
    }
    if (chatRes.ok && Array.isArray(chatRes.body.messages)) {
      state.chatMessages = chatRes.body.messages;
      renderChat();
    }
    if (lbRes.ok && Array.isArray(lbRes.body.leaderboard)) {
      state.leaderboard = lbRes.body.leaderboard;
      renderLeaderboard();
    }

    if (state.token) await loadMyPredictions();

    const ballsRes = await apiFetch(`/api/matches/${MATCH_ID}/balls?since=0`);
    if (ballsRes.ok && Array.isArray(ballsRes.body.balls)) {
      for (const b of ballsRes.body.balls.slice(-40)) {
        state.ballsBySeq.set(b.seq, b);
        if (b.seq > state.latestSeq) state.latestSeq = b.seq;
      }
      renderBallFeed();
    }
  } catch {
    $('offline-banner').classList.remove('hidden');
  }

  connectWebSocket();
}

async function loadMyPredictions() {
  if (!state.token) {
    state.myPredictions = [];
    renderMyPredictions();
    return;
  }
  const res = await apiFetch(`/api/matches/${MATCH_ID}/predictions`);
  if (res.ok && Array.isArray(res.body.predictions)) {
    state.myPredictions = res.body.predictions;
    renderMyPredictions();
    if (state.scorecard) renderPredictionWindow(state.scorecard);
  } else if (res.status === 401) {
    clearAuth();
  }
}

// ---------- Auth ----------
function updateAuthUI() {
  const authBtn = $('auth-btn');
  const adminPanel = $('admin-panel');
  if (state.user) {
    authBtn.textContent = `${state.user.name.split(' ')[0]} · Sign Out`;
    authBtn.classList.remove('btn-primary');
    authBtn.classList.add('btn-outline');
    adminPanel.classList.toggle('hidden', state.user.role !== 'admin');
  } else {
    authBtn.textContent = 'Sign In';
    authBtn.classList.add('btn-primary');
    authBtn.classList.remove('btn-outline');
    adminPanel.classList.add('hidden');
  }
  renderMyPredictions();
  if (state.scorecard) renderPredictionWindow(state.scorecard);
}

function saveAuth(token, user) {
  state.token = token;
  state.user = user;
  localStorage.setItem(STORAGE_TOKEN, token);
  localStorage.setItem(STORAGE_USER, JSON.stringify(user));
  updateAuthUI();
}

function clearAuth() {
  state.token = null;
  state.user = null;
  localStorage.removeItem(STORAGE_TOKEN);
  localStorage.removeItem(STORAGE_USER);
  updateAuthUI();
}

function openAuthModal(mode = 'login') {
  state.authMode = mode;
  $('auth-error').textContent = '';
  $('auth-modal').classList.remove('hidden');
  setAuthMode(mode);
}

function closeAuthModal() {
  $('auth-modal').classList.add('hidden');
}

function setAuthMode(mode) {
  state.authMode = mode;
  const isSignup = mode === 'signup';
  $('auth-mode-login').classList.toggle('active', !isSignup);
  $('auth-mode-login').setAttribute('aria-selected', String(!isSignup));
  $('auth-mode-signup').classList.toggle('active', isSignup);
  $('auth-mode-signup').setAttribute('aria-selected', String(isSignup));
  $('auth-name-wrap').classList.toggle('hidden', !isSignup);
  $('auth-name').required = isSignup;
  $('auth-modal-title').textContent = isSignup ? 'Join Krikbuzz Live' : 'Sign In to Krikbuzz Live';
  $('auth-submit').textContent = isSignup ? 'Create Account' : 'Log In';
}

// ---------- Events ----------
function bindEvents() {
  document.querySelectorAll('.nav-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      document.querySelectorAll('.nav-tab').forEach((t) => {
        const active = t === tab;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll('.tab-panel').forEach((p) => {
        p.classList.toggle('active', p.id === `panel-${target}`);
      });
    });
  });

  $('auth-btn').addEventListener('click', () => {
    if (state.user) {
      clearAuth();
      showToast('Signed out.');
    } else {
      openAuthModal('login');
    }
  });
  $('auth-close').addEventListener('click', closeAuthModal);
  document.querySelector('.modal-backdrop').addEventListener('click', closeAuthModal);
  $('auth-mode-login').addEventListener('click', () => setAuthMode('login'));
  $('auth-mode-signup').addEventListener('click', () => setAuthMode('signup'));

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('auth-modal').classList.contains('hidden')) {
      closeAuthModal();
    }
  });

  $('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('auth-error');
    errEl.textContent = '';
    const email = $('auth-email').value.trim();
    const password = $('auth-password').value;
    const name = $('auth-name').value.trim();

    const endpoint = state.authMode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
    const payload = state.authMode === 'signup' ? { email, password, name } : { email, password };
    const res = await apiFetch(endpoint, { method: 'POST', body: JSON.stringify(payload) });

    if (!res.ok) {
      errEl.textContent = res.body.error || 'Authentication failed.';
      return;
    }

    saveAuth(res.body.token, res.body.user);
    closeAuthModal();
    $('auth-form').reset();
    await loadMyPredictions();
    showToast(`Welcome, ${res.body.user.name}!`);
  });

  document.querySelectorAll('.bucket-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const fb = $('predict-feedback');
      fb.className = 'feedback';
      if (!state.user) {
        openAuthModal('login');
        return;
      }
      const win = state.scorecard?.predictionWindow;
      if (!win || !win.openOver) {
        fb.className = 'feedback feedback-error';
        fb.textContent = 'No unlocked over available right now.';
        return;
      }
      const bucket = btn.dataset.bucket;
      const res = await apiFetch(`/api/matches/${MATCH_ID}/predictions`, {
        method: 'POST',
        body: JSON.stringify({ innings: win.innings, over: win.openOver, bucket }),
      });
      if (!res.ok) {
        fb.className = 'feedback feedback-error';
        fb.textContent = res.body.error || 'Could not submit prediction.';
        return;
      }
      state.myPredictions.push(res.body.prediction);
      renderMyPredictions();
      renderPredictionWindow(state.scorecard);
      fb.className = 'feedback feedback-ok';
      fb.textContent = `Locked in ${bucket} runs for I${win.innings}·Ov${win.openOver}!`;
    });
  });

  $('chat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fb = $('chat-feedback');
    fb.className = 'feedback';
    if (!state.user) {
      openAuthModal('login');
      return;
    }
    const input = $('chat-input');
    const text = input.value.trim();
    if (!text) return;

    const res = await apiFetch(`/api/matches/${MATCH_ID}/chat`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
    if (!res.ok) {
      fb.className = 'feedback feedback-error';
      if (res.status === 422) {
        fb.textContent = `Moderation blocked: ${res.body.reason || res.body.error}`;
      } else if (res.status === 429) {
        fb.textContent = `Slow down! ${res.body.error}`;
      } else {
        fb.textContent = res.body.error || 'Message could not be sent.';
      }
      return;
    }
    input.value = '';
    fb.className = 'feedback feedback-ok';
    fb.textContent = 'Message posted!';
    setTimeout(() => (fb.textContent = ''), 1800);
  });

  const submitQuestion = async (question) => {
    const out = $('ask-response');
    out.classList.remove('hidden');
    out.textContent = 'Checking stored match data…';
    const res = await apiFetch(`/api/matches/${MATCH_ID}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question }),
    });
    if (!res.ok) {
      out.textContent = res.body.error || 'Unable to answer right now.';
      return;
    }
    const srcLabel = res.body.refused ? 'Refused · outside match data' : `Grounded · ${res.body.source || 'facts'}`;
    out.innerHTML = `${escapeHtml(res.body.answer)}<span class="ask-source">${escapeHtml(srcLabel)}</span>`;
  };

  $('ask-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = $('ask-input').value.trim();
    if (!q) return;
    await submitQuestion(q);
  });

  document.querySelectorAll('.chip[data-q]').forEach((chip) => {
    chip.addEventListener('click', () => {
      $('ask-input').value = chip.dataset.q;
      submitQuestion(chip.dataset.q);
    });
  });

  const voiceBtn = $('voice-btn');
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    voiceBtn.title = 'Voice input not supported in this browser';
    voiceBtn.disabled = true;
  } else {
    voiceBtn.addEventListener('click', () => {
      const recog = new SpeechRecognition();
      recog.lang = 'en-IN';
      recog.interimResults = false;
      recog.maxAlternatives = 1;
      voiceBtn.classList.add('recording');
      recog.onresult = (event) => {
        const transcript = event.results[0][0].transcript;
        $('ask-input').value = transcript;
        submitQuestion(transcript);
      };
      recog.onerror = () => showToast('Could not capture voice input. Please try again.');
      recog.onend = () => voiceBtn.classList.remove('recording');
      recog.start();
    });
  }

  const notifyBtn = $('notify-btn');
  notifyBtn.setAttribute('aria-pressed', String(state.alertsEnabled));
  notifyBtn.addEventListener('click', async () => {
    if (!('Notification' in window)) {
      state.alertsEnabled = !state.alertsEnabled;
      localStorage.setItem(STORAGE_ALERTS, String(state.alertsEnabled));
      notifyBtn.setAttribute('aria-pressed', String(state.alertsEnabled));
      showToast(state.alertsEnabled ? 'In-app wicket alerts enabled!' : 'Wicket alerts muted.');
      return;
    }
    if (!state.alertsEnabled) {
      const perm = await Notification.requestPermission();
      state.alertsEnabled = true;
      showToast(perm === 'granted' ? 'Wicket push alerts enabled!' : 'Browser alerts blocked; using in-app alerts.');
    } else {
      state.alertsEnabled = false;
      showToast('Wicket alerts muted.');
    }
    localStorage.setItem(STORAGE_ALERTS, String(state.alertsEnabled));
    notifyBtn.setAttribute('aria-pressed', String(state.alertsEnabled));
  });

  const runAdminSim = async (payload, label) => {
    const res = await apiFetch(`/api/matches/${MATCH_ID}/simulate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      showToast(res.body.error || 'Admin action failed.');
      return;
    }
    showToast(label);
  };
  $('sim-step-btn').addEventListener('click', () => runAdminSim({}, 'Simulated next ball'));
  $('sim-six-btn').addEventListener('click', () => runAdminSim({ runs: 6 }, 'Bowled a SIX!'));
  $('sim-wicket-btn').addEventListener('click', () => runAdminSim({ isWicket: true, wicketType: 'bowled' }, 'Bowled a WICKET!'));
  $('sim-pause-btn').addEventListener('click', () => runAdminSim({ action: 'pause' }, 'Simulator paused'));
  $('sim-resume-btn').addEventListener('click', () => runAdminSim({ action: 'resume' }, 'Simulator resumed'));

  window.addEventListener('online', () => {
    $('offline-banner').classList.add('hidden');
    connectWebSocket();
  });
  window.addEventListener('offline', () => {
    $('offline-banner').classList.remove('hidden');
    setConnStatus('offline');
  });
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

initAuroraBackground();
initSpotlightCards();
state.pitchStage = new PitchStage($('pitch-stage-mount'));
updateAuthUI();
bindEvents();
loadInitialData();
