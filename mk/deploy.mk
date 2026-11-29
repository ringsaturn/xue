# The static shell on Cloudflare Pages. Data publishing is separate (mk/r2.mk).
# Deploy the shell before publishing data in a widened schema: an old cached
# shell rejects new manifests.

.PHONY: deploy-build deploy-docs deploy-pages deploy

# Everything vite emits except data/, and the documentation site under docs/.
# A Pages deploy replaces the whole site, so the shell never ships without it.
deploy-build: ## Build the shell and the documentation site into dist-deploy/
	npm run build -- --mode deploy
	rm -rf dist-deploy
	mkdir -p dist-deploy
	rsync -a --exclude 'data/' dist/ dist-deploy/
	node scripts/third-party-licenses.mjs web dist-deploy
	$(MAKE) deploy-docs

# site/ rendered by Hugo (0.170+, and Go for the theme module) into
# dist-deploy/docs/, and the rust/xue API reference for main under
# docs/api/. The API half reproduces the docs.rs invocation: nightly with
# --cfg docsrs renders the feature badges, and DOCS_RS makes gdal-sys take
# its prebuilt bindings, so no GDAL is needed. cargo writes no
# target/doc/index.html when it documents two roots (--all-features adds
# the xue-encode binary), hence the redirect.
deploy-docs: ## Build the documentation site into dist-deploy/docs/
	cd site && GOWORK=off HUGO_MODULE_WORKSPACE=off \
	  hugo --cleanDestinationDir --gc --minify --environment production --printPathWarnings
	rm -rf dist-deploy/docs
	mkdir -p dist-deploy
	cp -R site/public dist-deploy/docs
	cd rust && DOCS_RS=1 RUSTDOCFLAGS='--cfg docsrs' \
	  cargo +nightly doc -p xue --no-deps --all-features
	cp -R rust/target/doc dist-deploy/docs/api
	printf '%s\n' '<!doctype html>' '<meta charset="utf-8">' '<title>xue</title>' \
	  '<meta http-equiv="refresh" content="0; url=xue/index.html">' \
	  '<a href="xue/index.html">xue</a>' > dist-deploy/docs/api/index.html

deploy-pages: ## Publish dist-deploy/ to Cloudflare Pages
	npx wrangler pages deploy --branch main dist-deploy

deploy: deploy-build deploy-pages ## Build and deploy the shell
