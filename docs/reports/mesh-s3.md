---
created_at: 2026-12-17T21:30:00Z
updated_at: 2026-12-18T22:00:00Z
tags:
    - report
    - spike
    - mesh
    - rust
    - ci
    - packaging
---
# Mesh spike S3: building, testing and shipping claudio-mesh

Spike S3 of [plans/people-projects-mesh.md](../plans/people-projects-mesh.md) (§8, §10, §13 item 7):
the Rust daemon of [mesh-daemon.md](../mesh-daemon.md) built and checked in CI, and carried by every
package. What was built is described in [mesh-daemon.md, Packaging and CI](../mesh-daemon.md#packaging-and-ci);
this report has the numbers, what they predict for CI, and what the first CI run still has to say.

**Every number below was measured on one machine** (PC-Yeyo, 16 threads, Linux, rustc 1.100.1) unless
it says *estimate*. Cargo was held to `-j4` to approximate a 4-vCPU runner, which this machine still
outruns: read the times as a floor for CI.

## What was done

- **CI** (`ci.yml`): two jobs, `mesh` (`cargo fmt --check`, `clippy --locked --all-targets -- -D
  warnings`, `cargo test --locked`) and `mesh-build` (the `dist` binary, uploaded as an artifact). Both
  are content-addressed on the crate's files and the toolchain pin, and the dependencies are cached
  with `Swatinem/rust-cache`. The two `unit-core` parts wait for `mesh-build`, download the binary and
  run with `CLAUDIO_MESH_BIN`, so `packages/core/test/mesh-daemon.test.ts` runs in CI (it passes
  against the `dist` binary here, 0.75 s in the test, 3.0 s for the file). The `test` gate requires
  both jobs; the docs-only path skips them.
- **Release** (`mesh.yml`, called by `desktop.yml`): the binary for linux x64, linux arm64 and macOS
  arm64, each on a native runner (`macos-latest` for the last), attested and attached to the draft
  release as `claudio-mesh-<version>-<os>-<arch>` with a `.sha256`. The linux x64 one goes into the
  packages; the macOS one is a release asset only (not signed, not packaged).
- **Packages**: `apps/api/scripts/bundle.mjs` stages `apps/api/dist/mesh/claudio-mesh`;
  `electron-builder.yml` ships it as `<resources>/mesh` (.deb and AppImage); the Dockerfile has a
  `mesh` stage and copies the binary to `/app/mesh` (not in the headless image) and into the build
  stage's `dist/mesh`, which is what the server bundle carries.
- **The core** (`packages/core/src/mesh/supervisor.ts`): the binary is found as the setting, then the
  packaged one (`<bundle folder>/mesh`, `<bundle folder>/../mesh`, `<resourcesPath>/mesh`), then
  `CLAUDIO_MESH_BIN`, then the `PATH`. Five tests in `mesh-binary.test.ts`.
- **Cargo profile**: `[profile.dev] debug = "line-tables-only"`. Full debuginfo made one debug build's
  `target` 3.2 GB and its binary 284 MB; now 1.5 GB and 89 MB, which is what a CI cache and a
  developer's disk hold. Nothing reads the debuginfo.

## Measured

| What | Result |
| --- | --- |
| `dist` binary, linux x64 | 5,999,456 bytes (5.72 MiB), 2,842,344 gzipped; glibc 2.34 at most, links libgcc_s, libm and libc only |
| Same, built in the Dockerfile's `mesh` stage (bookworm) | 5,996,664 bytes; not byte-identical to the host's: S1 found the same bytes on two machines, here the toolchain's environment and the build path differ |
| Debug binary, full debuginfo / line tables only | 283.7 MB / 89.1 MB (target folders 3.2 GB / 1.5 GB) |
| Cold `dist` build, `-j4` | 1 min 22 s (169 CPU-s) |
| Warm `dist` build after touching the crate (dependencies built) | 43 s (the crate alone, fat LTO) |
| Cold dev build, `-j4`, full debuginfo | 2 min 16 s (499 CPU-s) |
| Cold `cargo test`, `-j4`, line tables only | 3 min 44 s (718 CPU-s); the tests themselves 0.5 s (26 unit) and 5.1 s (12 integration) |
| Warm `cargo test` | 11 s, of which 5 s the integration tests |
| `cargo fmt --check` | under 1 s |
| `cargo clippy --all-targets -D warnings`, cold check build, `-j4` | 17 s, no warning |
| Docker `mesh` stage, cold, all cores, including pulling `rust:1.100.1-bookworm` | 3 min 20 s in all; `cargo build` 1 min 32 s |
| `docker buildx build --target bundle-export` over that cached stage | 63 s; the tarball is 15.8 MB, `./mesh/claudio-mesh` in it at mode 0755, hashed in the manifest's `files` |
| Full image build (cached except the new stage) | 88 s; `/app/mesh/claudio-mesh` is `-r-xr-xr-x root` and runs as `node` |
| `pnpm desktop:dist` with the binary | 57 s (Electron and tools already cached); the .deb (122.7 MB) holds `/opt/Claudio/resources/mesh/claudio-mesh`, mode 0755, and the AppImage (145.4 MB) holds `resources/mesh/claudio-mesh` |

The daemon adds about 2.8 MB to the compressed server bundle, and 6 MB to each of the .deb and the
AppImage.

## What CI time it should add (estimates)

A GitHub runner has 4 vCPUs and is slower than this machine, so take 1.5 to 2.5 times the `-j4`
figures for a cold build. The e2e shards (about 13 minutes) set the time to green, and nothing here is
on that path.

| | Warm (the crate unchanged, main's cache present) | Cold (the crate or the toolchain changed, or no cache) |
| --- | --- | --- |
| `mesh-build` | about 0.5 min (checkout, restore 6 MB, upload) | 2 to 3.5 min |
| `mesh` | about 0.4 min (restores its marker, runs nothing) | 6 to 9 min (clippy 0.5 min, test build 5.5 to 9 min) |
| `unit-core` parts, start delayed by `mesh-build` | +0.3 min on top of the 10 s of `changes` | +2 to 3.5 min, so a part ends at about 7 to 8 min against 13 for the e2e shards |
| `static`, whose image build now compiles the `mesh` stage with no layer cache | up to +2 min | +2 to 3 min, in parallel with the Node stage; `static` goes from about 6 to about 8 to 9 min |
| Runner minutes of a full run | about +1 | about +12 |

A full run starts 14 jobs where it started 12 (6 e2e shards included). `image.yml` and the
server-bundle build use the Docker layer cache of `type=gha`, so a release without a crate change
rebuilds nothing of the daemon. The release adds `mesh.yml`'s two builds in parallel with the desktop
job's own start, so its critical path grows by one cold build at worst (2 to 3.5 min) and by seconds when
main's cache holds the binary.

Why `mesh` and `mesh-build` are two jobs: a cold test build outlasts a cold `dist` build by minutes,
and only the binary is on the unit-core parts' path. Why the release binary and not a debug one: it is
what ships, it is 15 times smaller as an artifact and it builds in less time.

## What was not measured, and why

- **Linux arm64.** This machine has no arm64 linker and installing one needs root,
  so the arm64 build, its size and its time were not measured. CI builds it on `ubuntu-24.04-arm`, a
  native runner, so there is no cross toolchain to get wrong; the assumption is that the repository is
  public, where those runners are free. If it is private the arm64 matrix entry fails and needs a
  larger runner or a cross build.
- **macOS arm64.** `mesh.yml` now builds it on a hosted Apple-silicon runner, but it was never run: there
  is no macOS machine here, and the `aarch64-apple-darwin` target is not installed, so `cargo check` for
  it was not possible. The source was read for Linux-only code and none was found (the peer check is
  tokio's `peer_cred`, portable). Nothing packages it.
- **Any CI number.** The workflows were checked with `actionlint` and the composite actions parsed, but
  nothing ran on GitHub: nothing was pushed.
- **The Rust toolchain pin, `1.100.1`**: it is what this machine runs and the `rust:1.100.1-bookworm`
  tag exists on ECR Public (`docker manifest inspect`); `rustup toolchain install 1.100.1` on a
  runner was not tried.
- **The local gates.** `test-core-1` and `test-core-2` fail in this session before running a test
  (`listen EINVAL` on tsx's socket: the session's `TMPDIR` makes the path longer than a Unix socket
  allows, and the Sluice daemon inherits it). `typecheck` and `lint` pass; the core's mesh tests were
  run by hand with `TMPDIR=/tmp`: `mesh-binary`, `mesh-service`, `mesh-client` (18 pass) and
  `mesh-daemon` with `CLAUDIO_MESH_BIN` set (1 pass).

## Still to measure on the first CI run

1. `mesh-build` and `mesh` cold, then warm on a pull request that touches no crate file, against the
   table above. The warm `mesh` job should show `cache-hit: true` for its marker.
2. Whether the cache survives: the daily run on main is the first to save; a pull request opened
   before it has no binary or `target` cache to read and builds cold. After the first main run the
   keys `mesh-bin-Linux-X64-<hash>`, `mesh-checks-<hash>` and the `rust-cache` entry should exist
   (`gh cache list`), at roughly 6 MB, a few KB and 300 to 500 MB.
3. `unit-core` start delay behind `mesh-build`, and that `mesh-daemon.test.ts` ran (not skipped) in
   the part that holds it (the log says `create a person...` passed).
4. `static`'s image step with the cold `mesh` stage. If it grows past a minute or two over the
   current, give that step `cache-from: type=gha` through `docker/build-push-action`.
5. The arm64 build on `ubuntu-24.04-arm`: whether the runner exists for this repository, its time and
   size. `ring` needs a C compiler on arm64; the runner image has one.
6. `desktop.yml`'s check that both packages hold the daemon (`dpkg-deb -c` and the unpacked
   resources), and the draft release's assets: `claudio-mesh-<v>-linux-x64`, `-arm64`, `-darwin-arm64` and
   three `.sha256`.
7. The first release's `minImage`: the Dockerfile's runtime stage changed (a `COPY` of `/app/mesh`),
   and `imageInputs` hashes that stage, so the first bundle after this requires the new image. Expected,
   as with any change to that stage; named here so it is not a surprise on `System`.

## Risks and notes

- The unit-core parts run with `CLAUDIO_MESH_BIN` set for every test file. Today nothing outside the
  mesh tests starts a daemon. When the Core wiring lands (it starts the service when it finds a
  binary), a core test that builds a `Core` without a setting would find the daemon in CI and not at
  home. Hand that test `binPath: null` and an empty environment, or give the unit-core step the variable
  only for `mesh-daemon.test.ts`.
- A pull request's caches are readable by that pull request alone, so the workflows save only on the
  default branch; a long-lived branch builds the daemon cold after each change to the crate.
- The binary needs glibc 2.34 (Debian 12, Ubuntu 22.04). Debian 11 cannot run it, nor can a musl
  distribution; the Electron 45 the app ships needs a newer glibc anyway, and the image is bookworm.
  A static musl build would lift that at the cost of a second target to test; not needed by any package.
- `apps/desktop/package.json` was not touched: the staging lives in `bundle.mjs`, which every
  `desktop:dist` already runs. A `pnpm desktop:dist` without `CLAUDIO_MESH_BIN` and without a built
  `crates/claudio-mesh/target/dist/claudio-mesh` packs no mesh and says so in the log; only the release
  workflow refuses that.

## Related

[[plans/people-projects-mesh.md]] · [[mesh-daemon.md]] · [[reports/mesh-s1-lan.md]] ·
[[decisions/ci-split-checks.md]] · [[decisions/local-verify-gates.md]]
