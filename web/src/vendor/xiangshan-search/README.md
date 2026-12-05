# xiangshan-search types

`xiangshan_search_wasm.d.ts` is the TypeScript declaration of xiangshan's
place search module, copied unchanged from its release directory
(`https://dataset.ringsaturn.me/xiangshan/place-search/v0.1.1/`, SHA-256
in that directory's `manifest.json`). It is types only: the module and its
`.wasm` are not bundled. `map/placesearch.ts` imports them at run time from
`PLACE_SEARCH_MODULE` (`site/site.ts`) or `VITE_PLACE_SEARCH_URL`, because
the module is not published to npm.

To move to another release, change the version in `PLACE_SEARCH_MODULE` and
copy that release's `.d.ts` here.
