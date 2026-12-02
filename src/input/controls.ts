import { PHYSICS } from '../config';
import type { InputIntent } from '../sim/world';

export class Controls {
  /** Pointer aim in screen coords relative to canvas. */
  pointerX = 0;
  pointerY = 0;
  hasPointer = false;
  private aimPointerId: number | null = null;

  private splitQueued = false;
  private ejectHeld = false;
  private ejectCooldown = 0;
  private powerQueued: [boolean, boolean] = [false, false];
  private powerBtns: HTMLElement[] = [];

  /** Mobile joystick */
  joyActive = false;
  joyOriginX = 0;
  joyOriginY = 0;
  joyX = 0;
  joyY = 0;
  joyTouchId: number | null = null;

  private splitTouchId: number | null = null;
  private ejectTouchId: number | null = null;

  private canvas: HTMLCanvasElement;
  private splitBtn: HTMLElement | null = null;
  private ejectBtn: HTMLElement | null = null;
  private joyZone: HTMLElement | null = null;

  enabled = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }

  bindUi(splitBtn: HTMLElement, ejectBtn: HTMLElement, joyZone: HTMLElement, powerBtns: HTMLElement[] = []): void {
    this.splitBtn = splitBtn;
    this.ejectBtn = ejectBtn;
    this.joyZone = joyZone;
    this.powerBtns = powerBtns;
  }

  attach(): void {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onFocusLost);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    this.splitBtn?.addEventListener('pointerdown', this.onSplitBtn);
    this.ejectBtn?.addEventListener('pointerdown', this.onEjectBtnDown);
    this.ejectBtn?.addEventListener('pointerup', this.onEjectBtnUp);
    this.ejectBtn?.addEventListener('pointercancel', this.onEjectBtnUp);
    this.ejectBtn?.addEventListener('pointerleave', this.onEjectBtnUp);
    for (const b of this.powerBtns) b.addEventListener('click', this.onPowerBtn);
  }

  detach(): void {
    for (const b of this.powerBtns) b.removeEventListener('click', this.onPowerBtn);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onFocusLost);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    this.splitBtn?.removeEventListener('pointerdown', this.onSplitBtn);
    this.ejectBtn?.removeEventListener('pointerdown', this.onEjectBtnDown);
    this.ejectBtn?.removeEventListener('pointerup', this.onEjectBtnUp);
    this.ejectBtn?.removeEventListener('pointercancel', this.onEjectBtnUp);
    this.ejectBtn?.removeEventListener('pointerleave', this.onEjectBtnUp);
  }

  private onFocusLost = (): void => {
    this.ejectHeld = false;
    this.clearAimPointer();
  };

  private onVisibilityChange = (): void => {
    if (document.visibilityState !== 'visible') {
      this.ejectHeld = false;
      this.clearAimPointer();
    }
  };

  private setAimPointer(id: number, x: number, y: number): void {
    this.aimPointerId = id;
    this.pointerX = x;
    this.pointerY = y;
    this.hasPointer = true;
  }

  private clearAimPointer(): void {
    this.aimPointerId = null;
    this.hasPointer = false;
  }

  private onSplitBtn = (e: PointerEvent): void => {
    if (!this.enabled) return;
    e.preventDefault();
    e.stopPropagation();
    this.splitQueued = true;
    this.splitTouchId = e.pointerId;
  };

  private onPowerBtn = (e: MouseEvent): void => {
    if (!this.enabled) return;
    e.preventDefault();
    e.stopPropagation();
    const slot = Number((e.currentTarget as HTMLElement).dataset.slot);
    if (slot === 0 || slot === 1) this.powerQueued[slot] = true;
  };

  private onEjectBtnDown = (e: PointerEvent): void => {
    if (!this.enabled) return;
    e.preventDefault();
    e.stopPropagation();
    this.ejectHeld = true;
    this.ejectTouchId = e.pointerId;
  };

  private onEjectBtnUp = (e: PointerEvent): void => {
    if (this.ejectTouchId != null && e.pointerId !== this.ejectTouchId) return;
    this.ejectTouchId = null;
    this.ejectHeld = false;
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.enabled) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    const onPowerButton = !!t && this.powerBtns.includes(t);
    if (e.code === 'Space' && !onPowerButton) {
      e.preventDefault();
      this.splitQueued = true;
    }
    if (e.code === 'KeyW') {
      e.preventDefault();
      this.ejectHeld = true;
    }
    if (!e.repeat && (e.code === 'Digit1' || e.code === 'Numpad1')) this.powerQueued[0] = true;
    if (!e.repeat && (e.code === 'Digit2' || e.code === 'Numpad2')) this.powerQueued[1] = true;
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'KeyW') this.ejectHeld = false;
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.enabled) return;
    if (this.joyTouchId === e.pointerId && this.joyActive) {
      this.updateJoy(e.clientX, e.clientY);
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    this.setAimPointer(e.pointerId, e.clientX - rect.left, e.clientY - rect.top);
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.enabled) return;
    const target = e.target as HTMLElement;

    if (this.splitBtn && (target === this.splitBtn || this.splitBtn.contains(target))) {
      this.splitQueued = true;
      this.splitTouchId = e.pointerId;
      e.preventDefault();
      return;
    }
    if (this.ejectBtn && (target === this.ejectBtn || this.ejectBtn.contains(target))) {
      this.ejectHeld = true;
      this.ejectTouchId = e.pointerId;
      e.preventDefault();
      return;
    }

    // Left half of screen on coarse pointers → joystick
    const isTouch = e.pointerType === 'touch' || matchMedia('(pointer: coarse)').matches;
    if (isTouch && this.joyZone) {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      if (x < rect.width * 0.55) {
        this.joyActive = true;
        this.joyTouchId = e.pointerId;
        this.joyOriginX = e.clientX;
        this.joyOriginY = e.clientY;
        this.joyX = 0;
        this.joyY = 0;
        this.syncJoyDom();
        e.preventDefault();
        return;
      }
    }

    const rect = this.canvas.getBoundingClientRect();
    this.setAimPointer(e.pointerId, e.clientX - rect.left, e.clientY - rect.top);
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.pointerId === this.joyTouchId) {
      this.joyActive = false;
      this.joyTouchId = null;
      this.joyX = 0;
      this.joyY = 0;
      this.syncJoyDom();
    }
    // Mouse hover should keep aiming after click release; only clear touch aims.
    if (e.pointerId === this.aimPointerId && e.pointerType === 'touch') {
      this.clearAimPointer();
    }
    if (e.pointerId === this.splitTouchId) this.splitTouchId = null;
    if (e.pointerId === this.ejectTouchId) {
      this.ejectTouchId = null;
      this.ejectHeld = false;
    }
  };

  private updateJoy(clientX: number, clientY: number): void {
    const dx = clientX - this.joyOriginX;
    const dy = clientY - this.joyOriginY;
    const max = 56;
    const len = Math.hypot(dx, dy) || 1;
    const scale = Math.min(1, len / max);
    this.joyX = (dx / len) * scale;
    this.joyY = (dy / len) * scale;
    this.syncJoyDom();
  }

  private syncJoyDom(): void {
    if (!this.joyZone) return;
    const base = this.joyZone.querySelector('.joy-base') as HTMLElement | null;
    const knob = this.joyZone.querySelector('.joy-knob') as HTMLElement | null;
    if (!base || !knob) return;
    if (!this.joyActive) {
      this.joyZone.classList.remove('active');
      knob.style.transform = 'translate(-50%, -50%)';
      return;
    }
    this.joyZone.classList.add('active');
    const rect = this.canvas.getBoundingClientRect();
    base.style.left = `${this.joyOriginX - rect.left}px`;
    base.style.top = `${this.joyOriginY - rect.top}px`;
    knob.style.transform = `translate(calc(-50% + ${this.joyX * 56}px), calc(-50% + ${this.joyY * 56}px))`;
  }

  queueSplit(): void {
    this.splitQueued = true;
  }

  queuePower(slot: number): void {
    if (slot === 0 || slot === 1) this.powerQueued[slot] = true;
  }

  /**
   * Build intent for this tick.
   * worldAim is the pointer in world space; zoom + refRadiusWorld drive
   * classic screen-space speed scaling (full speed just outside the cell).
   */
  sample(
    dt: number,
    playerCx: number,
    playerCy: number,
    worldAimX: number,
    worldAimY: number,
    zoom = 1,
    refRadiusWorld = 20,
  ): InputIntent {
    this.ejectCooldown = Math.max(0, this.ejectCooldown - dt);

    let dirX = 0;
    let dirY = 0;

    if (this.joyActive) {
      dirX = this.joyX;
      dirY = this.joyY;
    } else if (this.hasPointer) {
      const dx = worldAimX - playerCx;
      const dy = worldAimY - playerCy;
      const worldDist = Math.hypot(dx, dy);
      // Screen-space distance so zoom does not change when full speed kicks in
      const screenDist = worldDist * Math.max(zoom, 1e-4);
      const fullSpeedPx =
        refRadiusWorld * Math.max(zoom, 1e-4) + PHYSICS.pointerFullSpeedMarginPx;
      const scale = Math.min(1, screenDist / Math.max(fullSpeedPx, 1));
      if (worldDist > 1e-4) {
        dirX = (dx / worldDist) * scale;
        dirY = (dy / worldDist) * scale;
      }
    }

    const split = this.splitQueued;
    this.splitQueued = false;

    let eject = false;
    if (this.ejectHeld && this.ejectCooldown <= 0) {
      eject = true;
      this.ejectCooldown = 0.085;
    }

    const [power0, power1] = this.powerQueued;
    this.powerQueued = [false, false];

    return { dirX, dirY, split, eject, power0, power1 };
  }
}
