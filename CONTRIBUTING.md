# Contributing

## Issues and pull requests

Xue has one maintainer, so review time limits what can be merged. A pull
request that meets the four conditions below is reviewed. One that does not
is closed without review.

- **Agreed in an issue first.** Anything larger than a small fix (a typo, a
  broken link, a bug with a one-line cause) starts as an issue that
  describes the problem. The code follows after the maintainer has agreed
  there on the problem and on the approach. New features, new UI, new
  dependencies and changes to the renderer or to a format always start this
  way. An issue opened together with its pull request, or after it, is
  handled as part of that pull request.
- **One open pull request per contributor.** The next one follows once the
  current one is merged or closed, and each holds one change. Several
  opened together are closed together.
- **Run by its author.** `make test` and `make lint` pass on the author's
  machine. A change to anything visible has also been opened in a browser
  on a real run, one built with `make mvp` or the published data, with the
  live basemap and terrain tiles and in both themes
  ([seeing a change in the browser](#seeing-a-change-in-the-browser)),
  and the pull request carries screenshots from before and after. A change
  to the encoder or to a source has built a real run end to end. Synthetic
  fixtures and offline tiles replace neither. The description lists what
  was run and what was left out.
- **Understood by its author.** Code written with an AI assistant or a
  coding agent is held to the same conditions as any other. Its author has
  read every line, can explain it and answers the review. A description
  that leaves a check to the reviewer ("not tested against live data")
  marks the pull request as unverified.

## Setup

```sh
uv sync            # .venv with NumPy and the xuepy wheel; always use .venv/bin/python
npm ci
make check         # GDAL, zstd, node, wasm-pack versions
make wasm          # the browser decoder; the frontend does not build without it
make mvp           # one GFS run and the frontend; `make serve` to view it
```

Full requirements: [docs/contribution/setup.md](docs/contribution/setup.md).

## Seeing a change in the browser

The basemap, the terrain and the published data are live services. They
answer a browser on `localhost` and refuse other local origins:

| Service | Admits |
|---|---|
| Protomaps basemap (the shell's key) | `localhost` on any port, not `127.0.0.1` |
| Mapterhorn terrain (`tiles.mapterhorn.com`) | any origin |
| Xue's published data (`dataset.ringsaturn.me/xue/`) | `http://localhost:5173` only |

Against the published data, which needs no build of your own:

```sh
make wasm
VITE_DATA_BASE_URL=https://dataset.ringsaturn.me/xue/ npx vite --port 5173 --strictPort
# open http://localhost:5173/
```

Against a run you built with `make mvp` (the dev server cannot serve the
Zarr stores, so this goes through the production build):

```sh
make mvp
make serve
# open http://localhost:4173/, not the 127.0.0.1 address it prints
```

The first paint takes 20 to 40 seconds. A blank basemap or failing data
requests come from the address bar (`127.0.0.1`, another port) or from a
machine or sandbox without network access, not from the services. A
coding agent working in a sandbox has to be given network access and
browse these same addresses; its offline tiles and synthetic data do not
count as having opened the change.

## Three implementations, one format

The Python encoder (`xuebuild/`), the Rust decoder and native encoder
(`rust/`) and the TypeScript frontend (`web/src/`) must agree. The Python
encoder is the reference. The rules for changing them together (order of
change, parity, shell before data) are in
[`.claude/rules/cross-implementation.md`](.claude/rules/cross-implementation.md)
and
[`.claude/rules/delivery-and-deploy.md`](.claude/rules/delivery-and-deploy.md);
the deploy steps are in
[releasing](docs/contribution/releasing.md#deploy-order).

## Tests

```sh
make test          # Rust + Python + web unit tests, including encoder parity
```

Formatting and lints (ruff, rustfmt, clippy, biome; CI runs the same):

```sh
make fmt           # format and apply the safe fixes
make lint          # check only
```

Single tests and what each suite holds:
[docs/contribution/testing.md](docs/contribution/testing.md). Browser tests
(`make test-e2e`) run in CI.

## Commits

- Subjects are lowercase and imperative, optionally with a scope:
  `web: keep the playhead on a new run`, `ci: …`, `docs: …`, `fix: …`.
- Never commit generated or fetched data: `data/raw/`, `data/work/`,
  `dist/`, `dist-deploy/`, `web/public/data/<model>.<run>/`,
  `web/src/wasm/`, `tests/fixtures/generated/`.

## More

Architecture, pipeline, sources, frontend, publishing and releasing:
[docs/contribution/](docs/contribution/README.md).
Coding agents: [AGENTS.md](AGENTS.md) and `.claude/rules/`.
