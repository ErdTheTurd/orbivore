import '@fontsource/syne/700.css';
import '@fontsource/syne/800.css';
import '@fontsource/outfit/400.css';
import '@fontsource/outfit/600.css';
import '@fontsource/outfit/700.css';
import './styles.css';

import { Game } from './game';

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

function mount(): void {
  const app = document.querySelector<HTMLDivElement>('#app');
  if (!app) throw new Error('#app missing');

  app.innerHTML = `
    <canvas id="game" aria-label="Orbivore arena"></canvas>
    <div class="hud" id="hud" hidden>
      <div class="mass-chip" id="massChip">Mass 0</div>
      <button class="mute-btn" id="muteBtn" type="button" aria-label="Toggle mute">Sound Off</button>
      <div class="leaderboard" id="leaderboard">
        <h2>Leaders</h2>
        <ol id="leaderList"></ol>
      </div>
      <div class="fps-chip" id="fpsChip">60 FPS</div>
    </div>
    <div class="touch-controls" id="touchControls">
      <div class="joy-zone" id="joyZone">
        <div class="joy-base">
          <div class="joy-knob"></div>
        </div>
      </div>
      <button class="touch-btn eject" id="ejectBtn" type="button">EJECT</button>
      <button class="touch-btn split" id="splitBtn" type="button">SPLIT</button>
    </div>
    <section class="screen" id="menuScreen">
      <div class="screen-card">
        <div class="orb-deco" aria-hidden="true"></div>
        <div class="brand-glow"><h1 class="brand" aria-label="Orbivore">Orbivore</h1></div>
        <p class="tagline">Squish. Swallow. Survive the bloom.</p>
        <div class="nick-row">
          <input id="nickInput" maxlength="16" placeholder="Nickname" autocomplete="off" spellcheck="false" />
          <button class="btn btn-primary" id="playBtn" type="button">Play</button>
        </div>
        <p class="hints">
          Move with mouse · <kbd>Space</kbd> split · <kbd>W</kbd> eject<br />
          On mobile: drag to steer · on-screen Split / Eject
        </p>
      </div>
    </section>
    <section class="screen" id="deathScreen" hidden>
      <div class="screen-card">
        <h2 class="death-title">Absorbed</h2>
        <p class="tagline">Your orb burst into the current. Try again?</p>
        <div class="stats">
          <div class="stat"><span class="label">Peak</span><span class="value" id="statPeak">0</span></div>
          <div class="stat"><span class="label">Kills</span><span class="value" id="statKills">0</span></div>
          <div class="stat"><span class="label">Time</span><span class="value" id="statTime">0:00</span></div>
        </div>
        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
          <button class="btn btn-primary" id="respawnBtn" type="button">Respawn</button>
          <button class="btn btn-ghost" id="menuBtn" type="button">Menu</button>
        </div>
      </div>
    </section>
  `;

  const canvas = app.querySelector<HTMLCanvasElement>('#game')!;
  const menuScreen = app.querySelector<HTMLElement>('#menuScreen')!;
  const deathScreen = app.querySelector<HTMLElement>('#deathScreen')!;
  const hud = app.querySelector<HTMLElement>('#hud')!;
  const nickInput = app.querySelector<HTMLInputElement>('#nickInput')!;
  const playBtn = app.querySelector<HTMLButtonElement>('#playBtn')!;
  const respawnBtn = app.querySelector<HTMLButtonElement>('#respawnBtn')!;
  const menuBtn = app.querySelector<HTMLButtonElement>('#menuBtn')!;
  const muteBtn = app.querySelector<HTMLButtonElement>('#muteBtn')!;
  const massChip = app.querySelector<HTMLElement>('#massChip')!;
  const leaderList = app.querySelector<HTMLOListElement>('#leaderList')!;
  const fpsChip = app.querySelector<HTMLElement>('#fpsChip')!;
  const touchControls = app.querySelector<HTMLElement>('#touchControls')!;
  const splitBtn = app.querySelector<HTMLButtonElement>('#splitBtn')!;
  const ejectBtn = app.querySelector<HTMLButtonElement>('#ejectBtn')!;
  const joyZone = app.querySelector<HTMLElement>('#joyZone')!;
  const statPeak = app.querySelector<HTMLElement>('#statPeak')!;
  const statKills = app.querySelector<HTMLElement>('#statKills')!;
  const statTime = app.querySelector<HTMLElement>('#statTime')!;

  nickInput.value = loadNick();

  const game = new Game(canvas);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  game.setReducedMotion(reduced);

  const resize = () => {
    game.renderer.resize(window.innerWidth, window.innerHeight);
  };
  resize();
  window.addEventListener('resize', resize);

  game.controls.bindUi(splitBtn, ejectBtn, joyZone);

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

  game.setHudCallback(() => {
    if (!game.world) return;
    const pc = game.world.playerCentroid();
    massChip.textContent = `Mass ${Math.floor(pc?.mass ?? 0)}`;
    fpsChip.textContent = `${Math.round(game.renderer.fps)} FPS`;
    const board = game.world.leaderboard(8);
    leaderList.innerHTML = board
      .map(
        (row, i) =>
          `<li class="${row.isPlayer ? 'you' : ''}"><span>${i + 1}. ${escapeHtml(row.name)}</span><span class="mass">${Math.floor(row.mass)}</span></li>`,
      )
      .join('');
  });

  game.setDeathCallback((stats) => {
    hud.hidden = true;
    touchControls.classList.remove('visible');
    deathScreen.hidden = false;
    statPeak.textContent = String(Math.floor(stats.peakMass));
    statKills.textContent = String(stats.kills);
    statTime.textContent = formatTime(stats.timeAlive);
    game.sfx.ui();
  });

  const beginPlay = async () => {
    await unlockAudio();
    // First interaction can unmute if user previously chose sound on,
    // but default stays muted until they toggle — per spec muted until first interaction
    // Spec: "muted until the first interaction" means audio context unlock; mute toggle separate.
    const name = nickInput.value.trim() || 'Orb';
    saveNick(name);
    menuScreen.hidden = true;
    deathScreen.hidden = true;
    hud.hidden = false;
    game.start(name);
    showTouch();
    game.sfx.ui();
  };

  playBtn.addEventListener('click', () => void beginPlay());
  nickInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void beginPlay();
  });

  respawnBtn.addEventListener('click', async () => {
    await unlockAudio();
    deathScreen.hidden = true;
    hud.hidden = false;
    game.respawn();
    showTouch();
    game.sfx.ui();
  });

  menuBtn.addEventListener('click', () => {
    deathScreen.hidden = true;
    menuScreen.hidden = false;
    hud.hidden = true;
    touchControls.classList.remove('visible');
    game.returnToMenu();
  });

  muteBtn.addEventListener('click', async () => {
    await unlockAudio();
    game.sfx.setMuted(!game.sfx.muted);
    syncMute();
  });

  // Prevent scroll / gestures
  document.addEventListener(
    'touchmove',
    (e) => {
      if (game.phase === 'playing') e.preventDefault();
    },
    { passive: false },
  );

  game.beginLoop();

  // Expose for headless playtesting
  (window as unknown as { __orbivore: unknown }).__orbivore = {
    game,
    beginPlay,
    getFps: () => game.renderer.fps,
    getPhase: () => game.phase,
    getMass: () => game.world?.playerCentroid()?.mass ?? 0,
    getLeaderboard: () => game.world?.leaderboard(10) ?? [],
    split: () => game.controls.queueSplit(),
    forceEjectBurst: () => {
      // Hold eject for a few samples via internal flag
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

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

mount();
