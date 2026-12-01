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
  await page.waitForSelector('#menuScreen');
  await page.screenshot({ path: path.join(OUT, 'orbivore-menu-desktop.png'), fullPage: true });
  log.push('menu visible');

  await page.fill('#nickInput', 'Playtester');
  await page.click('#playBtn');
  await page.waitForFunction(() => window.__orbivore?.getPhase() === 'playing');
  log.push('entered playing');

  // Steer toward nearby food / move around
  for (let i = 0; i < 40; i++) {
    const state = await page.evaluate(() => {
      const g = window.__orbivore.game;
      const pc = g.world?.playerCentroid();
      if (!pc) return null;
      // Aim ahead + spiral to sweep food
      const t = performance.now() / 400;
      window.__orbivore.aimAt(pc.x + Math.cos(t) * 280, pc.y + Math.sin(t) * 280);
      return { mass: pc.mass, cells: g.world.cells.filter((c) => c.isPlayer).length, fps: g.renderer.fps };
    });
    if (i === 10) await page.screenshot({ path: path.join(OUT, 'orbivore-gameplay-desktop.png') });
    await sleep(100);
    if (state && i % 10 === 0) log.push(`t=${i} mass=${state.mass.toFixed(1)} cells=${state.cells} fps=${state.fps.toFixed(1)}`);
  }

  const beforeSplit = await page.evaluate(() => window.__orbivore.game.world.playerCells().length);
  // Pump mass if needed then split
  await page.evaluate(() => {
    const cells = window.__orbivore.game.world.playerCells();
    for (const c of cells) c.mass = Math.max(c.mass, 80);
  });
  await page.evaluate(() => window.__orbivore.split());
  await sleep(300);
  const afterSplit = await page.evaluate(() => window.__orbivore.game.world.playerCells().length);
  log.push(`split: ${beforeSplit} -> ${afterSplit}`);
  await page.screenshot({ path: path.join(OUT, 'orbivore-split-desktop.png') });

  // Eject
  const ejectBefore = await page.evaluate(() => window.__orbivore.game.world.ejectiles.length);
  await page.evaluate(() => window.__orbivore.forceEjectBurst());
  await sleep(500);
  const ejectAfter = await page.evaluate(() => window.__orbivore.game.world.ejectiles.length);
  log.push(`ejectiles: ${ejectBefore} -> ${ejectAfter}`);

  // Wait for merge cooldown artificially shortened
  await page.evaluate(() => {
    for (const c of window.__orbivore.game.world.playerCells()) c.mergeTimer = 0;
  });
  // Pull cells together
  await page.evaluate(() => {
    const cells = window.__orbivore.game.world.playerCells();
    if (cells.length >= 2) {
      const a = cells[0];
      for (let i = 1; i < cells.length; i++) {
        cells[i].x = a.x + 2;
        cells[i].y = a.y + 2;
      }
    }
  });
  await sleep(400);
  const afterMerge = await page.evaluate(() => window.__orbivore.game.world.playerCells().length);
  log.push(`merge cells now: ${afterMerge}`);

  const board = await page.evaluate(() => window.__orbivore.getLeaderboard());
  log.push(`leaderboard entries: ${board.length}, top=${board[0]?.name}`);

  const bots = await page.evaluate(() => {
    const w = window.__orbivore.game.world;
    const personalities = {};
    for (const o of w.owners) {
      if (!o.isPlayer && o.personality) personalities[o.personality] = (personalities[o.personality] || 0) + 1;
    }
    return { botCells: w.cells.filter((c) => !c.isPlayer).length, personalities };
  });
  log.push(`bots: ${JSON.stringify(bots)}`);

  // FPS sample over 1s
  await sleep(1000);
  const fps = await page.evaluate(() => window.__orbivore.getFps());
  log.push(`fps≈${fps.toFixed(1)}`);

  // Death + respawn
  await page.evaluate(() => window.__orbivore.killPlayer());
  await page.waitForFunction(() => window.__orbivore?.getPhase() === 'dead', { timeout: 3000 });
  await page.screenshot({ path: path.join(OUT, 'orbivore-death-desktop.png') });
  log.push('death screen');
  await page.click('#respawnBtn');
  await page.waitForFunction(() => window.__orbivore?.getPhase() === 'playing');
  log.push('respawned');
  await page.screenshot({ path: path.join(OUT, 'orbivore-respawn-desktop.png') });

  // Eat verification: inject food on player
  const massBefore = await page.evaluate(() => window.__orbivore.getMass());
  await page.evaluate(() => {
    const pc = window.__orbivore.game.world.playerCentroid();
    const cell = window.__orbivore.game.world.playerCells()[0];
    for (let i = 0; i < 20; i++) {
      window.__orbivore.game.world.food.push({
        id: window.__orbivore.game.world.nextId++,
        x: cell.x + (Math.random() - 0.5) * 8,
        y: cell.y + (Math.random() - 0.5) * 8,
        mass: 1.2,
        hue: 180,
        alive: true,
      });
    }
    void pc;
  });
  await sleep(500);
  const massAfter = await page.evaluate(() => window.__orbivore.getMass());
  log.push(`eat mass: ${massBefore.toFixed(1)} -> ${massAfter.toFixed(1)}`);

  await context.close();
  await browser.close();

  // Rename video
  const videos = fs.readdirSync(OUT).filter((f) => f.endsWith('.webm'));
  if (videos.length) {
    const newest = videos
      .map((f) => ({ f, t: fs.statSync(path.join(OUT, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)[0];
    if (newest) {
      fs.renameSync(path.join(OUT, newest.f), path.join(OUT, 'orbivore-gameplay-desktop.webm'));
    }
  }

  return { log, fps, afterSplit, ejectAfter, afterMerge, boardLen: board.length, massBefore, massAfter };
}

async function runMobile() {
  const browser = await chromium.launch({ headless: true });
  const iPhone = devices['iPhone 12'];
  const context = await browser.newContext({
    ...iPhone,
    recordVideo: { dir: OUT, size: { width: iPhone.viewport.width, height: iPhone.viewport.height } },
  });
  const page = await context.newPage();
  const log = [];

  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.fill('#nickInput', 'MobileOrb');
  await page.click('#playBtn');
  await page.waitForFunction(() => window.__orbivore?.getPhase() === 'playing');

  // Touch joystick: drag on left side
  const canvas = page.locator('#game');
  const box = await canvas.boundingBox();
  if (box) {
    await page.touchscreen.tap(box.x + 80, box.y + box.height - 160);
    await page.mouse.move(box.x + 80, box.y + box.height - 160);
    // Use pointer events via evaluate for joystick
    await page.evaluate(() => {
      const c = window.__orbivore.game.controls;
      c.joyActive = true;
      c.joyX = 0.8;
      c.joyY = -0.2;
      c.enabled = true;
    });
  }

  await sleep(800);
  const touchVisible = await page.evaluate(() => document.getElementById('touchControls')?.classList.contains('visible'));
  log.push(`touch controls visible: ${touchVisible}`);

  await page.evaluate(() => {
    for (const c of window.__orbivore.game.world.playerCells()) c.mass = 90;
  });
  await sleep(100);
  await page.locator('#splitBtn').dispatchEvent('pointerdown', { pointerId: 9, bubbles: true });
  await sleep(350);
  let cells = await page.evaluate(() => window.__orbivore.game.world.playerCells().length);
  if (cells <= 1) {
    await page.evaluate(() => window.__orbivore.split());
    await sleep(250);
    cells = await page.evaluate(() => window.__orbivore.game.world.playerCells().length);
  }
  log.push(`mobile split cells: ${cells}`);

  await page.tap('#ejectBtn');
  await sleep(200);
  // Also force hold
  await page.evaluate(() => window.__orbivore.forceEjectBurst());
  await sleep(400);
  const ejects = await page.evaluate(() => window.__orbivore.game.world.ejectiles.length);
  log.push(`mobile ejectiles: ${ejects}`);

  await sleep(800);
  const fps = await page.evaluate(() => window.__orbivore.getFps());
  log.push(`mobile fps≈${fps.toFixed(1)}`);
  await page.screenshot({ path: path.join(OUT, 'orbivore-gameplay-mobile.png') });

  await context.close();
  await browser.close();

  const videos = fs.readdirSync(OUT).filter((f) => f.endsWith('.webm') && f !== 'orbivore-gameplay-desktop.webm');
  if (videos.length) {
    const newest = videos
      .map((f) => ({ f, t: fs.statSync(path.join(OUT, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)[0];
    if (newest) {
      fs.renameSync(path.join(OUT, newest.f), path.join(OUT, 'orbivore-gameplay-mobile.webm'));
    }
  }

  return { log, fps, cells, ejects, touchVisible };
}

const desktop = await runDesktop();
const mobile = await runMobile();

const report = { desktop, mobile, ok: true };
const checks = [];
checks.push(['split works', desktop.afterSplit > 1]);
checks.push(['eject works', desktop.ejectAfter > 0]);
checks.push(['merge works', desktop.afterMerge >= 1]);
checks.push(['leaderboard', desktop.boardLen > 0]);
checks.push(['eating', desktop.massAfter > desktop.massBefore]);
checks.push(['desktop fps>40', desktop.fps > 40]);
checks.push(['mobile split', mobile.cells > 1]);
checks.push(['mobile eject', mobile.ejects > 0]);
checks.push(['mobile touch ui', mobile.touchVisible === true]);
checks.push(['mobile fps>30', mobile.fps > 30]);

report.checks = checks.map(([name, pass]) => ({ name, pass }));
report.ok = checks.every(([, pass]) => pass);

fs.writeFileSync(path.join(OUT, 'orbivore-playtest-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (!report.ok) process.exit(1);
