import { useCallback, useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';
import toast from 'react-hot-toast';
import { Journey, Coordinates } from '../types';

interface PlaceSuggestion {
  display_name: string;
  lat: number;
  lon: number;
}

interface RouteAlternative {
  id: string;
  routeIndex: number;
  distanceMeters: number;
  durationSeconds: number;
  geometry: Coordinates[];
}

type SearchTarget = 'origin' | 'destination';

const ROUTE_COLORS = ['#7c4dff', '#00bcd4', '#ff9100', '#e91e63', '#8bc34a'];
const MAX_SAVED_GEOMETRY_POINTS = 1000;

const TILE_LAYERS = {
  roadmap: {
    name: 'Map',
    url: 'https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}',
    subdomains: ['0', '1', '2', '3'],
    maxZoom: 20,
    attribution: '&copy; Google Maps',
  },
  satellite: {
    name: 'Satellite',
    url: 'https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
    subdomains: ['0', '1', '2', '3'],
    maxZoom: 20,
    attribution: '&copy; Google Maps',
  },
  terrain: {
    name: 'Terrain',
    url: 'https://mt{s}.google.com/vt/lyrs=p&x={x}&y={y}&z={z}',
    subdomains: ['0', '1', '2', '3'],
    maxZoom: 20,
    attribution: '&copy; Google Maps',
  },
  osm: {
    name: 'OpenStreetMap',
    url: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    subdomains: ['a', 'b', 'c', 'd'],
    maxZoom: 20,
    attribution: '&copy; OpenStreetMap contributors &copy; CARTO',
  },
};

type LayerKey = keyof typeof TILE_LAYERS;

const createUserLocationIcon = () =>
  L.divIcon({
    className: 'sr-user-location',
    html: '<div style="width:16px;height:16px;background:#4285f4;border:3px solid #fff;border-radius:50%;box-shadow:0 2px 8px #0008"></div>',
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });

const createDestinationIcon = () =>
  L.divIcon({
    className: 'sr-destination',
    html: '<div style="width:26px;height:26px;background:#ea4335;border:3px solid #fff;border-radius:50% 50% 50% 0;transform:rotate(-45deg);box-shadow:0 2px 8px #0008"></div>',
    iconSize: [30, 30],
    iconAnchor: [15, 27],
  });

const formatDistance = (meters: number) => `${(meters / 1000).toFixed(1)} km`;

const formatDuration = (seconds: number) => {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder ? `${hours} hr ${remainder} min` : `${hours} hr`;
};

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character] ?? character));

const fetchJson = async (url: string, timeoutMs = 20_000): Promise<unknown> => {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`Service returned HTTP ${response.status}.`);
    return await response.json();
  } finally {
    window.clearTimeout(timeout);
  }
};

const geocode = async (query: string): Promise<PlaceSuggestion[]> => {
  const params = new URLSearchParams({ format: 'jsonv2', q: query, limit: '5' });
  const data = await fetchJson(`https://nominatim.openstreetmap.org/search?${params.toString()}`);
  if (!Array.isArray(data)) throw new Error('Geocoding returned an unexpected response.');

  return data.flatMap((item): PlaceSuggestion[] => {
    if (!item || typeof item !== 'object') return [];
    const result = item as Record<string, unknown>;
    const lat = Number(result.lat);
    const lon = Number(result.lon);
    if (
      typeof result.display_name !== 'string'
      || !Number.isFinite(lat) || lat < -90 || lat > 90
      || !Number.isFinite(lon) || lon < -180 || lon > 180
    ) return [];
    return [{ display_name: result.display_name, lat, lon }];
  });
};

const saveableGeometry = (geometry: Coordinates[]): Coordinates[] => {
  if (geometry.length <= MAX_SAVED_GEOMETRY_POINTS) return geometry;
  const points: Coordinates[] = [];
  for (let index = 0; index < MAX_SAVED_GEOMETRY_POINTS; index += 1) {
    const sourceIndex = Math.round(
      index * (geometry.length - 1) / (MAX_SAVED_GEOMETRY_POINTS - 1)
    );
    points.push(geometry[sourceIndex]);
  }
  return points;
};

