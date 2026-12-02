import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';
import { massToRadius, type InputIntent, type World } from '../sim/world';
import type { FoodState, SimEvent } from '../sim/types';
import type { GameMode, TeamId } from '../config';
import { CAMERA, NET_AOI, PLAYER, TEAM, WORLD } from '../config';
import {
  JOIN_TIMEOUT_MS,
  LOBBY_MS,
  NET,
  ROOM_CAPACITY,
  ROOM_CHANNEL_PREFIX,
  ROOM_POOL_SIZE,
  SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_URL,
  TEAM_ROOM_CHANNEL_PREFIX,
} from './config';
import { RemoteMirror } from './mirror';
import {
  beaconTuple,
  cellTuple,
  ejectTuple,
  eventTuples,
  foodTuple,
  hotspotTuple,
  ownerBeacons,
  powersChangeKey,
  powersTuples,
  rosterFor,
  virusTuple,
  type ActionKind,
  type ActionMsg,
  type EventTuple,
  type FoodTuple,
  type InputMsg,
  type LobbyMsg,
  type MatchPhase,
  type PresenceMeta,
  type SnapshotMsg,
} from './protocol';

export interface PresenceUpdate {
  hostSid: string;
  joined: string[];
  left: string[];
  present: ReadonlyMap<string, PresenceMeta>;
}

export interface SessionCallbacks {
  onPresence(update: PresenceUpdate): void;
  onLobby(msg: LobbyMsg): void;
  onStartRequest(fromSid: string): void;
}

const ACTION_QUEUE_CAP = 8;
const EVENT_QUEUE_CAP = 96;

export interface LoadoutClaim {
  l: (string | null)[];
  n: number[];
}

function sanitizeClaim(msg: ActionMsg): LoadoutClaim | null {
  if (!Array.isArray(msg.l)) return null;
  const l = [0, 1].map((i) => (typeof msg.l![i] === 'string' ? (msg.l![i] as string).slice(0, 16) : null));
  const n = [0, 1].map((i) => {
    const v = Array.isArray(msg.n) ? Number(msg.n[i]) : 1;
    return Number.isFinite(v) ? Math.max(0, Math.min(9, Math.floor(v))) : 0;
  });
  return { l, n };
}

function randomSid(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('');
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function clampDir(v: number): number {
  return Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;
}

function electHost(present: ReadonlyMap<string, PresenceMeta>): string {
  let best: PresenceMeta | null = null;
  for (const m of present.values()) {
    if (!best || m.joinedAt < best.joinedAt || (m.joinedAt === best.joinedAt && m.sid < best.sid)) best = m;
  }
  return best?.sid ?? '';
}

let client: SupabaseClient | null = null;

function supabase(): SupabaseClient {
  client ??= createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    realtime: { params: { eventsPerSecond: 100 } },
  });
  return client;
}

/**
 * One player's connection to a Realtime room. The oldest present player is the host
 * and runs the simulation; everyone else sends inputs and renders host snapshots.
 */
export class OnlineSession {
  readonly sid = randomSid();
  readonly joinedAt = Date.now();
  readonly mirror: RemoteMirror;
  roomIndex = 0;

  private channel: RealtimeChannel | null = null;
  private tracked = false;
  private present = new Map<string, PresenceMeta>();
  private hostSidValue = '';
  private readonly callbacks: SessionCallbacks;
  private name = '';

  private remoteDir = new Map<string, { dx: number; dy: number; at: number }>();
  private actionQueue = new Map<string, ActionKind[]>();
  private respawnQueue: string[] = [];
  private pendingEvents: EventTuple[] = [];
  private knownFood = new Set<number>();
  private humanFocus = new Map<number, HumanFocus>();
  private forceFull = true;
  private lastFullAt = 0;
  private snapCount = 0;
  private lastSent = { dx: 0, dy: 0, at: 0 };
  /** First loadout claim per sid wins for this room (every peer keeps them for host migration). */
  private loadoutClaims = new Map<string, LoadoutClaim>();
  private freshLoadouts: string[] = [];
  private lastPowersKey = '';

  matchPhase: MatchPhase | 'unknown' = 'unknown';
  startsAt = 0;
  /** Room pool: FFA or teams (separate channel prefix). */
  mode: GameMode = 'ffa';
  /** Host-authored sid → team for the lobby list and match start. */
  lobbyTeams = new Map<string, TeamId>();

