import { chromium } from 'playwright';
import fs from 'node:fs';

const BASE = process.env.ORBIVORE_URL ?? 'http://127.0.0.1:4173/orbivore/';
const OUT = '/opt/cursor/artifacts';
const GLITCH_RUNS = Number(process.env.GLITCH_RUNS ?? 10);
/** Shared pool is sticky; start probing past early rooms so checks hit a free lobby. */
const ROOM_START =
  Number(process.env.ORBIVORE_ROOM_START ?? 0) || 28 + (Math.floor(Date.now() / 1000) % 8);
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

async function openToLobby(browser, name, mode = 'ffa', prep = null) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  const client = { name, page, ctx, errors: [] };
  page.on('pageerror', (e) => client.errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') client.errors.push(`console: ${m.text()}`);
  });
  // Skip lower rooms that may be stuck in a prior playing match on the shared project.
  await page.addInitScript(() => { window.__ORBIVORE_ROOM_START__ = 30; });
  await page.goto(BASE, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__orbivore, null, { timeout: 15000 });
  await page.evaluate((n) => {
    window.__ORBIVORE_ROOM_START__ = n;
  }, ROOM_START);
  await page.fill('#nickInput', name);
  await page.evaluate((m) => window.__orbivore.setMode(m), mode);
  if (prep) await prep(page);
  await page.click('#playOnlineBtn');
  const ok = await waitFor(async () => page.evaluate(() => window.__orbivore.getPhase() === 'lobby'), 20000);
  if (!ok) throw new Error(`${name} did not reach lobby`);
  return client;
}

async function openLateJoin(browser, name) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  const client = { name, page, ctx, errors: [] };
  page.on('pageerror', (e) => client.errors.push(`pageerror: ${e.message}`));
  await page.addInitScript(() => { window.__ORBIVORE_ROOM_START__ = 30; });
  await page.goto(BASE, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__orbivore, null, { timeout: 15000 });
  await page.evaluate((n) => {
    window.__ORBIVORE_ROOM_START__ = n;
  }, ROOM_START);
  await page.fill('#nickInput', name);
  const t0 = Date.now();
  await page.click('#playOnlineBtn');
  const playing = await waitFor(async () => page.evaluate(() => window.__orbivore.getPhase() === 'playing'), 20000);
  const lobby = await page.evaluate(() => window.__orbivore.getPhase() === 'lobby');
  client.joinMs = Date.now() - t0;
  client.skippedLobby = playing && !lobby;
  if (!playing) throw new Error(`${name} late join did not enter the match`);
  return client;
}

async function lobbySnap(client) {
  return client.page.evaluate(() => {
    const o = window.__orbivore;
    const info = o.getLobby();
    const names = [...document.querySelectorAll('#lobbyList li')].map((li) =>
      li.textContent.replace(/\s+/g, ' ').trim(),
    );
    return {
      phase: o.getPhase(),
      room: o.game.roomInfo(),
      lobby: info,
      names,
      timer: document.querySelector('#lobbyTimer')?.textContent ?? '',
    };
  });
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
    console.log(
      `note: not every client saw every living human's cell within 5s: ${snaps
        .map(
          (s, i) =>
            `${clients[i].name}[${s.humans
              .map((h) => `${h.name}${h.alive ? '' : '(dead)'}:${s.cells.filter((c) => c.ownerId === h.id).length}`)
              .join(' ')}]`,
        )
        .join(' ')}`,
    );
  }
  return ok;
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

