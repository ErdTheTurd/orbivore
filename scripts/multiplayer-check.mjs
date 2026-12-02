import { chromium } from 'playwright';
import fs from 'node:fs';

const BASE = process.env.ORBIVORE_URL ?? 'http://127.0.0.1:4173/orbivore/';
const OUT = '/opt/cursor/artifacts';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      if (await fn()) return true;
    } catch {
      /* page may be mid-navigation */
    }
    await sleep(150);
  }
  return false;
}

async function openClient(browser, name) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  const client = { name, page, ctx, errors: [] };
  page.on('pageerror', (e) => client.errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') client.errors.push(`console: ${m.text()}`);
  });
  await page.goto(BASE, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__orbivore, null, { timeout: 15000 });
  await page.fill('#nickInput', name);
  await page.click('#playOnlineBtn');
  await page.waitForFunction(() => window.__orbivore.getPhase() === 'playing', null, { timeout: 20000 });
  return client;
}

async function snap(client) {
  return client.page.evaluate(() => {
    const g = window.__orbivore.game;
    const w = g.world;
    const info = g.roomInfo();
    const leaders = [...document.querySelectorAll('#leaderList li')].map((li) =>
      li.textContent.replace(/\s+/g, ' ').trim(),
    );
    if (!w) return { phase: g.phase, info, humans: [], cells: [], pc: null, me: -1, leaders };
    const humanIds = new Set(w.owners.filter((o) => o.isPlayer).map((o) => o.id));
    const humans = w.owners
      .filter((o) => o.isPlayer)
      .map((o) => ({ id: o.id, name: o.name, alive: o.alive, sid: o.sid ?? null }));
    const cells = w.cells
      .filter((c) => humanIds.has(c.ownerId))
      .map((c) => ({ id: c.id, ownerId: c.ownerId, name: c.name, x: c.x, y: c.y, mass: c.mass }));
    const pc = w.playerCentroid();
    return {
      phase: g.phase,
      info,
      me: w.localOwnerId,
      humans,
      cells,
      pc: pc ? { x: pc.x, y: pc.y, mass: pc.mass } : null,
      foodCount: w.food.length,
      tick: w.tick,
      leaders,
    };
  });
}

function centroidOf(snapshot, ownerId) {
  const cs = snapshot.cells.filter((c) => c.ownerId === ownerId);
  if (!cs.length) return null;
  let m = 0;
  let x = 0;
  let y = 0;
  for (const c of cs) {
    x += c.x * c.mass;
    y += c.y * c.mass;
    m += c.mass;
  }
  return { x: x / m, y: y / m };
}

function ownerIdByName(snapshot, name) {
  return snapshot.humans.find((h) => h.name === name)?.id ?? null;
}

async function ensureAlive(client) {
  const s = await snap(client);
  const alive = (x) => x.phase === 'playing' && x.humans.find((h) => h.id === x.me)?.alive && x.pc;
  if (alive(s)) return false;
  if (s.phase === 'dead') await client.page.click('#respawnBtn');
  const ok = await waitFor(async () => alive(await snap(client)), 8000);
  if (!ok) throw new Error(`${client.name} could not be brought back alive`);
  return true;
}

async function waitSeenAlive(clients) {
  const ok = await waitFor(async () => {
    const snaps = await Promise.all(clients.map(snap));
    return snaps.every((s) =>
      s.humans.filter((h) => h.alive).every((h) => s.cells.some((c) => c.ownerId === h.id)),
    );
  }, 5000);
  if (!ok) {
    const snaps = await Promise.all(clients.map(snap));
    console.log(`note: not every client saw every living human's cell within 5s: ${snaps
      .map((s, i) => `${clients[i].name}[${s.humans.map((h) => `${h.name}${h.alive ? '' : '(dead)'}:${s.cells.filter((c) => c.ownerId === h.id).length}`).join(' ')}]`)
      .join(' ')}`);
  }
}

async function steerAll(clients, seconds) {
  const steps = Math.round(seconds / 0.1);
  for (let i = 0; i < steps; i++) {
    await Promise.all(
      clients.map((c, idx) =>
        c.page.evaluate((angle) => {
          const game = window.__orbivore;
          const pc = game.game.world?.playerCentroid();
          if (!pc) return;
          game.aimAt(pc.x + Math.cos(angle) * 500, pc.y + Math.sin(angle) * 500);
        }, idx * ((2 * Math.PI) / clients.length) + i * 0.15),
      ),
    );
    await sleep(100);
  }
}