  constructor(callbacks: SessionCallbacks) {
    this.callbacks = callbacks;
    this.mirror = new RemoteMirror(this.sid);
  }

  get isHost(): boolean {
    return this.tracked && this.hostSidValue === this.sid;
  }

  get playerCount(): number {
    return this.present.size;
  }

  presence(): ReadonlyMap<string, PresenceMeta> {
    return this.present;
  }

  lobbyRemainingMs(now = Date.now()): number {
    if (this.matchPhase !== 'lobby' || !this.startsAt) return 0;
    return Math.max(0, this.startsAt - now);
  }

  /** Probes rooms in order and joins the first one with space. Rejects when Realtime is unreachable. */
  async join(name: string, mode: GameMode = 'ffa'): Promise<void> {
    this.name = name;
    this.mode = mode;
    const prefix = mode === 'teams' ? TEAM_ROOM_CHANNEL_PREFIX : ROOM_CHANNEL_PREFIX;
    const deadline = Date.now() + JOIN_TIMEOUT_MS;
    // Tests can set window.__ORBIVORE_ROOM_START__ to skip stuck lower rooms in the shared pool.
    const startRaw = (globalThis as { __ORBIVORE_ROOM_START__?: number }).__ORBIVORE_ROOM_START__;
    const start = Math.max(1, Math.min(ROOM_POOL_SIZE, Number(startRaw) || 1));
    for (let index = start; index <= ROOM_POOL_SIZE; index++) {
      if (Date.now() > deadline) break;
      const ch = supabase().channel(`${prefix}${index}`, {
        config: { broadcast: { self: false, ack: false }, presence: { key: this.sid } },
      });
      const firstSync = this.wire(ch);
      const subscribed = await subscribeWithin(ch, Math.max(500, deadline - Date.now()));
      if (!subscribed) {
        await supabase().removeChannel(ch);
        throw new Error('Realtime subscribe failed');
      }
      await Promise.race([firstSync, delay(700)]);
      if (Object.keys(ch.presenceState()).length >= ROOM_CAPACITY) {
        await supabase().removeChannel(ch);
        continue;
      }
      const status = await ch.track({ sid: this.sid, name, joinedAt: this.joinedAt } satisfies PresenceMeta);
      if (status !== 'ok') {
        await supabase().removeChannel(ch);
        throw new Error(`Presence track failed: ${status}`);
      }
      this.channel = ch;
      this.roomIndex = index;
      this.tracked = true;
      this.refreshPresence();
      return;
    }
    throw new Error('No room with space');
  }

  async leave(): Promise<void> {
    const ch = this.channel;
    this.channel = null;
    this.tracked = false;
    this.present = new Map();
    this.hostSidValue = '';
    this.matchPhase = 'unknown';
    this.startsAt = 0;
    if (ch) {
      await ch.untrack();
      await supabase().removeChannel(ch);
    }
  }

  private wire(ch: RealtimeChannel): Promise<void> {
    ch.on('broadcast', { event: 'snap' }, ({ payload }) => this.onSnapshot(payload as SnapshotMsg));
    ch.on('broadcast', { event: 'in' }, ({ payload }) => this.onInput(payload as InputMsg));
    ch.on('broadcast', { event: 'act' }, ({ payload }) => this.onAction(payload as ActionMsg));
    ch.on('broadcast', { event: 'lobby' }, ({ payload }) => this.onLobby(payload as LobbyMsg));
    let resolveSync: () => void = () => {};
    const firstSync = new Promise<void>((res) => {
      resolveSync = res;
    });
    ch.on('presence', { event: 'sync' }, () => {
      resolveSync();
      if (this.channel === ch && this.tracked) this.refreshPresence();
    });
    return firstSync;
  }

