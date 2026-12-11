# The point products (docs/tc.md, docs/airport.md, docs/sounding.md,
# docs/synop.md, docs/fire.md): one directory per issue or round, immutable and ?v=<crc32>-addressed, taken live
# by latest-<product>.json. Each build reads the previous live one, so a
# publish pulls it first (live-*-index); a missing pointer is the first publish.

# ISSUE=YYYYMMDDHH for tc and sounding; airport, synop and fire take ROUND=YYYYMMDDHHMM.
ISSUE ?= now
AIRPORT_ROUND = $(if $(ROUND),$(ROUND),now)
SYNOP_ROUND = $(if $(ROUND),$(ROUND),now)
FIRE_ROUND = $(if $(ROUND),$(ROUND),now)
TC_KEEP ?= 168
TC_ARCHIVE_REPORT ?= tc-archive-report.json
AIRPORT_KEEP ?= 18
SOUNDING_KEEP ?= 168
SYNOP_KEEP ?= 18
FIRE_KEEP ?= 6
NEXRAD_KEEP ?= 40
NEXRAD_ROUND = $(if $(ROUND),$(ROUND),now)
NEXRAD_SITES ?= all

.PHONY: tc-build live-tc-index upload-r2-tc prune-r2-tc upload-r2-tc-archive upload-r2-tc-images prune-r2-tc-images upload-r2-airport-images prune-r2-airport-images airport-build live-airport-index upload-r2-airport prune-r2-airport upload-r2-airport-climate sounding-build live-sounding-index upload-r2-sounding prune-r2-sounding synop-build live-synop-index upload-r2-synop prune-r2-synop fire-build live-fire-index upload-r2-fire prune-r2-fire nexrad-build nexrad-case prune-r2-nexrad

# $(call point_dir,product,id): an issue's directory under the data root.
# tc, sounding, airport, synop, aq and alerts file it under its UTC day,
# <product>/YYYY/MM/DD/<product>.<id>, so the root does not carry a prefix
# per issue. An airport climate edition is airport-climate/airport-climate.<years>.
point_dir = $(if $(filter airport-climate,$(1)),$(1)/$(1).$(2),$(call point_day_dir,$(1),$(2)))
point_day_dir = $(if $(filter tc sounding airport synop aq alerts,$(1)),$(1)/$(shell printf '%s' '$(2)' | cut -c1-4)/$(shell printf '%s' '$(2)' | cut -c5-6)/$(shell printf '%s' '$(2)' | cut -c7-8)/$(1).$(2),$(1).$(2))

# $(call point_pointer_check,product,id,noun,pass hint,why no pointer): the
# pointer on disk must name this issue and carry its index's CRC32, and the
# live Item and Collection that go up after it must be there, so a failed
# upload never leaves the pointer up without them.
define point_pointer_check
[ "$(2)" != "now" ] || { echo "$(4)"; exit 1; }; \
	rel=$(call point_dir,$(1),$(2)); \
	dir=web/public/data/$$rel; \
	[ -f "$$dir/index.json" ] || { echo "no built $(1) $(3) at $$dir"; exit 1; }; \
	[ -f web/public/data/latest-$(1).json ] || { echo "no latest-$(1).json: the build withheld the pointer ($(5))"; exit 1; }; \
	pointer_path=$$(jq -r .path web/public/data/latest-$(1).json); \
	[ "$$pointer_path" = "$$rel/index.json" ] || { echo "latest-$(1).json names $$pointer_path, not $$rel"; exit 1; }; \
	pointer_crc=$$(jq -r .crc32 web/public/data/latest-$(1).json); \
	index_crc=$$($(CRC32) $$dir/index.json); \
	[ "$$pointer_crc" = "$$index_crc" ] || { echo "latest-$(1).json carries CRC32 $$pointer_crc but $$dir/index.json is $$index_crc"; exit 1; }; \
	for document in $(STAC_ITEM) $(STAC_COLLECTION); do \
		[ -f web/public/data/$(1)/$$document ] || { \
			echo "no $(1)/$$document: the live Item and the Collection go up with latest-$(1).json,"; \
			echo "and the build that wrote the pointer writes them; rebuild the $(3)"; exit 1; }; \
	done
endef

# The size R2 reports for a key, or nothing.
r2_size = $(AWS) s3api --endpoint-url $(R2_ENDPOINT) head-object --bucket $(R2_BUCKET) --key "$(R2_PREFIX)/$(1)" --query ContentLength --output text 2>/dev/null || true

# $(call point_upload_ndjson,product,id,key,noun,pass hint,why no pointer):
# the .jsonl the index names (under .<key>.path), then the index, then the
# pointer, each object before the one that names it; the pointer moves only
# once R2 reports both sizes.
define point_upload_ndjson
@set -e; \
	$(call point_pointer_check,$(1),$(2),$(4),$(5),$(6)); \
	$(3)=$$(jq -r .$(3).path $$dir/index.json); \
	$(S3) cp $$dir/$$$(3) $(R2_ROOT)/$$rel/$$$(3) --no-progress $(DRY_RUN) \
		--content-type application/x-ndjson --cache-control "public, max-age=31536000, immutable"; \
	$(S3) cp $$dir/index.json $(R2_ROOT)/$$rel/index.json --no-progress $(DRY_RUN) \
		--content-type application/json --cache-control "public, max-age=31536000, immutable"; \
	[ ! -f "$$dir/$(STAC_ITEM)" ] || $(S3) cp $$dir/$(STAC_ITEM) $(R2_ROOT)/$$rel/$(STAC_ITEM) \
		--no-progress $(DRY_RUN) --content-type application/geo+json --cache-control "no-cache"; \
	[ -n "$(DRY_RUN)" ] || { \
		$(3)_bytes=$$(wc -c < "$$dir/$$$(3)" | tr -d ' '); \
		index_bytes=$$(wc -c < "$$dir/index.json" | tr -d ' '); \
		remote_$(3)=$$($(call r2_size,$$rel/$$$(3))); \
		remote_index=$$($(call r2_size,$$rel/index.json)); \
		[ "$$remote_$(3)" = "$$$(3)_bytes" ] || { echo "$$rel/$$$(3) is '$$remote_$(3)' bytes on R2, not $$$(3)_bytes; the pointer stays put"; exit 1; }; \
		[ "$$remote_index" = "$$index_bytes" ] || { echo "$$rel/index.json is '$$remote_index' bytes on R2, not $$index_bytes; the pointer stays put"; exit 1; }; \
		echo "verified $$$(3) ($$$(3)_bytes bytes) and index.json ($$index_bytes bytes) on R2"; \
	}; \
	echo "Uploading latest-$(1).json (takes $(1) $(4) $(2) live)..."; \
	$(S3) cp web/public/data/latest-$(1).json $(R2_ROOT)/latest-$(1).json --no-progress $(DRY_RUN) \
		--content-type application/json --cache-control "no-cache"; \
	$(MAKE) --no-print-directory upload-r2-stac-collection STAC_DIR=$(1) DRY_RUN=$(DRY_RUN)
