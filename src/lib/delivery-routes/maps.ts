export type MapAddress = {
  postalCode: string;
  addressJa: string;
  buildingNameJa?: string;
  roomNumber?: string;
};

/** ドライバーが画面の文字と見比べられる、1 行の日本語住所。有料 geocoder は使わない。 */
export function displayAddress(a: MapAddress): string {
  return [a.postalCode, a.addressJa, a.buildingNameJa, a.roomNumber]
    .map((x) => (x ?? "").trim())
    .filter(Boolean)
    .join(" ");
}

function mapsUrl(params: Record<string, string>): string {
  const q = new URLSearchParams(params);
  q.sort();
  return `https://www.google.com/maps/dir/?${q.toString()}`;
}

/** つぎの 1 軒のナビ。origin を入れず、現在地からの Google ナビにする。 */
export function stopNavigationUrl(a: MapAddress): string {
  return mapsUrl({
    api: "1",
    destination: displayAddress(a),
    dir_action: "navigate",
    travelmode: "driving",
  });
}

/**
 * 午前・午後のまとまり用。スマホの waypoint は中間 3 個までなので、
 * 4 軒までだけ出す（1〜3 軒のときは waypoint が 0〜2 個、4 軒のときは 3 個）。5 軒以上は null。
 */
export function routeOverviewUrl(stops: MapAddress[]): string | null {
  if (stops.length === 0 || stops.length > 4) return null;
  const destination = displayAddress(stops[stops.length - 1]);
  const waypoints = stops.slice(0, -1).map(displayAddress).join("|");
  return mapsUrl({
    api: "1",
    destination,
    dir_action: "navigate",
    travelmode: "driving",
    ...(waypoints ? { waypoints } : {}),
  });
}