  private refreshPresence(): void {
    const ch = this.channel;
    if (!ch) return;
    const next = new Map<string, PresenceMeta>();
    for (const metas of Object.values(ch.presenceState<PresenceMeta>())) {
      const m = metas[0];
      if (m?.sid) next.set(m.sid, { sid: m.sid, name: m.name, joinedAt: m.joinedAt });
    }
    if (this.tracked) next.set(this.sid, { sid: this.sid, name: this.name, joinedAt: this.joinedAt });
    const joined = [...next.keys()].filter((k) => k !== this.sid && !this.present.has(k));
    const left = [...this.present.keys()].filter((k) => !next.has(k));
    const prevHost = this.hostSidValue;
    this.present = next;
    this.hostSidValue = electHost(next);

    if (left.length) {
      this.mirror.removeBySids(left);
      for (const sid of left) {
        this.remoteDir.delete(sid);
        this.actionQueue.delete(sid);
        this.loadoutClaims.delete(sid);
      }
      this.respawnQueue = this.respawnQueue.filter((s) => !left.includes(s));
    }

    if (joined.length || left.length || prevHost !== this.hostSidValue) {
      this.callbacks.onPresence({ hostSid: this.hostSidValue, joined, left, present: next });
    }
  }

  private onLobby(msg: LobbyMsg): void {
    if (!msg || typeof msg.startsAt !== 'number') return;
    if (this.isHost) return;
    if (this.hostSidValue && msg.h !== this.hostSidValue) return;
    this.applyLobby(msg);
  }

  private applyLobby(msg: LobbyMsg): void {
    if (msg.ww && msg.wh) this.mirror.setArenaSize(msg.ww, msg.wh);
    const nextTeams = msg.teams ?? {};
    const teamsChanged = this.teamsPayload() !== JSON.stringify(nextTeams);
    const changed =
      this.matchPhase !== msg.phase || this.startsAt !== msg.startsAt || teamsChanged || (msg.mode != null && msg.mode !== this.mode);
    this.matchPhase = msg.phase;
    this.startsAt = msg.startsAt;
    if (msg.mode === 'ffa' || msg.mode === 'teams') this.mode = msg.mode;
    this.lobbyTeams = new Map();
    for (const [sid, team] of Object.entries(nextTeams)) {
      if (team === TEAM.red || team === TEAM.blue) this.lobbyTeams.set(sid, team);
    }
    if (changed) this.callbacks.onLobby(msg);
  }

  /** Host: balance humans onto Red/Blue by join order (fewest humans first). */
  rebalanceLobbyTeams(): void {
    if (this.mode !== 'teams') {
      this.lobbyTeams.clear();
      return;
    }
    const ordered = [...this.present.values()].sort(
      (a, b) => a.joinedAt - b.joinedAt || (a.sid < b.sid ? -1 : 1),
    );
    const next = new Map<string, TeamId>();
    let red = 0;
    let blue = 0;
    for (const m of ordered) {
      const team: TeamId = red <= blue ? TEAM.red : TEAM.blue;
      next.set(m.sid, team);
      if (team === TEAM.red) red++;
      else blue++;
    }
    this.lobbyTeams = next;
  }

  private teamsPayload(): string {
    const obj: Record<string, number> = {};
    for (const [sid, team] of this.lobbyTeams) obj[sid] = team;
    return JSON.stringify(obj);
  }

  /** Host (or migrating host): adopt or start a lobby countdown. */
  beginLobby(startsAt = Date.now() + LOBBY_MS): void {
    this.matchPhase = 'lobby';
    this.startsAt = startsAt;
    this.broadcastLobby();
    this.callbacks.onLobby(this.lobbyPayload());
  }

  /** Host: mark the match live and tell every client to leave the lobby. */
  markPlaying(): void {
    this.matchPhase = 'playing';
    this.broadcastLobby();
    this.callbacks.onLobby(this.lobbyPayload());
  }

  private lobbyPayload(): LobbyMsg {
    const teams: Record<string, number> = {};
    for (const [sid, team] of this.lobbyTeams) teams[sid] = team;
    return {
      h: this.sid,
      phase: this.matchPhase === 'unknown' ? 'lobby' : this.matchPhase,
      startsAt: this.startsAt,
      mode: this.mode,
      teams: this.mode === 'teams' ? teams : {},
      ww: WORLD.width,
      wh: WORLD.height,
    };
  }

  /** Host: keep the existing countdown when taking over a lobby mid-wait. */
  adoptLobby(startsAt: number): void {
    this.matchPhase = 'lobby';
    this.startsAt = startsAt > 0 ? startsAt : Date.now() + LOBBY_MS;
    this.broadcastLobby();
  }

