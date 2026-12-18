# FieldStamp

A GPS camera for site work: every photo gets the address, coordinates, time, compass
direction, altitude and your note printed on it, plus the same data in standard EXIF tags.
Photos are filed by project into the gallery (DCIM/FieldStamp/<project>), and each project
turns into a PDF site report in one tap. Free, with one banner ad.

Built with [Tauri 2](https://tauri.app): a Rust core shared by Android and iOS, and an
HTML/TypeScript interface.

## What it fixes

The 1-star reviews of popular GPS camera apps keep coming back to the same things, so:

- **Wrong or stale address**: the accuracy is always on screen, the address is looked up
  again when you move, and you can correct it (it sticks for that spot).
- **Two photos per shot**: exactly one stamped photo, unless you turn on "also keep the
  unstamped photo".
- **Low resolution**: full-resolution stills when the phone offers them, not a screen grab.
- **Locked features**: every stamp style, field, report and export is free.

## Layout

| Path | What |
| --- | --- |
| `crates/fieldstamp-core` | EXIF GPS writer, PDF reports, project store, coordinate/time formatting (with tests) |
| `src-tauri` | App commands: saving shots, projects, reports, sharing |
| `plugins/mobilekit` | Native bits: AdMob banner, GPS + compass, address lookup, gallery, share sheet (Kotlin + Swift) |
| `src` | Screens: camera, projects, site map, stamp layout, photo viewer |
| `branding` | Icon, feature graphic, store screenshots |

## Build

```sh
npm ci
cargo test --manifest-path crates/fieldstamp-core/Cargo.toml
npm run dev                                   # screens in a browser, with a simulated camera and GPS
npm run tauri android build -- --apk --debug   # test APK
```

CI builds a debug APK on every push to `main` (Releases → "Test build"), an iOS simulator
build, and on the `release` branch an unsigned Play bundle (`release-artifacts` branch).

Privacy policy: [PRIVACY.md](PRIVACY.md).
