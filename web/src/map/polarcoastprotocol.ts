import { AJAXError, addProtocol, type RequestParameters } from "maplibre-gl";

const PROTOCOL = "xue-coast";

/** MapLibre expands all three coordinates even for a self-hosted
 * template. Only the southernmost row needs to pass through here. */
export function coastRequest(url: string): RequestParameters | undefined {
  const match = /#xue-coast\/(\d+)\/(\d+)\/(\d+)$/.exec(url);
  if (!match) return undefined;
  const tile = url.slice(0, match.index);
  const last = 2 ** Number(match[1]) - 1;
  return { url: Number(match[3]) === last ? `${PROTOCOL}://${match[2]}/${last}/${tile}` : tile };
}

export function registerCoastProtocol(): void {
  addProtocol(PROTOCOL, async ({ url }, { signal }) => {
    const match = /^xue-coast:\/\/(\d+)\/(\d+)\/(.*)$/.exec(url);
    if (!match) throw new Error("Invalid coast tile address");
    const response = await fetch(match[3]!, { signal });
    if (!response.ok) throw new AJAXError(response.status, response.statusText, response.url, await response.blob());
    const [data, { polarCoastTile }] = await Promise.all([response.arrayBuffer(), import("./polarcoast")]);
    return {
      data: polarCoastTile(data, Number(match[1]), Number(match[2])),
      cacheControl: response.headers.get("cache-control"),
      expires: response.headers.get("expires"),
    };
  });
}