  /** Test hook: shrink the remaining lobby wait without changing the shared protocol. */
  shortenLobby(ms: number): void {
    if (!this.isHost || this.matchPhase !== 'lobby') return;
    this.startsAt = Date.now() + Math.max(0, ms);
    this.broadcastLobby();
  }

  broadcastLobby(): void {
    if (!this.channel || !this.isHost || this.matchPhase === 'unknown') return;
    if (this.mode === 'teams') this.rebalanceLobbyTeams();
    const teams: Record<string, number> = {};
    for (const [sid, team] of this.lobbyTeams) teams[sid] = team;
    const payload: LobbyMsg = {
      h: this.sid,
      phase: this.matchPhase,
      startsAt: this.startsAt,
      mode: this.mode,
      teams: this.mode === 'teams' ? teams : {},
      ww: WORLD.width,
      wh: WORLD.height,
    };
    void this.channel.send({ type: 'broadcast', event: 'lobby', payload });
  }

  private onSnapshot(msg: SnapshotMsg): void {
    if (!msg || this.isHost) return;
    if (this.hostSidValue && msg.h !== this.hostSidValue) return;
    // A live snapshot means the match is running — late joiners skip the lobby.
    if (this.matchPhase !== 'playing') {
      this.matchPhase = 'playing';
      this.callbacks.onLobby({ h: msg.h, phase: 'playing', startsAt: this.startsAt || Date.now() });
    }
    this.mirror.applySnapshot(msg, performance.now());
  }

  private onInput(msg: InputMsg): void {
    if (!this.isHost || !msg || typeof msg.s !== 'string') return;
    this.remoteDir.set(msg.s, { dx: clampDir(msg.dx), dy: clampDir(msg.dy), at: performance.now() });
  }

  private onAction(msg: ActionMsg): void {
    if (!msg || typeof msg.s !== 'string') return;
    if (msg.a === 'start') {
      if (this.isHost) this.callbacks.onStartRequest(msg.s);
      return;
    }
    if (msg.a === 'loadout') {
      const claim = sanitizeClaim(msg);
      if (claim) this.recordLoadout(msg.s, claim);
      return;
    }
    if (!this.isHost) return;
    if (msg.a === 'respawn') {
      this.respawnQueue.push(msg.s);
      return;
    }
    if (msg.a !== 'split' && msg.a !== 'eject' && msg.a !== 'pwr0' && msg.a !== 'pwr1') return;
    const q = this.actionQueue.get(msg.s) ?? [];
    if (q.length < ACTION_QUEUE_CAP) q.push(msg.a);
    this.actionQueue.set(msg.s, q);
  }

  private recordLoadout(sid: string, claim: LoadoutClaim): void {
    if (this.loadoutClaims.has(sid)) return;
    this.loadoutClaims.set(sid, claim);
    this.freshLoadouts.push(sid);
  }

  /** Loadout claimed by `sid` (including this peer's own), if any. */
  loadoutFor(sid: string): LoadoutClaim | undefined {
    return this.loadoutClaims.get(sid);
  }

  /** Host: sids whose claim arrived since the last drain. */
  drainLoadouts(): string[] {
    const out = this.freshLoadouts;
    this.freshLoadouts = [];
    return out;
  }

  /** Announce this player's match loadout. Safe to repeat; the first claim per sid sticks. */
  sendLoadout(l: (string | null)[], n: number[]): void {
    const claim = sanitizeClaim({ s: this.sid, a: 'loadout', l, n });
    if (!claim) return;
    this.recordLoadout(this.sid, claim);
    if (!this.channel) return;
    const payload: ActionMsg = { s: this.sid, a: 'loadout', l: claim.l, n: claim.n };
    void this.channel.send({ type: 'broadcast', event: 'act', payload });
  }

