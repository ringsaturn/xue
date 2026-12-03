# Historical cases (showcase/cases/*.json → web/public/data/showcase/). CASE
# names one or more; a case is permanent and nothing prunes it.
# CASES_DIR=showcase/cases-local points at scratch definitions.
CASES_DIR ?= showcase/cases

.PHONY: showcase showcase-check showcase-refresh live-showcase-catalog upload-r2-showcase

showcase: ## Build showcase cases (CASE=<id>...)
	$(PYTHON) -m xuebuild showcase build --cases-dir $(CASES_DIR) $(FORCE) $(CASE)

showcase-check: ## Validate case definitions
	$(PYTHON) -m xuebuild showcase check --cases-dir $(CASES_DIR) $(CASE)

# The catalog is collected from what is on disk, so a fresh runner pulls the
# live cases' sidecars first; a one-case catalog would unlist the rest. A
# radar case's row is measured from its window manifest, an index.json
# inside the case directory, so those come too; a fire window's row is
# checked against its sensor files, the JSONL beside its index; a river
# index's row is checked against every store, GeoParquet, gauge line and
# extent in the case's river/ directory, so that directory comes whole; a
# context file's row is measured from the file, so the .geojson comes too.
live-showcase-catalog: ## Pull the published cases' sidecars, manifests, radar, fire, river and context data
	@set -e; mkdir -p web/public/data/showcase; \
	$(S3) sync $(R2_ROOT)/showcase/ web/public/data/showcase/ \
		--exclude "*" --include "*/case.json" --include "*/manifest.json" --include "*/index.json" --include "*.jsonl" --include "*/river/*" --include "*.geojson" --only-show-errors; \
	echo "live cases: $$(ls web/public/data/showcase/*/case.json 2>/dev/null | wc -l | tr -d ' ')"

showcase-refresh: ## Rewrite built cases' catalog rows from their definitions
	$(PYTHON) -m xuebuild showcase refresh --cases-dir $(CASES_DIR) $(CASE)

# The shell lists the cases from showcase/items.json and reads showcase.json
# only where that cannot be read, so the two are one set: `showcase build`,
# `refresh` and `catalog` write both from the same rows, and an upload holding
# one without the other, or the two listing different cases, is refused before
# anything goes up. Order: the case directories (immutable), each case's Item,
# items.json (what makes a new case visible to the shell), showcase.json, the
# Collection.
upload-r2-showcase: ## Upload built cases, then showcase/items.json and showcase.json
	@set -e; data=web/public/data; \
	[ -d $$data/showcase ] || { echo "no built cases at $$data/showcase"; exit 1; }; \
	for document in showcase.json showcase/$(STAC_ITEMS) showcase/$(STAC_COLLECTION); do \
		[ -f $$data/$$document ] || { \
			echo "no $$data/$$document: showcase.json, showcase/$(STAC_ITEMS) and showcase/$(STAC_COLLECTION) go up together;"; \
			echo "rewrite them from the built cases with '$(PYTHON) -m xuebuild showcase catalog' (after make live-showcase-catalog)"; \
			exit 1; }; \
	done; \
	listed=$$(jq -c '[.cases[].id]' $$data/showcase.json); \
	items=$$(jq -c '[.features[].id]' $$data/showcase/$(STAC_ITEMS)); \
	[ "$$listed" = "$$items" ] || { \
		echo "showcase.json lists $$listed but showcase/$(STAC_ITEMS) holds $$items;"; \
		echo "rewrite both from the built cases with '$(PYTHON) -m xuebuild showcase catalog'"; exit 1; }; \
	$(S3) sync $$data/showcase $(R2_ROOT)/showcase/ --no-progress $(DRY_RUN) \
		--exclude "$(STAC_COLLECTION)" --exclude "$(STAC_ITEMS)" --exclude "*/$(STAC_ITEM)" --exclude "$(STORE_PARTS)" \
		--cache-control "public, max-age=31536000, immutable"; \
	for item in $$data/showcase/*/$(STAC_ITEM); do \
		[ -f "$$item" ] || continue; \
		$(S3) cp "$$item" $(R2_ROOT)/showcase/$$(basename $$(dirname "$$item"))/$(STAC_ITEM) --no-progress $(DRY_RUN) \
			--content-type application/geo+json --cache-control "no-cache"; \
	done; \
	echo "Uploading showcase/$(STAC_ITEMS) and showcase.json (publish the case list)..."; \
	$(S3) cp $$data/showcase/$(STAC_ITEMS) $(R2_ROOT)/showcase/$(STAC_ITEMS) --no-progress $(DRY_RUN) \
		--content-type application/geo+json --cache-control "no-cache"; \
	$(S3) cp $$data/showcase.json $(R2_ROOT)/showcase.json --no-progress $(DRY_RUN) \
		--content-type application/json --cache-control "no-cache"; \
	$(MAKE) --no-print-directory upload-r2-stac-collection MODEL=showcase DRY_RUN=$(DRY_RUN)
