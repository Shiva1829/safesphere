
import { Request, Response } from 'express';

type Category =
  | 'police'
  | 'hospital'
  | 'pharmacy'
  | 'fire_station'
  | 'clinic';

interface OverpassElement {
  id: number;
  type: 'node' | 'way' | 'relation';
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

interface PlaceResult {
  id: string;
  name: string;
  category: Category;
  lat: number;
  lon: number;
  address: string;
  phone: string | null;
  distanceKm: number | null;
  dataSource: 'OpenStreetMap' | 'OpenStreetMap via Photon';
  retrievedAt: string;
}

interface OverpassResponse {
  elements: OverpassElement[];
}

interface PhotonFeature {
  geometry?: { coordinates?: number[] };
  properties?: Record<string, string | number | undefined>;
}

interface PhotonResponse {
  features: PhotonFeature[];
}

const CATEGORY_QUERIES: Record<Category, string> = {
  police: '["amenity"="police"]',
  hospital: '["amenity"="hospital"]',
  pharmacy: '["amenity"="pharmacy"]',
  fire_station: '["amenity"="fire_station"]',
  clinic: '["amenity"="clinic"]',
};

const OVERPASS_SERVERS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

// Budget each provider strictly so the full fallback chain (3 providers) fits
// within the frontend's 60 s axios timeout: 3 × 15 s = 45 s total.
// The Overpass QL [timeout:N] must also stay below PROVIDER_TIMEOUT_MS.
const PROVIDER_TIMEOUT_MS = 15000;
const OVERPASS_QUERY_TIMEOUT_SECONDS = 12;
// Brief pause between provider attempts — avoids hammering the same upstream
// address if providers share infrastructure, and gives transient errors a moment.
const PROVIDER_PAUSE_MS = 100;
const CACHE_TTL_MS = 2 * 60 * 1000;
const CACHE_MAX_STALE_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 100;

const nearbyCache = new Map<
  string,
  { timestamp: number; data: PlaceResult[] }
>();

function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
    Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dLon / 2) ** 2;

  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function buildAddress(tags: Record<string, string> = {}): string {
  const parts: string[] = [];

  if (tags['addr:housenumber']) parts.push(tags['addr:housenumber']);
  if (tags['addr:street']) parts.push(tags['addr:street']);
  if (tags['addr:suburb']) parts.push(tags['addr:suburb']);
  if (tags['addr:city']) parts.push(tags['addr:city']);
  if (tags['addr:state']) parts.push(tags['addr:state']);

  if (parts.length === 0 && tags.description) {
    parts.push(tags.description);
  }

  return parts.join(', ') || 'Address not listed';
}

function isCategory(value: string): value is Category {
  return Object.prototype.hasOwnProperty.call(CATEGORY_QUERIES, value);
}

function makeCacheKey(
  lat: number,
  lng: number,
  radius: number,
  categories: Category[]
): string {
  // Round coordinates slightly so small GPS variations can reuse the cache.
  return `${lat.toFixed(4)}_${lng.toFixed(4)}_${radius}_${[...categories]
    .sort()
    .join(',')}`;
}

function sendPlaces(
  res: Response,
  lat: number,
  lng: number,
  radius: number,
  places: PlaceResult[],
  cacheMetadata?: { stale: true; cachedAt: string }
): void {
  res.json({
    success: true,
    count: places.length,
    searchRadius: radius,
    userLocation: { lat, lon: lng },
    attribution: places.some((place) => place.dataSource === 'OpenStreetMap via Photon')
      ? '© OpenStreetMap contributors — ODbL 1.0; results via Photon'
      : '© OpenStreetMap contributors — ODbL 1.0',
    places,
    ...cacheMetadata,
  });
}

