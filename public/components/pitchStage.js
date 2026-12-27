/* ==========================================================================
   Krikbuzz Live — 60 FPS Animated Cricket Pitch & Fireworks Engine
   Performance optimizations:
     - Static stadium scene pre-rendered to an offscreen canvas (only on resize)
     - ZERO ctx.shadowBlur calls (uses fast concentric alpha glows instead)
     - Bounded particle pool (max 140) for smooth animation on every laptop/phone
   ========================================================================== */

const MAX_PARTICLES = 140;

export class PitchStage {
  constructor(mountEl) {
    this.mountEl = mountEl;
    if (!mountEl) return;

    this.mountEl.innerHTML = `
      <div class="pitch-stage" id="pitch-stage-box" aria-label="Live animated cricket pitch">
        <canvas id="pitch-canvas" class="pitch-canvas"></canvas>
        <div id="event-banner" class="event-banner hidden" aria-live="assertive">
          <span id="event-banner-kicker" class="event-kicker"></span>
          <span id="event-banner-title" class="event-title"></span>
          <span id="event-banner-sub" class="event-sub"></span>
        </div>
        <div class="pitch-hud">
          <span id="pitch-matchup" class="pitch-hud-pill">Waiting for delivery…</span>
          <span id="pitch-over-slots" class="pitch-over-dots" aria-label="Current over progress"></span>
        </div>
      </div>
    `;

    this.box = this.mountEl.querySelector('#pitch-stage-box');
    this.canvas = this.mountEl.querySelector('#pitch-canvas');
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.bgCanvas = document.createElement('canvas');
    this.bgCtx = this.bgCanvas.getContext('2d', { alpha: false });

    this.banner = this.mountEl.querySelector('#event-banner');
    this.bannerKicker = this.mountEl.querySelector('#event-banner-kicker');
    this.bannerTitle = this.mountEl.querySelector('#event-banner-title');
    this.bannerSub = this.mountEl.querySelector('#event-banner-sub');
    this.matchupEl = this.mountEl.querySelector('#pitch-matchup');
    this.overSlotsEl = this.mountEl.querySelector('#pitch-over-slots');

    this.width = 680;
    this.height = 206;
    this.dpr = 1;

    this.ballAnim = null;
    this.stumpsShatter = 0;
    this.batSwing = 0;
    this.bowlerRun = 0;
    this.particles = [];
    this.shockwaves = [];
    this.trail = [];
    this.bannerTimer = null;
    this.victoryMode = false;
    this.victoryTick = 0;
    this.lastTime = performance.now();
    this._needsRender = true;
    this._rafId = null;

    this._handleResize = this._resize.bind(this);
    this._loop = this._loop.bind(this);

    window.addEventListener('resize', this._handleResize);
    this._resize();
    this._startLoop();
  }