async function screenshotSideBySide(a, b, file) {
  const shotA = (await a.page.screenshot({ type: 'png' })).toString('base64');
  const shotB = (await b.page.screenshot({ type: 'png' })).toString('base64');
  fs.writeFileSync(`${OUT}/${file}-${a.name}.png`, Buffer.from(shotA, 'base64'));
  fs.writeFileSync(`${OUT}/${file}-${b.name}.png`, Buffer.from(shotB, 'base64'));
  const html = `<!doctype html><html><body style="margin:0;background:#111;display:flex;gap:12px;padding:12px;font:600 16px sans-serif;color:#fff">
    <figure style="margin:0"><figcaption>Client: ${a.name}</figcaption><img src="data:image/png;base64,${shotA}" width="1280" /></figure>
    <figure style="margin:0"><figcaption>Client: ${b.name}</figcaption><img src="data:image/png;base64,${shotB}" width="1280" /></figure>
  </body></html>`;
  const page = await a.ctx.browser().newPage({ viewport: { width: 2600, height: 780 } });
  await page.setContent(html);
  await page.screenshot({ path: `${OUT}/${file}.png`, fullPage: true });
  await page.close();
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const clients = [];
  try {
    for (const name of ['Alpha', 'Bravo', 'Charlie']) {
      clients.push(await openClient(browser, name));
    }
    const [alpha, bravo, charlie] = clients;

    const allSeeEachOther = await waitFor(async () => {
      const snaps = await Promise.all(clients.map(snap));
      return snaps.every((s) => s.info && s.info.players === 3 && s.humans.length >= 3);
    }, 25000);
    let snaps = await Promise.all(clients.map(snap));
    check(
      'three clients join the same Realtime room and see each other',
      allSeeEachOther,
      snaps.map((s) => `${s.info?.room ? `room ${s.info.room}` : 'no room'} players=${s.info?.players} humans=${s.humans.length}`).join('; '),
    );

    const hosts = snaps.filter((s) => s.info?.hosting);
    check('exactly one host is elected', hosts.length === 1, `hosts=${hosts.length}`);
    check('oldest player (Alpha) is host', snaps[0].info?.hosting === true);

    let pcBefore;
    let pcAfter;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await Promise.all(clients.map(ensureAlive));
      await waitSeenAlive(clients);
      pcBefore = await Promise.all(clients.map(snap));
      await steerAll(clients, 3);
      pcAfter = await Promise.all(clients.map(snap));
      const stayedAlive = pcAfter.every((s, i) => s.phase === 'playing' && pcBefore[i].phase === 'playing');
      if (stayedAlive) break;
      console.log(`note: attempt ${attempt} - a client was eaten by a bot during the steering window (normal spawn risk); retrying`);
    }
    for (let i = 0; i < clients.length; i++) {
      const own = pcBefore[i].pc && pcAfter[i].pc
        ? Math.hypot(pcAfter[i].pc.x - pcBefore[i].pc.x, pcAfter[i].pc.y - pcBefore[i].pc.y)
        : 0;
      check(
        `${clients[i].name} moves own cell`,
        own > 120,
        `moved ${own.toFixed(0)} units; phase ${pcBefore[i].phase}->${pcAfter[i].phase}; cells ${pcBefore[i].cells.length}->${pcAfter[i].cells.length}`,
      );
    }
    for (let i = 0; i < clients.length; i++) {
      const seen = pcAfter[i].humans.filter((h) => h.id !== pcAfter[i].me);
      const moved = seen.map((h) => {
        const a = centroidOf(pcBefore[i], h.id);
        const b = centroidOf(pcAfter[i], h.id);
        return a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
      });
      check(
        `${clients[i].name} sees other players moving`,
        seen.length === 2 && moved.every((d) => d > 60),
        `moved=${moved.map((d) => d.toFixed(0)).join(',')}; seen=${seen
          .map((h) => `${h.name}#${h.id}:${h.alive ? 'alive' : 'dead'}:${pcAfter[i].cells.filter((c) => c.ownerId === h.id).length}cells`)
          .join(',')}`,
      );
    }

    await screenshotSideBySide(bravo, charlie, 'multiplayer-two-clients');

    const hostClient = clients.find((c) => c.name === 'Alpha');
    const preyClient = bravo;
    const hostSnap = await snap(hostClient);
    const preyOwnerId = ownerIdByName(hostSnap, preyClient.name);
    await Promise.all([ensureAlive(hostClient), ensureAlive(preyClient)]);
    const injected = await hostClient.page.evaluate((preyId) => {
      const w = window.__orbivore.game.world;
      const prey = w.cells.find((c) => c.ownerId === preyId);
      const eater = w.cells.find((c) => c.ownerId === w.localOwnerId);
      if (!prey || !eater) return false;
      w.cells = w.cells.filter((c) => c.ownerId !== preyId || c.id === prey.id);
      prey.mass = 15;
      eater.mass = 400;
      eater.x = prey.x;
      eater.y = prey.y;
      return true;
    }, preyOwnerId);
    check('eat setup: prey and eater both have cells on the host', injected);
    const preyDied = await waitFor(async () => {
      const s = await snap(preyClient);
      return s.phase === 'dead';
    }, 8000);
    check('one client can eat another (eaten client shows death screen)', preyDied);

    const leaderboardsAll = await Promise.all(
      clients.map(async (c) => {
        const s = await snap(c);
        return ['Alpha', 'Bravo', 'Charlie'].every((n) => s.leaders.some((l) => l.includes(n)));
      }),
    );
    check('leaderboard lists all players in the room on every client', leaderboardsAll.every(Boolean));

    const respawned = preyDied
      ? await bravo.page.click('#respawnBtn').then(() =>
          waitFor(async () => {
            const s = await snap(bravo);
            const me = s.humans.find((h) => h.id === s.me);
            return s.phase === 'playing' && me?.alive && s.pc;
          }, 8000),
        )
      : false;
    check('eaten player respawns through the host', respawned);

    await Promise.all(clients.map(ensureAlive));
    const beforeMigration = await Promise.all(clients.map(snap));
    const survivorsCellIds = new Set(beforeMigration[2].cells.map((c) => c.id));
    const charlieOwner = ownerIdByName(beforeMigration[2], 'Charlie');
    await alpha.ctx.close();
    const remaining = [bravo, charlie];
    const migrated = await waitFor(async () => {
      const s = await Promise.all(remaining.map(snap));
      return s.every((x) => x.info?.players === 2) && s.filter((x) => x.info?.hosting).length === 1;
    }, 15000);
    check('host migrates when the host tab closes', migrated);

    const newHost = await Promise.all(remaining.map(snap));
    const newHostIdx = newHost.findIndex((s) => s.info?.hosting);
    check('next-oldest player (Bravo) takes over', newHostIdx === 0, `new host=${remaining[newHostIdx]?.name}`);
    const hostCellIds = newHost[newHostIdx]?.cells.map((c) => c.id) ?? [];
    const kept = hostCellIds.filter((id) => survivorsCellIds.has(id)).length;
    check(
      'migration keeps the room state (no reset): existing cell ids survive on the new host',
      kept > 0,
      `kept=${kept} of ${survivorsCellIds.size} pre-migration cells`,
    );
    const charlieOwnerNow = ownerIdByName(newHost[newHostIdx], 'Charlie');
    check('remaining client keeps its owner id after migration', charlieOwnerNow === charlieOwner);
    check('food field survives migration', (newHost[newHostIdx]?.foodCount ?? 0) > 50, `food=${newHost[newHostIdx]?.foodCount}`);

    let postA;
    let postB;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await Promise.all(remaining.map(ensureAlive));
      await waitSeenAlive(remaining);
      postA = await Promise.all(remaining.map(snap));
      await steerAll(remaining, 2);
      postB = await Promise.all(remaining.map(snap));
      if (postA.every((s, i) => s.phase === 'playing' && postB[i].phase === 'playing')) break;
      console.log(`note: post-migration attempt ${attempt} - a client was eaten by a bot; retrying`);
    }
    const charlieMoved = (() => {
      const a = centroidOf(postA[1], charlieOwnerNow);
      const b = centroidOf(postB[1], charlieOwnerNow);
      return a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
    })();
    check('play continues on the new host', charlieMoved > 60, `Charlie moved ${charlieMoved.toFixed(0)} units`);
    check('new host tick keeps advancing', postB[newHostIdx].tick > postA[newHostIdx].tick);

    await screenshotSideBySide(bravo, charlie, 'multiplayer-after-migration');

    for (const c of clients) {
      if (c.errors.length) check(`${c.name} has no runtime errors`, false, c.errors.slice(0, 3).join(' | '));
      else check(`${c.name} has no runtime errors`, true);
    }
  } finally {
    for (const c of clients) await c.ctx.close().catch(() => {});
  }

  // Realtime unreachable: the game must fall back to solo with a notice.
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.routeWebSocket(/supabase\.co/, (ws) => ws.close());
  await page.goto(BASE, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__orbivore, null, { timeout: 15000 });
  await page.fill('#nickInput', 'Offline');
  const started = Date.now();
  await page.click('#playOnlineBtn');
  const fellBack = await waitFor(async () => {
    return page.evaluate(() => window.__orbivore.getPhase() === 'playing');
  }, 15000);
  const toastText = await page.evaluate(() => document.querySelector('#toast')?.textContent ?? '');
  check(
    'unreachable Realtime falls back to solo with a notice',
    fellBack && /unavailable/i.test(toastText),
    `after ${Date.now() - started}ms, toast="${toastText}"`,
  );
  await ctx.close();

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  fs.writeFileSync(`${OUT}/multiplayer-check.json`, JSON.stringify(results, null, 2));
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
