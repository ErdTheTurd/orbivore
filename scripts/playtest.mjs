import { chromium, devices } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:4173/orbivore/';
const OUT = '/opt/cursor/artifacts';
fs.mkdirSync(OUT, { recursive: true });

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function runDesktop() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    recordVideo: { dir: OUT, size: { width: 1280, height: 720 } },
  });
  const page = await context.newPage();
  const log = [];

  await page.goto(BASE, { waitUntil: 'networkidle' });
  const titleMetrics = async () =>
    page.locator('.brand').evaluate((el) => {
      const text = (el.textContent || '').trim();
      // Geometry catches background-clip/filter clipping that innerText cannot.
      const notClipped = el.scrollWidth <= el.clientWidth + 1;
      const box = el.getBoundingClientRect();
      return { text, notClipped, width: box.width, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
    });
  const titleDesktop = await titleMetrics();
  const titleOk = titleDesktop.text === 'Orbivore' && titleDesktop.notClipped;
  log.push(`title=${JSON.stringify(titleDesktop)} ok=${titleOk}`);
  await page.screenshot({ path: path.join(OUT, 'orbivore-menu-title.png'), fullPage: true });

  await page.setViewportSize({ width: 390, height: 720 });
  await sleep(200);
  const titleNarrowM = await titleMetrics();
  const titleNarrowOk = titleNarrowM.text === 'Orbivore' && titleNarrowM.notClipped;
  log.push(`titleNarrow=${JSON.stringify(titleNarrowM)} ok=${titleNarrowOk}`);
  await page.screenshot({ path: path.join(OUT, 'orbivore-menu-title-mobile.png') });
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.fill('#nickInput', 'Playtester');
  await page.click('#playBtn');
  await page.waitForFunction(() => window.__orbivore?.getPhase() === 'playing');

  // Steer into starter food and watch mass + particles
  for (let i = 0; i < 35; i++) {
    await page.evaluate(() => {
      const g = window.__orbivore.game;
      const pc = g.world?.playerCentroid();
      if (!pc) return;
      const t = performance.now() / 350;
      window.__orbivore.aimAt(pc.x + Math.cos(t) * 160, pc.y + Math.sin(t) * 160);
    });
    await sleep(80);
  }
  const afterEat = await page.evaluate(() => {
    const g = window.__orbivore.game;
    const alive = g.renderer.particles.pool?.filter((p) => p.alive).length
      ?? g.renderer.particles['pool']?.filter((p) => p.alive).length;
    // particles.pool is private — probe via spawn + count differently
    let particleAlive = 0;
    try {
      particleAlive = [...g.renderer.particles].length;
    } catch {
      /* ignore */
    }
    // Force a gulp and count via internal pool reflection
    const pool = g.renderer.particles;
    const arr = pool.pool ?? Object.values(pool).find((v) => Array.isArray(v) && v[0]?.kind);
    if (arr) particleAlive = arr.filter((p) => p.alive).length;
    return {
      mass: window.__orbivore.getMass(),
      displayMass: g.world.playerCells()[0]?.displayMass ?? 0,
      particleAlive,
      fps: g.renderer.fps,
    };
  });
  log.push(`afterEat mass=${afterEat.mass.toFixed(1)} display=${afterEat.displayMass.toFixed(1)} particles=${afterEat.particleAlive} fps=${afterEat.fps.toFixed(1)}`);
  await page.screenshot({ path: path.join(OUT, 'orbivore-eating.png') });

  // Real eat: drop food under the player, then watch for eat FX produced by the sim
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
          w.food.push({ id, x: cell.x, y: cell.y, mass: 1.3, hue: 170, alive: true });
        }
        let peak = 0;
        const started = performance.now();
        const sample = () => {
          const alive = pool.filter((p) => p.alive && (p.kind === 'pop' || p.kind === 'ring')).length;
          peak = Math.max(peak, alive);
          if (performance.now() - started < 800) {
            requestAnimationFrame(sample);
          } else {
            const ids = new Set(injected);
            const eaten = injected.length - w.food.filter((f) => ids.has(f.id)).length;
            resolve({ eaten, peak: eaten > 0 ? peak : 0 });
          }
        };
        requestAnimationFrame(sample);
      }),
  );
  const gulpParticles = eatFx.peak;
  log.push(`eatFood=${eatFx.eaten} gulpParticles=${gulpParticles}`);

  // Screenshot-only pop; not used for the eat check
  await page.evaluate(() => {
    const cell = window.__orbivore.game.world.playerCells()[0];
    window.__orbivore.game.renderer.particles.spawnGulp(cell.x, cell.y, '#444444', 20);
  });
  await page.screenshot({ path: path.join(OUT, 'orbivore-gulp-fx.png') });

  // Eject — should work from startMass 18 now
  await page.evaluate(() => {
    const cells = window.__orbivore.game.world.playerCells();
    for (const c of cells) c.mass = Math.max(c.mass, 22);
    window.__orbivore.aimAt(cells[0].x + 200, cells[0].y);
  });
  await page.evaluate(() => window.__orbivore.forceEjectBurst());
  await sleep(400);
  const eject = await page.evaluate(() => ({
    count: window.__orbivore.game.world.ejectiles.length,
    sample: window.__orbivore.game.world.ejectiles[0]
      ? {
          mass: window.__orbivore.game.world.ejectiles[0].mass,
          vx: window.__orbivore.game.world.ejectiles[0].vx,
        }
      : null,
  }));
  log.push(`ejectiles=${eject.count} sample=${JSON.stringify(eject.sample)}`);
  await page.screenshot({ path: path.join(OUT, 'orbivore-eject.png') });

  // Split — park the player far from apex bots first so they don't get eaten mid-test
  await page.evaluate(() => {
    const w = window.__orbivore.game.world;
    for (const c of w.playerCells()) {
      c.x = 400;
      c.y = 400;
      c.vx = 0;
      c.vy = 0;
      c.mass = Math.max(c.mass, 80);
    }
    // Nudge nearby threats away
    for (const c of w.cells) {
      if (!c.isPlayer && Math.hypot(c.x - 400, c.y - 400) < 900) {
        c.x += 1800;
        c.y += 1800;
      }
    }
  });
  await page.evaluate(() => window.__orbivore.split());
  await sleep(300);
  const splitCells = await page.evaluate(() => window.__orbivore.game.world.playerCells().length);
  log.push(`splitCells=${splitCells}`);
  await page.screenshot({ path: path.join(OUT, 'orbivore-split.png') });

  // Bots threat check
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
    return {
      count: masses.length,
      apex: masses.slice(0, 5),
      hunters: masses.filter((b) => b.personality === 'hunter').length,
    };
  });
  log.push(`bots=${JSON.stringify(bots)}`);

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

  // More gameplay for video
  for (let i = 0; i < 25; i++) {
    await page.evaluate(() => {
      const pc = window.__orbivore.game.world.playerCentroid();
      if (!pc) return;
      const t = performance.now() / 280;
      window.__orbivore.aimAt(pc.x + Math.cos(t) * 220, pc.y + Math.sin(t) * 180);
    });
    await sleep(70);
  }
  await page.evaluate(() => {
    for (const c of window.__orbivore.game.world.playerCells()) c.mass = 50;
    window.__orbivore.forceEjectBurst();
  });
  await sleep(500);

  const fps = await page.evaluate(() => window.__orbivore.getFps());
  log.push(`fps=${fps.toFixed(1)}`);

  await context.close();
  await browser.close();

  const videos = fs.readdirSync(OUT).filter((f) => f.endsWith('.webm'));
  if (videos.length) {
    const newest = videos
      .map((f) => ({ f, t: fs.statSync(path.join(OUT, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)[0];
    if (newest) fs.renameSync(path.join(OUT, newest.f), path.join(OUT, 'orbivore-playtest-desktop.webm'));
  }

  return {
    log,
    titleOk,
    titleNarrowOk,
    massGrew: afterEat.mass > 18,
    gulpParticles,
    ejectCount: eject.count,
    splitCells,
    apexMass: bots.apex[0]?.mass ?? 0,
    hunters: bots.hunters,
    fps,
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
      c.mass = 90;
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
  await sleep(400);
  await page.locator('#splitBtn').dispatchEvent('pointerdown', { pointerId: 11, bubbles: true });
  await sleep(300);
  await page.locator('#ejectBtn').dispatchEvent('pointerdown', { pointerId: 12, bubbles: true });
  await sleep(400);
  await page.locator('#ejectBtn').dispatchEvent('pointerup', { pointerId: 12, bubbles: true });
  const state = await page.evaluate(() => ({
    cells: window.__orbivore.game.world.playerCells().length,
    ejects: window.__orbivore.game.world.ejectiles.length,
    fps: window.__orbivore.getFps(),
  }));
  await page.screenshot({ path: path.join(OUT, 'orbivore-mobile.png') });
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

// Ensure playwright available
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
  ['mass grew / eating', desktop.massGrew],
  ['gulp particles', desktop.gulpParticles > 0],
  ['eject works', desktop.ejectCount > 0],
  ['split works', desktop.splitCells > 1],
  ['apex bot exists', desktop.apexMass >= 100],
  ['hunters present', desktop.hunters >= 3],
  ['desktop fps', desktop.fps > 40],
  ['respawn', desktop.respawnMass > 0],
  ['mobile title', mobile.title === 'Orbivore'],
  ['mobile touch', mobile.touch === true],
  ['mobile fps', mobile.fps > 30],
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