  _resize() {
    if (!this.box || !this.canvas) return;
    const rect = this.box.getBoundingClientRect();
    this.width = Math.max(300, Math.round(rect.width || 680));
    this.height = Math.max(180, Math.round(rect.height || 206));
    // Cap DPR at 1.5 for crisp visuals without 4x pixel fill overhead
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);

    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    this.bgCanvas.width = this.canvas.width;
    this.bgCanvas.height = this.canvas.height;
    this.bgCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    this._bakeStaticStadium();
    this._renderFrame(performance.now());
  }

  /**
   * Draws static stadium sky, floodlight towers, turf stripes, boundary arc,
   * 30-yard circle, 22-yard pitch, and creases ONCE on resize.
   */
  _bakeStaticStadium() {
    const ctx = this.bgCtx;
    const w = this.width;
    const h = this.height;

    // 1. Night stadium gradient
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#040a17');
    sky.addColorStop(0.32, '#07182d');
    sky.addColorStop(0.46, '#092c29');
    sky.addColorStop(1, '#041c17');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // 2. Soft diagonal floodlight cones (static, zero blur cost)
    const leftCone = ctx.createRadialGradient(w * 0.06, h * 0.22, 4, w * 0.06, h * 0.22, w * 0.34);
    leftCone.addColorStop(0, 'rgba(16, 185, 129, 0.16)');
    leftCone.addColorStop(1, 'rgba(16, 185, 129, 0)');
    ctx.fillStyle = leftCone;
    ctx.fillRect(0, 0, w * 0.45, h);

    const rightCone = ctx.createRadialGradient(w * 0.94, h * 0.22, 4, w * 0.94, h * 0.22, w * 0.34);
    rightCone.addColorStop(0, 'rgba(59, 130, 246, 0.16)');
    rightCone.addColorStop(1, 'rgba(59, 130, 246, 0)');
    ctx.fillStyle = rightCone;
    ctx.fillRect(w * 0.55, 0, w * 0.45, h);

    // 3. Floodlight towers
    this._drawFloodlightTower(ctx, w * 0.06, h * 0.24);
    this._drawFloodlightTower(ctx, w * 0.94, h * 0.24);

    // 4. Crowd bokeh lights along upper stadium rim
    for (let i = 0; i < 42; i += 1) {
      const rx = i / 41;
      const ry = 0.25 + ((i * 37) % 13) * 0.007;
      const r = 1.2 + ((i * 19) % 4) * 0.45;
      ctx.globalAlpha = 0.28 + ((i * 13) % 5) * 0.08;
      ctx.fillStyle = i % 5 === 0 ? '#6ee7b7' : i % 3 === 0 ? '#93c5fd' : '#fde68a';
      ctx.beginPath();
      ctx.arc(rx * w, ry * h, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // 5. Outfield mowed turf stripes
    const stripeW = Math.max(28, w / 16);
    ctx.fillStyle = 'rgba(16, 185, 129, 0.06)';
    for (let x = 0; x < w; x += stripeW * 2) {
      ctx.fillRect(x, h * 0.44, stripeW, h * 0.56);
    }

    // 6. Glowing boundary rope arc (double-stroke instead of shadowBlur)
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.95, w * 0.54, h * 0.49, 0, Math.PI, Math.PI * 2);
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.16)';
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.55)';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // 7. Dashed 30-yard circle
    ctx.setLineDash([6, 8]);
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.72, w * 0.40, h * 0.21, 0, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.setLineDash([]);

    // 8. 22-yard mowed pitch strip
    const pxLeft = w * 0.11;
    const pxRight = w * 0.89;
    const pyTop = h * 0.56;
    const pyBot = h * 0.80;
    const pitchGrad = ctx.createLinearGradient(pxLeft, pyTop, pxLeft, pyBot);
    pitchGrad.addColorStop(0, '#9c8259');
    pitchGrad.addColorStop(0.45, '#cbb082');
    pitchGrad.addColorStop(1, '#7f6743');
    ctx.fillStyle = pitchGrad;
    ctx.beginPath();
    ctx.moveTo(pxLeft + 22, pyTop);
    ctx.lineTo(pxRight - 22, pyTop);
    ctx.lineTo(pxRight + 10, pyBot);
    ctx.lineTo(pxLeft - 10, pyBot);
    ctx.closePath();
    ctx.fill();

    // Crease lines
    ctx.strokeStyle = 'rgba(255,255,255,0.88)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(w * 0.175, pyTop + 2);
    ctx.lineTo(w * 0.165, pyBot - 2);
    ctx.moveTo(w * 0.79, pyTop + 2);
    ctx.lineTo(w * 0.80, pyBot - 2);
    ctx.stroke();

    // Static bowler-end stumps
    this._drawStumps(ctx, w * 0.138, h * 0.69, 0);
  }

  _drawFloodlightTower(ctx, x, y) {
    ctx.fillStyle = 'rgba(224, 242, 254, 0.25)';
    ctx.beginPath();
    ctx.arc(x, y, 16, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(241, 245, 249, 0.9)';
    ctx.fillRect(x - 10, y - 3, 20, 5);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.3)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y + 2);
    ctx.lineTo(x, y + 46);
    ctx.stroke();
  }

  _startLoop() {
    if (this._rafId) return;
    this.lastTime = performance.now();
    this._rafId = requestAnimationFrame(this._loop);
  }

  _isActive() {
    return (
      Boolean(this.ballAnim) ||
      this.stumpsShatter > 0 ||
      this.batSwing > 0 ||
      this.bowlerRun > 0 ||
      this.particles.length > 0 ||
      this.shockwaves.length > 0 ||
      this.trail.length > 0 ||
      this.victoryMode ||
      this._needsRender
    );
  }

  updateOverProgress(scorecard) {
    if (!this.overSlotsEl || !scorecard) return;
    const inn = scorecard.innings?.[scorecard.currentInnings - 1];
    if (!inn) return;
    const overNum = Math.floor(inn.legalBalls / 6) + 1;
    const activeOver =
      inn.oversBreakdown?.find((o) => o.over === overNum) ||
      inn.oversBreakdown?.[inn.oversBreakdown.length - 1];

    const badges = activeOver && activeOver.balls ? activeOver.balls : [];
    const legalCount = activeOver ? activeOver.legalBalls : 0;
    const remaining = Math.max(0, 6 - legalCount);

    const filledHtml = badges
      .map((badge) => {
        const cls =
          badge === 'W'
            ? 'dot-w'
            : badge === '6'
            ? 'dot-6'
            : badge === '4'
            ? 'dot-4'
            : /[a-z]/i.test(String(badge))
            ? 'dot-ex'
            : '';
        return `<span class="over-dot ${cls}">${badge}</span>`;
      })
      .join('');

    const emptyHtml = Array.from({ length: remaining }, () => '<span class="over-dot dot-empty"></span>').join('');
    this.overSlotsEl.innerHTML = `<span class="over-tag">OV ${activeOver ? activeOver.over : overNum}</span>${filledHtml}${emptyHtml}`;
  }

  playBall(ball) {
    if (!ball) return;
    const w = this.width;
    const h = this.height;
    const isWicket = Boolean(ball.isWicket);
    const runs = Number(ball.runs) || 0;
    const isSix = !isWicket && runs === 6;
    const isFour = !isWicket && runs === 4;
    const isWide = ball.extraType === 'wide';
    const isNoBall = ball.extraType === 'noball';

    if (this.matchupEl) {
      const ovLabel = `${Math.max(0, (ball.over || 1) - 1)}.${ball.ballInOver ?? 0}`;
      this.matchupEl.textContent = `${ovLabel} · ${ball.bowler || 'Bowler'} → ${ball.batter || 'Batter'} · ${ball.badge}`;
    }

    this.trail = [];
    this.victoryMode = false;
    this.stumpsShatter = 0;
    this.bowlerRun = 1.0;

    let kind = 'dot';
    if (isWicket) kind = 'wicket';
    else if (isSix) kind = 'six';
    else if (isFour) kind = 'four';
    else if (isWide || isNoBall) kind = 'extra';
    else if (runs >= 1) kind = 'run';

    this.ballAnim = {
      kind,
      ball,
      startTime: performance.now(),
      duration: isSix ? 1550 : isFour ? 1300 : isWicket ? 1150 : 980,
      startX: w * 0.16,
      startY: h * 0.60,
      bounceX: w * (isWide ? 0.56 : 0.62),
      bounceY: h * (isWide ? 0.75 : 0.69),
      batX: w * 0.79,
      batY: h * (isWide ? 0.76 : 0.63),
      color: isWicket
        ? '#ff4d4f'
        : isSix
        ? '#fbbf24'
        : isFour
        ? '#38bdf8'
        : kind === 'extra'
        ? '#c084fc'
        : '#f8fafc',
    };

    this._needsRender = true;
    this._startLoop();

    setTimeout(() => {
      if (kind !== 'extra') this.batSwing = 1.0;
      if (isSix) {
        this._showBanner('MAXIMUM!', 'SIX! 6', `${ball.batter} launches it into the stands!`, 'banner-six', 1700);
        this.fireCrackerShow(4, 'six');
      } else if (isFour) {
        this._showBanner('CRACKING SHOT!', 'FOUR! 4', `${ball.batter} pierces the boundary rope!`, 'banner-four', 1450);
        this.fireCrackerShow(2, 'four');
      } else if (isWicket) {
        this.stumpsShatter = 1.35;
        this._showBanner('CLEAN STRIKE!', 'WICKET!', `${ball.bowler} removes ${ball.batter} (${ball.wicketType || 'out'})`, 'banner-wicket', 1750);
        this._spawnShockwave(this.width * 0.835, this.height * 0.65, '#ef4444', 95);
        this._spawnBurst(this.width * 0.835, this.height * 0.65, ['#ef4444', '#fb923c', '#fde047', '#ffffff'], 34, 1.25);
      } else if (kind === 'extra') {
        this._showBanner('EXTRA', ball.extraType.toUpperCase(), `${ball.extras} extra run added`, 'banner-extra', 900);
      }
      this._startLoop();
    }, 480);
  }

  playVictory(resultText) {
    this.victoryMode = true;
    this.victoryTick = 0;
    this._showBanner('MATCH FINISHED', 'VICTORY!', resultText || 'Celebrations at the stadium!', 'banner-win', 3500);
    this.fireCrackerShow(5, 'win');
    this._startLoop();
  }

  fireCrackerShow(bursts = 3, theme = 'six') {
    const palettes = {
      six: [
        ['#fbbf24', '#fde047', '#f97316', '#ffffff'],
        ['#10b981', '#6ee7b7', '#fbbf24', '#ffffff'],
      ],
      four: [['#38bdf8', '#60a5fa', '#22d3ee', '#ffffff']],
      win: [
        ['#fbbf24', '#fde047', '#ffffff'],
        ['#10b981', '#34d399', '#fde047'],
        ['#38bdf8', '#a78bfa', '#f472b6'],
      ],
    };
    const set = palettes[theme] || palettes.six;

    for (let i = 0; i < bursts; i += 1) {
      setTimeout(() => {
        const x = this.width * (0.16 + Math.random() * 0.68);
        const y = this.height * (0.16 + Math.random() * 0.36);
        const colors = set[i % set.length];
        this._spawnShockwave(x, y, colors[0], 72);
        this._spawnBurst(x, y, colors, theme === 'four' ? 22 : 28, theme === 'win' ? 1.18 : 1.0);
        this._startLoop();
      }, i * 190);
    }
  }

  _spawnShockwave(x, y, color, maxRadius = 78) {
    if (this.shockwaves.length > 8) this.shockwaves.shift();
    this.shockwaves.push({ x, y, r: 4, maxRadius, alpha: 0.9, color });
  }

  _spawnBurst(x, y, colors, count = 24, power = 1) {
    const room = MAX_PARTICLES - this.particles.length;
    if (room <= 0) return;
    const n = Math.min(count, room);
    for (let i = 0; i < n; i += 1) {
      const angle = (Math.PI * 2 * i) / n + (Math.random() - 0.5) * 0.24;
      const speed = (65 + Math.random() * 140) * power;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 22,
        life: 0.65 + Math.random() * 0.45,
        age: 0,
        size: 1.8 + Math.random() * 2.6,
        color: colors[i % colors.length],
      });
    }
  }

  _showBanner(kicker, title, sub, cls, durationMs) {
    if (!this.banner) return;
    this.banner.className = `event-banner ${cls}`;
    this.bannerKicker.textContent = kicker;
    this.bannerTitle.textContent = title;
    this.bannerSub.textContent = sub;
    clearTimeout(this.bannerTimer);
    this.bannerTimer = setTimeout(() => {
      this.banner.classList.add('hidden');
    }, durationMs);
  }

  _drawBowler(ctx, x, footY, isBowling) {
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath();
    ctx.ellipse(x, footY + 2, 10, 3, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#60a5fa';
    ctx.fillStyle = '#3b82f6';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, footY - 32, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x, footY - 26);
    ctx.lineTo(x - 2, footY - 12);
    ctx.moveTo(x - 2, footY - 12);
    ctx.lineTo(x - 7, footY);
    ctx.moveTo(x - 2, footY - 12);
    ctx.lineTo(x + 7, footY);
    ctx.moveTo(x, footY - 23);
    ctx.lineTo(isBowling ? x + 10 : x - 6, isBowling ? footY - 38 : footY - 18);
    ctx.stroke();
  }

  _drawBatter(ctx, x, footY, swingAmount) {
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath();
    ctx.ellipse(x, footY + 2, 11, 3.2, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#fbbf24';
    ctx.fillStyle = '#f59e0b';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, footY - 33, 5.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x, footY - 27);
    ctx.lineTo(x + 1, footY - 13);
    ctx.moveTo(x + 1, footY - 13);
    ctx.lineTo(x - 5, footY);
    ctx.moveTo(x + 1, footY - 13);
    ctx.lineTo(x + 6, footY);
    ctx.stroke();

    ctx.save();
    ctx.translate(x - 2, footY - 22);
    const angle = swingAmount > 0 ? -0.9 + Math.sin(swingAmount * Math.PI) * 1.9 : 0.45;
    ctx.rotate(angle);
    ctx.strokeStyle = '#fde68a';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-10, 18);
    ctx.stroke();
    ctx.restore();
  }

  _drawKeeper(ctx, x, footY) {
    ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.72)';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(x, footY - 23, 4.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x, footY - 18);
    ctx.lineTo(x, footY - 8);
    ctx.moveTo(x, footY - 8);
    ctx.lineTo(x - 5, footY);
    ctx.moveTo(x, footY - 8);
    ctx.lineTo(x + 5, footY);
    ctx.stroke();
  }

  _drawStumps(ctx, x, baseY, shatterTimer) {
    const stumpH = 26;
    const offsets = [-6, 0, 6];
    if (shatterTimer > 0) {
      const progress = 1.35 - shatterTimer;
      for (let idx = 0; idx < offsets.length; idx += 1) {
        const ox = offsets[idx];
        ctx.save();
        const dir = idx === 0 ? -1 : 1;
        ctx.translate(x + ox + dir * progress * 20, baseY - progress * 24);
        ctx.rotate(dir * progress * 4.0 + idx * 0.4);
        ctx.strokeStyle = '#fde68a';
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, -stumpH);
        ctx.stroke();
        ctx.restore();
      }
    } else {
      ctx.strokeStyle = '#fef3c7';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      for (const ox of offsets) {
        ctx.moveTo(x + ox, baseY);
        ctx.lineTo(x + ox, baseY - stumpH);
      }
      ctx.stroke();
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(x - 7, baseY - stumpH - 1);
      ctx.lineTo(x + 7, baseY - stumpH - 1);
      ctx.stroke();
    }
  }

  _computeBallPosition(now) {
    const a = this.ballAnim;
    if (!a) return null;
    const t = Math.min(1, (now - a.startTime) / a.duration);
    if (t >= 1) {
      this.ballAnim = null;
      return null;
    }

    let x;
    let y;
    let scale = 1;
    if (t < 0.36) {
      const u = t / 0.36;
      x = a.startX + (a.bounceX - a.startX) * u;
      y = a.startY + (a.bounceY - a.startY) * u - Math.sin(u * Math.PI) * 32;
      scale = 0.85 + u * 0.2;
    } else if (t < 0.56) {
      const u = (t - 0.36) / 0.20;
      x = a.bounceX + (a.batX - a.bounceX) * u;
      y = a.bounceY + (a.batY - a.bounceY) * u - Math.sin(u * Math.PI) * 14;
      scale = 1.05;
    } else {
      const u = (t - 0.56) / 0.44;
      if (a.kind === 'six') {
        x = a.batX - u * this.width * 0.72;
        y = a.batY - Math.sin(u * Math.PI) * (this.height * 0.6) - u * 46;
        scale = 1.15 + Math.sin(u * Math.PI) * 0.65;
      } else if (a.kind === 'four') {
        x = a.batX - u * this.width * 0.76;
        y = a.batY + u * 16 - Math.abs(Math.sin(u * Math.PI * 3)) * 12;
        scale = 1.2;
      } else if (a.kind === 'wicket') {
        x = a.batX + u * 42;
        y = a.batY - Math.sin(u * Math.PI) * 18;
      } else if (a.kind === 'run') {
        x = a.batX - u * this.width * 0.38;
        y = a.batY + Math.sin(u * Math.PI) * -26 + u * 14;
      } else {
        x = a.batX + u * 26;
        y = a.batY + u * 4;
        scale = 0.9;
      }
    }
    return { x, y, scale, color: a.color };
  }

  _renderFrame(now) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    // 1. Copy pre-baked static stadium in one fast blit
    ctx.drawImage(this.bgCanvas, 0, 0, w, h);

    // 2. Dynamic stumps + players
    this._drawStumps(ctx, w * 0.835, h * 0.69, this.stumpsShatter);
    const bowlerShift = this.bowlerRun > 0 ? Math.sin((1 - this.bowlerRun) * Math.PI) * 24 : 0;
    this._drawBowler(ctx, w * 0.105 + bowlerShift, h * 0.70, this.bowlerRun > 0.25);
    this._drawBatter(ctx, w * 0.785, h * 0.70, this.batSwing);
    this._drawKeeper(ctx, w * 0.882, h * 0.70);

    // 3. Shockwaves
    for (const s of this.shockwaves) {
      ctx.globalAlpha = s.alpha;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // 4. Ball trail + ball (concentric glow, no shadowBlur!)
    const pos = this._computeBallPosition(now);
    if (pos) {
      this.trail.push({ x: pos.x, y: pos.y, color: pos.color });
      if (this.trail.length > 16) this.trail.shift();

      for (let i = 1; i < this.trail.length; i += 1) {
        const p0 = this.trail[i - 1];
        const p1 = this.trail[i];
        const ratio = i / this.trail.length;
        ctx.globalAlpha = ratio * 0.35;
        ctx.strokeStyle = p1.color;
        ctx.lineWidth = 4 + ratio * 9;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();

        ctx.globalAlpha = ratio * 0.9;
        ctx.lineWidth = 1.5 + ratio * 3.5;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // Outer glow halo
      ctx.fillStyle = pos.color;
      ctx.globalAlpha = 0.28;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, 12 * pos.scale, 0, Math.PI * 2);
      ctx.fill();
      // Core cricket ball
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, 5.2 * pos.scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    } else if (this.trail.length > 0) {
      this.trail.shift();
    }

    // 5. Fireworks / Crackers particles
    for (const p of this.particles) {
      const alpha = Math.max(0, 1 - p.age / p.life);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (0.45 + alpha * 0.55), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  _loop(now) {
    const dt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;

    if (this.stumpsShatter > 0) this.stumpsShatter = Math.max(0, this.stumpsShatter - dt);
    if (this.batSwing > 0) this.batSwing = Math.max(0, this.batSwing - dt * 2.2);
    if (this.bowlerRun > 0) this.bowlerRun = Math.max(0, this.bowlerRun - dt * 1.4);

    if (this.victoryMode) {
      this.victoryTick += dt;
      if (this.victoryTick >= 1.0) {
        this.victoryTick = 0;
        this.fireCrackerShow(2, 'win');
      }
    }

    for (let i = this.shockwaves.length - 1; i >= 0; i -= 1) {
      const s = this.shockwaves[i];
      s.r += 185 * dt;
      s.alpha -= 1.65 * dt;
      if (s.alpha <= 0 || s.r >= s.maxRadius) this.shockwaves.splice(i, 1);
    }

    for (let i = this.particles.length - 1; i >= 0; i -= 1) {
      const p = this.particles[i];
      p.age += dt;
      if (p.age >= p.life) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vy += 170 * dt;
      p.vx *= 0.985;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }

    this._renderFrame(now);
    this._needsRender = false;

    // Sleep when idle to save 100% CPU/GPU between deliveries!
    if (this._isActive()) {
      this._rafId = requestAnimationFrame(this._loop);
    } else {
      this._rafId = null;
    }
  }

  destroy() {
    window.removeEventListener('resize', this._handleResize);
    if (this._rafId) cancelAnimationFrame(this._rafId);
    clearTimeout(this.bannerTimer);
  }
}