endef

# $(call point_live_ndjson,product,key,noun): the live pointer, index and the
# .jsonl it spans. The .jsonl is the next build's history, so its CRC32 is
# checked rather than trusted; a missing one starts a fresh window instead of
# wedging the pipeline.
define point_live_ndjson
@set -e; mkdir -p web/public/data; \
	pointer=$$($(S3) cp $(R2_ROOT)/latest-$(1).json - --only-show-errors 2>/dev/null || true); \
	[ -n "$$pointer" ] || { echo "no live $(1) pointer"; exit 0; }; \
	path=$$(printf '%s' "$$pointer" | jq -r .path); \
	directory=$$(dirname "$$path"); \
	mkdir -p "web/public/data/$$directory"; \
	$(S3) cp "$(R2_ROOT)/$$path" "web/public/data/$$path" --only-show-errors; \
	printf '%s' "$$pointer" > web/public/data/latest-$(1).json; \
	$(2)=$$(jq -r .$(2).path "web/public/data/$$path"); \
	named=$$(jq -r .$(2).crc32 "web/public/data/$$path"); \
	if $(S3) cp "$(R2_ROOT)/$$directory/$$$(2)" "web/public/data/$$directory/$$$(2)" --no-progress --only-show-errors; then \
		crc=$$($(CRC32) "web/public/data/$$directory/$$$(2)"); \
		[ "$$crc" = "$$named" ] || { echo "the live $$$(2) is CRC32 $$crc but its index says $$named"; exit 1; }; \
		stations=$$(jq -r '.stations | length' "web/public/data/$$path"); \
		bytes=$$(jq -r .$(2).byteLength "web/public/data/$$path"); \
		echo "live $(1) $(3): $$path ($$stations stations, $$bytes bytes of $(2))"; \
	else \
		rm -f "web/public/data/$$directory/$$$(2)"; \
		echo "warning: the live $(3) $$path names $$$(2) but R2 has no such object; carrying on, so the next $(3) starts a fresh window rather than wedging the pipeline"; \
	fi
endef

# $(call point_prune,product,keep,noun): delete directories beyond the newest
# <keep>, never the one the live pointer names; no pointer, nothing to prune.
# The candidates are the flat <product>.<id> directories under the root and
# those under <product>/YYYY/MM/DD/, ranked by their own name. Only four-digit
# years are walked, so <product>/archive/ (the alerts archive) and the
# Collection and live Item beside the years are never candidates. A nested listing
# that fails only hides candidates, and a hidden one is neither deleted nor
# pushes a listed one past <keep>.
define point_prune
@set -e; \
	live=$$($(S3) cp $(R2_ROOT)/latest-$(1).json - --only-show-errors 2>/dev/null | jq -r .path || true); \
	live=$${live%/index.json}; \
	[ -n "$$live" ] || { echo "no live $(1) pointer, nothing to prune"; exit 0; }; \
	echo "live $(1) $(3): $$live"; \
	listing=$$($(S3) ls $(R2_ROOT)/) \
		|| { echo "listing the bucket failed, refusing to prune"; exit 1; }; \
	directories=$$(printf '%s\n' "$$listing" | awk '/ PRE /{print $$2}' | sed 's:/$$::' | grep "^$(1)\." || true); \
	for year in $$($(S3) ls $(R2_ROOT)/$(1)/ 2>/dev/null | awk '/ PRE [0-9][0-9][0-9][0-9]\/$$/{print $$2}' | sed 's:/$$::'); do \
		for month in $$($(S3) ls $(R2_ROOT)/$(1)/$$year/ 2>/dev/null | awk '/ PRE [0-9][0-9]\/$$/{print $$2}' | sed 's:/$$::'); do \
			for day in $$($(S3) ls $(R2_ROOT)/$(1)/$$year/$$month/ 2>/dev/null | awk '/ PRE [0-9][0-9]\/$$/{print $$2}' | sed 's:/$$::'); do \
				directories="$$directories $$($(S3) ls $(R2_ROOT)/$(1)/$$year/$$month/$$day/ 2>/dev/null | awk '/ PRE /{print $$2}' \
					| sed 's:/$$::' | grep "^$(1)\." | sed "s:^:$(1)/$$year/$$month/$$day/:" || true)"; \
			done; \
		done; \
	done; \
	for directory in $$(for candidate in $$directories; do printf '%s %s\n' "$${candidate##*/}" "$$candidate"; done \
		| sort -r | tail -n +$$(($(2) + 1)) | cut -d' ' -f2); do \
		if [ "$$directory" != "$$live" ]; then \
			echo "Deleting $$directory..."; \
			$(S3) rm $(R2_ROOT)/$$directory/ --recursive --only-show-errors $(DRY_RUN); \
		fi; \
	done
endef

tc-build: ## Build the tropical cyclone product for ISSUE
	$(PYTHON) -m xuebuild tc-build --issue $(ISSUE) $(FORCE)

