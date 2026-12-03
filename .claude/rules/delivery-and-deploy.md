---
paths:
  - ".github/workflows/**"
  - "Makefile"
  - "mk/**"
  - "scripts/**"
  - "xuebuild/{manifest,stac,stacindex,assemble,native,liveitem}.py"
  - "rust/xue-worker/**"
  - "rust/**/Cargo.toml"
  - "pyproject.toml"
  - "wrangler.jsonc"
---

# Delivery, deploy and release rules

Background: [`docs/contribution/delivery.md`](../../docs/contribution/delivery.md),
[`publishing.md`](../../docs/contribution/publishing.md),
[`releasing.md`](../../docs/contribution/releasing.md).

## The data contract

- Per source, two mutable objects take a run live: the live pointer
  (`latest.json` for GFS, `latest-<model>.json` otherwise) and the live
  STAC Item (`<source>/item.json`, with its Collection). The shell opens a
  run from the Item first and from the pointer only where the Item cannot
  be read, so the two must name the same run. They are **always written
  last**, back to back (the pointer, then the Item and the Collection),
  after every artifact and the manifest they name. Never upload one
  without the other: `upload-r2-pointer` refuses a pointer whose local Item
  names another run, `check-live-run` refuses an Item it cannot read and
  warns when the Item and the pointer differ (the publish rewrites both),
  and every prune keeps a run either one names
  (`xue live-item`, [`publishing.md`](../../docs/contribution/publishing.md#the-pointer-and-the-live-item);
  `tests/test_r2_recipes.py` holds `check-live-run`, `live-item-run`,
  `prune-r2` and `prune-r2-rounds` to it).
  The same holds for a point product's pointer and live Item, and for
  `showcase.json` and `showcase/items.json`.
- Everything else is immutable and addressed with `?v=<crc32>`. **Never
  overwrite an object under an unchanged `?v=`**: viewers' range requests
  would decode the wrong bytes. Rolling windows publish each rebuild under
  a new `--round HHMM` directory for this reason.
- Manifest paths resolve relative to the manifest URL. Production hostnames
  appear in the frontend only through `web/src/site/site.ts` (and are mirrored in
  `xuebuild/stacindex.py`).
- R2 bills per operation: publish few, large objects. Point products are
  one JSONL per issue plus byte offsets in the index, never one object per
  station. Keep the multipart threshold in `scripts/aws-config`.

## Two-sided deploys: shell first

An old cached shell rejects what it does not know. **Deploy the Pages shell
before publishing data** that:

- widens the manifest schema, bumps the container version or bumps the
  bundle metadata version;
- comes from a **new source id** (`FORECAST_MODELS` in `web/src/data/models.ts`
  must know it);
- needs new frontend chart knowledge to render well. (An unknown bundle id
  is rendered generically, so it is not strictly required.)

## Encoder selection and releases

- `publish.yml` (every forecast) and `publish-mrms.yml` pin
  `XUE_ENCODER=native`, so a silent fallback to the slow path fails loudly.
  Do not unpin them. The other rounds workflows resolve the encoder with
  `native.knows_source` ([`encoder.md`](../../docs/encoder.md#in-the-build-pipeline)).
- The wheel carries no tables: every call hands it the registry document
  (`docs/registry.md`), so a variable, bundle or source change is a `main`
  commit with the regenerated `rust/xue/registry.json` and no release. A new
  rule, derivation, codebook type or ingest path is an encoder change and
  goes out on a `release/0.N` branch; `main` never holds an encoder change
  without its wheel, and the floor is never raised before the wheel is on
  PyPI. The steps and the reasons are in
  [`releasing.md`](../../docs/contribution/releasing.md); use the `release`
  skill.
- Never chain a commit or push behind a pipe that hides an exit code
  (`make test | tail`, `uv lock | grep`). Gate on the command's own status.

## Never

- Never name the private CMA archive's sync repository or its bucket in
  this repo, its docs or any published metadata (`XUE_CMA_ARCHIVE` is the
  only handle).
- Never reference the private `plans/` symlink in commits, code or docs.
- Never commit generated or fetched data (`data/`, `dist*/`,
  `web/public/data/<model>.<run>/`, `web/src/wasm/`,
  `tests/fixtures/generated/`).
- Never run upload, prune or deploy targets without being asked: they act on
  the production bucket.
