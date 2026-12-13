/* Live night sky behind the app: twinkling, slowly drifting stars and an
   occasional shooting star, like the 10 Minute School home page.
   Static under prefers-reduced-motion, paused when the tab is hidden. */
(() => {
  const canvas = document.getElementById("sky");
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext("2d");
  const reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  let w = 0, h = 0, dpr = 1, stars = [], shooters = [], last = 0, nextShot = 0, raf = 0;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + "px";
    canvas.style.height = h + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const count = Math.min(420, Math.round((w * h) / 3800));
    stars = Array.from({ length: count }, () => {
      const depth = Math.random();
      return {
        x: Math.random() * w,
        y: Math.random() * h,
        r: 0.35 + depth * depth * 1.5,
        base: 0.25 + Math.random() * 0.6,
        speed: 0.6 + Math.random() * 2.2,
        phase: Math.random() * Math.PI * 2,
        drift: 0.6 + depth * 3.2,
        warm: Math.random() < 0.12
      };
    });
    if (reduce) draw(0, 0);
  }

  function shoot(t) {
    const fromLeft = Math.random() < 0.5;
    const angle = (fromLeft ? 1 : -1) * (0.25 + Math.random() * 0.35);
    shooters.push({
      x: fromLeft ? Math.random() * w * 0.5 : w * 0.5 + Math.random() * w * 0.5,
      y: Math.random() * h * 0.45,
      vx: Math.cos(angle) * (fromLeft ? 1 : -1) * 900 * (fromLeft ? 1 : 1),
      vy: Math.abs(Math.sin(angle)) * 900,
      life: 0,
      max: 0.7 + Math.random() * 0.5
    });
    nextShot = t + 3500 + Math.random() * 6500;
  }

  function draw(t, dt) {
    ctx.clearRect(0, 0, w, h);
    const sec = t / 1000;
    for (const s of stars) {
      if (!reduce) {
        s.x -= (s.drift * dt) / 1000;
        if (s.x < -2) { s.x = w + 2; s.y = Math.random() * h; }
      }
      const tw = reduce ? 1 : 0.55 + 0.45 * Math.sin(sec * s.speed + s.phase);
      const a = s.base * tw;
      ctx.beginPath();
      ctx.fillStyle = s.warm ? `rgba(255,190,170,${a})` : `rgba(255,255,255,${a})`;
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
      if (s.r > 1.3 && tw > 0.85) {
        ctx.fillStyle = `rgba(255,255,255,${(tw - 0.85) * 0.9})`;
        ctx.fillRect(s.x - s.r * 3, s.y - 0.3, s.r * 6, 0.6);
        ctx.fillRect(s.x - 0.3, s.y - s.r * 3, 0.6, s.r * 6);
      }
    }
    for (const m of shooters) {
      m.life += dt / 1000;
      m.x += (m.vx * dt) / 1000;
      m.y += (m.vy * dt) / 1000;
      const p = m.life / m.max;
      const alpha = p < 0.2 ? p / 0.2 : 1 - (p - 0.2) / 0.8;
      const len = 110;
      const n = Math.hypot(m.vx, m.vy);
      const tx = m.x - (m.vx / n) * len, ty = m.y - (m.vy / n) * len;
      const g = ctx.createLinearGradient(m.x, m.y, tx, ty);
      g.addColorStop(0, `rgba(255,255,255,${0.9 * alpha})`);
      g.addColorStop(0.3, `rgba(255,170,150,${0.45 * alpha})`);
      g.addColorStop(1, "rgba(255,120,110,0)");
      ctx.strokeStyle = g;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(m.x, m.y);
      ctx.lineTo(tx, ty);
      ctx.stroke();
    }
    shooters = shooters.filter((m) => m.life < m.max);
  }

  function loop(t) {
    const dt = last ? Math.min(t - last, 60) : 16;
    last = t;
    if (t > nextShot) shoot(t);
    draw(t, dt);
    raf = requestAnimationFrame(loop);
  }

  window.addEventListener("resize", resize);
  resize();
  if (reduce) return;
  nextShot = performance.now() + 1800;
  raf = requestAnimationFrame(loop);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { cancelAnimationFrame(raf); last = 0; }
    else raf = requestAnimationFrame(loop);
  });
})();