live-tc-index: ## Pull the live tc pointer and index
	@set -e; mkdir -p web/public/data; \
	pointer=$$($(S3) cp $(R2_ROOT)/latest-tc.json - --only-show-errors 2>/dev/null || true); \
	[ -n "$$pointer" ] || { echo "no live tc pointer"; exit 0; }; \
	path=$$(printf '%s' "$$pointer" | jq -r .path); \
	mkdir -p "web/public/data/$$(dirname "$$path")"; \
	if $(S3) cp "$(R2_ROOT)/$$path" "web/public/data/$$path" --only-show-errors; then \
		printf '%s' "$$pointer" > web/public/data/latest-tc.json; \
		echo "live tc issue: $$path"; \
	else \
		echo "warning: the live tc pointer names $$path but R2 has no such object; carrying on, so the next issue starts fresh rather than wedging the pipeline"; \
	fi

upload-r2-tc: ## Upload a tc issue, then take it live
	@set -e; \
	$(call point_pointer_check,tc,$(ISSUE),issue,pass ISSUE=YYYYMMDDHH,no source contributed); \
	$(S3) cp $$dir $(R2_ROOT)/$$rel/ --recursive --no-progress $(DRY_RUN) --exclude "$(STAC_ITEM)" \
		--content-type application/json --cache-control "public, max-age=31536000, immutable"; \
	[ ! -f "$$dir/$(STAC_ITEM)" ] || $(S3) cp $$dir/$(STAC_ITEM) $(R2_ROOT)/$$rel/$(STAC_ITEM) \
		--no-progress $(DRY_RUN) --content-type application/geo+json --cache-control "no-cache"; \
	[ -n "$(DRY_RUN)" ] || { \
		index_bytes=$$(wc -c < "$$dir/index.json" | tr -d ' '); \
		remote_index=$$($(call r2_size,$$rel/index.json)); \
		[ "$$remote_index" = "$$index_bytes" ] || { echo "$$rel/index.json is '$$remote_index' bytes on R2, not $$index_bytes; the pointer stays put"; exit 1; }; \
		echo "verified index.json ($$index_bytes bytes) on R2"; \
	}; \
	echo "Uploading latest-tc.json (takes tc issue $(ISSUE) live)..."; \
	$(S3) cp web/public/data/latest-tc.json $(R2_ROOT)/latest-tc.json --no-progress $(DRY_RUN) \
		--content-type application/json --cache-control "no-cache"; \
	$(MAKE) --no-print-directory upload-r2-stac-collection STAC_DIR=tc DRY_RUN=$(DRY_RUN)

prune-r2-tc: ## Delete tc issues beyond the newest TC_KEEP
	$(call point_prune,tc,$(TC_KEEP),issue)

# The archive (docs/tc.md §8) rewrites its months and seasons in place under
# new CRC32s; `written` in the tc-archive report lists them each before the
# file naming it, the catalog last, so a reader following the catalog never
# meets a CRC32 R2 does not have yet.
upload-r2-tc-archive: ## Upload the tc archive files a tc-archive run wrote (TC_ARCHIVE_REPORT)
	@set -e; [ -f "$(TC_ARCHIVE_REPORT)" ] || { echo "no $(TC_ARCHIVE_REPORT)"; exit 1; }; \
	for relative in $$(jq -r '.written[]' "$(TC_ARCHIVE_REPORT)"); do \
		case "$$relative" in \
			*/catalog.json) type=application/json; cache="no-cache" ;; \
			*.jsonl) type=application/x-ndjson; cache="public, max-age=3600" ;; \
			*) type=application/json; cache="public, max-age=3600" ;; \
		esac; \
		$(S3) cp "web/public/data/$$relative" "$(R2_ROOT)/$$relative" --no-progress $(DRY_RUN) \
			--content-type $$type --cache-control "$$cache"; \
	done

# The storm pictures (docs/tc.md §10) are drawn apart from the archive and
# live beside it under tc-images/: each file named by its CRC32 and
# immutable, the index the one mutable name. `written` in the tc-images
# report lists the new files, then index.json: the index goes up last.
upload-r2-tc-images: ## Upload the pictures a tc-images run drew (TC_IMAGES_REPORT), the index last
	@set -e; [ -f "$(TC_IMAGES_REPORT)" ] || { echo "no $(TC_IMAGES_REPORT)"; exit 1; }; \
	for relative in $$(jq -r '.written[]' "$(TC_IMAGES_REPORT)"); do \
		case "$$relative" in \
			*/index.json) type=application/json; cache="no-cache" ;; \
			*.webp) type=image/webp; cache="public, max-age=31536000, immutable" ;; \
			*.png) type=image/png; cache="public, max-age=31536000, immutable" ;; \
			*) echo "unexpected $$relative"; exit 1 ;; \
		esac; \
		$(S3) cp "web/public/data/$$relative" "$(R2_ROOT)/$$relative" --no-progress $(DRY_RUN) \
			--content-type $$type --cache-control "$$cache"; \
	done

# A picture the index no longer names is still asked for a while: by a page
# built before the index moved, a share card a site has cached, an image
# search. It goes once it is TC_IMAGES_KEEP_DAYS old.
TC_IMAGES_KEEP_DAYS ?= 30
prune-r2-tc-images: ## Delete tc-images files the live index no longer names, once TC_IMAGES_KEEP_DAYS old
	@set -e; named=$$(mktemp); \
	index=$$($(S3) cp $(R2_ROOT)/tc-images/index.json - --only-show-errors) \
		|| { echo "no tc-images index, nothing to prune"; exit 0; }; \
	printf '%s' "$$index" | jq -er '[(.storms // {})[], (.seasons // {})[]] | .[] | .light.path, .dark.path, .card.path' > "$$named" \
		|| { echo "the tc-images index does not read, refusing to prune"; exit 1; }; \
	[ -s "$$named" ] || { echo "the index names nothing, refusing to prune"; exit 1; }; \
	cutoff=$$(date -u -d "$(TC_IMAGES_KEEP_DAYS) days ago" +%Y%m%d); \
	listing=$$($(S3) ls $(R2_ROOT)/tc-images/ --recursive) || { echo "listing the bucket failed, refusing to prune"; exit 1; }; \
	printf '%s\n' "$$listing" | while read -r day _ _ key; do \
		relative=$${key#$(R2_PREFIX)/tc-images/}; \
		case "$$relative" in index.json|"") continue ;; esac; \
		grep -Fxq "$$relative" "$$named" && continue; \
		[ "$$(printf '%s' "$$day" | tr -d -)" -lt "$$cutoff" ] || continue; \
		echo "Deleting tc-images/$$relative ($$day)"; \
		$(S3) rm "$(R2_ROOT)/tc-images/$$relative" --only-show-errors $(DRY_RUN); \
	done

