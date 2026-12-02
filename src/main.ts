import '@fontsource/baloo-2/500.css';
import '@fontsource/baloo-2/600.css';
import '@fontsource/baloo-2/700.css';
import '@fontsource/baloo-2/800.css';
import './styles.css';

import { CELL_PALETTE, FOOD, PHYSICS, TEAM, VIRUS, WORLD, type GameMode } from './config';
import { Game, type LobbyInfo } from './game';
import { sanitizePlayerName, splitBotLabel } from './sim/names';
import { mountInkPanels } from './ui/ink';
import { mountFavicon, wordmarkSvg } from './ui/wordmark';

const NICK_KEY = 'orbivore_nick';

function loadNick(): string {
  try {
    return localStorage.getItem(NICK_KEY) || '';
  } catch {
    return '';
  }
}

function saveNick(n: string): void {
  try {
    localStorage.setItem(NICK_KEY, n);
  } catch {
    /* ignore */
  }
}

function formatTime(sec: number): string {
  const s = Math.floor(sec % 60);
  const m = Math.floor(sec / 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function mount(): void {
  const app = document.querySelector<HTMLDivElement>('#app');
  if (!app) throw new Error('#app missing');

  app.innerHTML = `
    <canvas id="game" aria-label="Orbivore arena"></canvas>
    <div class="hud" id="hud" hidden>
      <div class="mass-chip" id="massChip" data-ink="chip" data-ink-seed="37">Mass 0</div>
      <div class="hud-tl">
        <button class="mute-btn" id="muteBtn" type="button" aria-label="Toggle mute">Sound Off</button>
        <div class="room-chip" id="roomChip" hidden></div>
      </div>
      <div class="leaderboard" id="leaderboard" data-ink="leader" data-ink-seed="23">
        <h2>Leaders</h2>
        <ol id="leaderList"></ol>
      </div>
      <div class="fps-chip" id="fpsChip" hidden>60 FPS</div>
      <div class="toast" id="toast" role="status" aria-live="polite"></div>
    </div>
    <div class="touch-controls" id="touchControls">
      <div class="joy-zone" id="joyZone">
        <div class="joy-base">
          <div class="joy-knob"></div>
        </div>
      </div>
      <button class="touch-btn eject" id="ejectBtn" type="button" aria-label="Eject">
        <svg class="t-ico" viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="12" cy="20" r="6" fill="#e0623d" stroke="#2b2622" stroke-width="2.2"/>
          <path d="M19 13Q24 8 27 5M22 5H27.5V10.5" fill="none" stroke="#2b2622" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span>Eject</span>
      </button>
      <button class="touch-btn split" id="splitBtn" type="button" aria-label="Split">
        <svg class="t-ico" viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="10" cy="16" r="7" fill="#fbf7ec" stroke="#2b2622" stroke-width="2.2"/>
          <circle cx="23" cy="16" r="7" fill="#fbf7ec" stroke="#2b2622" stroke-width="2.2"/>
          <path d="M16 4L13.5 10L18.5 14.5L14 22L17.5 28" fill="none" stroke="#2b2622" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span>Split</span>
      </button>
    </div>
    <section class="screen" id="menuScreen">
      <div class="screen-card" data-ink="menu" data-ink-seed="11">
        <h1 class="brand">${wordmarkSvg()}</h1>
        <p class="tagline">Eat. Grow. Don't get eaten.</p>
        <div class="mode-toggle" id="modeToggle" role="group" aria-label="Match mode">
          <button class="mode-opt is-active" type="button" data-mode="ffa" id="modeFfa">Individual</button>
          <button class="mode-opt" type="button" data-mode="teams" id="modeTeams">Team</button>
        </div>
        <div class="nick-row">
          <input id="nickInput" maxlength="16" placeholder="Nickname" autocomplete="off" spellcheck="false" />
          <button class="btn btn-primary" id="playOnlineBtn" type="button">Play Online</button>
        </div>
        <button class="btn btn-ghost solo-btn" id="playBtn" type="button">Solo</button>
        <p class="hints">
          Mouse to move · <kbd>Space</kbd> split · <kbd>W</kbd> eject · <kbd>F</kbd> FPS<br />
          Steer clear of ink burs · Mobile: drag + on-screen buttons<br />
          Online rooms hold up to 12 players. No chat, no accounts, nothing stored.
        </p>
      </div>
    </section>
    <section class="screen" id="lobbyScreen" hidden>
      <div class="screen-card lobby-card" data-ink="lobby" data-ink-seed="41">
        <p class="lobby-kicker" id="lobbyRoom">Room</p>
        <h2 class="lobby-title">Waiting room</h2>
        <p class="tagline" id="lobbyBlurb">Humans gather here. Bots fill in when the match starts.</p>
        <div class="lobby-timer" id="lobbyTimer" aria-live="polite">1:00</div>
        <p class="lobby-count" id="lobbyCount">1 / 12</p>
        <ul class="lobby-list" id="lobbyList"></ul>
        <div class="actions lobby-actions">
          <button class="btn btn-primary" id="startNowBtn" type="button">Start now</button>
          <button class="btn btn-ghost" id="lobbyMenuBtn" type="button">Leave</button>
        </div>
      </div>
    </section>
    <section class="screen" id="deathScreen" hidden>
      <div class="screen-card death-card" data-ink="menu" data-ink-seed="53">
        <h2 class="death-title">Absorbed</h2>
        <p class="tagline">You got eaten. Try again?</p>
        <div class="stats">
          <div class="stat"><span class="label">Peak</span><span class="value" id="statPeak">0</span></div>
          <div class="stat"><span class="label">Kills</span><span class="value" id="statKills">0</span></div>
          <div class="stat"><span class="label">Time</span><span class="value" id="statTime">0:00</span></div>
        </div>
        <div class="actions">
          <button class="btn btn-primary" id="respawnBtn" type="button">Respawn</button>
          <button class="btn btn-ghost" id="menuBtn" type="button">Menu</button>
        </div>
      </div>
    </section>
  `;

  mountFavicon();
  mountInkPanels(app);
  const canvas = app.querySelector<HTMLCanvasElement>('#game')!;
  const menuScreen = app.querySelector<HTMLElement>('#menuScreen')!;
  const lobbyScreen = app.querySelector<HTMLElement>('#lobbyScreen')!;
  const deathScreen = app.querySelector<HTMLElement>('#deathScreen')!;
  const hud = app.querySelector<HTMLElement>('#hud')!;
  const nickInput = app.querySelector<HTMLInputElement>('#nickInput')!;
  const playBtn = app.querySelector<HTMLButtonElement>('#playBtn')!;
  const playOnlineBtn = app.querySelector<HTMLButtonElement>('#playOnlineBtn')!;
  const modeFfa = app.querySelector<HTMLButtonElement>('#modeFfa')!;
  const modeTeams = app.querySelector<HTMLButtonElement>('#modeTeams')!;
  const roomChip = app.querySelector<HTMLElement>('#roomChip')!;
  const respawnBtn = app.querySelector<HTMLButtonElement>('#respawnBtn')!;
  const menuBtn = app.querySelector<HTMLButtonElement>('#menuBtn')!;
  const lobbyMenuBtn = app.querySelector<HTMLButtonElement>('#lobbyMenuBtn')!;
  const startNowBtn = app.querySelector<HTMLButtonElement>('#startNowBtn')!;
  const lobbyRoom = app.querySelector<HTMLElement>('#lobbyRoom')!;
  const lobbyTimer = app.querySelector<HTMLElement>('#lobbyTimer')!;
  const lobbyCount = app.querySelector<HTMLElement>('#lobbyCount')!;
  const lobbyList = app.querySelector<HTMLUListElement>('#lobbyList')!;
  const muteBtn = app.querySelector<HTMLButtonElement>('#muteBtn')!;
  const massChip = app.querySelector<HTMLElement>('#massChip')!;
  const leaderList = app.querySelector<HTMLOListElement>('#leaderList')!;
  const fpsChip = app.querySelector<HTMLElement>('#fpsChip')!;
  const toastEl = app.querySelector<HTMLElement>('#toast')!;
  const touchControls = app.querySelector<HTMLElement>('#touchControls')!;
  const splitBtn = app.querySelector<HTMLButtonElement>('#splitBtn')!;
  const ejectBtn = app.querySelector<HTMLButtonElement>('#ejectBtn')!;
  const joyZone = app.querySelector<HTMLElement>('#joyZone')!;
  const statPeak = app.querySelector<HTMLElement>('#statPeak')!;
  const statKills = app.querySelector<HTMLElement>('#statKills')!;
  const statTime = app.querySelector<HTMLElement>('#statTime')!;

  nickInput.value = loadNick();
  canvas.tabIndex = -1;
  void document.fonts.load('700 16px "Baloo 2"');

  const game = new Game(canvas);
  game.setReducedMotion(matchMedia('(prefers-reduced-motion: reduce)').matches);

  const resize = () => game.renderer.resize(window.innerWidth, window.innerHeight);
  resize();
  window.addEventListener('resize', resize);

  game.controls.bindUi(splitBtn, ejectBtn, joyZone);
  game.showMenuPreview();

  const showTouch = () => {
    const coarse = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
    touchControls.classList.toggle('visible', coarse && game.phase === 'playing');
  };

  const syncMute = () => {
    muteBtn.textContent = game.sfx.muted ? 'Sound Off' : 'Sound On';
  };
  syncMute();

  const unlockAudio = async () => {
    await game.sfx.unlock();
  };

  let toastTimer = 0;
  let lastToastAt = -Infinity;
  const showToast = (msg: string) => {
    const now = performance.now();
    if (now - lastToastAt < 900) return;
    lastToastAt = now;
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 1200);
  };

  const focusPlay = () => {
    nickInput.blur();
    playBtn.blur();
    canvas.focus({ preventScroll: true });
  };

  game.setHudCallback(() => {
    const room = game.roomInfo();
    roomChip.hidden = !room;
    if (room) roomChip.textContent = `Room ${room.room} · ${room.players} online`;
    if (!game.world) return;
    const pc = game.world.playerCentroid();
    massChip.textContent = `Mass ${Math.floor(pc?.mass ?? 0)}`;
    if (!fpsChip.hidden) fpsChip.textContent = `${Math.round(game.renderer.fps)} FPS`;
    const me = game.world.localOwnerId;
    if (game.world.mode === 'teams') {
      const totals = game.world.teamTotals();
      const myTeam = game.world.owners.find((o) => o.id === me)?.team;
      leaderList.innerHTML = totals
        .map((row) => {
          const swatch = CELL_PALETTE[row.team] ?? CELL_PALETTE[0];
          const label = TEAM.labels[row.team];
          return `<li class="team-row ${myTeam === row.team ? 'you' : ''}"><span><i class="team-dot" style="background:${swatch}"></i>${escapeHtml(label)}</span><span class="mass">${Math.floor(row.mass)} · ${Math.round(row.pct)}%</span></li>`;
        })
        .join('');
      return;
    }
    const full = game.world.leaderboard(999);
    type Row = { ownerId: number; name: string; mass: number; rank: number | null };
    let board: Row[] = full.slice(0, 8).map((r, i) => ({ ...r, rank: i + 1 }));
    if (game.online) {
      // Online, every human in the room stays on the board: outside the top eight, or dead at zero mass
      const listed = new Set(full.map((r) => r.ownerId));
      board = [
        ...board,
        ...full.slice(8).filter((r) => r.isPlayer).map((r) => ({ ...r, rank: full.indexOf(r) + 1 })),
        ...game.world.owners
          .filter((o) => o.isPlayer && !listed.has(o.id))
          .map((o) => ({ ownerId: o.id, name: o.name, mass: 0, rank: null })),
      ];
    }
    leaderList.innerHTML = board
      .map((row) => {
        const { base, botTag } = splitBotLabel(row.name);
        const label = botTag
          ? `${escapeHtml(base)} <span class="bot-tag">${escapeHtml(botTag)}</span>`
          : escapeHtml(base);
        const rank = row.rank == null ? '–' : `${row.rank}.`;
        return `<li class="${row.ownerId === me ? 'you' : ''}"><span>${rank} ${label}</span><span class="mass">${Math.floor(row.mass)}</span></li>`;
      })
      .join('');
  });

  game.setToastCallback(showToast);

  let lobbyListKey = '';
  const renderLobby = (info: LobbyInfo | null) => {
    if (!info) {
      lobbyScreen.hidden = true;
      lobbyListKey = '';
      return;
    }
    lobbyScreen.hidden = false;
    menuScreen.hidden = true;
    deathScreen.hidden = true;
    hud.hidden = true;
    touchControls.classList.remove('visible');
    lobbyRoom.textContent =
      info.mode === 'teams' ? `Team room ${info.room}` : `Room ${info.room}`;
    const sec = Math.ceil(info.remainingMs / 1000);
    lobbyTimer.textContent = formatTime(sec);
    lobbyCount.textContent = `${info.players.length} / ${info.capacity}`;
    const key = info.players.map((p) => `${p.sid}:${p.name}:${p.team}`).join('|') + `|${info.mode}`;
    if (key !== lobbyListKey) {
      lobbyListKey = key;
      lobbyList.innerHTML = info.players
        .map((p) => {
          const team =
            p.team == null
              ? ''
              : `<span class="team-tag team-${p.team === 0 ? 'red' : 'blue'}">${
                  p.team === 0 ? 'Red' : 'Blue'
                }</span>`;
          return `<li class="${p.you ? 'you' : ''}"><span>${escapeHtml(p.name)}${team}</span>${
            p.you ? '<span class="you-tag">you</span>' : ''
          }</li>`;
        })
        .join('');
    }
  };

  game.setLobbyCallback((info) => {
    if (info) {
      renderLobby(info);
      return;
    }
    lobbyScreen.hidden = true;
    if (game.phase === 'playing') enterPlay();
  });

  game.setDeathCallback((stats) => {
    hud.hidden = true;
    lobbyScreen.hidden = true;
    touchControls.classList.remove('visible');
    deathScreen.hidden = false;
    toastEl.classList.remove('show');
    statPeak.textContent = String(Math.floor(stats.peakMass));
    statKills.textContent = String(stats.kills);
    statTime.textContent = formatTime(stats.timeAlive);
    game.sfx.ui();
  });

  const enterPlay = () => {
    menuScreen.hidden = true;
    lobbyScreen.hidden = true;
    deathScreen.hidden = true;
    hud.hidden = false;
    showTouch();
    focusPlay();
    game.sfx.ui();
  };

  const enterLobby = () => {
    menuScreen.hidden = true;
    deathScreen.hidden = true;
    hud.hidden = true;
    touchControls.classList.remove('visible');
    renderLobby(game.lobbyInfo());
    game.sfx.ui();
  };

  const backToMenu = () => {
    deathScreen.hidden = true;
    lobbyScreen.hidden = true;
    menuScreen.hidden = false;
    hud.hidden = true;
    touchControls.classList.remove('visible');
    game.returnToMenu();
    game.showMenuPreview();
  };

  const readName = async (): Promise<string> => {
    await unlockAudio();
    const name = sanitizePlayerName(nickInput.value);
    nickInput.value = name;
    saveNick(name);
    return name;
  };

  const beginSolo = async () => {
    const name = await readName();
    game.start(name);
    enterPlay();
  };

  let connecting = false;
  const beginOnline = async () => {
    if (connecting) return;
    connecting = true;
    const name = await readName();
    playOnlineBtn.disabled = true;
    playBtn.disabled = true;
    playOnlineBtn.textContent = 'Connecting…';
    try {
      await game.startOnline(name);
      if (game.phase === 'lobby') enterLobby();
      else enterPlay();
    } catch {
      game.start(name);
      enterPlay();
      showToast('Online play is unavailable. Playing solo.');
    } finally {
      connecting = false;
      playOnlineBtn.disabled = false;
      playBtn.disabled = false;
      playOnlineBtn.textContent = 'Play Online';
    }
  };

  const syncModeUi = (mode: GameMode) => {
    game.setMode(mode);
    modeFfa.classList.toggle('is-active', mode === 'ffa');
    modeTeams.classList.toggle('is-active', mode === 'teams');
    modeFfa.setAttribute('aria-pressed', mode === 'ffa' ? 'true' : 'false');
    modeTeams.setAttribute('aria-pressed', mode === 'teams' ? 'true' : 'false');
  };
  modeFfa.addEventListener('click', () => syncModeUi('ffa'));
  modeTeams.addEventListener('click', () => syncModeUi('teams'));
  syncModeUi('ffa');

  playOnlineBtn.addEventListener('click', () => void beginOnline());
  playBtn.addEventListener('click', () => void beginSolo());
  nickInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void beginOnline();
  });

  startNowBtn.addEventListener('click', async () => {
    await unlockAudio();
    game.requestStartNow();
    game.sfx.ui();
  });

  respawnBtn.addEventListener('click', async () => {
    await unlockAudio();
    deathScreen.hidden = true;
    hud.hidden = false;
    game.respawn();
    showTouch();
    focusPlay();
    game.sfx.ui();
  });

  menuBtn.addEventListener('click', () => backToMenu());
  lobbyMenuBtn.addEventListener('click', () => backToMenu());

  muteBtn.addEventListener('click', async () => {
    await unlockAudio();
    game.sfx.setMuted(!game.sfx.muted);
    syncMute();
  });

  window.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyF' || e.repeat) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    if (game.phase !== 'playing' && game.phase !== 'dead') return;
    fpsChip.hidden = !fpsChip.hidden;
  });

  // Keep lobby timer text fresh even between presence events.
  window.setInterval(() => {
    if (game.phase === 'lobby') renderLobby(game.lobbyInfo());
  }, 250);

  document.addEventListener(
    'touchmove',
    (e) => {
      if (game.phase === 'playing') e.preventDefault();
    },
    { passive: false },
  );

  game.beginLoop();

  (window as unknown as { __orbivore: unknown }).__orbivore = {
    game,
    beginSolo,
    beginOnline,
    setMode: (mode: GameMode) => syncModeUi(mode),
    getMode: () => game.mode,
    getFps: () => game.renderer.fps,
    getFrameStats: () => game.renderer.frameStats(),
    getPhase: () => game.phase,
    getMass: () => game.world?.playerCentroid()?.mass ?? 0,
    getLeaderboard: () => game.world?.leaderboard(10) ?? [],
    getTeamTotals: () => game.world?.teamTotals() ?? [],
    getLobby: () => game.lobbyInfo(),
    getOffscreenArrows: () => game.renderer.getOffscreenArrows(),
    getArenaStats: () => {
      const w = game.world;
      if (!w) return null;
      const pcs = w.playerCells();
      return {
        width: w.width,
        height: w.height,
        food: w.food.length,
        viruses: w.viruses.length,
        hotspots: w.hotspots.length,
        protect: pcs.reduce((m, c) => Math.max(m, c.spawnProtect ?? 0), 0),
        config: {
          worldW: WORLD.width,
          worldH: WORLD.height,
          foodBudget: FOOD.count,
          virusBudget: VIRUS.count,
          baseSpeed: PHYSICS.baseSpeed,
          speedMassExponent: PHYSICS.speedMassExponent,
        },
      };
    },
    startNow: () => game.requestStartNow(),
    forceSnapshot: () => game.forceSnapshot(),
    shortenLobby: (ms: number) => game.shortenLobby(ms),
    split: () => game.controls.queueSplit(),
    forceEjectBurst: () => {
      (game.controls as unknown as { ejectHeld: boolean }).ejectHeld = true;
      setTimeout(() => {
        (game.controls as unknown as { ejectHeld: boolean }).ejectHeld = false;
      }, 400);
    },
    aimAt: (x: number, y: number) => {
      const sx =
        (x - game.renderer.camera.x) * game.renderer.camera.zoom + game.renderer.width / 2;
      const sy =
        (y - game.renderer.camera.y) * game.renderer.camera.zoom + game.renderer.height / 2;
      game.controls.pointerX = sx;
      game.controls.pointerY = sy;
      game.controls.hasPointer = true;
    },
    killPlayer: () => {
      if (!game.world) return;
      game.world.cells = game.world.cells.filter((c) => !c.isPlayer);
    },
  };
}

mount();