  /** Client: sends the sampled intent. Direction is throttled; split and eject are one-shot messages. */
  sendIntent(intent: InputIntent): void {
    if (!this.channel || this.isHost) return;
    if (intent.split) this.sendAction('split');
    if (intent.eject) this.sendAction('eject');
    if (intent.power0) this.sendAction('pwr0');
    if (intent.power1) this.sendAction('pwr1');
    const now = performance.now();
    const dx = round2(clampDir(intent.dirX));
    const dy = round2(clampDir(intent.dirY));
    const elapsed = now - this.lastSent.at;
    const changed = Math.abs(dx - this.lastSent.dx) + Math.abs(dy - this.lastSent.dy) > 0.02;
    if (!((changed && elapsed >= NET.inputMinIntervalMs) || elapsed >= NET.inputHeartbeatMs)) return;
    this.lastSent = { dx, dy, at: now };
    const payload: InputMsg = { s: this.sid, dx, dy };
    void this.channel.send({ type: 'broadcast', event: 'in', payload });
  }

  sendAction(a: ActionKind): void {
    if (!this.channel) return;
    if (a === 'start' && this.isHost) {
      this.callbacks.onStartRequest(this.sid);
      return;
    }
    const payload: ActionMsg = { s: this.sid, a };
    void this.channel.send({ type: 'broadcast', event: 'act', payload });
  }

  requestStart(): void {
    this.sendAction('start');
  }

  /** Host: latest remote intents keyed by owner id, with one-shot split/eject consumed for this tick. */
  hostIntents(ownerBySid: ReadonlyMap<string, number>, now: number): Map<number, InputIntent> {
    const out = new Map<number, InputIntent>();
    for (const [sid, ownerId] of ownerBySid) {
      const dir = this.remoteDir.get(sid);
      const fresh = !!dir && now - dir.at < NET.inputStaleMs;
      const queue = this.actionQueue.get(sid);
      let split = false;
      let eject = false;
      if (queue?.length) {
        const si = queue.indexOf('split');
        if (si >= 0) {
          split = true;
          queue.splice(si, 1);
        }
        const ei = queue.indexOf('eject');
        if (ei >= 0) {
          eject = true;
          queue.splice(ei, 1);
        }
      }
      const power0 = takeAction(queue, 'pwr0');
      const power1 = takeAction(queue, 'pwr1');
      out.set(ownerId, {
        dirX: fresh && dir ? dir.dx : 0,
        dirY: fresh && dir ? dir.dy : 0,
        split,
        eject,
        power0,
        power1,
      });
    }
    return out;
  }

  drainRespawns(): string[] {
    const out = this.respawnQueue;
    this.respawnQueue = [];
    return out;
  }

  /** Host: called every tick so the next snapshot carries the room's events. */
  recordEvents(events: SimEvent[]): void {
    if (!events.length) return;
    const tuples = eventTuples(events);
    if (!tuples.length) return;
    this.pendingEvents.push(...tuples);
    if (this.pendingEvents.length > EVENT_QUEUE_CAP) {
      this.pendingEvents.splice(0, this.pendingEvents.length - EVENT_QUEUE_CAP);
    }
  }

  /** Host: next join or resync sends the complete food and virus sets. */
  requestFullSync(): void {
    this.forceFull = true;
  }

  /** Host: broadcasts the current world as a snapshot (food as diffs, or a full resync). */
  broadcastSnapshot(world: World, now: number): void {
    if (!this.channel || !this.isHost) return;
    const full = this.forceFull || now - this.lastFullAt >= NET.fullResyncMs;

    const sidByOwner = new Map<number, string>();
    for (const o of world.owners) if (o.sid) sidByOwner.set(o.id, o.sid);
    const sidOf = (ownerId: number) => sidByOwner.get(ownerId) ?? '';

    // Cull food to the union of human interest radii so large arenas stay cheap.
    const visible = foodInHumanAoi(world, this.humanFocus);
    const fa: FoodTuple[] = [];
    if (!full) {
      // Magnet-moved pellets are re-sent so clients see them sweep in.
      const moved = world.movedFood;
      for (const f of visible) {
        if (!this.knownFood.has(f.id) || moved.has(f.id)) fa.push(foodTuple(f));
      }
    }
    world.movedFood.clear();
    const visibleIds = new Set(visible.map((f) => f.id));
    const fr: number[] = [];
    if (!full) {
      for (const id of this.knownFood) if (!visibleIds.has(id)) fr.push(id);
    }

    this.snapCount += 1;
    const msg: SnapshotMsg = {
      t: world.tick,
      h: this.sid,
      ww: world.width,
      wh: world.height,
      c: world.cells.map(cellTuple),
      r: rosterFor(world, sidOf),
      e: world.ejectiles.map(ejectTuple),
      fa: full ? [] : fa,
      fr,
      ev: this.pendingEvents,
      hs: world.hotspots.map(hotspotTuple),
    };
    // Low-rate owner centroids so off-screen arrows stay accurate without bloating every snap.
    if (full || this.snapCount % NET.beaconEvery === 0) {
      msg.fb = ownerBeacons(world).map(beaconTuple);
    }
    // Power state: immediately when a loadout/charge/timer flips, otherwise at beacon cadence.
    const pw = powersTuples(world);
    const pwKey = powersChangeKey(pw);
    if (full || pwKey !== this.lastPowersKey || this.snapCount % NET.beaconEvery === 0) {
      msg.pw = pw;
      this.lastPowersKey = pwKey;
    }
    if (full) {
      msg.full = { f: visible.map(foodTuple), v: world.viruses.map(virusTuple) };
      this.lastFullAt = now;
      this.forceFull = false;
    }
    this.knownFood = visibleIds;
    this.pendingEvents = [];
    void this.channel.send({ type: 'broadcast', event: 'snap', payload: msg });
  }
}

