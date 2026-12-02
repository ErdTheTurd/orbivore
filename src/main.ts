import '@fontsource/baloo-2/500.css';
import '@fontsource/baloo-2/600.css';
import '@fontsource/baloo-2/700.css';
import '@fontsource/baloo-2/800.css';
import './styles.css';

import { CELL_PALETTE, FOOD, PHYSICS, TEAM, VIRUS, WORLD, type GameMode } from './config';
import { Game, type LobbyInfo } from './game';
import { POWER_BY_ID, POWER_SLOT_COUNT, POWERS, type PowerId } from './shop/catalog';
import {
  awardMatch,
  buyCharge,
  consumeCharge,
  defaultWallet,
  equipPower,
  loadWallet,
  matchLoadout,
  saveWallet,
  type CrumbWallet,
} from './shop/crumbs';
import { crumbIconSvg, powerIconSvg } from './shop/icons';
import { isPowerId, MATCH_CHARGE_CAP } from './shop/runtime';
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
      <div class="power-hud" id="powerHud" hidden>
        ${[0, 1]
          .map(
            (slot) => `<button class="power-slot" type="button" data-slot="${slot}" id="powerSlot${slot}" aria-label="Power ${slot + 1}">
          <svg class="p-ring" viewBox="0 0 64 64" aria-hidden="true">
            <circle class="p-ring-bg" cx="32" cy="32" r="27"/>
            <circle class="p-ring-fg" cx="32" cy="32" r="27"/>
          </svg>
          <span class="p-ico"></span>
          <kbd class="p-key">${slot + 1}</kbd>
          <span class="p-count"></span>
        </button>`,
          )
          .join('')}
      </div>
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
        <div class="menu-shop-row">
          <span class="crumb-chip" id="menuCrumbs" title="Crumbs">${crumbIconSvg()}<b>0</b></span>
          <span class="menu-loadout" id="menuLoadout" aria-label="Equipped powers"></span>
          <button class="btn btn-ghost shop-btn" id="shopBtn" type="button">Shop</button>
        </div>
        <p class="hints">
          Mouse to move · <kbd>Space</kbd> split · <kbd>W</kbd> eject<br />
          <kbd>1</kbd> <kbd>2</kbd> powers · <kbd>F</kbd> FPS · Steer clear of ink burs<br />
          Mobile: drag + on-screen buttons<br />
          Online rooms hold up to 12 players. No chat, no accounts. Crumbs stay on this device.
        </p>
      </div>
    </section>
    <section class="screen shop-screen" id="shopScreen" hidden>
      <div class="screen-card shop-card" data-ink="menu" data-ink-seed="67">
        <div class="shop-head">
          <h2 class="shop-title">Power Shop</h2>
          <span class="crumb-chip" id="shopCrumbs" title="Crumbs">${crumbIconSvg()}<b>0</b></span>
        </div>
        <p class="tagline shop-sub">Earn crumbs each match. Buy charges, then equip two.</p>
        <div class="shop-slots" id="shopSlots"></div>
        <ul class="shop-list" id="shopList"></ul>
        <div class="actions">
          <button class="btn btn-primary" id="shopBackBtn" type="button">Back</button>
        </div>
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
        <p class="crumbs-earned" id="crumbsEarned">${crumbIconSvg()}<span id="crumbsEarnedText">+0 crumbs</span></p>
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
  const shopScreen = app.querySelector<HTMLElement>('#shopScreen')!;
  const shopBtn = app.querySelector<HTMLButtonElement>('#shopBtn')!;
  const shopBackBtn = app.querySelector<HTMLButtonElement>('#shopBackBtn')!;
  const shopList = app.querySelector<HTMLUListElement>('#shopList')!;
  const shopSlots = app.querySelector<HTMLElement>('#shopSlots')!;
  const menuCrumbs = app.querySelector<HTMLElement>('#menuCrumbs b')!;
  const shopCrumbs = app.querySelector<HTMLElement>('#shopCrumbs b')!;
  const menuLoadout = app.querySelector<HTMLElement>('#menuLoadout')!;
  const crumbsEarnedText = app.querySelector<HTMLElement>('#crumbsEarnedText')!;
  const powerHud = app.querySelector<HTMLElement>('#powerHud')!;
  const powerSlots = [0, 1].map((i) => app.querySelector<HTMLButtonElement>(`#powerSlot${i}`)!);

  nickInput.value = loadNick();
  canvas.tabIndex = -1;
  void document.fonts.load('700 16px "Baloo 2"');

  const game = new Game(canvas);
  game.setReducedMotion(matchMedia('(prefers-reduced-motion: reduce)').matches);

  const resize = () => game.renderer.resize(window.innerWidth, window.innerHeight);
  resize();
  window.addEventListener('resize', resize);

  game.controls.bindUi(splitBtn, ejectBtn, joyZone, powerSlots);
  game.showMenuPreview();

  let wallet: CrumbWallet = loadWallet();
  game.setLoadoutSource(() => {
    const l = matchLoadout(wallet);
    return { l, n: l.map((id) => (id ? Math.min(wallet.charges[id] ?? 0, MATCH_CHARGE_CAP) : 0)) };
  });
  game.setPowerSpentCallback((id) => {
    consumeCharge(wallet, id);
    renderWallet();
  });

  const renderWallet = () => {
    menuCrumbs.textContent = String(wallet.crumbs);
    shopCrumbs.textContent = String(wallet.crumbs);
    menuLoadout.innerHTML = wallet.equipped
      .map((id) =>
        id
          ? `<span class="mini-slot" title="${escapeHtml(POWER_BY_ID[id].name)}">${powerIconSvg(id)}</span>`
          : '<span class="mini-slot empty"></span>',
      )
      .join('');
    if (!shopScreen.hidden) renderShop(false);
  };

  const renderShop = (entering: boolean) => {
    shopCrumbs.textContent = String(wallet.crumbs);
    shopSlots.innerHTML = wallet.equipped
      .map((id, slot) => {
        const body = id
          ? `<span class="slot-ico">${powerIconSvg(id)}</span><span class="slot-name">${escapeHtml(POWER_BY_ID[id].name)}</span><span class="slot-n">×${wallet.charges[id] ?? 0}</span>`
          : '<span class="slot-ico empty"></span><span class="slot-name muted">Empty</span>';
        return `<div class="shop-slot${id ? '' : ' is-empty'}" data-slot-view="${slot}"><kbd>${slot + 1}</kbd>${body}${
          id ? `<button class="slot-clear" type="button" data-unequip="${slot}" aria-label="Unequip slot ${slot + 1}">×</button>` : ''
        }</div>`;
      })
      .join('');
    shopList.innerHTML = POWERS.map((def, i) => {
      const owned = wallet.charges[def.id] ?? 0;
      const broke = wallet.crumbs < def.price;
      const equipBtns = Array.from({ length: POWER_SLOT_COUNT }, (_, slot) => {
        const on = wallet.equipped[slot] === def.id;
        return `<button class="equip-btn${on ? ' is-on' : ''}" type="button" data-equip="${def.id}" data-slot="${slot}" ${
          owned < 1 ? 'disabled' : ''
        } aria-pressed="${on}" aria-label="Equip ${escapeHtml(def.name)} in slot ${slot + 1}">${slot + 1}</button>`;
      }).join('');
      const tag = def.passive ? '<span class="p-tag">passive</span>' : def.onDeath ? '<span class="p-tag">on death</span>' : '';
      return `<li class="shop-item" data-power="${def.id}" style="--i:${i}">
        <span class="item-ico">${powerIconSvg(def.id)}</span>
        <span class="item-text"><b>${escapeHtml(def.name)}</b>${tag}<small>${escapeHtml(def.blurb)}</small></span>
        <span class="item-owned" title="Charges owned">×${owned}</span>
        <span class="item-actions">
          <button class="buy-btn" type="button" data-buy="${def.id}" ${broke ? 'disabled' : ''}>${crumbIconSvg()}${def.price}</button>
          <span class="equip-pair">${equipBtns}</span>
        </span>
      </li>`;
    }).join('');
    if (entering) {
      shopList.classList.remove('is-entering');
      void shopList.offsetWidth;
      shopList.classList.add('is-entering');
      window.setTimeout(() => shopList.classList.remove('is-entering'), 900);
    }
  };

  const doBuy = (id: PowerId): boolean => {
    const res = buyCharge(wallet, id);
    if (res.ok) {
      // Fresh buys drop into an empty slot so the first purchase is ready to play.
      if (!wallet.equipped.includes(id)) {
        const free = wallet.equipped.indexOf(null);
        if (free >= 0) equipPower(wallet, free, id);
      }
      game.sfx.coin();
    } else {
      showToast(res.reason === 'broke' ? 'Not enough crumbs' : 'Cannot buy that');
    }
    renderWallet();
    renderShop(false);
    return res.ok;
  };

  const doEquip = (slot: number, id: PowerId | null): boolean => {
    const unequip = id != null && wallet.equipped[slot] === id;
    const res = equipPower(wallet, slot, unequip ? null : id);
    if (res.ok) game.sfx.ui();
    renderWallet();
    renderShop(false);
    return res.ok;
  };

  shopList.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!t || t.disabled) return;
    if (t.dataset.buy && isPowerId(t.dataset.buy)) doBuy(t.dataset.buy);
    else if (t.dataset.equip && isPowerId(t.dataset.equip)) doEquip(Number(t.dataset.slot), t.dataset.equip);
  });
  shopSlots.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-unequip]');
    if (!t) return;
    equipPower(wallet, Number(t.dataset.unequip), null);
    game.sfx.ui();
    renderWallet();
    renderShop(false);
  });

  const openShop = () => {
    if (game.phase !== 'menu') return;
    renderShop(true);
    menuScreen.hidden = true;
    shopScreen.hidden = false;
    game.sfx.ui();
  };
  const closeShop = () => {
    shopScreen.hidden = true;
    if (game.phase === 'menu') menuScreen.hidden = false;
    renderWallet();
  };
  shopBtn.addEventListener('click', () => void game.sfx.unlock().then(openShop));
  shopBackBtn.addEventListener('click', closeShop);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !shopScreen.hidden) closeShop();
  });
  renderWallet();

  /** Per-slot cache so the HUD only touches the DOM when something visible changes. */
  const slotView = [0, 1].map(() => ({ id: '' as string, count: '', cls: '', offset: '' }));
  const RING_C = 2 * Math.PI * 27;
  const syncPowerHud = () => {
    const p = game.phase === 'playing' ? game.localPowers() : null;
    const show = !!p && (p.loadout[0] != null || p.loadout[1] != null);
    if (powerHud.hidden === show) powerHud.hidden = !show;
    if (!show || !p) return;
    for (let slot = 0; slot < POWER_SLOT_COUNT; slot++) {
      const el = powerSlots[slot]!;
      const view = slotView[slot]!;
      const id = p.loadout[slot];
      const def = isPowerId(id) ? POWER_BY_ID[id] : null;
      if ((id ?? '') !== view.id) {
        view.id = id ?? '';
        el.querySelector('.p-ico')!.innerHTML = def ? powerIconSvg(def.id) : '';
        el.title = def ? `${def.name} — ${def.blurb}` : 'Empty slot';
        el.setAttribute('aria-label', def ? `${def.name} (key ${slot + 1})` : `Empty slot ${slot + 1}`);
      }
      const charges = p.charges[slot] ?? 0;
      let cls = 'power-slot';
      let frac = 0;
      let count = def ? `×${charges}` : '';
      if (!def) cls += ' is-none';
      else if (def.passive) {
        cls += ' is-passive';
        count = charges > 0 ? `×${charges}` : 'used';
      } else if (def.onDeath) {
        cls += p.rewindReady ? ' is-ready is-passive' : ' is-empty';
        count = p.rewindReady ? 'ready' : `×${charges}`;
      } else {
        const timer = def.id === 'dash' || def.id === 'magnet' || def.id === 'shield' || def.id === 'ghost' || def.id === 'gulp' ? p[def.id] : 0;
        const cd = p.cooldown[slot] ?? 0;
        if (timer > 0) {
          cls += ' is-active';
          frac = timer / Math.max(0.01, def.duration);
        } else if (cd > 0 && charges > 0) {
          cls += ' is-cooling';
          frac = cd / Math.max(0.01, def.cooldown);
        } else if (charges < 1) cls += ' is-empty';
        else cls += ' is-ready';
      }
      if (cls !== view.cls) {
        view.cls = cls;
        el.className = cls;
      }
      if (count !== view.count) {
        view.count = count;
        el.querySelector('.p-count')!.textContent = count;
      }
      const offset = (RING_C * (1 - Math.min(1, Math.max(0, frac)))).toFixed(1);
      if (offset !== view.offset) {
        view.offset = offset;
        (el.querySelector('.p-ring-fg') as SVGCircleElement).style.strokeDashoffset = offset;
      }
    }
  };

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
    syncPowerHud();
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

  let lastAward: { gained: number; rank: number } | null = null;
  game.setDeathCallback((stats) => {
    hud.hidden = true;
    lobbyScreen.hidden = true;
    touchControls.classList.remove('visible');
    deathScreen.hidden = false;
    toastEl.classList.remove('show');
    statPeak.textContent = String(Math.floor(stats.peakMass));
    statKills.textContent = String(stats.kills);
    statTime.textContent = formatTime(stats.timeAlive);
    const gained = awardMatch(wallet, stats.peakMass, stats.timeAlive, stats.rank);
    lastAward = { gained, rank: stats.rank };
    crumbsEarnedText.textContent = `+${gained} crumbs · rank ${stats.rank}`;
    renderWallet();
    powerHud.hidden = true;
    game.sfx.ui();
  });

  const enterPlay = () => {
    menuScreen.hidden = true;
    shopScreen.hidden = true;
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
    shopScreen.hidden = true;
    menuScreen.hidden = false;
    hud.hidden = true;
    touchControls.classList.remove('visible');
    game.returnToMenu();
    game.showMenuPreview();
    renderWallet();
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
    getWallet: (): CrumbWallet => JSON.parse(JSON.stringify(wallet)) as CrumbWallet,
    setWallet: (next: Partial<CrumbWallet>) => {
      const base = defaultWallet();
      wallet = {
        crumbs: Math.max(0, Math.floor(next.crumbs ?? wallet.crumbs)),
        charges: { ...base.charges, ...wallet.charges, ...(next.charges ?? {}) },
        equipped: (next.equipped ?? wallet.equipped).slice(0, POWER_SLOT_COUNT),
      };
      saveWallet(wallet);
      wallet = loadWallet();
      renderWallet();
      return JSON.parse(JSON.stringify(wallet)) as CrumbWallet;
    },
    buyPower: (id: string) => (isPowerId(id) ? doBuy(id) : false),
    equipPower: (slot: number, id: string | null) => {
      if (id != null && !isPowerId(id)) return false;
      const res = equipPower(wallet, slot, id);
      renderWallet();
      return res.ok;
    },
    openShop: () => openShop(),
    closeShop: () => closeShop(),
    getPowers: () => {
      const p = game.localPowers();
      return p ? JSON.parse(JSON.stringify(p)) : null;
    },
    activatePower: (slot: number) => game.activatePower(slot),
    getLastAward: () => lastAward,
  };
}

mount();