export default function SafeRoutePage() {
  const { user } = useAuth();
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const routeLayersRef = useRef<L.Layer[]>([]);
  const originMarkerRef = useRef<L.Marker | null>(null);
  const destinationMarkerRef = useRef<L.Marker | null>(null);
  const watchIdRef = useRef<number | null>(null);
  const suggestionRequestRef = useRef<AbortController | null>(null);
  const suggestionDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [currentLayer, setCurrentLayer] = useState<LayerKey>('osm');
  const [mapLoaded, setMapLoaded] = useState(false);
  const [origin, setOrigin] = useState<Coordinates | null>(null);
  const [originLabel, setOriginLabel] = useState('');
  const [originText, setOriginText] = useState('');
  const [destination, setDestination] = useState<Coordinates | null>(null);
  const [destinationLabel, setDestinationLabel] = useState('');
  const [destinationText, setDestinationText] = useState('');
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [suggestionTarget, setSuggestionTarget] = useState<SearchTarget | null>(null);
  const [geocoding, setGeocoding] = useState(false);
  const [locationLoading, setLocationLoading] = useState(false);
  const [locationError, setLocationError] = useState('');
  const [routes, setRoutes] = useState<RouteAlternative[]>([]);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [automaticRouteId, setAutomaticRouteId] = useState<string | null>(null);
  const [routeError, setRouteError] = useState('');
  const [routeLoading, setRouteLoading] = useState(false);
  const [savingJourney, setSavingJourney] = useState(false);
  const [activeJourney, setActiveJourney] = useState<Journey | null>(null);

  const selectedRoute = routes.find((route) => route.id === selectedRouteId) ?? null;

  const stopLocationWatch = useCallback(() => {
    if (watchIdRef.current !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
  }, []);

  const setGpsOrigin = useCallback((coords: Coordinates) => {
    setOrigin(coords);
    setOriginLabel('Current GPS location');
    setOriginText(`Current location (${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)})`);
  }, []);

  const requestLocation = useCallback(() => {
    setLocationError('');
    if (!navigator.geolocation) {
      setLocationError('GPS is not supported by this browser. Enter a starting address below instead.');
      return;
    }
    setLocationLoading(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const coords = { lat: position.coords.latitude, lng: position.coords.longitude };
        setGpsOrigin(coords);
        setLocationLoading(false);
        stopLocationWatch();
        watchIdRef.current = navigator.geolocation.watchPosition(
          (updated) => setGpsOrigin({ lat: updated.coords.latitude, lng: updated.coords.longitude }),
          () => undefined,
          { enableHighAccuracy: true, timeout: 20_000, maximumAge: 5_000 }
        );
        toast.success('Current location detected.');
      },
      (error) => {
        const messages: Record<number, string> = {
          1: 'Location permission was denied. Enter your starting address below, or allow location access and retry.',
          2: 'Your location is unavailable. Enter a starting address below or check your device GPS.',
          3: 'The location request timed out. Retry or enter a starting address below.',
        };
        const message = messages[error.code] ?? 'Could not detect your location. Enter a starting address below.';
        setLocationError(message);
        setLocationLoading(false);
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 10_000 }
    );
  }, [setGpsOrigin, stopLocationWatch]);

  const switchLayer = useCallback((layerKey: LayerKey) => {
    const map = mapRef.current;
    if (!map) return;
    if (tileLayerRef.current) map.removeLayer(tileLayerRef.current);
    const config = TILE_LAYERS[layerKey];
    tileLayerRef.current = L.tileLayer(config.url, {
      subdomains: config.subdomains,
      maxZoom: config.maxZoom,
      attribution: config.attribution,
    }).addTo(map);
    setCurrentLayer(layerKey);
  }, []);

  const findRoutes = useCallback(async (start: Coordinates, end: Coordinates) => {
    setRouteLoading(true);
    setRouteError('');
    setRoutes([]);
    setSelectedRouteId(null);
    setAutomaticRouteId(null);
    const params = new URLSearchParams({
      alternatives: 'true',
      overview: 'full',
      geometries: 'geojson',
      steps: 'false',
    });
    const url = `https://router.project-osrm.org/route/v1/driving/${start.lng},${start.lat};${end.lng},${end.lat}?${params.toString()}`;

    try {
      const response = await fetchJson(url);
      if (!response || typeof response !== 'object') throw new Error('Routing returned an unexpected response.');
      const result = response as { code?: unknown; routes?: unknown };
      if (result.code !== 'Ok' || !Array.isArray(result.routes) || result.routes.length === 0) {
        setRouteError('No road routes were found between these locations. Try a nearby address or another destination.');
        return;
      }

      const validRoutes = result.routes.flatMap((item, index): RouteAlternative[] => {
        if (!item || typeof item !== 'object') return [];
        const route = item as {
          distance?: unknown;
          duration?: unknown;
          geometry?: { coordinates?: unknown };
        };
        const distanceMeters = Number(route.distance);
        const durationSeconds = Number(route.duration);
        if (
          !Number.isFinite(distanceMeters) || distanceMeters <= 0
          || !Number.isFinite(durationSeconds) || durationSeconds <= 0
          || !Array.isArray(route.geometry?.coordinates)
        ) return [];
        const geometry = route.geometry.coordinates.flatMap((coordinate): Coordinates[] => {
          if (!Array.isArray(coordinate) || coordinate.length < 2) return [];
          const [lng, lat] = coordinate.map(Number);
          if (
            !Number.isFinite(lat) || lat < -90 || lat > 90
            || !Number.isFinite(lng) || lng < -180 || lng > 180
          ) return [];
          return [{ lat, lng }];
        });
        if (geometry.length < 2) return [];
        return [{
          id: `route-${index}`,
          routeIndex: index,
          distanceMeters,
          durationSeconds,
          geometry,
        }];
      });

      if (validRoutes.length === 0) {
        setRouteError('The routing service returned no usable routes. Please try again or choose different locations.');
        return;
      }

      const shortest = validRoutes.reduce((best, route) =>
        route.distanceMeters < best.distanceMeters ? route : best
      );
      setRoutes(validRoutes);
      setSelectedRouteId(shortest.id);
      setAutomaticRouteId(shortest.id);
      toast.success(`${validRoutes.length} route${validRoutes.length === 1 ? '' : 's'} found. Shortest distance selected.`);
    } catch (error) {
      console.error('[SafeRoute] Route request failed:', error);
      setRouteError(
        error instanceof DOMException && error.name === 'AbortError'
          ? 'The routing service timed out. Please try again.'
          : 'Could not reach the routing service. Check your internet connection and retry.'
      );
    } finally {
      setRouteLoading(false);
    }
  }, []);

  const resolveOrigin = useCallback(async (text: string) => {
    if (!text.trim()) {
      setRouteError('Enter a starting address.');
      return;
    }
    setGeocoding(true);
    setRouteError('');
    setSuggestions([]);
    setSuggestionTarget(null);
    try {
      const results = await geocode(text.trim());
      if (results.length === 0) {
        setRouteError(`Could not find starting location “${text.trim()}”. Try adding the city, region, or country.`);
        return;
      }
      if (results.length > 1) {
        setSuggestions(results);
        setSuggestionTarget('origin');
        setRouteError('Several starting places match. Select the correct address from the list.');
        return;
      }
      const place = results[0];
      stopLocationWatch();
      setOrigin({ lat: place.lat, lng: place.lon });
      setOriginLabel(place.display_name);
      setOriginText(place.display_name);
    } catch (error) {
      console.error('[SafeRoute] Geocoding failed:', error);
      setRouteError(
        error instanceof DOMException && error.name === 'AbortError'
          ? 'Address search timed out. Please try again.'
          : 'Could not reach the address search service. Check your internet connection and retry.'
      );
    } finally {
      setGeocoding(false);
    }
  }, [stopLocationWatch]);

  const chooseSuggestion = useCallback((place: PlaceSuggestion, target: SearchTarget) => {
    setSuggestions([]);
    setSuggestionTarget(null);
    setRouteError('');
    if (target === 'origin') {
      stopLocationWatch();
      setOrigin({ lat: place.lat, lng: place.lon });
      setOriginLabel(place.display_name);
      setOriginText(place.display_name);
      return;
    }

    const end = { lat: place.lat, lng: place.lon };
    setDestination(end);
    setDestinationLabel(place.display_name);
    setDestinationText(place.display_name);
    if (origin) void findRoutes(origin, end);
  }, [findRoutes, origin, stopLocationWatch]);

  const handleFindRoute = useCallback(async () => {
    if (!destinationText.trim()) {
      setRouteError('Enter a destination before finding a route.');
      return;
    }

    let start = origin;
    if (!start) {
      if (!originText.trim()) {
        setRouteError('Detect your location or enter a starting address first.');
        return;
      }
      setGeocoding(true);
      setRouteError('');
      try {
        const results = await geocode(originText.trim());
        if (results.length === 0) {
          setRouteError(`Could not find starting location “${originText.trim()}”.`);
          return;
        }
        if (results.length > 1) {
          setSuggestions(results);
          setSuggestionTarget('origin');
          setRouteError('Several starting places match. Select the correct one, then find the route again.');
          return;
        }
        start = { lat: results[0].lat, lng: results[0].lon };
        setOrigin(start);
        setOriginLabel(results[0].display_name);
        setOriginText(results[0].display_name);
      } catch (error) {
        console.error('[SafeRoute] Origin geocoding failed:', error);
        setRouteError('Could not search for the starting address. Check your internet connection and retry.');
        return;
      } finally {
        setGeocoding(false);
      }
    }

    if (!start) return;
    const destinationIsCurrent = destination && destinationText === destinationLabel;
    if (destinationIsCurrent) {
      await findRoutes(start, destination);
      return;
    }
    setGeocoding(true);
    setRouteError('');
    try {
      const results = await geocode(destinationText.trim());
      if (results.length === 0) {
        setRouteError(`Could not find “${destinationText.trim()}”. Try adding the city, region, or country.`);
        return;
      }
      if (results.length > 1) {
        setSuggestions(results);
        setSuggestionTarget('destination');
        setRouteError('Several destinations match. Select the correct address from the list.');
        return;
      }
      const end = { lat: results[0].lat, lng: results[0].lon };
      setDestination(end);
      setDestinationLabel(results[0].display_name);
      setDestinationText(results[0].display_name);
      await findRoutes(start, end);
    } catch (error) {
      console.error('[SafeRoute] Destination geocoding failed:', error);
      setRouteError(
        error instanceof DOMException && error.name === 'AbortError'
          ? 'Address search timed out. Please try again.'
          : 'Could not search for the destination. Check your internet connection and retry.'
      );
    } finally {
      setGeocoding(false);
    }
  }, [destination, destinationLabel, destinationText, findRoutes, origin, originText]);

  const handleDestinationChange = (text: string) => {
    setDestinationText(text);
    if (text !== destinationLabel) {
      setDestination(null);
      setDestinationLabel('');
      setRoutes([]);
      setSelectedRouteId(null);
      setAutomaticRouteId(null);
    }
  };

  const handleOriginChange = (text: string) => {
    setOriginText(text);
    if (text !== originLabel) {
      setOrigin(null);
      setOriginLabel('');
      setRoutes([]);
      setSelectedRouteId(null);
      setAutomaticRouteId(null);
      stopLocationWatch();
    }
  };

  const selectRoute = (routeId: string) => setSelectedRouteId(routeId);

  const startJourney = async () => {
    if (!origin || !destination || !originLabel || !destinationLabel || !selectedRoute) {
      toast.error('Choose valid start and destination locations and calculate a route first.');
      return;
    }
    setSavingJourney(true);
    try {
      const createResponse = await api.post('/api/journeys', {
        origin: { coordinates: origin, label: originLabel },
        destination: { coordinates: destination, label: destinationLabel },
        expectedArrival: new Date(Date.now() + selectedRoute.durationSeconds * 1000).toISOString(),
        checkInConfig: {
          intervalMinutes: user?.profileSettings?.defaultCheckInInterval || 30,
          gracePeriodMinutes: user?.profileSettings?.defaultGracePeriod || 10,
        },
        selectedRoute: {
          id: selectedRoute.id,
          routeIndex: selectedRoute.routeIndex,
          distanceMeters: selectedRoute.distanceMeters,
          durationSeconds: selectedRoute.durationSeconds,
          geometry: saveableGeometry(selectedRoute.geometry),
        },
      });
      const journey = createResponse.data.journey as Journey;
      const startResponse = await api.post(`/api/journeys/${journey._id}/start`);
      setActiveJourney(startResponse.data.journey as Journey);
      toast.success('Journey started! SafeHer monitoring is active.');
    } catch (error) {
      console.error('[SafeRoute] Could not start journey:', error);
      toast.error('Could not start the journey. Please retry.');
    } finally {
      setSavingJourney(false);
    }
  };

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current, {
      center: [20.5937, 78.9629],
      zoom: 5,
      zoomControl: true,
    });
    mapRef.current = map;
    const config = TILE_LAYERS.osm;
    tileLayerRef.current = L.tileLayer(config.url, {
      subdomains: config.subdomains,
      maxZoom: config.maxZoom,
      attribution: config.attribution,
    }).addTo(map);
    setMapLoaded(true);

    map.on('click', async (event: L.LeafletMouseEvent) => {
      const coords = { lat: event.latlng.lat, lng: event.latlng.lng };
      setDestination(coords);
      setDestinationLabel(`Pinned location (${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)})`);
      setDestinationText(`Pinned location (${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)})`);
      setRoutes([]);
      setSelectedRouteId(null);
      setAutomaticRouteId(null);
      try {
        const params = new URLSearchParams({
          format: 'jsonv2',
          lat: String(coords.lat),
          lon: String(coords.lng),
        });
        const response = await fetchJson(`https://nominatim.openstreetmap.org/reverse?${params.toString()}`);
        if (response && typeof response === 'object' && 'display_name' in response
          && typeof response.display_name === 'string') {
          setDestinationLabel(response.display_name);
          setDestinationText(response.display_name);
        }
      } catch (error) {
        console.warn('[SafeRoute] Reverse geocoding the map pin failed:', error);
      }
    });

    const resizeTimer = window.setTimeout(() => map.invalidateSize(), 250);
    return () => {
      window.clearTimeout(resizeTimer);
      stopLocationWatch();
      suggestionRequestRef.current?.abort();
      if (suggestionDebounceRef.current) clearTimeout(suggestionDebounceRef.current);
      map.remove();
      mapRef.current = null;
    };
  }, [stopLocationWatch]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    routeLayersRef.current.forEach((layer) => map.removeLayer(layer));
    routeLayersRef.current = [];
    if (originMarkerRef.current) map.removeLayer(originMarkerRef.current);
    if (destinationMarkerRef.current) map.removeLayer(destinationMarkerRef.current);
    originMarkerRef.current = null;
    destinationMarkerRef.current = null;

    const bounds = L.latLngBounds([]);
    if (origin) {
      originMarkerRef.current = L.marker([origin.lat, origin.lng], { icon: createUserLocationIcon() })
        .bindPopup(`<strong>Starting location</strong><br>${escapeHtml(originLabel)}`)
        .addTo(map);
      bounds.extend([origin.lat, origin.lng]);
    }
    if (destination) {
      destinationMarkerRef.current = L.marker([destination.lat, destination.lng], { icon: createDestinationIcon() })
        .bindPopup(`<strong>Destination</strong><br>${escapeHtml(destinationLabel)}`)
        .addTo(map);
      bounds.extend([destination.lat, destination.lng]);
    }

    [...routes]
      .sort((left, right) => Number(left.id === selectedRouteId) - Number(right.id === selectedRouteId))
      .forEach((route) => {
      const selected = route.id === selectedRouteId;
      const latLngs = route.geometry.map((point) => [point.lat, point.lng] as L.LatLngTuple);
      const color = selected ? '#7c4dff' : ROUTE_COLORS[route.routeIndex % ROUTE_COLORS.length];
      if (selected) {
        const casing = L.polyline(latLngs, {
          color: '#0d1b2a',
          weight: 11,
          opacity: 0.9,
          lineCap: 'round',
          lineJoin: 'round',
        }).addTo(map);
        routeLayersRef.current.push(casing);
      }
      const line = L.polyline(latLngs, {
        color,
        weight: selected ? 7 : 4,
        opacity: selected ? 1 : 0.68,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(map);
      line.bindTooltip(
        `Route ${String.fromCharCode(65 + route.routeIndex)} · ${formatDistance(route.distanceMeters)}`,
        { sticky: true }
      );
      if (selected) line.bringToFront();
      routeLayersRef.current.push(line);
      latLngs.forEach((point) => bounds.extend(point));
      });

    if (bounds.isValid()) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
  }, [origin, originLabel, destination, destinationLabel, routes, selectedRouteId]);

  useEffect(() => {
    if (!destinationText.trim() || destinationText === destinationLabel) {
      setSuggestions([]);
      setSuggestionTarget(null);
      return;
    }
    if (destinationText.trim().length < 3) {
      suggestionRequestRef.current?.abort();
      setSuggestions([]);
      setSuggestionTarget(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      suggestionRequestRef.current?.abort();
      const controller = new AbortController();
      suggestionRequestRef.current = controller;
      try {
        const params = new URLSearchParams({
          format: 'jsonv2',
          q: destinationText.trim(),
          limit: '5',
        });
        const response = await fetch(
          `https://nominatim.openstreetmap.org/search?${params.toString()}`,
          { signal: controller.signal, headers: { Accept: 'application/json' } }
        );
        if (!response.ok) throw new Error(`Address search returned HTTP ${response.status}.`);
        const data = await response.json();
        if (!Array.isArray(data)) throw new Error('Address search returned an unexpected response.');
        const places = data.flatMap((item): PlaceSuggestion[] => {
          if (!item || typeof item !== 'object') return [];
          const result = item as Record<string, unknown>;
          const lat = Number(result.lat);
          const lon = Number(result.lon);
          if (typeof result.display_name !== 'string' || !Number.isFinite(lat) || !Number.isFinite(lon)) return [];
          return [{ display_name: result.display_name, lat, lon }];
        });
        setSuggestions(places);
        setSuggestionTarget(places.length > 0 ? 'destination' : null);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError')) {
          console.warn('[SafeRoute] Destination suggestions unavailable:', error);
        }
      }
    }, 1000);
    suggestionDebounceRef.current = timer;
    return () => window.clearTimeout(timer);
  }, [destinationText, destinationLabel]);

  const recenter = () => {
    if (origin && mapRef.current) mapRef.current.flyTo([origin.lat, origin.lng], 15, { duration: 1.2 });
    else requestLocation();
  };

  return (
    <div className="ss-fade-in">
      <div className="d-flex align-items-center gap-2 mb-4">
        <div className="ss-logo"><i className="bi bi-map" /></div>
        <div>
          <h1 className="h4 fw-bold mb-0">SafeRoute</h1>
          <p style={{ color: 'var(--ss-text-muted)', margin: 0, fontSize: '0.875rem' }}>
            Compare real road routes and choose your journey
          </p>
        </div>
      </div>

      {activeJourney && (
        <div className="ss-alert-success p-3 mb-4 d-flex align-items-center gap-2">
          <i className="bi bi-check-circle-fill" />
          <span>Journey started! Open <strong>SafeHer</strong> to configure check-ins and monitor it.</span>
        </div>
      )}

      <div className="row g-4">
        <div className="col-lg-4">
          <div className="ss-card p-4">
            <h2 className="h6 fw-bold mb-3 d-flex align-items-center justify-content-between">
              <span>Journey Details</span>
              <span className="badge bg-primary" style={{ fontSize: '0.7rem' }}>OSM · OSRM</span>
            </h2>

            <div className="mb-3">
              <label htmlFor="origin-input" className="form-label">Starting location</label>
              <div className="input-group">
                <input
                  id="origin-input"
                  className="form-control"
                  value={originText}
                  placeholder="Use GPS or enter an address"
                  onChange={(event) => handleOriginChange(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void resolveOrigin(originText);
                    }
                  }}
                  autoComplete="off"
                />
                <button
                  type="button"
                  className="btn btn-outline-primary"
                  onClick={() => resolveOrigin(originText)}
                  disabled={geocoding || !originText.trim()}
                  aria-label="Find starting address"
                >
                  <i className="bi bi-search" />
                </button>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-outline-light mt-2 w-100"
                onClick={requestLocation}
                disabled={locationLoading}
              >
                {locationLoading
                  ? <><span className="spinner-border spinner-border-sm me-2" />Detecting GPS…</>
                  : <><i className="bi bi-crosshair me-2" />Use my current location</>}
              </button>
              {originLabel && origin && (
                <div className="form-text mt-2">Selected: {originLabel}</div>
              )}
              {locationError && <div className="ss-alert-warning p-2 mt-2" role="alert">{locationError}</div>}
            </div>

            <div className="mb-3 position-relative">
              <label htmlFor="destination-input" className="form-label">Destination</label>
              <input
                id="destination-input"
                className="form-control"
                value={destinationText}
                placeholder="Enter a place, address, or landmark"
                onChange={(event) => handleDestinationChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void handleFindRoute();
                  }
                }}
                autoComplete="off"
              />
              <div className="form-text">Or tap the map to pin a destination.</div>
              {suggestionTarget === 'destination' && suggestions.length > 0 && (
                <div className="ss-map-suggestions">
                  {suggestions.map((place, index) => (
                    <button
                      type="button"
                      key={`${place.lat}-${place.lon}-${index}`}
                      className="ss-map-suggestion-item w-100 text-start"
                      onClick={() => chooseSuggestion(place, 'destination')}
                    >
                      <i className="bi bi-geo-alt-fill text-danger flex-shrink-0" />
                      <span>{place.display_name}</span>
                    </button>
                  ))}
                </div>
              )}
              {suggestionTarget === 'origin' && suggestions.length > 0 && (
                <div className="ss-map-suggestions">
                  {suggestions.map((place, index) => (
                    <button
                      type="button"
                      key={`${place.lat}-${place.lon}-${index}`}
                      className="ss-map-suggestion-item w-100 text-start"
                      onClick={() => chooseSuggestion(place, 'origin')}
                    >
                      <i className="bi bi-geo-alt-fill text-primary flex-shrink-0" />
                      <span>{place.display_name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              id="find-route-btn"
              type="button"
              className="btn btn-primary w-100 mb-3"
              onClick={() => void handleFindRoute()}
              disabled={routeLoading || geocoding}
            >
              {routeLoading || geocoding
                ? <><span className="spinner-border spinner-border-sm me-2" />Finding routes…</>
                : <><i className="bi bi-search me-2" />Find Routes</>}
            </button>

            {routeError && (
              <div className="ss-alert-danger p-2 mb-3" role="alert">
                <i className="bi bi-exclamation-circle me-1" />{routeError}
              </div>
            )}

            {routes.length > 0 && (
              <div className="mb-3">
                <h3 className="h6 fw-bold mb-2">Available road routes</h3>
                <p className="form-text mb-2">
                  Alternatives returned by OSRM; shortest distance selected automatically.
                </p>
                <div className="d-grid gap-2">
                  {routes.map((route) => {
                    const selected = route.id === selectedRouteId;
                    const automatic = route.id === automaticRouteId;
                    const letter = String.fromCharCode(65 + route.routeIndex);
                    return (
                      <div
                        key={route.id}
                        className="ss-card p-3"
                        style={{
                          borderColor: selected ? 'var(--ss-accent-violet)' : 'var(--ss-border)',
                          boxShadow: selected ? '0 0 0 1px var(--ss-accent-violet)' : undefined,
                        }}
                      >
                        <div className="d-flex align-items-start justify-content-between gap-2">
                          <div>
                            <div className="fw-bold">Route {letter}</div>
                            <div style={{ fontSize: '0.78rem', color: 'var(--ss-text-muted)' }}>
                              {automatic ? 'Shortest distance' : 'Alternative route'}
                              {automatic && selected && ' · Auto-selected'}
                              {!automatic && selected && ' · Manually selected'}
                            </div>
                          </div>
                          {selected && <span className="badge bg-success">Selected</span>}
                        </div>
                        <div className="d-flex gap-3 mt-2">
                          <span><i className="bi bi-signpost-2 me-1" />{formatDistance(route.distanceMeters)}</span>
                          <span><i className="bi bi-clock me-1" />{formatDuration(route.durationSeconds)}</span>
                        </div>
                        {!selected && (
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-primary mt-2 w-100"
                            onClick={() => selectRoute(route.id)}
                          >
                            Select Route {letter}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {selectedRoute && !activeJourney && (
              <div
                className="ss-card p-3 mb-3"
                style={{
                  background: 'linear-gradient(135deg, rgba(124,77,255,0.16), rgba(0,188,212,0.08))',
                  border: '1px solid rgba(124,77,255,0.4)',
                }}
              >
                <div className="d-flex justify-content-between mb-2">
                  <strong>Selected: Route {String.fromCharCode(65 + selectedRoute.routeIndex)}</strong>
                  <span className="badge bg-success">
                    {selectedRoute.id === automaticRouteId ? 'Shortest distance' : 'Your choice'}
                  </span>
                </div>
                <div className="row g-2 text-center">
                  <div className="col-6">
                    <small className="d-block text-secondary">Distance</small>
                    <strong>{formatDistance(selectedRoute.distanceMeters)}</strong>
                  </div>
                  <div className="col-6">
                    <small className="d-block text-secondary">Estimated time</small>
                    <strong>{formatDuration(selectedRoute.durationSeconds)}</strong>
                  </div>
                </div>
              </div>
            )}

            {selectedRoute && !activeJourney && (
              <button
                id="start-journey-btn"
                type="button"
                className="btn btn-success w-100"
                onClick={() => void startJourney()}
                disabled={savingJourney}
              >
                {savingJourney
                  ? <><span className="spinner-border spinner-border-sm me-2" />Starting…</>
                  : <><i className="bi bi-play-fill me-2" />Start Selected Journey</>}
              </button>
            )}
            <div className="form-text mt-3">
              Routes are calculated only when requested. A journey is saved and monitoring starts only when you choose Start.
            </div>
          </div>
        </div>

        <div className="col-lg-8">
          <div className="ss-map-container position-relative" style={{ height: 500, borderRadius: 14 }}>
            <div className="position-absolute d-flex gap-1 flex-wrap" style={{ top: 12, right: 12, zIndex: 1000 }}>
              {(Object.keys(TILE_LAYERS) as LayerKey[]).map((layer) => (
                <button
                  type="button"
                  key={layer}
                  className={`ss-map-layer-btn${currentLayer === layer ? ' active' : ''}`}
                  onClick={() => switchLayer(layer)}
                  aria-pressed={currentLayer === layer}
                >
                  {TILE_LAYERS[layer].name}
                </button>
              ))}
            </div>
            <div className="position-absolute" style={{ bottom: 20, right: 12, zIndex: 1000 }}>
              <button type="button" className="ss-map-floating-btn" title="Recenter on origin" onClick={recenter}>
                <i className="bi bi-crosshair fs-5" />
              </button>
            </div>
            {!mapLoaded && (
              <div className="position-absolute top-50 start-50 translate-middle" style={{ zIndex: 500 }}>
                <div className="ss-spinner" />
              </div>
            )}
            <div ref={mapContainerRef} style={{ width: '100%', height: '100%' }} />
          </div>
          <div className="d-flex align-items-center gap-3 mt-2 flex-wrap" style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)' }}>
            <span><i className="bi bi-circle-fill me-1" style={{ color: '#4285f4' }} />Starting location</span>
            <span><i className="bi bi-geo-alt-fill text-danger me-1" />Destination</span>
            <span>Tap the map to set the destination</span>
          </div>
        </div>
      </div>
    </div>
  );
}
