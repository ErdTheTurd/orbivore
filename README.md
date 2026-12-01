# Orbivore

An original single-player cell-eating arena. Grow by gulping pellets and smaller orbs, split and eject mass, and dodge the bigger bloomers. Soft jelly cells, juicy feedback, and bot rivals with personalities.

## Play

Live build (after Pages is enabled): https://erdtheturd.github.io/orbivore/

## Develop

```bash
npm install
npm run dev
npm run build
```

Static client only — no server, no analytics, no third-party services. Nickname is stored in `localStorage` on your device.

## Controls

| Input | Action |
| --- | --- |
| Mouse / drag | Steer |
| Space / Split button | Split |
| W / Eject button | Eject mass |
| Mute toggle | Synthesized SFX on/off |

## Architecture notes

Simulation runs on a fixed 60 Hz tick with serializable world state (`World.serialize` / `World.fromSnapshot`), separate from Canvas2D rendering — ready for a future multiplayer layer without networking in v1.