export async function getNearbyHelp(
  req: Request,
  res: Response
): Promise<void> {
  const { lat, lng, radius = '5000', categories } =
    req.query as Record<string, string>;

  // Validate coordinates.
  if (lat === undefined || lng === undefined || lat.trim() === '' || lng.trim() === '') {
    res.status(400).json({
      success: false,
      message: 'lat and lng query parameters are required.',
    });
    return;
  }

  const latNum = Number(lat);
  const lonNum = Number(lng);

  if (
    !Number.isFinite(latNum) ||
    !Number.isFinite(lonNum) ||
    latNum < -90 ||
    latNum > 90 ||
    lonNum < -180 ||
    lonNum > 180
  ) {
    res.status(400).json({
      success: false,
      message: 'lat and lng must be valid geographic coordinates.',
    });
    return;
  }

  // Validate radius.
  const parsedRadius = Number(radius);

  if (!Number.isFinite(parsedRadius) || parsedRadius <= 0) {
    res.status(400).json({
      success: false,
      message: 'radius must be a positive number.',
    });
    return;
  }

  const radiusNum = Math.min(Math.max(Math.floor(parsedRadius), 100), 20000);

  // Validate requested categories.
  const requestedCategories: Category[] = categories
    ? [...new Set(categories.split(',').map((c) => c.trim()).filter(isCategory))]
    : (Object.keys(CATEGORY_QUERIES) as Category[]);

  if (requestedCategories.length === 0) {
    res.status(400).json({
      success: false,
      message: 'No valid categories provided.',
    });
    return;
  }

  const cacheKey = makeCacheKey(
    latNum,
    lonNum,
    radiusNum,
    requestedCategories
  );

  let cached = nearbyCache.get(cacheKey);

  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    sendPlaces(res, latNum, lonNum, radiusNum, cached.data);
    return;
  }

  if (cached && Date.now() - cached.timestamp > CACHE_MAX_STALE_MS) {
    nearbyCache.delete(cacheKey);
    cached = undefined;
  }

  const radiusKm = radiusNum / 1000;
  const latitudeDelta = radiusKm / 111;
  const longitudeDelta = Math.min(
    180,
    radiusKm / (111 * Math.max(Math.cos((latNum * Math.PI) / 180), 0.01))
  );
  const bbox = [
    Math.max(-180, lonNum - longitudeDelta),
    Math.max(-90, latNum - latitudeDelta),
    Math.min(180, lonNum + longitudeDelta),
    Math.min(90, latNum + latitudeDelta),
  ].join(',');

  let data: OverpassResponse | null = null;
  let dataSource: 'OpenStreetMap' | 'OpenStreetMap via Photon' = 'OpenStreetMap';

  try {
    const photonResults = await Promise.allSettled(
      requestedCategories.map(async (category) => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);

        try {
          const params = new URLSearchParams({
            q: category.replace('_', ' '),
            bbox,
            limit: '50',
            lang: 'en',
          });
          const response = await fetch(
            `https://photon.komoot.io/api/?${params.toString()}`,
            {
              headers: {
                Accept: 'application/json',
                'User-Agent': 'SafeSphere-App/1.0 (academic-project)',
              },
              signal: controller.signal,
            }
          );

          if (!response.ok) {
            throw new Error(`Photon returned HTTP ${response.status}`);
          }

          const result = (await response.json()) as PhotonResponse;
          if (!result || !Array.isArray(result.features)) {
            throw new Error('Invalid Photon response structure');
          }

          return result.features.flatMap((feature): OverpassElement[] => {
            const properties = feature.properties ?? {};
            const coordinates = feature.geometry?.coordinates;
            const categoryValue = properties.osm_value;
            const osmType = properties.osm_type;
            const osmId = properties.osm_id;

            if (
              properties.osm_key !== 'amenity' ||
              categoryValue !== category ||
              !Array.isArray(coordinates) ||
              coordinates.length < 2 ||
              typeof osmId !== 'number' ||
              (osmType !== 'N' && osmType !== 'W' && osmType !== 'R')
            ) {
              return [];
            }

            const tags: Record<string, string> = { amenity: category };
            for (const [key, value] of Object.entries(properties)) {
              if (typeof value === 'string') tags[key] = value;
            }

            return [{
              id: osmId,
              type: osmType === 'N' ? 'node' : osmType === 'W' ? 'way' : 'relation',
              lon: coordinates[0],
              lat: coordinates[1],
              tags,
            }];
          });
        } finally {
          clearTimeout(timeout);
        }
      })
    );

    const photonElements = photonResults.flatMap((result) => {
      if (result.status === 'fulfilled') return result.value;
      console.warn(
        `[NearbyHelp] Photon category search failed: ${
          result.reason instanceof Error ? result.reason.message : 'Unknown error'
        }`
      );
      return [];
    });

    if (photonElements.length > 0) {
      data = { elements: photonElements };
      dataSource = 'OpenStreetMap via Photon';
    }
  } catch (error: unknown) {
    console.warn(
      '[NearbyHelp] Photon search failed:',
      error instanceof Error ? error.message : 'Unknown error'
    );
  }

  // Combine category and element selectors to keep the upstream query compact.
  const categoryPattern = requestedCategories.join('|');
  const overpassQuery =
    `[out:json][timeout:${OVERPASS_QUERY_TIMEOUT_SECONDS}];` +
    `(nwr["amenity"~"^(${categoryPattern})$"]` +
    `(around:${radiusNum},${latNum},${lonNum}););out center;`;

  let lastError: unknown = null;
  let hadTimeout = false;
  let hadRateLimit = false;

  // Each provider gets a fresh AbortController and timeout.
  // Do not retry a failed provider indefinitely.
  for (let i = 0; !data && i < OVERPASS_SERVERS.length; i++) {
    const server = OVERPASS_SERVERS[i];

    // Brief pause between provider attempts (not before the first one).
    if (i > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, PROVIDER_PAUSE_MS));
    }

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      PROVIDER_TIMEOUT_MS
    );

    try {
      const response = await fetch(server, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'Accept': 'application/json',
          'User-Agent': 'SafeSphere-App/1.0 (academic-project)',
        },
        body: new URLSearchParams({ data: overpassQuery }).toString(),
        signal: controller.signal,
      });

      if (!response.ok) {
        lastError = new Error(`HTTP ${response.status} from Overpass provider`);

        if (response.status === 429) {
          hadRateLimit = true;
          console.warn(
            `[NearbyHelp] Provider rate-limited (429): ${server} — trying next`
          );
          continue;
        }

        console.warn(
          `[NearbyHelp] Provider returned HTTP ${response.status}: ${server}`
        );

        // Try the next provider for transient errors.
        if (
          response.status === 500 ||
          response.status === 502 ||
          response.status === 503 ||
          response.status === 504
        ) {
          continue;
        }

        continue;
      }

      const result = (await response.json()) as OverpassResponse;

      if (!result || !Array.isArray(result.elements)) {
        lastError = new Error('Invalid Overpass response structure');
        console.warn(`[NearbyHelp] Invalid response from ${server}`);
        continue;
      }

      data = result;
      break;
    } catch (error: unknown) {
      lastError = error;

      if (error instanceof Error && error.name === 'AbortError') {
        hadTimeout = true;
        console.warn(`[NearbyHelp] Provider timed out: ${server}`);
      } else {
        console.warn(
          `[NearbyHelp] Provider request failed: ${server}`,
          error instanceof Error ? error.message : 'Unknown error'
        );
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  if (!data) {
    const cause = hadRateLimit
      ? 'rate-limited'
      : hadTimeout
        ? 'timeout'
        : 'connectivity';

    if (cached) {
      console.warn(
        `[NearbyHelp] All providers failed. Serving cached results retrieved at ${new Date(cached.timestamp).toISOString()}.`
      );
      sendPlaces(res, latNum, lonNum, radiusNum, cached.data, {
        stale: true,
        cachedAt: new Date(cached.timestamp).toISOString(),
      });
      return;
    }

    console.error(
      `[NearbyHelp] All providers failed. cause=${cause}`,
      lastError instanceof Error ? lastError.message : 'Unknown error'
    );

    const statusCode = hadTimeout ? 504 : 502;
    const message = hadTimeout
      ? 'Nearby search timed out — map data providers did not respond in time. Please retry shortly.'
      : hadRateLimit
        ? 'Nearby search is temporarily rate-limited by map data providers. Please wait 30 seconds and retry.'
        : 'Nearby places are temporarily unavailable. Please retry shortly.';

    res.status(statusCode).json({
      success: false,
      message,
      error: {
        provider: 'Overpass API (OpenStreetMap)',
        cause,
        retryAfterSeconds: hadRateLimit ? 30 : 10,
      },
    });

    return;
  }

  const places: PlaceResult[] = [];
  const seen = new Set<string>();

  for (const element of data.elements) {
    const elementLat = element.lat ?? element.center?.lat;
    const elementLon = element.lon ?? element.center?.lon;

    if (
      elementLat === undefined ||
      elementLon === undefined ||
      !Number.isFinite(elementLat) ||
      !Number.isFinite(elementLon)
    ) {
      continue;
    }

    const tags = element.tags ?? {};
    const name = tags.name || tags['name:en'] || tags.official_name;

    if (!name) continue;

    const dedupeKey =
      `${name.toLowerCase()}_${elementLat.toFixed(4)}_${elementLon.toFixed(4)}`;

    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const amenity = tags.amenity;
    if (!amenity || !isCategory(amenity)) continue;

    const matchedCategory = amenity;

    if (!requestedCategories.includes(matchedCategory)) continue;
    const distanceKm = haversineKm(latNum, lonNum, elementLat, elementLon);
    if (dataSource === 'OpenStreetMap via Photon' && distanceKm > radiusNum / 1000) {
      continue;
    }

    places.push({
      id: `${element.type}/${element.id}`,
      name,
      category: matchedCategory,
      lat: elementLat,
      lon: elementLon,
      address: buildAddress(tags),
      phone:
        tags.phone ||
        tags['contact:phone'] ||
        tags['phone:IN'] ||
        null,
      distanceKm: Number(distanceKm.toFixed(2)),
      dataSource,
      retrievedAt: new Date().toISOString(),
    });
  }

  places.sort(
    (a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity)
  );

  // Keep the cache bounded.
  if (nearbyCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = nearbyCache.keys().next().value;
    if (oldestKey !== undefined) nearbyCache.delete(oldestKey);
  }

  nearbyCache.set(cacheKey, {
    timestamp: Date.now(),
    data: places,
  });

  sendPlaces(res, latNum, lonNum, radiusNum, places);
}
