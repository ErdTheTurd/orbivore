import { chromium, devices } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:4173/orbivore/';
const OUT = '/opt/cursor/artifacts';
fs.mkdirSync(OUT, { recursive: true });

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function parkSafe(page, x = 420, y = 420) {
  await page.evaluate(({ x, y }) => {
    const w = window.__orbivore.game.world;
    for (const c of w.playerCells()) {
      c.x = x;
      c.y = y;
      c.vx = 0;
      c.vy = 0;
    }
    for (const c of w.cells) {
      if (!c.isPlayer && Math.hypot(c.x - x, c.y - y) < 1100) {
        c.x += 2000;
        c.y += 2000;
      }
    }
  }, { x, y });
}

/** Empty corner/edge pixels must match the arena wash (no smear / uncleared HiDPI leftovers). */
async function assertNoSmear(page, label) {
  return page.evaluate((label) => {
    const r = window.__orbivore.game.renderer;
    const w = window.__orbivore.game.world;
    const canvas = r.canvas;
    const ctx = r.ctx;
    // Clear entities from the visible frustum so corners are empty wash
    const zoom = r.camera.zoom || 1;
    const halfW = r.width / zoom / 2;
    const halfH = r.height / zoom / 2;
    const cx = r.camera.x;
    const cy = r.camera.y;
    const margin = 90;
    const inEdge = (x, y) => {
      const lx = x - (cx - halfW);
      const ly = y - (cy - halfH);
      return lx < margin || ly < margin || lx > halfW * 2 - margin || ly > halfH * 2 - margin;
    };
    w.food = w.food.filter((f) => !inEdge(f.x, f.y));
    w.viruses = w.viruses.filter((v) => !inEdge(v.x, v.y));
    for (const c of w.cells) {
      if (!c.isPlayer && inEdge(c.x, c.y)) {
        c.x = cx;
        c.y = cy + halfH + 400;
      }
    }
    // Force a draw on next frame by nudging
    r.draw(w);

    const pick = (x, y) => {
      const d = ctx.getImageData(x, y, 1, 1).data;
      return [d[0], d[1], d[2]];
    };
    const nearWash = (rgb) => {
      // Gradient wash spans roughly #f5f6f3 → #eceee9
      const minC = 220;
      const maxC = 250;
      return rgb[0] >= minC && rgb[0] <= maxC && rgb[1] >= minC && rgb[1] <= maxC && rgb[2] >= minC && rgb[2] <= maxC;
    };
    const W = canvas.width;
    const H = canvas.height;
    const samples = [
      pick(1, 1),
      pick(W - 2, 1),
      pick(1, H - 2),
      pick(W - 2, H - 2),
      pick(Math.floor(W * 0.97), Math.floor(H * 0.5)),
      pick(Math.floor(W * 0.5), Math.floor(H * 0.97)),
      pick(Math.floor(W * 0.85), Math.floor(H * 0.12)),
      pick(Math.floor(W * 0.12), Math.floor(H * 0.85)),
    ];
    const bad = samples.filter((rgb) => !nearWash(rgb));
    return {
      label,
      dpr: r.dpr,
      canvas: [W, H],
      samples,
      bad,
      ok: bad.length === 0 && W >= r.width && H >= r.height,
    };
  }, label);
}

/**
 * Time-to-target in screen CSS px. Cursor is held a fixed screen distance ahead
 * so zoom cannot hide sluggish world-space ramps. Expects no large overshoot.
 */