# The airport pages' share cards (docs/airport.md §8), the same way: each
# file named by its CRC32 and immutable, the index uploaded last.
upload-r2-airport-images: ## Upload the cards an airport-images run drew (AIRPORT_IMAGES_REPORT), the index last
	@set -e; [ -f "$(AIRPORT_IMAGES_REPORT)" ] || { echo "no $(AIRPORT_IMAGES_REPORT)"; exit 1; }; \
	for relative in $$(jq -r '.written[]' "$(AIRPORT_IMAGES_REPORT)"); do \
		case "$$relative" in \
			*/index.json) type=application/json; cache="no-cache" ;; \
			*.png) type=image/png; cache="public, max-age=31536000, immutable" ;; \
			*) echo "unexpected $$relative"; exit 1 ;; \
		esac; \
		$(S3) cp "web/public/data/$$relative" "$(R2_ROOT)/$$relative" --no-progress $(DRY_RUN) \
			--content-type $$type --cache-control "$$cache"; \
	done

AIRPORT_IMAGES_KEEP_DAYS ?= 30
prune-r2-airport-images: ## Delete airport-images files the live index no longer names, once AIRPORT_IMAGES_KEEP_DAYS old
	@set -e; named=$$(mktemp); \
	index=$$($(S3) cp $(R2_ROOT)/airport-images/index.json - --only-show-errors) \
		|| { echo "no airport-images index, nothing to prune"; exit 0; }; \
	printf '%s' "$$index" | jq -er '(.airports // {})[] | .card.path' > "$$named" \
		|| { echo "the airport-images index does not read, refusing to prune"; exit 1; }; \
	[ -s "$$named" ] || { echo "the index names nothing, refusing to prune"; exit 1; }; \
	cutoff=$$(date -u -d "$(AIRPORT_IMAGES_KEEP_DAYS) days ago" +%Y%m%d); \
	listing=$$($(S3) ls $(R2_ROOT)/airport-images/ --recursive) || { echo "listing the bucket failed, refusing to prune"; exit 1; }; \
	printf '%s\n' "$$listing" | while read -r day _ _ key; do \
		relative=$${key#$(R2_PREFIX)/airport-images/}; \
		case "$$relative" in index.json|"") continue ;; esac; \
		grep -Fxq "$$relative" "$$named" && continue; \
		[ "$$(printf '%s' "$$day" | tr -d -)" -lt "$$cutoff" ] || continue; \
		echo "Deleting airport-images/$$relative ($$day)"; \
		$(S3) rm "$(R2_ROOT)/airport-images/$$relative" --only-show-errors $(DRY_RUN); \
	done

airport-build: ## Build the airport METAR / TAF product for ROUND
	$(PYTHON) -m xuebuild airport-build --round $(AIRPORT_ROUND) $(FORCE)

live-airport-index: ## Pull the live airport pointer, index and history
	$(call point_live_ndjson,airport,history,round)

upload-r2-airport: ## Upload an airport round, then take it live
	$(call point_upload_ndjson,airport,$(AIRPORT_ROUND),history,round,pass ROUND=YYYYMMDDHHMM,neither observation source arrived)

prune-r2-airport: ## Delete airport rounds beyond the newest AIRPORT_KEEP
	$(call point_prune,airport,$(AIRPORT_KEEP),round)

# Built by hand once a year (xue airport-climate-build). An edition already on
# R2 is refused: pages read it by its address, and the store's ?v= does not
# change with its values. A correction is a new revision (EDITION=2016-2025.2).
upload-r2-airport-climate: ## Upload an airport climate EDITION (YYYY-YYYY), then take it live
	@set -e; \
	[ -n "$(EDITION)" ] || { echo "pass EDITION=YYYY-YYYY"; exit 1; }; \
	$(call point_pointer_check,airport-climate,$(EDITION),edition,pass EDITION=YYYY-YYYY,the build failed); \
	[ -z "$$($(call r2_size,$$rel/index.json))" ] || { echo "$$rel is on R2 already; build another --revision"; exit 1; }; \
	$(S3) cp $$dir/climate.zarr $(R2_ROOT)/$$rel/climate.zarr/ --recursive --no-progress $(DRY_RUN) \
		--exclude "*zarr.json" --content-type application/octet-stream \
		--cache-control "public, max-age=31536000, immutable"; \
	$(S3) cp $$dir/climate.zarr $(R2_ROOT)/$$rel/climate.zarr/ --recursive --no-progress $(DRY_RUN) \
		--exclude "*" --include "*zarr.json" --content-type application/json \
		--cache-control "public, max-age=31536000, immutable"; \
	$(S3) cp $$dir/index.json $(R2_ROOT)/$$rel/index.json --no-progress $(DRY_RUN) \
		--content-type application/json --cache-control "public, max-age=31536000, immutable"; \
	$(S3) cp $$dir/$(STAC_ITEM) $(R2_ROOT)/$$rel/$(STAC_ITEM) --no-progress $(DRY_RUN) \
		--content-type application/geo+json --cache-control "no-cache"; \
	$(S3) cp web/public/data/latest-airport-climate.json $(R2_ROOT)/latest-airport-climate.json --no-progress $(DRY_RUN) \
		--content-type application/json --cache-control "no-cache"; \
	$(MAKE) --no-print-directory upload-r2-stac-collection STAC_DIR=airport-climate DRY_RUN=$(DRY_RUN)

sounding-build: ## Build the radiosonde sounding product for ISSUE
	$(PYTHON) -m xuebuild sounding-build --issue $(ISSUE) $(FORCE)