async function startMatchFromLobby(host) {
  await host.page.evaluate(() => window.__orbivore.startNow());
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const clients = [];
  let delta = null;
  try {
    for (const name of ['Alpha', 'Bravo', 'Charlie']) {
      clients.push(await openToLobby(browser, name));
    }
    const [alpha, bravo, charlie] = clients;

    const lobbyReady = await waitFor(async () => {
      const snaps = await Promise.all(clients.map(lobbySnap));
      return snaps.every((s) => s.phase === 'lobby' && s.lobby && s.lobby.players.length === 3);
    }, 15000);
    let lobbies = await Promise.all(clients.map(lobbySnap));
    check(
      'three clients share a lobby with three names listed',
      lobbyReady,
      lobbies.map((s) => `room=${s.room?.room} names=${s.names.join(',')}`).join('; '),
    );

    const starts = lobbies.map((s) => s.lobby?.startsAt ?? 0);
    const startsAligned = starts.every((t) => Math.abs(t - starts[0]) < 1500);
    check('lobby countdown start timestamp is shared', startsAligned, `startsAt=${starts.join(',')}`);

    const remainings = lobbies.map((s) => s.lobby?.remainingMs ?? -1);
    const remainClose = remainings.every((r) => Math.abs(r - remainings[0]) < 2000) && remainings[0] > 1000;
    check(
      'lobby countdown remaining time matches across clients',
      remainClose,
      `remainingMs=${remainings.join(',')}`,
    );

    const listed = lobbies.every((s) =>
      ['Alpha', 'Bravo', 'Charlie'].every((n) => s.names.some((x) => x.includes(n))),
    );
    check('lobby lists every waiting nickname', listed);

    await screenshotSideBySide(alpha, bravo, 'lobby-two-clients');

    // Early start via Start now (any player may press; Alpha presses).
    await startMatchFromLobby(alpha);
    const started = await waitFor(async () => {
      const snaps = await Promise.all(clients.map(snap));
      return snaps.every((s) => s.phase === 'playing' && s.humans.length >= 3);
    }, 12000);
    check('Start now begins the match for every client', started);

    let snaps = await Promise.all(clients.map(snap));
    const hosts = snaps.filter((s) => s.info?.hosting);
    check('exactly one host is elected', hosts.length === 1, `hosts=${hosts.length}`);
    check('oldest player (Alpha) is host', snaps[0].info?.hosting === true);

    // Others appear quickly after join is covered by the late-join test below;
    // also assert current peers already see each other within 1s of match start.
    const peerVisible = await waitFor(async () => {
      const s = await Promise.all(clients.map(snap));
      return s.every((x) => x.humans.filter((h) => h.alive).every((h) => x.cells.some((c) => c.ownerId === h.id)));
    }, 1000);
    check('after match start, every client sees every living human within ~1s', peerVisible);

    // Late join into a running match skips the lobby.
    delta = await openLateJoin(browser, 'Delta');
    clients.push(delta);
    check('late joiner skips the lobby and drops into the match', delta.skippedLobby, `joinMs=${delta.joinMs}`);

    const deltaSeesPeers = await waitFor(async () => {
      const s = await snap(delta);
      const names = new Set(s.humans.map((h) => h.name));
      const cellsOk = s.humans
        .filter((h) => h.alive && h.name !== 'Delta')
        .every((h) => s.cells.some((c) => c.ownerId === h.id));
      return names.has('Alpha') && names.has('Bravo') && names.has('Charlie') && cellsOk;
    }, 1000);
    const deltaSnap = await snap(delta);
    check(
      'late joiner sees other humans within ~1s',
      deltaSeesPeers,
      `humans=${deltaSnap.humans.map((h) => h.name).join(',')} cells=${deltaSnap.cells.length}`,
    );

    // Movement / visibility (glitch stress later).
    const active = [alpha, bravo, charlie];
    let pcBefore;
    let pcAfter;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await Promise.all(active.map(ensureAlive));
      await waitSeenAlive(active);
      pcBefore = await Promise.all(active.map(snap));
      await steerAll(active, 3);
      pcAfter = await Promise.all(active.map(snap));
      const stayedAlive = pcAfter.every((s, i) => s.phase === 'playing' && pcBefore[i].phase === 'playing');
      if (stayedAlive) break;
      console.log(`note: attempt ${attempt} - a client was eaten by a bot during the steering window; retrying`);
    }
    for (let i = 0; i < active.length; i++) {
      const own =
        pcBefore[i].pc && pcAfter[i].pc
          ? Math.hypot(pcAfter[i].pc.x - pcBefore[i].pc.x, pcAfter[i].pc.y - pcBefore[i].pc.y)
          : 0;
      check(`${active[i].name} moves own cell`, own > 120, `moved ${own.toFixed(0)} units`);
    }
    for (let i = 0; i < active.length; i++) {
      const seen = pcAfter[i].humans.filter((h) => h.id !== pcAfter[i].me && ['Alpha', 'Bravo', 'Charlie'].includes(h.name));
      const moved = seen.map((h) => {
        const a = centroidOf(pcBefore[i], h.id);
        const b = centroidOf(pcAfter[i], h.id);
        return a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
      });
      check(
        `${active[i].name} sees other original players moving`,
        seen.length === 2 && moved.every((d) => d > 60),
        `moved=${moved.map((d) => d.toFixed(0)).join(',')}`,
      );
    }

    await screenshotSideBySide(bravo, charlie, 'multiplayer-two-clients');

    // Departed player disappears promptly on every remaining client.
    const beforeLeave = await Promise.all(clients.map(snap));
    const deltaOwner = ownerIdByName(beforeLeave[beforeLeave.length - 1], 'Delta');
    await delta.ctx.close();
    const stillOpen = [alpha, bravo, charlie];
    const gone = await waitFor(async () => {
      const s = await Promise.all(stillOpen.map(snap));
      return s.every(
        (x) =>
          x.info?.players === 3 &&
          !x.humans.some((h) => h.name === 'Delta') &&
          !x.cells.some((c) => c.ownerId === deltaOwner),
      );
    }, 5000);
    const goneDetail = await Promise.all(stillOpen.map(async (c) => {
      const s = await snap(c);
      return `${c.name}:players=${s.info?.players},hasDelta=${s.humans.some((h) => h.name === 'Delta')}`;
    }));
    check('departed player disappears promptly on every client', gone, goneDetail.join('; '));

    // Eat / respawn
    await Promise.all(stillOpen.map(ensureAlive));
    const hostClient = alpha;
    const preyClient = bravo;
    const hostSnap = await snap(hostClient);
    const preyOwnerId = ownerIdByName(hostSnap, preyClient.name);
    const injected = await hostClient.page.evaluate((preyId) => {
      const w = window.__orbivore.game.world;
      const prey = w.cells.find((c) => c.ownerId === preyId);
      const eater = w.cells.find((c) => c.ownerId === w.localOwnerId);
      if (!prey || !eater) return false;
      w.cells = w.cells.filter((c) => c.ownerId !== preyId || c.id === prey.id);
      prey.mass = 15;
      prey.spawnProtect = 0;
      eater.mass = 400;
      eater.spawnProtect = 0;
      eater.x = prey.x;
      eater.y = prey.y;
      return true;
    }, preyOwnerId);
    check('eat setup: prey and eater both have cells on the host', injected);
    const preyDied = await waitFor(async () => (await snap(preyClient)).phase === 'dead', 8000);
    check('one client can eat another (eaten client shows death screen)', preyDied);

    const leaderboardsAll = await Promise.all(
      stillOpen.map(async (c) => {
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

    await Promise.all(stillOpen.map(ensureAlive));
    const beforeMigration = await Promise.all(stillOpen.map(snap));
    const survivorsCellIds = new Set(beforeMigration[2].cells.map((c) => c.id));
    const charlieOwner = ownerIdByName(beforeMigration[2], 'Charlie');
    await alpha.ctx.close();
    const remaining = [bravo, charlie];
    const migrated = await waitFor(async () => {
      const s = await Promise.all(remaining.map(snap));
      return s.every((x) => x.info?.players === 2) && s.filter((x) => x.info?.hosting).length === 1;
    }, 15000);
    check('host migrates when the host tab closes', migrated);

    // Alpha must be gone after migration on every remaining client.
    const alphaGone = await waitFor(async () => {
      const s = await Promise.all(remaining.map(snap));
      return s.every((x) => !x.humans.some((h) => h.name === 'Alpha'));
    }, 2000);
    check('departed host disappears promptly after migration', alphaGone);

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

    for (const c of [bravo, charlie]) {
      if (c.errors.length) check(`${c.name} has no runtime errors`, false, c.errors.slice(0, 3).join(' | '));
      else check(`${c.name} has no runtime errors`, true);
    }
  } finally {
    for (const c of clients) await c.ctx.close().catch(() => {});
  }

  // Lobby timer start (shortened) without Start now.
  {
    const a = await openToLobby(browser, 'TimerA');
    const b = await openToLobby(browser, 'TimerB');
    try {
      await a.page.evaluate(() => window.__orbivore.shortenLobby(2500));
      const started = await waitFor(async () => {
        const sa = await a.page.evaluate(() => window.__orbivore.getPhase());
        const sb = await b.page.evaluate(() => window.__orbivore.getPhase());
        return sa === 'playing' && sb === 'playing';
      }, 10000);
      check('shortened lobby timer starts the match without Start now', started);
    } finally {
      await a.ctx.close().catch(() => {});
      await b.ctx.close().catch(() => {});
    }
  }

  // Teams mode: separate room pool, balanced seats, no teammate eating, team HUD.
  {
    const red = await openToLobby(browser, 'TeamRed', 'teams');
    const blue = await openToLobby(browser, 'TeamBlue', 'teams');
    try {
      await waitFor(async () => {
        const snaps = await Promise.all([lobbySnap(red), lobbySnap(blue)]);
        return snaps.every((s) => s.lobby && s.lobby.players.length === 2 && s.lobby.mode === 'teams');
      }, 12000);
      const lobbies = await Promise.all([lobbySnap(red), lobbySnap(blue)]);
      check(
        'team lobby reports teams mode',
        lobbies.every((s) => s.lobby?.mode === 'teams'),
        lobbies.map((s) => s.lobby?.mode).join(','),
      );
      const seats = lobbies[0].lobby.players.map((p) => p.team);
      check(
        'team lobby auto-balances humans onto Red and Blue',
        seats.includes(0) && seats.includes(1),
        `teams=${seats.join(',')}`,
      );
      const tags = await red.page.evaluate(() =>
        [...document.querySelectorAll('#lobbyList .team-tag')].map((el) => el.textContent.trim()),
      );
      check('team lobby shows Red/Blue tags', tags.includes('Red') && tags.includes('Blue'), tags.join(','));

      await startMatchFromLobby(red);
      const started = await waitFor(async () => {
        const phases = await Promise.all([
          red.page.evaluate(() => window.__orbivore.getPhase()),
          blue.page.evaluate(() => window.__orbivore.getPhase()),
        ]);
        return phases.every((p) => p === 'playing');
      }, 12000);
      check('team match starts for both clients', started);

      await sleep(800);
      const teamState = await red.page.evaluate(() => {
        const w = window.__orbivore.game.world;
        const humans = w.owners.filter((o) => o.isPlayer);
        const teams = humans.map((o) => o.team);
        const totals = window.__orbivore.getTeamTotals();
        const hud = [...document.querySelectorAll('#leaderList li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim());
        return { teams, totals, hud, mode: w.mode };
      });
      check('team match world mode is teams', teamState.mode === 'teams');
      check(
        'team match assigns both team colors',
        teamState.teams.includes(0) && teamState.teams.includes(1),
        `teams=${teamState.teams.join(',')}`,
      );
      check(
        'team HUD shows two rows with percents',
        teamState.hud.length === 2 && teamState.hud.every((row) => /%/.test(row)),
        teamState.hud.join(' | '),
      );

      // Force same-team eat attempt on the host sim (authoritative).
      const hostClient = (await red.page.evaluate(() => !!window.__orbivore.game.roomInfo()?.hosting))
        ? red
        : blue;
      const teammateSafe = await hostClient.page.evaluate(() => {
        const w = window.__orbivore.game.world;
        if (!w || w.mode !== 'teams') return { ok: false, reason: 'no world' };
        const humans = w.owners.filter((o) => o.isPlayer && w.cells.some((c) => c.ownerId === o.id));
        if (humans.length < 2) return { ok: false, reason: `need 2 living humans got ${humans.length}` };
        const eaterOwner = humans[0];
        const preyOwner = humans[1];
        // Temporarily same-team so the eat rule under test is the only difference from FFA.
        w.assignTeam(preyOwner.id, eaterOwner.team);
        const eater = w.cells.find((c) => c.ownerId === eaterOwner.id);
        const prey = w.cells.find((c) => c.ownerId === preyOwner.id);
        if (!eater || !prey) return { ok: false, reason: 'missing cells' };
        const beforePrey = prey.mass;
        const preyId = prey.id;
        eater.mass = Math.max(eater.mass, beforePrey * 3 + 40);
        eater.spawnProtect = 0;
        prey.spawnProtect = 0;
        prey.x = eater.x;
        prey.y = eater.y;
        for (let i = 0; i < 8; i++) w.step(new Map());
        const still = w.cells.some((c) => c.id === preyId);
        return { ok: still, beforePrey, still, eaterMass: eater.mass, team: eaterOwner.team };
      });
      check(
        'teammates cannot eat each other',
        teammateSafe.ok === true,
        JSON.stringify(teammateSafe),
      );

      await red.page.screenshot({ path: `${OUT}/teams-match.png`, fullPage: true });
    } finally {
      await red.ctx.close().catch(() => {});
      await blue.ctx.close().catch(() => {});
    }
  }

  // Offline teams vs bots (solo Team toggle).
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await ctx.newPage();
    await page.goto(BASE, { waitUntil: 'load' });
    await page.waitForFunction(() => !!window.__orbivore, null, { timeout: 15000 });
    await page.fill('#nickInput', 'SoloTeam');
    await page.evaluate(() => window.__orbivore.setMode('teams'));
    await page.click('#playBtn');
    const ok = await waitFor(async () => page.evaluate(() => window.__orbivore.getPhase() === 'playing'), 8000);
    await waitFor(
      async () =>
        page.evaluate(() => document.querySelectorAll('#leaderList li').length === 2),
      5000,
    );
    const state = await page.evaluate(() => {
      const w = window.__orbivore.game.world;
      const teams = [...new Set(w.owners.map((o) => o.team))];
      const hud = [...document.querySelectorAll('#leaderList li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim());
      return { mode: w.mode, teams, hud, bots: w.owners.filter((o) => !o.isPlayer).length };
    });
    check('solo Team mode starts a teams arena', ok && state.mode === 'teams', JSON.stringify(state));
    check(
      'solo Team mode fills both colors with bots',
      state.teams.includes(0) && state.teams.includes(1) && state.bots > 0,
      JSON.stringify(state),
    );
    check('solo Team HUD is the two-team board', state.hud.length === 2 && state.hud.every((r) => /%/.test(r)), state.hud.join(' | '));
    await page.screenshot({ path: `${OUT}/teams-solo.png`, fullPage: true });
    await ctx.close();
  }

  // Arena pace: bigger map, scaled pellets, spawn protect, hotspots, minimap.
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await ctx.newPage();
    await page.goto(BASE, { waitUntil: 'load' });
    await page.waitForFunction(() => !!window.__orbivore, null, { timeout: 15000 });
    await page.fill('#nickInput', 'Pace');
    await page.click('#playBtn');
    const ok = await waitFor(async () => page.evaluate(() => window.__orbivore.getPhase() === 'playing'), 8000);
    const stats = await page.evaluate(() => window.__orbivore.getArenaStats());
    const area = (stats?.width ?? 0) * (stats?.height ?? 0);
    check('solo pace match starts', ok);
    check(
      'arena is ~2–3× prior area (≥ 2.2× of 5200²)',
      area >= 5200 * 5200 * 2.2,
      `area=${area} size=${stats?.width}x${stats?.height}`,
    );
    check(
      'pellet budget scales with arena',
      (stats?.config?.foodBudget ?? 0) >= 3500 && (stats?.food ?? 0) >= 3000,
      `budget=${stats?.config?.foodBudget} live=${stats?.food}`,
    );
    const pellets = await page.evaluate(() => {
      const g = window.__orbivore.game;
      const w = g.world;
      const zoom = g.renderer.camera.zoom;
      const halfW = 1280 / zoom / 2;
      const halfH = 720 / zoom / 2;
      const counts = [];
      for (let i = 0; i < 200; i++) {
        const x = halfW + Math.random() * (w.width - 2 * halfW);
        const y = halfH + Math.random() * (w.height - 2 * halfH);
        counts.push(w.food.filter((f) => Math.abs(f.x - x) <= halfW && Math.abs(f.y - y) <= halfH).length);
      }
      counts.sort((a, b) => a - b);
      return { p10: counts[20], median: counts[100] };
    });
    check(
      'normal view shows ≥25 pellets (p10 across 200 viewport positions)',
      pellets.p10 >= 25,
      `p10=${pellets.p10} median=${pellets.median}`,
    );
    check(
      'base speed is slower than the old 760',
      (stats?.config?.baseSpeed ?? 999) <= 660,
      `baseSpeed=${stats?.config?.baseSpeed}`,
    );
    check(
      'spawn protection is active on a fresh player',
      (stats?.protect ?? 0) > 1.5,
      `protect=${stats?.protect}`,
    );
    check(
      'ink burs and pellet hotspots exist',
      (stats?.viruses ?? 0) >= 20 && (stats?.hotspots ?? 0) >= 3,
      `viruses=${stats?.viruses} hotspots=${stats?.hotspots}`,
    );
    await page.screenshot({ path: `${OUT}/arena-pace.png`, fullPage: true });
    // Zoom out a bit by parking near an ink bur for a second screenshot.
    await page.evaluate(() => {
      const w = window.__orbivore.game.world;
      const bur = w.viruses[0];
      const pcs = w.playerCells();
      if (bur && pcs[0]) {
        pcs[0].x = bur.x - 220;
        pcs[0].y = bur.y;
        pcs[0].spawnProtect = 0;
        pcs[0].mass = 140;
        pcs[0].displayMass = 140;
      }
    });
    await sleep(400);
    await page.screenshot({ path: `${OUT}/arena-bur-hotspot.png`, fullPage: true });
    await ctx.close();
  }

  // Arena reachability: drive a cell to all four corners and require pellets in every grid cell.
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await ctx.newPage();
    await page.goto(BASE, { waitUntil: 'load' });
    await page.waitForFunction(() => !!window.__orbivore, null, { timeout: 15000 });
    await page.fill('#nickInput', 'Corners');
    await page.click('#playBtn');
    const soloOk = await waitFor(async () => page.evaluate(() => window.__orbivore.getPhase() === 'playing'), 8000);
    check('solo corner-drive match starts', soloOk);
    const solo = await page.evaluate(() => {
      const w = window.__orbivore.game.world;
      const cell = w.playerCells()[0];
      const corners = [
        [180, 180, 'tl'],
        [w.width - 180, 180, 'tr'],
        [180, w.height - 180, 'bl'],
        [w.width - 180, w.height - 180, 'br'],
      ];
      const reached = [];
      for (const [x, y, label] of corners) {
        cell.x = x;
        cell.y = y;
        cell.vx = 0;
        cell.vy = 0;
        cell.spawnProtect = 99;
        for (let i = 0; i < 4; i++) w.step(new Map());
        const c = w.playerCells()[0];
        reached.push({
          label,
          x: Math.round(c.x),
          y: Math.round(c.y),
          ok: Math.abs(c.x - x) < 40 && Math.abs(c.y - y) < 40,
        });
      }
      const bins = Array.from({ length: 16 }, () => 0);
      for (const f of w.food) {
        const bx = Math.min(3, Math.max(0, Math.floor((f.x / w.width) * 4)));
        const by = Math.min(3, Math.max(0, Math.floor((f.y / w.height) * 4)));
        bins[by * 4 + bx] += 1;
      }
      return {
        width: w.width,
        height: w.height,
        food: w.food.length,
        bins,
        reached,
        minBin: Math.min(...bins),
      };
    });
    check(
      'solo arena is the 8200 map',
      solo.width >= 8000 && solo.height >= 8000,
      `${solo.width}x${solo.height}`,
    );
    check(
      'solo cell reaches all four corners',
      solo.reached.every((r) => r.ok),
      JSON.stringify(solo.reached),
    );
    check(
      'solo pellets populate every 4×4 grid cell',
      solo.minBin >= 80 && solo.food >= 3500,
      `minBin=${solo.minBin} food=${solo.food} bins=${solo.bins.join(',')}`,
    );
    // Park in the far corner and capture the minimap proving the view is not stuck mid-map.
    await page.evaluate(() => {
      const w = window.__orbivore.game.world;
      const c = w.playerCells()[0];
      c.x = w.width - 220;
      c.y = w.height - 220;
      c.vx = 0;
      c.vy = 0;
      c.spawnProtect = 99;
      const cam = window.__orbivore.game.renderer.camera;
      cam.snap(c.x, c.y, c.mass, 1280, 720);
    });
    await sleep(300);
    await page.screenshot({ path: `${OUT}/arena-corner-minimap.png`, fullPage: true });
    await ctx.close();

    // Online: host sim must also reach corners; guest must see pellets near each corner via AOI.
    const host = await openToLobby(browser, 'CornerHost');
    const guest = await openToLobby(browser, 'CornerGuest');
    try {
      await waitFor(async () => {
        const snaps = await Promise.all([lobbySnap(host), lobbySnap(guest)]);
        return snaps.every((s) => s.lobby && s.lobby.players.length >= 2);
      }, 12000);
      await startMatchFromLobby(host);
      await waitFor(async () => {
        const snaps = await Promise.all([snap(host), snap(guest)]);
        return snaps.every((s) => s.phase === 'playing');
      }, 15000);
      await sleep(800);
      const hostPage = (await host.page.evaluate(() => !!window.__orbivore.game.roomInfo()?.hosting))
        ? host.page
        : guest.page;
      const guestPage = hostPage === host.page ? guest.page : host.page;
      const online = await hostPage.evaluate(() => {
        const w = window.__orbivore.game.world;
        const me =
          w.owners.find((o) => o.isPlayer && o.id === w.localOwnerId) ||
          w.owners.find((o) => o.isPlayer);
        const cell = w.cells.find((c) => c.ownerId === me.id);
        const corners = [
          [200, 200, 'tl'],
          [w.width - 200, 200, 'tr'],
          [200, w.height - 200, 'bl'],
          [w.width - 200, w.height - 200, 'br'],
        ];
        const reached = [];
        for (const [x, y, label] of corners) {
          cell.x = x;
          cell.y = y;
          cell.vx = 0;
          cell.vy = 0;
          cell.spawnProtect = 99;
          for (let i = 0; i < 8; i++) w.step(new Map());
          reached.push({
            label,
            x: Math.round(cell.x),
            y: Math.round(cell.y),
            ok: Math.abs(cell.x - x) < 40 && Math.abs(cell.y - y) < 40,
            near: w.food.filter((f) => Math.hypot(f.x - x, f.y - y) < 1800).length,
          });
        }
        const bins = Array.from({ length: 16 }, () => 0);
        for (const f of w.food) {
          const bx = Math.min(3, Math.max(0, Math.floor((f.x / w.width) * 4)));
          const by = Math.min(3, Math.max(0, Math.floor((f.y / w.height) * 4)));
          bins[by * 4 + bx] += 1;
        }
        return {
          width: w.width,
          food: w.food.length,
          bins,
          minBin: Math.min(...bins),
          reached,
        };
      });
      const guestView = await guestPage.evaluate(() => ({
        width: window.__orbivore.game.world?.width ?? 0,
        food: window.__orbivore.game.world?.food?.length ?? 0,
      }));
      const guestCornerFood = [];
      for (const [x, y, label] of [
        [200, 200, 'tl'],
        [8000, 200, 'tr'],
        [200, 8000, 'bl'],
        [8000, 8000, 'br'],
      ]) {
        await hostPage.evaluate(
          ({ x, y }) => {
            const w = window.__orbivore.game.world;
            const me =
              w.owners.find((o) => o.isPlayer && o.id === w.localOwnerId) ||
              w.owners.find((o) => o.isPlayer);
            const cell = w.cells.find((c) => c.ownerId === me.id);
            cell.x = x;
            cell.y = y;
            cell.vx = 0;
            cell.vy = 0;
            cell.spawnProtect = 99;
            window.__orbivore.forceSnapshot?.();
          },
          { x, y },
        );
        await sleep(500);
        const near = await guestPage.evaluate(
          ({ x, y }) => {
            const w = window.__orbivore.game.world;
            return w.food.filter((f) => Math.hypot(f.x - x, f.y - y) < 1800).length;
          },
          { x, y },
        );
        guestCornerFood.push({ label, near });
      }
      check(
        'online host arena is the 8200 map with full pellet field',
        online.width >= 8000 && online.food >= 3500 && online.minBin >= 80,
        `w=${online.width} food=${online.food} minBin=${online.minBin}`,
      );
      check(
        'online host cell reaches all four corners',
        online.reached.every((r) => r.ok),
        JSON.stringify(online.reached),
      );
      check(
        'online guest receives host arena size',
        guestView.width >= 8000,
        `guestWidth=${guestView.width} guestFood=${guestView.food}`,
      );
      check(
        'online guest sees pellets near every corner after host travels',
        guestCornerFood.every((c) => c.near >= 40),
        JSON.stringify(guestCornerFood),
      );
    } finally {
      await host.ctx.close().catch(() => {});
      await guest.ctx.close().catch(() => {});
    }
  }

  // Off-screen arrows: a second client parked far away should produce an edge arrow
  // on the host view that points the right way.
  {
    const alpha = await openToLobby(browser, 'ArrowHost');
    const bravo = await openToLobby(browser, 'ArrowGuest');
    try {
      await waitFor(async () => {
        const snaps = await Promise.all([lobbySnap(alpha), lobbySnap(bravo)]);
        return snaps.every((s) => s.lobby && s.lobby.players.length >= 2);
      }, 12000);
      await startMatchFromLobby(alpha);
      await waitFor(async () => {
        const snaps = await Promise.all([snap(alpha), snap(bravo)]);
        return snaps.every((s) => s.phase === 'playing');
      }, 15000);
      await sleep(600);
      const hostPage = (await alpha.page.evaluate(() => !!window.__orbivore.game.roomInfo()?.hosting))
        ? alpha.page
        : bravo.page;
      const guestPage = hostPage === alpha.page ? bravo.page : alpha.page;

      // Park host mid-map; put the guest just off the right edge (closer than most bots).
      // Sweep other cells far away so the guest arrow isn't crowded out of the top-8.
      const placed = await hostPage.evaluate(() => {
        const w = window.__orbivore.game.world;
        const me =
          w.owners.find((o) => o.isPlayer && o.id === w.localOwnerId) ||
          w.owners.find((o) => o.isPlayer);
        const other = w.owners.find((o) => o.isPlayer && o.id !== me.id);
        const cell = w.cells.find((c) => c.ownerId === me.id);
        cell.x = 3200;
        cell.y = 4100;
        cell.vx = 0;
        cell.vy = 0;
        cell.spawnProtect = 99;
        let guestId = other?.id ?? -1;
        for (const c of w.cells) {
          if (c.ownerId === me.id) continue;
          if (other && c.ownerId === other.id) {
            c.x = 4600;
            c.y = 4100;
            c.vx = 0;
            c.vy = 0;
            c.spawnProtect = 99;
          } else {
            c.x = 200;
            c.y = 200;
            c.vx = 0;
            c.vy = 0;
          }
        }
        window.__orbivore.game.renderer.camera.snap(cell.x, cell.y, cell.mass, 1280, 720);
        window.__orbivore.forceSnapshot?.();
        return { guestId, guestName: other?.name ?? null, hostX: cell.x };
      });
      await sleep(700);
      for (let i = 0; i < 10; i++) {
        await hostPage.evaluate(() => {
          const g = window.__orbivore.game;
          g.renderer.update(g.world, 1 / 30);
          g.renderer.draw(g.world);
        });
        await sleep(32);
      }
      const arrow = await hostPage.evaluate((guestId) => {
        const arrows = window.__orbivore.getOffscreenArrows?.() ?? [];
        const guest =
          arrows.find((a) => a.ownerId === guestId) ||
          arrows.find((a) => /ArrowGuest/i.test(a.name)) ||
          arrows.find((a) => !a.isBot);
        return {
          count: arrows.length,
          guestId,
          guest: guest
            ? {
                ownerId: guest.ownerId,
                name: guest.name,
                sx: Math.round(guest.sx),
                sy: Math.round(guest.sy),
                dirX: +guest.dirX.toFixed(2),
                dirY: +guest.dirY.toFixed(2),
                alpha: +guest.alpha.toFixed(2),
              }
            : null,
          names: arrows.map((a) => a.name),
        };
      }, placed.guestId);
      check(
        'off-screen arrow appears for a far second client',
        !!arrow.guest && arrow.guest.alpha > 0.1,
        JSON.stringify({ placed, arrow }),
      );
      check(
        'off-screen arrow points toward the far client (rightward)',
        !!arrow.guest && arrow.guest.dirX > 0.55 && Math.abs(arrow.guest.dirY) < 0.45,
        JSON.stringify(arrow.guest),
      );
      await hostPage.screenshot({ path: `${OUT}/offscreen-arrows.png`, fullPage: true });

      const HUD_SEL =
        '.hud .leaderboard, .hud .mass-chip, .hud .room-chip, .hud .fps-chip, .hud .mute-btn, .touch-btn, .joy-zone';
      const hudLayout = (page) =>
        page.evaluate(() => {
          const pick = (sel) => {
            const el = document.querySelector(sel);
            if (!el || el.closest('[hidden]')) return null;
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height) return null;
            return { x0: r.left, y0: r.top, x1: r.right, y1: r.bottom };
          };
          return {
            mute: pick('#muteBtn'),
            room: pick('#roomChip'),
            board: pick('#leaderboard'),
            vw: window.innerWidth,
            vh: window.innerHeight,
          };
        });
      const overlaps = (a, b) => !!a && !!b && a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
      const inView = (r, vw, vh) => !!r && r.x0 >= 0 && r.y0 >= 0 && r.x1 <= vw && r.y1 <= vh;
      const checkLayout = (label, L) => {
        check(
          `${label}: Sound Off button does not overlap the Online chip`,
          !!L.room && !overlaps(L.mute, L.room),
          JSON.stringify({ mute: L.mute, room: L.room }),
        );
        check(
          `${label}: top-left HUD clears the leaderboard`,
          !overlaps(L.mute, L.board) && !overlaps(L.room, L.board),
          JSON.stringify({ mute: L.mute, room: L.room, board: L.board }),
        );
        check(
          `${label}: top-left HUD stays on screen`,
          inView(L.mute, L.vw, L.vh) && inView(L.room, L.vw, L.vh),
          `${L.vw}x${L.vh}`,
        );
      };

      checkLayout('desktop 1280x720', await hudLayout(hostPage));

      const arrowsOnHud = await hostPage.evaluate((sel) => {
        const canvas = document.querySelector('#game').getBoundingClientRect();
        const rects = [...document.querySelectorAll(sel)]
          .map((el) => el.getBoundingClientRect())
          .filter((r) => r.width > 0 && r.height > 0)
          .map((r) => ({ x0: r.left, y0: r.top, x1: r.right, y1: r.bottom }));
        const mapSize = Math.min(148, canvas.width * 0.22);
        rects.push({ x0: canvas.left + 14, y0: canvas.bottom - mapSize - 74, x1: canvas.left + 14 + mapSize, y1: canvas.bottom - 74 });
        const arrows = window.__orbivore.getOffscreenArrows?.() ?? [];
        const hits = arrows.filter((a) => {
          const x = canvas.left + a.sx;
          const y = canvas.top + a.sy;
          return rects.some((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1);
        });
        return { count: arrows.length, hits: hits.map((h) => h.name) };
      }, HUD_SEL);
      check(
        'off-screen arrow tips stay clear of HUD panels and the minimap',
        arrowsOnHud.hits.length === 0,
        JSON.stringify(arrowsOnHud),
      );

      await hostPage.setViewportSize({ width: 390, height: 844 });
      await sleep(600);
      checkLayout('mobile 390x844', await hudLayout(hostPage));
      await hostPage.screenshot({ path: `${OUT}/hud-mobile.png`, fullPage: true });
      await hostPage.setViewportSize({ width: 1280, height: 720 });
      await sleep(300);
      void guestPage;
    } finally {
      await alpha.ctx.close().catch(() => {});
      await bravo.ctx.close().catch(() => {});
    }
  }

  // Power-up shop: wallet persistence, buy/equip UI, solo activation, shield/rewind/head start.
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    const ready = () => page.waitForFunction(() => !!window.__orbivore, null, { timeout: 15000 });
    const wallet = () => page.evaluate(() => window.__orbivore.getWallet());
    const powers = () => page.evaluate(() => window.__orbivore.getPowers());
    await page.goto(BASE, { waitUntil: 'load' });
    await ready();
    await page.evaluate(() =>
      window.__orbivore.setWallet({
        crumbs: 600,
        charges: { dash: 0, magnet: 0, shield: 0, headstart: 0, ghost: 0, gulp: 0, rewind: 0 },
        equipped: [null, null],
      }),
    );
    await page.reload({ waitUntil: 'load' });
    await ready();
    const seeded = await wallet();
    check('crumb wallet seeds and survives reload', seeded.crumbs === 600, `crumbs=${seeded.crumbs}`);
    const menuCrumbs = await page.evaluate(() => document.querySelector('#menuCrumbs')?.textContent?.trim());
    check('menu shows the crumb balance', menuCrumbs === '600', `menu="${menuCrumbs}"`);

    await page.click('#shopBtn');
    const shopOpen = await waitFor(
      () => page.evaluate(() => !document.querySelector('#shopScreen').hidden && document.querySelector('#menuScreen').hidden),
      3000,
    );
    const listing = await page.evaluate(() =>
      [...document.querySelectorAll('#shopList .shop-item')].map((li) => ({
        id: li.dataset.power,
        svg: !!li.querySelector('.item-ico svg path, .item-ico svg circle, .item-ico svg ellipse'),
      })),
    );
    check(
      'shop opens from the menu and lists all seven powers with SVG icons',
      shopOpen && listing.length === 7 && listing.every((l) => l.svg),
      listing.map((l) => l.id).join(','),
    );
    for (const id of ['dash', 'shield', 'rewind']) await page.click(`[data-buy="${id}"]`);
    // Buys auto-fill empty slots (dash→1, shield→2); then move rewind in and shield back via the equip toggles.
    await page.click('[data-equip="rewind"][data-slot="1"]');
    await page.click('[data-equip="shield"][data-slot="1"]');
    await page.evaluate(() => {
      document.querySelector('#shopList').scrollTop = 0;
    });
    await sleep(500);
    await page.screenshot({ path: `${OUT}/shop-menu.png`, fullPage: true });
    const bought = await wallet();
    check(
      'buying spends crumbs and adds charges',
      bought.crumbs === 600 - 28 - 55 - 70 && bought.charges.dash === 1 && bought.charges.shield === 1 && bought.charges.rewind === 1,
      JSON.stringify(bought),
    );
    check('equip slots 1/2 hold Dash and Bubble Shield', bought.equipped[0] === 'dash' && bought.equipped[1] === 'shield', JSON.stringify(bought.equipped));
    await page.reload({ waitUntil: 'load' });
    await ready();
    const reloaded = await wallet();
    check(
      'purchases and loadout persist across reload',
      reloaded.crumbs === bought.crumbs && reloaded.equipped.join() === 'dash,shield' && reloaded.charges.rewind === 1,
      JSON.stringify(reloaded),
    );

    await page.fill('#nickInput', 'Shopper');
    await page.click('#playBtn');
    await waitFor(() => page.evaluate(() => window.__orbivore.getPhase() === 'playing'), 8000);
    await sleep(300);
    const hudShown = await page.evaluate(() => {
      const hud = document.querySelector('#powerHud');
      return !hud.hidden && document.querySelectorAll('#powerHud .power-slot .p-ico svg').length === 2;
    });
    check('in-match power HUD shows both equipped slots', hudShown);
    const loadout = await powers();
    check(
      'solo match starts with the equipped loadout',
      loadout?.loadout?.join() === 'dash,shield' && loadout.charges.join() === '1,1',
      JSON.stringify(loadout),
    );

    const speedOf = () =>
      page.evaluate(() => {
        const o = window.__orbivore;
        const pc = o.game.world.playerCentroid();
        o.aimAt(pc.x + 700, pc.y);
        const c = o.game.world.playerCells()[0];
        return c ? Math.hypot(c.vx, c.vy) : 0;
      });
    await speedOf();
    await sleep(400);
    const cruise = await speedOf();
    await page.keyboard.press('Digit1');
    await sleep(160);
    const dashSpeed = await speedOf();
    const afterDash = await powers();
    check(
      'key 1 fires Dash: timer runs and speed jumps',
      afterDash.dash > 0 && dashSpeed > cruise * 1.6,
      `dashT=${afterDash.dash?.toFixed(2)} cruise=${cruise.toFixed(0)} dash=${dashSpeed.toFixed(0)}`,
    );
    check(
      'Dash spends the match charge, starts cooldown, and consumes a wallet charge',
      afterDash.charges[0] === 0 && afterDash.cooldown[0] > 3 && (await wallet()).charges.dash === 0,
      JSON.stringify({ charges: afterDash.charges, cd: afterDash.cooldown }),
    );
    await page.keyboard.press('Digit1');
    await sleep(120);
    check('Dash cannot fire again without charges', (await powers()).charges[0] === 0);

    await page.keyboard.press('Digit2');
    await sleep(150);
    const shielded = await page.evaluate(() => {
      const w = window.__orbivore.game.world;
      const me = w.localOwnerId;
      const pc = w.playerCells()[0];
      const bot = w.cells.find((c) => c.ownerId !== me);
      if (!pc || !bot) return { ok: false, reason: 'missing cells' };
      pc.spawnProtect = 0;
      bot.spawnProtect = 0;
      bot.mass = 900;
      bot.x = pc.x;
      bot.y = pc.y;
      for (let i = 0; i < 6; i++) w.step(new Map());
      const alive = w.playerCells().length > 0;
      // Park the bot away so the screenshot shows the shield, not a pile-up.
      bot.x = Math.min(w.width - 200, pc.x + 1600);
      return { ok: alive, shield: w.playerOwner().powers.shield };
    });
    check('Bubble Shield (key 2) blocks being eaten', shielded.ok && shielded.shield > 0, JSON.stringify(shielded));
    await sleep(250);
    await page.screenshot({ path: `${OUT}/powerup-inmatch.png`, fullPage: true });
    const hudActive = await page.evaluate(() => !!document.querySelector('#powerSlot1.is-active'));
    check('HUD marks the active slot with its timer ring', hudActive);

    const rewound = await page.evaluate(() => {
      const w = window.__orbivore.game.world;
      const me = w.localOwnerId;
      w.setOwnerLoadout(me, ['rewind', null], [1, 0]);
      const pc = w.playerCells()[0];
      const bot = w.cells.find((c) => c.ownerId !== me);
      w.cells = w.cells.filter((c) => c.ownerId !== me || c.id === pc.id);
      pc.spawnProtect = 0;
      pc.mass = 120;
      w.playerOwner().score = 120;
      bot.spawnProtect = 0;
      bot.mass = 900;
      bot.x = pc.x;
      bot.y = pc.y;
      const deathX = pc.x;
      const deathY = pc.y;
      const ready = w.playerOwner().powers.rewindReady;
      w.step(new Map());
      const cells = w.playerCells();
      const p = w.playerOwner().powers;
      const back = cells[0];
      bot.x = Math.min(w.width - 200, deathX + 1800);
      return {
        ready,
        alive: cells.length > 0 && w.playerOwner().alive,
        rewindReady: p.rewindReady,
        mass: back ? Math.round(back.mass) : 0,
        near: back ? Math.round(Math.hypot(back.x - deathX, back.y - deathY)) : -1,
      };
    });
    check(
      'Rewind respawns at the death pose once, keeping clamped mass',
      rewound.ready && rewound.alive && !rewound.rewindReady && rewound.mass >= 52 && rewound.mass <= 58 && rewound.near < 60,
      JSON.stringify(rewound),
    );

    const before = (await wallet()).crumbs;
    await page.evaluate(() => window.__orbivore.killPlayer());
    await waitFor(() => page.evaluate(() => window.__orbivore.getPhase() === 'dead'), 4000);
    const award = await page.evaluate(() => window.__orbivore.getLastAward());
    const earnedText = await page.evaluate(() => document.querySelector('#crumbsEarnedText')?.textContent ?? '');
    const afterDeath = await wallet();
    check(
      'death awards crumbs and shows them on the death screen',
      award?.gained > 0 && afterDeath.crumbs === before + award.gained && earnedText.includes(`+${award.gained}`),
      `award=${JSON.stringify(award)} text="${earnedText}"`,
    );
    await page.reload({ waitUntil: 'load' });
    await ready();
    const persisted = await wallet();
    check('earned crumbs persist after reload', persisted.crumbs === afterDeath.crumbs, `crumbs=${persisted.crumbs}`);

    await page.evaluate(() =>
      window.__orbivore.setWallet({ charges: { headstart: 1 }, equipped: ['headstart', null] }),
    );
    await page.click('#playBtn');
    await waitFor(() => page.evaluate(() => window.__orbivore.getPhase() === 'playing'), 8000);
    const head = await page.evaluate(() => ({
      mass: window.__orbivore.game.world.playerCells()[0]?.mass ?? 0,
      wallet: window.__orbivore.getWallet().charges.headstart,
    }));
    check('Head Start spawns bigger and spends its charge', head.mass >= 32 && head.mass < 42 && head.wallet === 0, JSON.stringify(head));
    check('power-up solo flow has no runtime errors', errors.length === 0, errors.slice(0, 3).join(' | '));
    await ctx.close();
  }

  // Power-ups online: loadout claims reach the host, host-authoritative timers sync to guests.
  {
    const seed = (equipped, charges) => async (page) => {
      await page.evaluate(
        ({ equipped, charges }) =>
          window.__orbivore.setWallet({
            crumbs: 0,
            charges: { dash: 0, magnet: 0, shield: 0, headstart: 0, ghost: 0, gulp: 0, rewind: 0, ...charges },
            equipped,
          }),
        { equipped, charges },
      );
    };
    const a = await openToLobby(browser, 'PowHost', 'ffa', seed(['shield', 'dash'], { shield: 2, dash: 1 }));
    const b = await openToLobby(browser, 'PowGuest', 'ffa', seed(['shield', 'dash'], { shield: 2, dash: 1 }));
    try {
      await waitFor(async () => {
        const snaps = await Promise.all([lobbySnap(a), lobbySnap(b)]);
        return snaps.every((s) => s.lobby && s.lobby.players.length >= 2);
      }, 12000);
      await startMatchFromLobby(a);
      await waitFor(async () => {
        const snaps = await Promise.all([snap(a), snap(b)]);
        return snaps.every((s) => s.phase === 'playing' && s.pc);
      }, 15000);
      await sleep(900);
      const hostIsA = await a.page.evaluate(() => !!window.__orbivore.game.roomInfo()?.hosting);
      const host = hostIsA ? a : b;
      const guest = hostIsA ? b : a;
      const ownerPowers = (client, which) =>
        client.page.evaluate((which) => {
          const w = window.__orbivore.game.world;
          const o = w.owners.find((x) => x.isPlayer && (which === 'me' ? x.id === w.localOwnerId : x.id !== w.localOwnerId));
          return o?.powers ? JSON.parse(JSON.stringify(o.powers)) : null;
        }, which);

      const claimed = await waitFor(async () => {
        const p = await ownerPowers(host, 'other');
        return p?.loadout?.join() === 'shield,dash' && p.charges.join() === '2,1';
      }, 4000);
      check('guest loadout claim reaches the host sim', claimed, JSON.stringify(await ownerPowers(host, 'other')));

      await host.page.evaluate(() => window.__orbivore.activatePower(0));
      const guestSeesShield = await waitFor(async () => ((await ownerPowers(guest, 'other'))?.shield ?? 0) > 0, 2500);
      check('host Bubble Shield timer is visible on the guest', guestSeesShield, JSON.stringify(await ownerPowers(guest, 'other')));

      await guest.page.evaluate(() => window.__orbivore.activatePower(1));
      const hostSawDash = await waitFor(async () => {
        const p = await ownerPowers(host, 'other');
        return p?.charges?.[1] === 0 && p.cooldown[1] > 0;
      }, 2500);
      check('guest pwr action fires Dash on the host (charge spent, cooldown set)', hostSawDash);
      const guestWalletSpent = await waitFor(
        () => guest.page.evaluate(() => window.__orbivore.getWallet().charges.dash === 0),
        2500,
      );
      check('guest wallet charge is consumed once the host confirms', guestWalletSpent);

      await guest.page.evaluate(() => window.__orbivore.activatePower(0));
      const guestShield = await waitFor(async () => ((await ownerPowers(guest, 'me'))?.shield ?? 0) > 0, 2500);
      await guest.page.evaluate(() => window.__orbivore.activatePower(0));
      await sleep(400);
      const hostView = await ownerPowers(host, 'other');
      check(
        'host enforces cooldown: a second shield press is rejected',
        guestShield && hostView?.charges?.[0] === 1 && hostView.cooldown[0] > 10,
        JSON.stringify(hostView),
      );
      const guestSafe = await host.page.evaluate(() => {
        const w = window.__orbivore.game.world;
        const guestOwner = w.owners.find((o) => o.isPlayer && o.id !== w.localOwnerId);
        const prey = w.cells.find((c) => c.ownerId === guestOwner.id);
        const eater = w.cells.find((c) => c.ownerId === w.localOwnerId);
        if (!prey || !eater) return { ok: false, reason: 'missing cells' };
        prey.spawnProtect = 0;
        eater.spawnProtect = 0;
        eater.mass = 900;
        eater.x = prey.x;
        eater.y = prey.y;
        for (let i = 0; i < 6; i++) w.step(new Map());
        const ok = w.cells.some((c) => c.ownerId === guestOwner.id);
        eater.x = Math.min(w.width - 300, prey.x + 1500);
        eater.mass = 60;
        return { ok, shield: guestOwner.powers.shield };
      });
      check('host sim honours a guest shield (guest cannot be eaten)', guestSafe.ok, JSON.stringify(guestSafe));
      await sleep(200);
      await guest.page.screenshot({ path: `${OUT}/powerup-online-guest.png`, fullPage: true });
      for (const c of [host, guest]) {
        check(`${c.name} power-up online run has no runtime errors`, c.errors.length === 0, c.errors.slice(0, 3).join(' | '));
      }
    } finally {
      await a.ctx.close().catch(() => {});
      await b.ctx.close().catch(() => {});
    }
  }

  // Realtime unreachable: the game must fall back to solo with a notice.
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await ctx.newPage();
    await page.routeWebSocket(/supabase\.co/, (ws) => ws.close());
    await page.goto(BASE, { waitUntil: 'load' });
    await page.waitForFunction(() => !!window.__orbivore, null, { timeout: 15000 });
    await page.fill('#nickInput', 'Offline');
    const started = Date.now();
    await page.click('#playOnlineBtn');
    const fellBack = await waitFor(async () => page.evaluate(() => window.__orbivore.getPhase() === 'playing'), 15000);
    const toastText = await page.evaluate(() => document.querySelector('#toast')?.textContent ?? '');
    check(
      'unreachable Realtime falls back to solo with a notice',
      fellBack && /unavailable/i.test(toastText),
      `after ${Date.now() - started}ms, toast="${toastText}"`,
    );
    await ctx.close();
  }

  // Glitch stress: ~10 short three-client visibility runs after match start.
  let glitchFails = 0;
  for (let run = 1; run <= GLITCH_RUNS; run++) {
    const batch = [];
    try {
      for (const name of [`G${run}a`, `G${run}b`, `G${run}c`]) batch.push(await openToLobby(browser, name));
      await waitFor(async () => {
        const snaps = await Promise.all(batch.map(lobbySnap));
        return snaps.every((s) => s.lobby && s.lobby.players.length === 3);
      }, 12000);
      await startMatchFromLobby(batch[0]);
      await waitFor(async () => {
        const snaps = await Promise.all(batch.map(snap));
        return snaps.every((s) => s.phase === 'playing' && s.humans.length >= 3);
      }, 12000);
      await Promise.all(batch.map(ensureAlive));
      // Sample several times: every alive human must have cells on every client in the same snapshot.
      let ok = true;
      for (let sample = 0; sample < 8 && ok; sample++) {
        const snaps = await Promise.all(batch.map(snap));
        for (const s of snaps) {
          for (const h of s.humans.filter((x) => x.alive)) {
            if (!s.cells.some((c) => c.ownerId === h.id)) {
              ok = false;
              break;
            }
          }
          if (!ok) break;
        }
        await steerAll(batch, 0.15);
      }
      if (!ok) glitchFails += 1;
      console.log(`${ok ? 'PASS' : 'FAIL'} glitch-run ${run}/${GLITCH_RUNS}`);
    } catch (err) {
      glitchFails += 1;
      console.log(`FAIL glitch-run ${run}/${GLITCH_RUNS} - ${err.message}`);
    } finally {
      for (const c of batch) await c.ctx.close().catch(() => {});
    }
  }
  check(
    `cell-missing glitch absent across ${GLITCH_RUNS} runs`,
    glitchFails === 0,
    `failures=${glitchFails}/${GLITCH_RUNS}`,
  );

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