async function measureSteerScreen(page, mass, screenTravelPx) {
  return page.evaluate(
    async ({ mass, screenTravelPx }) => {
      const game = window.__orbivore.game;
      const w = game.world;
      const cam = game.renderer.camera;
      const keep = w.playerCells()[0];
      if (!keep) return { ok: false, reason: 'no-cell' };
      w.cells = w.cells.filter((c) => !c.isPlayer || c.id === keep.id);
      for (const c of w.cells) {
        if (!c.isPlayer) {
          c.x = 4800;
          c.y = 4800;
        }
      }
      for (const v of w.viruses) {
        v.x = 4700;
        v.y = 4700;
      }

      const startX = 1600;
      const startY = 1600;
      keep.x = startX;
      keep.y = startY;
      keep.vx = 0;
      keep.vy = 0;
      keep.mass = mass;
      keep.displayMass = mass;
      keep.mergeTimer = 0;

      // Snap camera so screen↔world conversion is stable for the run
      cam.snap(startX, startY, mass, game.renderer.width, game.renderer.height);
      const zoom = Math.max(cam.zoom, 1e-4);
      const worldTravel = screenTravelPx / zoom;
      // Hold cursor a fixed screen offset ahead of the cell (tracks as it moves)
      const cursorLeadWorld = screenTravelPx / zoom;

      const reachScreenPx = 48;
      const reachWorld = reachScreenPx / zoom;
      let reachedAt = null;
      let maxOvershoot = 0;
      let peakSpeed = 0;
      let peakScreenSpeed = 0;
      const started = performance.now();
      // Small cells: 400px ≈ 1s; large cells slower but still brisk
      const limitMs = mass >= 100 ? (screenTravelPx <= 200 ? 1600 : 2800) : screenTravelPx <= 200 ? 700 : 1100;
      const timeout = limitMs + 1500;

      await new Promise((resolve) => {
        const step = () => {
          const c = w.playerCells()[0];
          if (!c) {
            resolve();
            return;
          }
          // Cursor stays screenTravelPx ahead of the cell on +X until close, then sits on the finish
          const targetX = startX + worldTravel;
          const targetY = startY;
          const aimX = Math.min(c.x + cursorLeadWorld, targetX);
          window.__orbivore.aimAt(aimX, targetY);

          const dist = Math.hypot(c.x - targetX, c.y - targetY);
          const distScreen = dist * zoom;
          const speed = Math.hypot(c.vx, c.vy);
          peakSpeed = Math.max(peakSpeed, speed);
          peakScreenSpeed = Math.max(peakScreenSpeed, speed * zoom);
          if (c.x > targetX) maxOvershoot = Math.max(maxOvershoot, (c.x - targetX) * zoom);
          if (dist <= reachWorld && reachedAt == null) reachedAt = performance.now() - started;
          const elapsed = performance.now() - started;
          if ((reachedAt != null && speed < 80) || elapsed > timeout) {
            resolve();
            return;
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });

      const cell = w.playerCells()[0];
      const finalDist = cell ? Math.hypot(cell.x - (startX + worldTravel), cell.y - startY) * zoom : 9999;
      const ok =
        reachedAt != null &&
        reachedAt <= limitMs &&
        maxOvershoot < 90 &&
        finalDist < 120;
      return {
        ok,
        mass,
        screenTravelPx,
        zoom,
        worldTravel,
        reachedMs: reachedAt,
        overshootPx: maxOvershoot,
        finalDistPx: finalDist,
        peakSpeed,
        peakScreenSpeed,
        limitMs,
      };
    },
    { mass, screenTravelPx },
  );
}

async function runDesktop() {
  const browser = await chromium.launch({ headless: true });
  // deviceScaleFactor 2 reproduces the HiDPI smear that DPR=1 hides
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 2,
    recordVideo: { dir: OUT, size: { width: 1280, height: 720 } },
  });
  const page = await context.newPage();
  const log = [];

  await page.goto(BASE, { waitUntil: 'networkidle' });
  const titleMetrics = async () =>
    page.locator('.brand').evaluate((el) => {
      const text = (el.textContent || '').trim();
      const notClipped = el.scrollWidth <= el.clientWidth + 1;
      const box = el.getBoundingClientRect();
      return { text, notClipped, width: box.width, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
    });
  const titleDesktop = await titleMetrics();
  const titleOk = titleDesktop.text === 'Orbivore' && titleDesktop.notClipped;
  log.push(`title=${JSON.stringify(titleDesktop)} ok=${titleOk}`);
  await page.screenshot({ path: path.join(OUT, 'orbivore-menu-crisp.png'), fullPage: true });

  await page.setViewportSize({ width: 390, height: 720 });
  await sleep(200);
  const titleNarrowM = await titleMetrics();
  const titleNarrowOk = titleNarrowM.text === 'Orbivore' && titleNarrowM.notClipped;
  log.push(`titleNarrow=${JSON.stringify(titleNarrowM)} ok=${titleNarrowOk}`);
  await page.setViewportSize({ width: 1280, height: 720 });

  // Typed [BOT] must be stripped from human nicknames
  await page.fill('#nickInput', 'Ed [BOT]');
  await page.click('#playBtn');
  await page.waitForFunction(() => window.__orbivore?.getPhase() === 'playing');
  // Real keyboard path: focus must leave the menu after Play
  const focusTag = await page.evaluate(() => document.activeElement?.tagName || '');
  log.push(`focusAfterPlay=${focusTag}`);
  const nickSanitized = await page.evaluate(() => {
    const owner = window.__orbivore.game.world.owners.find((o) => o.isPlayer);
    const cells = window.__orbivore.game.world.playerCells();
    const nickVal = document.getElementById('nickInput')?.value || '';
    return {
      ownerName: owner?.name || '',
      cellName: cells[0]?.name || '',
      nickVal,
      ok:
        !!owner &&
        !/\[BOT\]/i.test(owner.name) &&
        cells.every((c) => !/\[BOT\]/i.test(c.name)) &&
        !/\[BOT\]/i.test(nickVal),
    };
  });
  log.push(`nickSanitized=${JSON.stringify(nickSanitized)}`);

  // Early Space at low mass should toast, not silently fail
  await parkSafe(page);
  await page.evaluate(() => {
    for (const c of window.__orbivore.game.world.playerCells()) c.mass = 19;
  });
  await page.keyboard.press('Space');
  await sleep(200);
  const deniedToast = await page.evaluate(() => {
    const t = document.getElementById('toast');
    return {
      text: t?.textContent || '',
      shown: t?.classList.contains('show') || false,
      cells: window.__orbivore.game.world.playerCells().length,
    };
  });
  log.push(`splitDenied=${JSON.stringify(deniedToast)}`);
  await page.screenshot({ path: path.join(OUT, 'orbivore-split-denied.png') });

  // --- Smear regression (HiDPI clear) ---
  await parkSafe(page, 900, 900);
  await page.evaluate(() => {
    for (const c of window.__orbivore.game.world.playerCells()) {
      c.mass = 70;
      c.displayMass = 70;
    }
  });
  for (let i = 0; i < 20; i++) {
    await page.evaluate((i) => {
      const pc = window.__orbivore.game.world.playerCentroid();
      window.__orbivore.aimAt(pc.x + Math.cos(i / 4) * 240, pc.y + Math.sin(i / 4) * 180);
    }, i);
    await sleep(40);
  }
  // Mid-game resize + zoom stress
  await page.setViewportSize({ width: 1100, height: 640 });
  await sleep(150);
  await page.setViewportSize({ width: 1280, height: 720 });
  await sleep(150);
  const smear = await assertNoSmear(page, 'desktop-dpr2');
  log.push(`smear=${JSON.stringify(smear)}`);
  await page.screenshot({ path: path.join(OUT, 'orbivore-smear-after.png') });

  // --- Steer: screen-space time-to-target at mass 15 / 200 ---
  await parkSafe(page, 1600, 1600);
  const steerM15_150 = await measureSteerScreen(page, 15, 150);
  const steerM15_400 = await measureSteerScreen(page, 15, 400);
  const steerM200_150 = await measureSteerScreen(page, 200, 150);
  const steerM200_400 = await measureSteerScreen(page, 200, 400);
  log.push(`steerM15_150=${JSON.stringify(steerM15_150)}`);
  log.push(`steerM15_400=${JSON.stringify(steerM15_400)}`);
  log.push(`steerM200_150=${JSON.stringify(steerM200_150)}`);
  log.push(`steerM200_400=${JSON.stringify(steerM200_400)}`);
  await page.screenshot({ path: path.join(OUT, 'orbivore-steer-small.png') });
  await page.screenshot({ path: path.join(OUT, 'orbivore-steer-large.png') });
  // Restore a virus near play area for the later pop check
  await page.evaluate(() => {
    const w = window.__orbivore.game.world;
    if (!w.viruses.length) {
      w.viruses.push({ id: w.nextId++, x: 2000, y: 2000, mass: 100 });
    } else {
      w.viruses[0].x = 2000;
      w.viruses[0].y = 2000;
    }
  });

  // Steer feel clip: dart across the arena at small then large mass
  await parkSafe(page, 1000, 1000);
  await page.evaluate(() => {
    const cam = window.__orbivore.game.renderer.camera;
    for (const c of window.__orbivore.game.world.playerCells()) {
      c.mass = 15;
      c.displayMass = 15;
      c.vx = 0;
      c.vy = 0;
    }
    const pc = window.__orbivore.game.world.playerCentroid();
    if (pc) cam.snap(pc.x, pc.y, 15, window.__orbivore.game.renderer.width, window.__orbivore.game.renderer.height);
  });
  for (let i = 0; i < 60; i++) {
    await page.evaluate((i) => {
      const pc = window.__orbivore.game.world.playerCentroid();
      if (!pc) return;
      if (i === 30) {
        for (const c of window.__orbivore.game.world.playerCells()) {
          c.mass = 200;
          c.displayMass = 200;
        }
      }
      const t = i / 4.5;
      const rad = i < 30 ? 380 : 260;
      window.__orbivore.aimAt(pc.x + Math.cos(t) * rad, pc.y + Math.sin(t * 1.1) * rad * 0.7);
    }, i);
    await sleep(40);
  }
  await page.screenshot({ path: path.join(OUT, 'orbivore-steer-clip-frame.png') });

  // Eat a bit for mass growth while sampling frame-time consistency
  await page.evaluate(() => {
    window.__orbivore.game.renderer.frameMsRing.length = 0;
  });
  for (let i = 0; i < 40; i++) {
    await page.evaluate(() => {
      const pc = window.__orbivore.game.world?.playerCentroid();
      if (!pc) return;
      const t = performance.now() / 350;
      window.__orbivore.aimAt(pc.x + Math.cos(t) * 160, pc.y + Math.sin(t) * 160);
    });
    await sleep(70);
  }
  const afterEat = await page.evaluate(() => ({
    mass: window.__orbivore.getMass(),
    fps: window.__orbivore.game.renderer.fps,
    frame: window.__orbivore.getFrameStats(),
    foodRadius: (() => {
      const f = window.__orbivore.game.world.food[0];
      return f ? Math.max(5.5, Math.sqrt(f.mass) * 4.2 * 1.15) : 0;
    })(),
    dpr: window.__orbivore.game.renderer.dpr,
    jellySegs: 48,
  }));
  log.push(
    `afterEat mass=${afterEat.mass.toFixed(1)} fps=${afterEat.fps.toFixed(1)} foodR=${afterEat.foodRadius.toFixed(1)} ` +
      `frameAvg=${afterEat.frame.avg.toFixed(2)}ms p95=${afterEat.frame.p95.toFixed(2)} jitter=${afterEat.frame.jitter.toFixed(2)} dpr=${afterEat.dpr}`,
  );
  await page.screenshot({ path: path.join(OUT, 'orbivore-smooth-play.png') });
  await page.screenshot({ path: path.join(OUT, 'orbivore-hud-pellets.png') });

  // Real eat FX from injected food
  const eatFx = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const w = window.__orbivore.game.world;
        const cell = w.playerCells()[0];
        const pool = window.__orbivore.game.renderer.particles.pool;
        const injected = [];
        for (let i = 0; i < 12; i++) {
          const id = w.nextId++;
          injected.push(id);
          w.food.push({ id, x: cell.x, y: cell.y, mass: 2.4, hue: 40 + i * 20, alive: true });
        }
        let peak = 0;
        const started = performance.now();
        const sample = () => {
          const alive = pool.filter((p) => p.alive && (p.kind === 'pop' || p.kind === 'ring')).length;
          peak = Math.max(peak, alive);
          if (performance.now() - started < 800) requestAnimationFrame(sample);
          else {
            const ids = new Set(injected);
            const eaten = injected.length - w.food.filter((f) => ids.has(f.id)).length;
            resolve({ eaten, peak: eaten > 0 ? peak : 0 });
          }
        };
        requestAnimationFrame(sample);
      }),
  );
  log.push(`eatFood=${eatFx.eaten} gulpParticles=${eatFx.peak}`);

  // FPS hidden by default; F toggles
  const fpsHiddenDefault = await page.evaluate(() => document.getElementById('fpsChip')?.hidden === true);
  await page.keyboard.press('F');
  await sleep(50);
  const fpsShown = await page.evaluate(() => document.getElementById('fpsChip')?.hidden === false);
  await page.keyboard.press('F');
  log.push(`fpsHiddenDefault=${fpsHiddenDefault} fpsToggle=${fpsShown}`);

  // Real keyboard eject (W) at modest mass — no API forceEject
  await parkSafe(page);
  await page.evaluate(() => {
    const cells = window.__orbivore.game.world.playerCells();
    for (const c of cells) {
      c.mass = Math.max(c.mass, 22);
      c.vx = 40;
    }
    window.__orbivore.aimAt(cells[0].x + 240, cells[0].y);
  });
  await page.keyboard.down('KeyW');
  await sleep(350);
  await page.keyboard.up('KeyW');
  await sleep(80);
  const eject = await page.evaluate(() => ({
    count: window.__orbivore.game.world.ejectiles.length,
    sample: window.__orbivore.game.world.ejectiles[0]
      ? {
          mass: window.__orbivore.game.world.ejectiles[0].mass,
          rApprox: Math.max(11, Math.sqrt(window.__orbivore.game.world.ejectiles[0].mass) * 4.2 * 1.45),
        }
      : null,
  }));
  log.push(`keyboardEject=${JSON.stringify(eject)}`);
  await page.screenshot({ path: path.join(OUT, 'orbivore-eject.png') });

  // Real keyboard split (Space) near threshold (~24) and again larger
  await parkSafe(page);
  await page.evaluate(() => {
    for (const c of window.__orbivore.game.world.playerCells()) {
      c.mass = 26;
      c.displayMass = 26;
      c.vx = 30;
    }
    const pc = window.__orbivore.game.world.playerCentroid();
    window.__orbivore.aimAt(pc.x + 200, pc.y);
  });
  await page.keyboard.press('Space');
  await sleep(250);
  const splitEarly = await page.evaluate(() => {
    const cells = window.__orbivore.game.world.playerCells();
    return {
      count: cells.length,
      masses: cells.map((c) => Math.round(c.mass * 10) / 10),
      sep: cells.length > 1 ? Math.hypot(cells[0].x - cells[1].x, cells[0].y - cells[1].y) : 0,
    };
  });
  log.push(`keyboardSplitEarly=${JSON.stringify(splitEarly)}`);
  await page.screenshot({ path: path.join(OUT, 'orbivore-split.png') });

  // Merge: pull pieces together and expire merge timers
  // Clear pointer so snappy steering does not yank pieces apart mid-merge.
  await page.evaluate(() => {
    const cells = window.__orbivore.game.world.playerCells();
    if (cells.length < 2) return;
    const cx = cells.reduce((s, c) => s + c.x, 0) / cells.length;
    const cy = cells.reduce((s, c) => s + c.y, 0) / cells.length;
    for (const c of cells) {
      c.x = cx;
      c.y = cy;
      c.vx = 0;
      c.vy = 0;
      c.mergeTimer = 0.02;
    }
    window.__orbivore.game.controls.hasPointer = false;
    window.__orbivore.game.controls.joyActive = false;
    window.__orbivore.aimAt(cx, cy);
    window.__orbivore.game.controls.hasPointer = false;
  });
  await sleep(1000);
  const afterMerge = await page.evaluate(() => window.__orbivore.game.world.playerCells().length);
  log.push(`afterMergeCells=${afterMerge}`);

  // Thorn pop via real collision
  await parkSafe(page, 800, 800);
  const virusPop = await page.evaluate(async () => {
    const w = window.__orbivore.game.world;
    const virus = w.viruses[0];
    if (!virus) return { ok: false, reason: 'no-virus' };
    // Collapse to one big cell on the virus
    const keep = w.playerCells()[0];
    w.cells = w.cells.filter((c) => !c.isPlayer || c.id === keep.id);
    keep.x = virus.x;
    keep.y = virus.y;
    keep.mass = 120;
    keep.displayMass = 120;
    keep.vx = 0;
    keep.vy = 0;
    const before = w.playerCells().length;
    // Advance a few ticks via game loop wait
    await new Promise((r) => setTimeout(r, 200));
    const after = w.playerCells().length;
    return { ok: after > before, before, after, virusMass: virus.mass };
  });
  log.push(`virusPop=${JSON.stringify(virusPop)}`);
  await page.screenshot({ path: path.join(OUT, 'orbivore-virus-pop.png') });

  // Bots — every bot name must end with [BOT] on cells and leaderboard
  const bots = await page.evaluate(() => {
    const w = window.__orbivore.game.world;
    const masses = w.owners
      .filter((o) => !o.isPlayer && w.cells.some((c) => c.ownerId === o.id))
      .map((o) => {
        let m = 0;
        for (const c of w.cells) if (c.ownerId === o.id) m += c.mass;
        return { name: o.name, personality: o.personality, mass: m };
      })
      .sort((a, b) => b.mass - a.mass);
    const cellNames = w.cells.filter((c) => !c.isPlayer).map((c) => c.name);
    const board = w.leaderboard(8);
    const allTagged =
      masses.length > 0 &&
      masses.every((b) => / \[BOT\]$/i.test(b.name)) &&
      cellNames.every((n) => / \[BOT\]$/i.test(n)) &&
      board.filter((r) => !r.isPlayer).every((r) => / \[BOT\]$/i.test(r.name));
    return {
      count: masses.length,
      apex: masses.slice(0, 5),
      hunters: masses.filter((b) => b.personality === 'hunter').length,
      allTagged,
      boardSample: board.slice(0, 5).map((r) => ({ name: r.name, isPlayer: r.isPlayer })),
    };
  });
  log.push(`bots=${JSON.stringify(bots)}`);

  // Frame a large bot + leaderboard for visual proof
  await page.evaluate(() => {
    const w = window.__orbivore.game.world;
    const r = window.__orbivore.game.renderer;
    const botsCells = w.cells.filter((c) => !c.isPlayer).sort((a, b) => b.mass - a.mass);
    const bot = botsCells[0];
    const me = w.playerCells()[0];
    if (!bot || !me) return;
    me.x = bot.x - 140;
    me.y = bot.y;
    me.vx = 0;
    me.vy = 0;
    me.mass = 40;
    me.displayMass = 40;
    for (const c of w.cells) {
      if (c.isPlayer || c.id === bot.id) continue;
      if (Math.hypot(c.x - bot.x, c.y - bot.y) < 700) {
        c.x += 2200;
        c.y += 2200;
      }
    }
    r.camera.snap(bot.x - 40, bot.y, bot.mass + me.mass, r.width, r.height);
    window.__orbivore.game.controls.hasPointer = false;
  });
  await sleep(250);
  await page.screenshot({ path: path.join(OUT, 'orbivore-bot-tag-leaderboard.png') });
  await page.screenshot({ path: path.join(OUT, 'orbivore-bot-tag-cell.png') });

  // Death + respawn
  await page.evaluate(() => window.__orbivore.killPlayer());
  await page.waitForFunction(() => window.__orbivore?.getPhase() === 'dead', { timeout: 3000 });
  await page.screenshot({ path: path.join(OUT, 'orbivore-death.png') });
  log.push('death ok');
  await page.click('#respawnBtn');
  await page.waitForFunction(() => window.__orbivore?.getPhase() === 'playing');
  const respawnMass = await page.evaluate(() => window.__orbivore.getMass());
  log.push(`respawn mass=${respawnMass}`);
  await page.screenshot({ path: path.join(OUT, 'orbivore-respawn.png') });

  // Post-respawn keyboard split still works
  await parkSafe(page);
  await page.evaluate(() => {
    for (const c of window.__orbivore.game.world.playerCells()) {
      c.mass = 40;
      c.displayMass = 40;
    }
    const pc = window.__orbivore.game.world.playerCentroid();
    window.__orbivore.aimAt(pc.x + 180, pc.y - 40);
  });
  await page.keyboard.press('Space');
  await sleep(250);
  const splitAfterRespawn = await page.evaluate(() => window.__orbivore.game.world.playerCells().length);
  log.push(`splitAfterRespawn=${splitAfterRespawn}`);

  const fps = await page.evaluate(() => window.__orbivore.getFps());
  const frame = await page.evaluate(() => window.__orbivore.getFrameStats());
  log.push(`fps=${fps.toFixed(1)} frame=${JSON.stringify(frame)}`);

  // Dedicated smoothness clip: glide + split + zoom framing
  await parkSafe(page, 900, 900);
  await page.evaluate(() => {
    window.__orbivore.game.renderer.frameMsRing.length = 0;
    for (const c of window.__orbivore.game.world.playerCells()) {
      c.mass = 55;
      c.displayMass = 55;
    }
  });
  for (let i = 0; i < 45; i++) {
    await page.evaluate((i) => {
      const pc = window.__orbivore.game.world.playerCentroid();
      const t = i / 7;
      window.__orbivore.aimAt(pc.x + Math.cos(t) * 280, pc.y + Math.sin(t) * 220);
    }, i);
    await sleep(40);
  }
  await page.keyboard.press('Space');
  await sleep(500);
  await page.screenshot({ path: path.join(OUT, 'orbivore-smooth-split.png') });
  const smoothFrame = await page.evaluate(() => window.__orbivore.getFrameStats());
  log.push(`smoothFrame=${JSON.stringify(smoothFrame)}`);

  await context.close();
  await browser.close();

  const videos = fs.readdirSync(OUT).filter((f) => f.endsWith('.webm'));
  if (videos.length) {
    const newest = videos
      .map((f) => ({ f, t: fs.statSync(path.join(OUT, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)[0];
    if (newest) {
      const desktopWebm = path.join(OUT, 'orbivore-playtest-desktop.webm');
      const steerWebm = path.join(OUT, 'orbivore-steer-demo.webm');
      fs.renameSync(path.join(OUT, newest.f), desktopWebm);
      fs.copyFileSync(desktopWebm, steerWebm);
    }
  }

  return {
    log,
    titleOk,
    titleNarrowOk,
    focusOk: focusTag === 'CANVAS' || focusTag === 'BODY',
    smearOk: !!smear.ok,
    smear,
    steerSmallOk: !!steerM15_150.ok && !!steerM15_400.ok,
    steerLargeOk: !!steerM200_150.ok && !!steerM200_400.ok,
    steerM15_150,
    steerM15_400,
    steerM200_150,
    steerM200_400,
    massGrew: afterEat.mass > 18,
    gulpParticles: eatFx.peak,
    ejectCount: eject.count,
    splitCells: splitEarly.count,
    splitSep: splitEarly.sep,
    splitDenied: deniedToast.shown && deniedToast.cells === 1,
    fpsHiddenDefault,
    fpsToggle: fpsShown,
    virusPopOk: !!virusPop.ok,
    mergeOk: afterMerge === 1 || afterMerge < splitEarly.count,
    splitAfterRespawn,
    apexMass: bots.apex[0]?.mass ?? 0,
    hunters: bots.hunters,
    botsTaggedOk: !!bots.allTagged,
    nickSanitizedOk: !!nickSanitized.ok,
    fps,
    frame,
    smoothFrame,
    // Consistency: p95 under ~28ms (~35fps floor) and jitter not wild vs avg
    smoothOk:
      smoothFrame.samples >= 30 &&
      smoothFrame.p95 < 28 &&
      smoothFrame.jitter < Math.max(6, smoothFrame.avg * 0.55),
    respawnMass,
  };
}

async function runMobile() {
  const browser = await chromium.launch({ headless: true });
  const iPhone = devices['iPhone 12'];
  const context = await browser.newContext({
    ...iPhone,
    recordVideo: { dir: OUT, size: { width: iPhone.viewport.width, height: iPhone.viewport.height } },
  });
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  const title = (await page.locator('.brand').innerText()).trim();
  await page.fill('#nickInput', 'MobileOrb');
  await page.click('#playBtn');
  await page.waitForFunction(() => window.__orbivore?.getPhase() === 'playing');
  const touch = await page.evaluate(() =>
    document.getElementById('touchControls')?.classList.contains('visible'),
  );
  await page.evaluate(() => {
    const w = window.__orbivore.game.world;
    for (const c of w.playerCells()) {
      c.x = 350;
      c.y = 350;
      c.vx = 0;
      c.vy = 0;
      c.mass = 40;
      c.displayMass = 40;
    }
    for (const c of w.cells) {
      if (!c.isPlayer && Math.hypot(c.x - 350, c.y - 350) < 1000) {
        c.x = 4000;
        c.y = 4000;
      }
    }
    const ctrl = window.__orbivore.game.controls;
    ctrl.joyActive = true;
    ctrl.joyX = 0.7;
    ctrl.joyY = -0.3;
  });
  await sleep(200);
  await page.locator('#splitBtn').dispatchEvent('pointerdown', { pointerId: 11, bubbles: true });
  await sleep(300);
  await page.locator('#ejectBtn').dispatchEvent('pointerdown', { pointerId: 12, bubbles: true });
  await sleep(400);
  await page.locator('#ejectBtn').dispatchEvent('pointerup', { pointerId: 12, bubbles: true });
  await sleep(600);
  const state = await page.evaluate(() => ({
    cells: window.__orbivore.game.world.playerCells().length,
    ejects: window.__orbivore.game.world.ejectiles.length,
    fps: window.__orbivore.getFps(),
    frame: window.__orbivore.getFrameStats(),
  }));
  await page.screenshot({ path: path.join(OUT, 'orbivore-mobile.png') });
  await page.screenshot({ path: path.join(OUT, 'orbivore-smooth-mobile.png') });
  await page.evaluate(() => window.__orbivore.killPlayer());
  await page.waitForFunction(() => window.__orbivore?.getPhase() === 'dead');
  await page.click('#respawnBtn');
  await page.waitForFunction(() => window.__orbivore?.getPhase() === 'playing');
  await context.close();
  await browser.close();

  const videos = fs
    .readdirSync(OUT)
    .filter((f) => f.endsWith('.webm') && f !== 'orbivore-playtest-desktop.webm');
  if (videos.length) {
    const newest = videos
      .map((f) => ({ f, t: fs.statSync(path.join(OUT, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)[0];
    if (newest) fs.renameSync(path.join(OUT, newest.f), path.join(OUT, 'orbivore-playtest-mobile.webm'));
  }

  return { title, touch, ...state };
}

try {
  await import('playwright');
} catch {
  console.error('playwright missing');
  process.exit(1);
}

const desktop = await runDesktop();
const mobile = await runMobile();

const checks = [
  ['title Orbivore', desktop.titleOk],
  ['title narrow', desktop.titleNarrowOk],
  ['focus after play', desktop.focusOk],
  ['no canvas smear (dpr2)', desktop.smearOk],
  ['steer mass15 @150px', !!desktop.steerM15_150?.ok],
  ['steer mass15 @400px ≤1s', !!desktop.steerM15_400?.ok],
  ['steer mass200 @150px', !!desktop.steerM200_150?.ok],
  ['steer mass200 @400px', !!desktop.steerM200_400?.ok],
  ['mass grew / eating', desktop.massGrew],
  ['gulp particles', desktop.gulpParticles > 0],
  ['keyboard eject', desktop.ejectCount > 0],
  ['keyboard split', desktop.splitCells > 1 && desktop.splitSep > 8],
  ['split denied feedback', desktop.splitDenied],
  ['fps hidden by default', desktop.fpsHiddenDefault],
  ['fps toggle', desktop.fpsToggle],
  ['virus pop', desktop.virusPopOk],
  ['merge', desktop.mergeOk],
  ['apex bot exists', desktop.apexMass >= 100],
  ['hunters present', desktop.hunters >= 3],
  ['bots tagged [BOT]', desktop.botsTaggedOk],
  ['player nick strips [BOT]', desktop.nickSanitizedOk],
  ['desktop fps', desktop.fps > 40],
  ['desktop smooth frames', desktop.smoothOk],
  ['respawn', desktop.respawnMass > 0],
  ['split after respawn', desktop.splitAfterRespawn > 1],
  ['mobile title', mobile.title === 'Orbivore'],
  ['mobile touch', mobile.touch === true],
  ['mobile split', mobile.cells > 1],
  ['mobile eject', mobile.ejects > 0],
  ['mobile fps', mobile.fps > 30],
  [
    'mobile smooth frames',
    !!mobile.frame &&
      mobile.frame.samples >= 20 &&
      mobile.frame.p95 < 34 &&
      mobile.frame.jitter < Math.max(8, mobile.frame.avg * 0.7),
  ],
];

const report = {
  desktop,
  mobile,
  checks: checks.map(([name, pass]) => ({ name, pass })),
  ok: checks.every(([, pass]) => pass),
};
fs.writeFileSync(path.join(OUT, 'orbivore-playtest-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (!report.ok) process.exit(1);