live-sounding-index: ## Pull the live sounding pointer, index and soundings
	$(call point_live_ndjson,sounding,soundings,issue)

upload-r2-sounding: ## Upload a sounding issue, then take it live
	$(call point_upload_ndjson,sounding,$(ISSUE),soundings,issue,pass ISSUE=YYYYMMDDHH,nothing contributed)

prune-r2-sounding: ## Delete sounding issues beyond the newest SOUNDING_KEEP
	$(call point_prune,sounding,$(SOUNDING_KEEP),issue)

synop-build: ## Build the surface station product for ROUND
	$(PYTHON) -m xuebuild synop-build --round $(SYNOP_ROUND) $(FORCE)

# The live pointer, index and both files of every network it lists: the
# .jsonl files are the next build's history, so each CRC32 is checked rather
# than trusted, and a missing one only restarts that network's window. A
# schema v1 index (the live round at the switch to v2) lists no stations
# files, and is pulled all the same.
live-synop-index: ## Pull the live synop pointer, index and network files
	@set -e; mkdir -p web/public/data; \
	pointer=$$($(S3) cp $(R2_ROOT)/latest-synop.json - --only-show-errors 2>/dev/null || true); \
	[ -n "$$pointer" ] || { echo "no live synop pointer"; exit 0; }; \
	path=$$(printf '%s' "$$pointer" | jq -r .path); \
	directory=$$(dirname "$$path"); \
	mkdir -p "web/public/data/$$directory"; \
	$(S3) cp "$(R2_ROOT)/$$path" "web/public/data/$$path" --only-show-errors; \
	printf '%s' "$$pointer" > web/public/data/latest-synop.json; \
	files=$$(jq -r '.networks[] | .file, (.stations // empty) | "\(.path)=\(.crc32)"' "web/public/data/$$path"); \
	for entry in $$files; do \
		file=$${entry%=*}; named=$${entry##*=}; \
		if $(S3) cp "$(R2_ROOT)/$$directory/$$file" "web/public/data/$$directory/$$file" --only-show-errors; then \
			crc=$$($(CRC32) "web/public/data/$$directory/$$file"); \
			[ "$$crc" = "$$named" ] || { echo "the live $$file is CRC32 $$crc but its index says $$named"; exit 1; }; \
			echo "live synop round: $$directory/$$file ($$(wc -c < "web/public/data/$$directory/$$file" | tr -d ' ') bytes)"; \
		else \
			rm -f "web/public/data/$$directory/$$file"; \
			echo "warning: $$path names $$file but R2 has no such object; that network's window starts again"; \
		fi; \
	done

# Every network's .jsonl, then every stations file, then the index and the
# round's Item, then the pointer: each object before the one that names it,
# and the pointer moves only once R2 reports every size.
upload-r2-synop: ## Upload a synop round, then take it live
	@set -e; \
	$(call point_pointer_check,synop,$(SYNOP_ROUND),round,pass ROUND=YYYYMMDDHHMM,no network's observations arrived); \
	series=$$(jq -r '.networks[].file.path' $$dir/index.json); \
	stations=$$(jq -r '.networks[].stations.path' $$dir/index.json); \
	for file in $$series; do \
		$(S3) cp $$dir/$$file $(R2_ROOT)/$$rel/$$file --no-progress $(DRY_RUN) \
			--content-type application/x-ndjson --cache-control "public, max-age=31536000, immutable"; \
	done; \
	for file in $$stations; do \
		$(S3) cp $$dir/$$file $(R2_ROOT)/$$rel/$$file --no-progress $(DRY_RUN) \
			--content-type application/json --cache-control "public, max-age=31536000, immutable"; \
	done; \
	$(S3) cp $$dir/index.json $(R2_ROOT)/$$rel/index.json --no-progress $(DRY_RUN) \
		--content-type application/json --cache-control "public, max-age=31536000, immutable"; \
	[ ! -f "$$dir/$(STAC_ITEM)" ] || $(S3) cp $$dir/$(STAC_ITEM) $(R2_ROOT)/$$rel/$(STAC_ITEM) \
		--no-progress $(DRY_RUN) --content-type application/geo+json --cache-control "no-cache"; \
	[ -n "$(DRY_RUN)" ] || { \
		for file in $$series $$stations index.json; do \
			local_bytes=$$(wc -c < "$$dir/$$file" | tr -d ' '); \
			remote_bytes=$$($(call r2_size,$$rel/$$file)); \
			[ "$$remote_bytes" = "$$local_bytes" ] || { echo "$$rel/$$file is '$$remote_bytes' bytes on R2, not $$local_bytes; the pointer stays put"; exit 1; }; \
			echo "verified $$file ($$local_bytes bytes) on R2"; \
		done; \
	}; \
	echo "Uploading latest-synop.json (takes synop round $(SYNOP_ROUND) live)..."; \
	$(S3) cp web/public/data/latest-synop.json $(R2_ROOT)/latest-synop.json --no-progress $(DRY_RUN) \
		--content-type application/json --cache-control "no-cache"; \
	$(MAKE) --no-print-directory upload-r2-stac-collection STAC_DIR=synop DRY_RUN=$(DRY_RUN)

prune-r2-synop: ## Delete synop rounds beyond the newest SYNOP_KEEP
	$(call point_prune,synop,$(SYNOP_KEEP),round)

fire-build: ## Build the active fire product for ROUND
	$(PYTHON) -m xuebuild fire-build --round $(FIRE_ROUND) $(FORCE)

# The live pointer, index and every sensor file it spans: the files are the
# next build's window, so each CRC32 is checked rather than trusted, and a
# missing one only restarts that sensor's window.
live-fire-index: ## Pull the live fire pointer, index and sensor files
	@set -e; mkdir -p web/public/data; \
	pointer=$$($(S3) cp $(R2_ROOT)/latest-fire.json - --only-show-errors 2>/dev/null || true); \
	[ -n "$$pointer" ] || { echo "no live fire pointer"; exit 0; }; \
	path=$$(printf '%s' "$$pointer" | jq -r .path); \
	directory=$$(dirname "$$path"); \
	mkdir -p "web/public/data/$$directory"; \
	$(S3) cp "$(R2_ROOT)/$$path" "web/public/data/$$path" --only-show-errors; \
	printf '%s' "$$pointer" > web/public/data/latest-fire.json; \
	for file in $$(jq -r '.sensors[].file.path' "web/public/data/$$path"); do \
		named=$$(jq -r --arg file "$$file" '.sensors[] | select(.file.path == $$file) | .file.crc32' "web/public/data/$$path"); \
		if $(S3) cp "$(R2_ROOT)/$$directory/$$file" "web/public/data/$$directory/$$file" --only-show-errors; then \
			crc=$$($(CRC32) "web/public/data/$$directory/$$file"); \
			[ "$$crc" = "$$named" ] || { echo "the live $$file is CRC32 $$crc but its index says $$named"; exit 1; }; \
			echo "live fire round: $$directory/$$file ($$(wc -c < "web/public/data/$$directory/$$file" | tr -d ' ') bytes)"; \
		else \
			rm -f "web/public/data/$$directory/$$file"; \
			echo "warning: $$path names $$file but R2 has no such object; that sensor's window starts again"; \
		fi; \
	done

# Every sensor file, then the index, then the pointer: each object before
# the one that names it, and the pointer moves only once R2 reports every
# size.
upload-r2-fire: ## Upload a fire round, then take it live
	@set -e; \
	$(call point_pointer_check,fire,$(FIRE_ROUND),round,pass ROUND=YYYYMMDDHH00,no FIRMS file arrived); \
	files=$$(jq -r '.sensors[].file.path' $$dir/index.json); \
	for file in $$files; do \
		$(S3) cp $$dir/$$file $(R2_ROOT)/$$rel/$$file --no-progress $(DRY_RUN) \
			--content-type application/x-ndjson --cache-control "public, max-age=31536000, immutable"; \
	done; \
	$(S3) cp $$dir/index.json $(R2_ROOT)/$$rel/index.json --no-progress $(DRY_RUN) \
		--content-type application/json --cache-control "public, max-age=31536000, immutable"; \
	[ ! -f "$$dir/$(STAC_ITEM)" ] || $(S3) cp $$dir/$(STAC_ITEM) $(R2_ROOT)/$$rel/$(STAC_ITEM) \
		--no-progress $(DRY_RUN) --content-type application/geo+json --cache-control "no-cache"; \
	[ -n "$(DRY_RUN)" ] || { \
		for file in $$files index.json; do \
			local_bytes=$$(wc -c < "$$dir/$$file" | tr -d ' '); \
			remote_bytes=$$($(call r2_size,$$rel/$$file)); \
			[ "$$remote_bytes" = "$$local_bytes" ] || { echo "$$rel/$$file is '$$remote_bytes' bytes on R2, not $$local_bytes; the pointer stays put"; exit 1; }; \
			echo "verified $$file ($$local_bytes bytes) on R2"; \
		done; \
	}; \
	echo "Uploading latest-fire.json (takes fire round $(FIRE_ROUND) live)..."; \
	$(S3) cp web/public/data/latest-fire.json $(R2_ROOT)/latest-fire.json --no-progress $(DRY_RUN) \
		--content-type application/json --cache-control "no-cache"; \
	$(MAKE) --no-print-directory upload-r2-stac-collection STAC_DIR=fire DRY_RUN=$(DRY_RUN)

prune-r2-fire: ## Delete fire rounds beyond the newest FIRE_KEEP
	$(call point_prune,fire,$(FIRE_KEEP),round)

nexrad-build: ## Build the nexrad rounds up to ROUND for NEXRAD_SITES (docs/nexrad.md)
	$(PYTHON) -m xuebuild nexrad-build --round $(NEXRAD_ROUND) --sites $(NEXRAD_SITES)

nexrad-case: ## Replay a nexrad showcase case, CASE=showcase/nexrad-cases/<id>.json
	@[ -n "$(CASE)" ] || { echo "pass CASE=showcase/nexrad-cases/<id>.json"; exit 1; }
	$(PYTHON) -m xuebuild nexrad-case $(CASE)

prune-r2-nexrad: ## Delete nexrad rounds beyond the newest NEXRAD_KEEP
	$(call point_prune,nexrad,$(NEXRAD_KEEP),round)

# The air-quality product (docs/aq.md): rounds of ROUND=YYYYMMDDHHMM (the
# minute a multiple of five), a <network>.jsonl and a <network>.stations.json
# per network beside the index.
AQ_ROUND = $(if $(ROUND),$(ROUND),now)
AQ_KEEP ?= 6

.PHONY: aq-build live-aq-index upload-r2-aq prune-r2-aq

aq-build: ## Build the air-quality station product for ROUND
	$(PYTHON) -m xuebuild aq-build --round $(AQ_ROUND) $(FORCE)

# The live pointer, index and both files of every network it names: the
# network files are the next build's history and the stations files what a
# reader pairs with them, so each CRC32 is checked rather than trusted, and a
# missing one only restarts that network's window.
live-aq-index: ## Pull the live aq pointer, index and network files
	@set -e; mkdir -p web/public/data; \
	pointer=$$($(S3) cp $(R2_ROOT)/latest-aq.json - --only-show-errors 2>/dev/null || true); \
	[ -n "$$pointer" ] || { echo "no live aq pointer"; exit 0; }; \
	path=$$(printf '%s' "$$pointer" | jq -r .path); \
	directory=$$(dirname "$$path"); \
	mkdir -p "web/public/data/$$directory"; \
	$(S3) cp "$(R2_ROOT)/$$path" "web/public/data/$$path" --only-show-errors; \
	printf '%s' "$$pointer" > web/public/data/latest-aq.json; \
	for file in $$(jq -r '.networks[] | .file.path, .stations.path' "web/public/data/$$path"); do \
		named=$$(jq -r --arg file "$$file" '.networks[] | (.file, .stations) | select(.path == $$file) | .crc32' "web/public/data/$$path"); \
		if $(S3) cp "$(R2_ROOT)/$$directory/$$file" "web/public/data/$$directory/$$file" --only-show-errors; then \
			crc=$$($(CRC32) "web/public/data/$$directory/$$file"); \
			[ "$$crc" = "$$named" ] || { echo "the live $$file is CRC32 $$crc but its index says $$named"; exit 1; }; \
			echo "live aq round: $$directory/$$file ($$(wc -c < "web/public/data/$$directory/$$file" | tr -d ' ') bytes)"; \
		else \
			rm -f "web/public/data/$$directory/$$file"; \
			echo "warning: $$path names $$file but R2 has no such object; that network's window starts again"; \
		fi; \
	done

# Every network file, then every stations file (whose spans address the
# network files), then the index, then the pointer: each object before the
# one that names it, and the pointer moves only once R2 reports every size.
upload-r2-aq: ## Upload an aq round, then take it live
	@set -e; \
	$(call point_pointer_check,aq,$(AQ_ROUND),round,pass ROUND=YYYYMMDDHHMM,no network's observations arrived); \
	files=$$(jq -r '.networks[].file.path' $$dir/index.json); \
	tables=$$(jq -r '.networks[].stations.path' $$dir/index.json); \
	for file in $$files; do \
		$(S3) cp $$dir/$$file $(R2_ROOT)/$$rel/$$file --no-progress $(DRY_RUN) \
			--content-type application/x-ndjson --cache-control "public, max-age=31536000, immutable"; \
	done; \
	for file in $$tables index.json; do \
		$(S3) cp $$dir/$$file $(R2_ROOT)/$$rel/$$file --no-progress $(DRY_RUN) \
			--content-type application/json --cache-control "public, max-age=31536000, immutable"; \
	done; \
	[ ! -f "$$dir/$(STAC_ITEM)" ] || $(S3) cp $$dir/$(STAC_ITEM) $(R2_ROOT)/$$rel/$(STAC_ITEM) \
		--no-progress $(DRY_RUN) --content-type application/geo+json --cache-control "no-cache"; \
	[ -n "$(DRY_RUN)" ] || { \
		for file in $$files $$tables index.json; do \
			local_bytes=$$(wc -c < "$$dir/$$file" | tr -d ' '); \
			remote_bytes=$$($(call r2_size,$$rel/$$file)); \
			[ "$$remote_bytes" = "$$local_bytes" ] || { echo "$$rel/$$file is '$$remote_bytes' bytes on R2, not $$local_bytes; the pointer stays put"; exit 1; }; \
			echo "verified $$file ($$local_bytes bytes) on R2"; \
		done; \
	}; \
	echo "Uploading latest-aq.json (takes aq round $(AQ_ROUND) live)..."; \
	$(S3) cp web/public/data/latest-aq.json $(R2_ROOT)/latest-aq.json --no-progress $(DRY_RUN) \
		--content-type application/json --cache-control "no-cache"; \
	$(MAKE) --no-print-directory upload-r2-stac-collection STAC_DIR=aq DRY_RUN=$(DRY_RUN)

prune-r2-aq: ## Delete aq rounds beyond the newest AQ_KEEP
	$(call point_prune,aq,$(AQ_KEEP),round)

# The weather warnings (docs/alerts.md): five-minute snapshot rounds, ROUND=YYYYMMDDHHMM,
# and the boundary sets they name, uploaded by hand.
ALERTS_ROUND = $(if $(ROUND),$(ROUND),now)
ALERTS_KEEP ?= 36
ALERTS_AREAS_DIR ?= web/public/data/alerts-areas
ALERTS_ARCHIVE_DIR ?= data/alerts-archive
ALERTS_ARCHIVE_REPORT ?= alerts-archive-report.json

.PHONY: alerts-build live-alerts-index upload-r2-alerts prune-r2-alerts upload-r2-alerts-archive upload-r2-alerts-areas

alerts-build: ## Build the weather warnings snapshot for ROUND (docs/alerts.md)
	$(PYTHON) -m xuebuild alerts-build --round $(ALERTS_ROUND) $(FORCE)

# The live pointer, index and every network file it spans: the index is what
# the next round's ended[] is measured against and the files are what a
# failed network carries over, so each CRC32 is checked rather than trusted,
# and a missing file only leaves that network nothing to carry.
live-alerts-index: ## Pull the live alerts pointer, index and network files
	@set -e; mkdir -p web/public/data; \
	pointer=$$($(S3) cp $(R2_ROOT)/latest-alerts.json - --only-show-errors 2>/dev/null || true); \
	[ -n "$$pointer" ] || { echo "no live alerts pointer"; exit 0; }; \
	path=$$(printf '%s' "$$pointer" | jq -r .path); \
	directory=$$(dirname "$$path"); \
	mkdir -p "web/public/data/$$directory"; \
	$(S3) cp "$(R2_ROOT)/$$path" "web/public/data/$$path" --only-show-errors; \
	printf '%s' "$$pointer" > web/public/data/latest-alerts.json; \
	for file in $$(jq -r '.networks[].file.path' "web/public/data/$$path"); do \
		named=$$(jq -r --arg file "$$file" '.networks[] | select(.file.path == $$file) | .file.crc32' "web/public/data/$$path"); \
		if $(S3) cp "$(R2_ROOT)/$$directory/$$file" "web/public/data/$$directory/$$file" --only-show-errors; then \
			crc=$$($(CRC32) "web/public/data/$$directory/$$file"); \
			[ "$$crc" = "$$named" ] || { echo "the live $$file is CRC32 $$crc but its index says $$named"; exit 1; }; \
			echo "live alerts round: $$directory/$$file ($$(wc -c < "web/public/data/$$directory/$$file" | tr -d ' ') bytes)"; \
		else \
			rm -f "web/public/data/$$directory/$$file"; \
			echo "warning: $$path names $$file but R2 has no such object; that network has nothing to carry over"; \
		fi; \
	done

# Every network file, then the index and the round's Item, then the
# pointer: each object before the one that names it, and the pointer moves
# only once R2 reports every size. The boundary sets an index names went up
# by hand beforehand (upload-r2-alerts-areas).
upload-r2-alerts: ## Upload an alerts round, then take it live
	@set -e; \
	$(call point_pointer_check,alerts,$(ALERTS_ROUND),round,pass ROUND=YYYYMMDDHHMM,no network's state arrived); \
	files=$$(jq -r '.networks[].file.path' $$dir/index.json); \
	for file in $$files; do \
		$(S3) cp $$dir/$$file $(R2_ROOT)/$$rel/$$file --no-progress $(DRY_RUN) \
			--content-type application/x-ndjson --cache-control "public, max-age=31536000, immutable"; \
	done; \
	$(S3) cp $$dir/index.json $(R2_ROOT)/$$rel/index.json --no-progress $(DRY_RUN) \
		--content-type application/json --cache-control "public, max-age=31536000, immutable"; \
	[ ! -f "$$dir/$(STAC_ITEM)" ] || $(S3) cp $$dir/$(STAC_ITEM) $(R2_ROOT)/$$rel/$(STAC_ITEM) \
		--no-progress $(DRY_RUN) --content-type application/geo+json --cache-control "no-cache"; \
	[ -n "$(DRY_RUN)" ] || { \
		for file in $$files index.json; do \
			local_bytes=$$(wc -c < "$$dir/$$file" | tr -d ' '); \
			remote_bytes=$$($(call r2_size,$$rel/$$file)); \
			[ "$$remote_bytes" = "$$local_bytes" ] || { echo "$$rel/$$file is '$$remote_bytes' bytes on R2, not $$local_bytes; the pointer stays put"; exit 1; }; \
			echo "verified $$file ($$local_bytes bytes) on R2"; \
		done; \
	}; \
	echo "Uploading latest-alerts.json (takes alerts round $(ALERTS_ROUND) live)..."; \
	$(S3) cp web/public/data/latest-alerts.json $(R2_ROOT)/latest-alerts.json --no-progress $(DRY_RUN) \
		--content-type application/json --cache-control "no-cache"; \
	$(MAKE) --no-print-directory upload-r2-stac-collection STAC_DIR=alerts DRY_RUN=$(DRY_RUN)

prune-r2-alerts: ## Delete alerts rounds beyond the newest ALERTS_KEEP
	$(call point_prune,alerts,$(ALERTS_KEEP),round)

# The archive (docs/alerts.md §12) rewrites the month in progress in place
# under a new CRC32; `written` in the alerts-archive report lists each file
# before the file naming it, the catalog last, so a reader following the
# catalog never meets a CRC32 R2 does not have yet. Paths are relative to
# ALERTS_ARCHIVE_DIR, which mirrors the data root.
upload-r2-alerts-archive: ## Upload the alerts archive files an alerts-archive run wrote (ALERTS_ARCHIVE_REPORT)
	@set -e; [ -f "$(ALERTS_ARCHIVE_REPORT)" ] || { echo "no $(ALERTS_ARCHIVE_REPORT)"; exit 1; }; \
	for relative in $$(jq -r '.written[]' "$(ALERTS_ARCHIVE_REPORT)"); do \
		case "$$relative" in \
			*/catalog.json) type=application/json; cache="no-cache" ;; \
			*.jsonl) type=application/x-ndjson; cache="public, max-age=3600" ;; \
			*) type=application/json; cache="public, max-age=3600" ;; \
		esac; \
		$(S3) cp "$(ALERTS_ARCHIVE_DIR)/$$relative" "$(R2_ROOT)/$$relative" --no-progress $(DRY_RUN) \
			--content-type $$type --cache-control "$$cache"; \
	done

# A boundary set is immutable under its versioned name and outlives every
# round that names it, so it goes up once, by hand, after `xue alerts-areas`
# built it: the tiles and the codes' boxes beside them. An object already
# there under the name must be the same length, and is never replaced. Pin
# both lengths and CRC32s in xuebuild/alerts/networks.py only after this
# succeeded.
upload-r2-alerts-areas: ## Upload a warning boundary set and its boxes by hand, SET=nws-zones VERSION=YYYYMMDD
	@set -e; \
	{ [ -n "$(SET)" ] && [ -n "$(VERSION)" ]; } || { echo "pass SET=<set> VERSION=YYYYMMDD"; exit 1; }; \
	for name in "$(SET).$(VERSION).pmtiles" "$(SET).$(VERSION).bbox.json"; do \
		file="$(ALERTS_AREAS_DIR)/$$name"; \
		[ -f "$$file" ] || { echo "no $$file; build it with xue alerts-areas --set $(SET) --version $(VERSION)"; exit 1; }; \
		case "$$name" in *.pmtiles) type=application/vnd.pmtiles ;; *) type=application/json ;; esac; \
		local_bytes=$$(wc -c < "$$file" | tr -d ' '); \
		remote_bytes=$$($(call r2_size,alerts-areas/$$name)); \
		if [ -n "$$remote_bytes" ]; then \
			[ "$$remote_bytes" = "$$local_bytes" ] || { echo "alerts-areas/$$name is already on R2 at $$remote_bytes bytes, not $$local_bytes; a set is never replaced, give it a new VERSION"; exit 1; }; \
			echo "alerts-areas/$$name is already on R2 ($$remote_bytes bytes)"; continue; \
		fi; \
		$(S3) cp "$$file" $(R2_ROOT)/alerts-areas/$$name --no-progress $(DRY_RUN) \
			--content-type $$type --cache-control "public, max-age=31536000, immutable"; \
		[ -n "$(DRY_RUN)" ] || { \
			remote_bytes=$$($(call r2_size,alerts-areas/$$name)); \
			[ "$$remote_bytes" = "$$local_bytes" ] || { echo "alerts-areas/$$name is '$$remote_bytes' bytes on R2, not $$local_bytes"; exit 1; }; \
			echo "verified alerts-areas/$$name ($$local_bytes bytes, CRC32 $$($(CRC32) "$$file")) on R2"; \
		}; \
	done
