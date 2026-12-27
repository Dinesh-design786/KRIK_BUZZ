/* Reusable React Bits-inspired UI Components (zero-build ES modules) */

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * SpotlightCard — tracks pointer to paint a subtle radial glow across glass cards.
 */
export function initSpotlightCards() {
  document.addEventListener('pointermove', (e) => {
    const card = e.target.closest('.spotlight-card');
    if (!card) return;
    const rect = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${e.clientX - rect.left}px`);
    card.style.setProperty('--my', `${e.clientY - rect.top}px`);
    card.classList.add('spotlight-active');
  });

  document.addEventListener('pointerout', (e) => {
    const card = e.target.closest?.('.spotlight-card');
    if (card && !card.contains(e.relatedTarget)) {
      card.classList.remove('spotlight-active');
    }
  });
}

/**
 * CountUp — smoothly animates integer/decimal numbers on live updates.
 */
const activeRafs = new WeakMap();
export function animateNumber(el, target, { decimals = 0, prefix = '', suffix = '', duration = 420 } = {}) {
  if (!el) return;
  const to = Number(target);
  if (!Number.isFinite(to)) {
    el.textContent = `${prefix}${target}${suffix}`;
    return;
  }

  const prevRaf = activeRafs.get(el);
  if (prevRaf) cancelAnimationFrame(prevRaf);

  const rawPrev = Number(el.dataset.numValue);
  const from = Number.isFinite(rawPrev) ? rawPrev : to;
  el.dataset.numValue = String(to);

  if (from === to || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.textContent = `${prefix}${to.toFixed(decimals)}${suffix}`;
    return;
  }

  const start = performance.now();
  const tick = (now) => {
    const p = Math.min(1, (now - start) / duration);
    // Ease out cubic
    const eased = 1 - Math.pow(1 - p, 3);
    const val = from + (to - from) * eased;
    el.textContent = `${prefix}${val.toFixed(decimals)}${suffix}`;
    if (p < 1) {
      activeRafs.set(el, requestAnimationFrame(tick));
    } else {
      el.textContent = `${prefix}${to.toFixed(decimals)}${suffix}`;
      activeRafs.delete(el);
    }
  };
  activeRafs.set(el, requestAnimationFrame(tick));
}

/**
 * Score digit bump micro-interaction
 */
export function bumpElement(el, cls = 'value-bump') {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

/**
 * Reusable Ball Pill Badge component
 */
export function ballPillClass(badge) {
  if (badge === 'W') return 'ball-pill b-W';
  if (badge === '6') return 'ball-pill b-6';
  if (badge === '4') return 'ball-pill b-4';
  if (/[a-z]/i.test(String(badge || ''))) return 'ball-pill b-extra';
  return 'ball-pill';
}

export function renderBallPillHtml(badge, title = '') {
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
  return `<span class="${ballPillClass(badge)}"${titleAttr}>${escapeHtml(badge)}</span>`;
}

/**
 * Reusable Ball-by-Ball Commentary Row component (BlurText arrival effect)
 */
export function renderBallFeedItemHtml(b, isNewest = false) {
  const overLabel = `${(b.over || 1) - 1}.${b.ballInOver ?? 0}`;
  const commText = b.commentary || 'Generating AI commentary…';
  const commClass = b.commentary ? 'ball-comm blur-in' : 'ball-comm pending';
  const rowHighlight =
    b.badge === 'W'
      ? ' ball-row-wicket'
      : b.badge === '6'
      ? ' ball-row-six'
      : b.badge === '4'
      ? ' ball-row-four'
      : '';
  return `
    <li class="ball-row${rowHighlight}${isNewest ? ' ball-row-enter' : ''}" data-seq="${b.seq}">
      <div class="ball-row-left">
        <span class="over-num">${overLabel}</span>
        ${renderBallPillHtml(b.badge)}
      </div>
      <div class="ball-row-body">
        <div class="ball-meta">
          <span class="ball-matchup">${escapeHtml(b.bowler)} <span class="muted">to</span> ${escapeHtml(b.batter)}</span>
          <span class="seq-chip">#${b.seq} · I${b.innings}</span>
        </div>
        <p class="${commClass}">${escapeHtml(commText)}</p>
      </div>
    </li>`;
}

/**
 * Reusable G2 AI Innings Summary Card component (StarBorder accent)
 */
export function renderSummaryCardHtml(s) {
  return `
    <div class="summary-card star-border">
      <div class="summary-head">
        <span class="summary-pill">✨ AI Innings ${s.innings} Summary</span>
        <span class="summary-score">${escapeHtml(s.team)} ${escapeHtml(s.score)} (${escapeHtml(s.overs)} ov)</span>
      </div>
      <ul class="summary-list">
        ${(s.highlights || []).map((h) => `<li>${escapeHtml(h)}</li>`).join('')}
      </ul>
    </div>`;
}

/**
 * Reusable Leaderboard Row component
 */
export function renderLeaderboardRowHtml(r) {
  const medal = r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : r.rank;
  return `
    <tr class="${r.rank <= 3 ? 'lb-top-row' : ''}">
      <td class="rank-cell">${medal}</td>
      <td class="name-cell">${escapeHtml(r.name)}</td>
      <td class="num">${r.exactHits}</td>
      <td class="num pts-cell">${r.points}</td>
    </tr>`;
}

/**
 * Reusable Prediction History Item component
 */
export function renderPredictionItemHtml(p) {
  let badge = '<span class="status-pill status-pending">Pending</span>';
  if (p.status === 'scored') {
    if (p.outcome === 'exact') {
      badge = `<span class="status-pill status-exact">+${p.points} pts · Exact</span>`;
    } else if (p.outcome === 'adjacent') {
      badge = `<span class="status-pill status-adj">+${p.points} pts · Close</span>`;
    } else {
      badge = `<span class="status-pill status-miss">0 pts (${p.actualRuns} runs)</span>`;
    }
  }
  return `
    <li class="pred-item">
      <span>I${p.innings} · Ov ${p.over} → <strong>${escapeHtml(p.bucket)}</strong></span>
      ${badge}
    </li>`;
}

/**
 * Reusable Chat Bubble component
 */
export function renderChatMessageHtml(m) {
  const time = m.createdAt
    ? new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';
  const initial = String(m.userName || 'F').trim().charAt(0).toUpperCase();
  const isAdmin = m.role === 'admin';
  return `
    <li class="chat-msg">
      <div class="chat-avatar${isAdmin ? ' admin' : ''}" aria-hidden="true">${escapeHtml(initial)}</div>
      <div class="chat-content">
        <div class="chat-head">
          <span class="chat-author${isAdmin ? ' admin' : ''}">${escapeHtml(m.userName)}${isAdmin ? ' <span class="role-tag">ADMIN</span>' : ''}</span>
          <span class="chat-time">${escapeHtml(time)}</span>
        </div>
        <div class="chat-text">${escapeHtml(m.text)}</div>
      </div>
    </li>`;
}
