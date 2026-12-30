# indoor-trainer

A web app for structured indoor cycling on a Bluetooth smart trainer, made for the Bluefy browser on iPhone.

- App: https://ridingeagle.github.io/indoor-trainer/
- Trainer test page: https://ridingeagle.github.io/indoor-trainer/test/

Rides, workouts and settings stay on the phone. There is no build step and there are no dependencies.

| File | Purpose |
|---|---|
| `js/core.js` | Workouts, ride engine, averages, FIT export |
| `js/ble.js` | Trainer (FTMS), cadence and heart rate connections |
| `js/app.js` | Screens, sound, storage, export |

When changing a script or the stylesheet, raise its `?v=` number in `index.html` so phones load the new version.

Tests: `node --test test/core.test.js`, and with Playwright `node test/app.test.js ride`, `ramp` and `layout`.