interface HumanFocus {
  x: number;
  y: number;
  mass: number;
  spread: number;
}

/**
 * Radius around a human's focus that covers what their camera can show: the zoomed-out
 * width (mass view or the framed spread of their cells), reached to the corner of a tall
 * phone viewport, plus a food pad so pellets stream in before they are on screen.
 */
function aoiRadius(focus: HumanFocus): number {
  const massView = PLAYER.viewBase + Math.sqrt(Math.max(focus.mass, 1)) * 38;
  const extent = Math.max(massView, focus.spread * 2 * CAMERA.framePad);
  return Math.max(NET_AOI.minRadius, extent * NET_AOI.reach + NET_AOI.foodPad);
}

/**
 * Food inside any human's view: one room-wide AOI shared by every client. Humans without
 * cells (dead or spectating) keep their last known focus so their view still streams food.
 */
function foodInHumanAoi(world: World, focus: Map<number, HumanFocus>): FoodState[] {
  const hubs: { x: number; y: number; r2: number }[] = [];
  const humanIds = new Set<number>();
  for (const o of world.owners) {
    if (!o.isPlayer) continue;
    humanIds.add(o.id);
    const mine = world.cells.filter((c) => c.ownerId === o.id);
    if (mine.length) {
      let mx = 0;
      let my = 0;
      let m = 0;
      for (const c of mine) {
        mx += c.x * c.mass;
        my += c.y * c.mass;
        m += c.mass;
      }
      mx /= m;
      my /= m;
      let spread = 0;
      for (const c of mine) {
        spread = Math.max(spread, Math.hypot(c.x - mx, c.y - my) + massToRadius(c.mass));
      }
      focus.set(o.id, { x: mx, y: my, mass: m, spread });
    }
    const f = focus.get(o.id);
    if (!f) continue;
    const r = aoiRadius(f);
    hubs.push({ x: f.x, y: f.y, r2: r * r });
  }
  for (const id of focus.keys()) if (!humanIds.has(id)) focus.delete(id);
  if (!hubs.length) {
    // Lobby / empty: stream a modest center slice so clients still warm the field.
    const cx = world.width * 0.5;
    const cy = world.height * 0.5;
    const r2 = NET_AOI.minRadius * NET_AOI.minRadius;
    hubs.push({ x: cx, y: cy, r2 });
  }
  return world.food.filter((f) => hubs.some((h) => (f.x - h.x) ** 2 + (f.y - h.y) ** 2 <= h.r2));
}

function takeAction(queue: ActionKind[] | undefined, kind: ActionKind): boolean {
  if (!queue?.length) return false;
  const i = queue.indexOf(kind);
  if (i < 0) return false;
  queue.splice(i, 1);
  return true;
}

function subscribeWithin(ch: RealtimeChannel, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(false), ms);
    ch.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        window.clearTimeout(timer);
        resolve(true);
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        window.clearTimeout(timer);
        resolve(false);
      }
    });
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((res) => window.setTimeout(res, ms));
}
