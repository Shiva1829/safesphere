import { useEffect, useRef, useState, useCallback } from 'react';
import L from 'leaflet';
import 'leaflet.markercluster';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import 'leaflet.markercluster/dist/MarkerCluster.Default.css';
import api from '../api/client';
import toast from 'react-hot-toast';

// ─── Types ────────────────────────────────────────────────────────────────────

type PlaceCategory = 'police' | 'hospital' | 'pharmacy' | 'fire_station' | 'clinic';

interface PlaceResult {
  id: string;
  name: string;
  category: PlaceCategory;
  lat: number;
  lon: number;
  address: string;
  phone: string | null;
  distanceKm: number | null;
  dataSource: 'OpenStreetMap' | 'OpenStreetMap via Photon';
  retrievedAt: string;
}

interface NearbyHelpResponse {
  places: PlaceResult[];
  attribution?: string;
  stale?: boolean;
  cachedAt?: string;
}

interface UserLocation {
  lat: number;
  lng: number;
}

type RadiusOption = 2000 | 5000 | 10000;

// ─── Category Config ──────────────────────────────────────────────────────────

const CATEGORIES: {
  key: PlaceCategory;
  label: string;
  icon: string;
  color: string;
  bg: string;
  markerColor: string;
}[] = [
  {
    key: 'police',
    label: 'Police',
    icon: 'bi-shield-fill',
    color: '#4285f4',
    bg: 'rgba(66,133,244,0.12)',
    markerColor: '#4285f4',
  },
  {
    key: 'hospital',
    label: 'Hospital',
    icon: 'bi-hospital-fill',
    color: '#ea4335',
    bg: 'rgba(234,67,53,0.12)',
    markerColor: '#ea4335',
  },
  {
    key: 'pharmacy',
    label: 'Pharmacy',
    icon: 'bi-capsule-pill',
    color: '#00e676',
    bg: 'rgba(0,230,118,0.12)',
    markerColor: '#00e676',
  },
  {
    key: 'fire_station',
    label: 'Fire Station',
    icon: 'bi-fire',
    color: '#ff9100',
    bg: 'rgba(255,145,0,0.12)',
    markerColor: '#ff9100',
  },
  {
    key: 'clinic',
    label: 'Clinic',
    icon: 'bi-heart-pulse-fill',
    color: '#7c4dff',
    bg: 'rgba(124,77,255,0.12)',
    markerColor: '#7c4dff',
  },
];

const RADIUS_OPTIONS: { value: RadiusOption; label: string }[] = [
  { value: 2000, label: '2 km' },
  { value: 5000, label: '5 km' },
  { value: 10000, label: '10 km' },
];

// ─── Map Icon Helpers ─────────────────────────────────────────────────────────

const createPlaceIcon = (color: string, iconClass: string) =>
  L.divIcon({
    className: 'nh-place-marker',
    html: `
      <div style="
        width:34px;height:34px;
        background:${color};
        border:3px solid #fff;
        border-radius:50% 50% 50% 0;
        transform:rotate(-45deg);
        box-shadow:0 3px 10px rgba(0,0,0,0.5);
        display:flex;align-items:center;justify-content:center;
      ">
        <i class="bi ${iconClass}" style="
          transform:rotate(45deg);
          color:#fff;
          font-size:14px;
          line-height:1;
        "></i>
      </div>`,
    iconSize: [34, 34],
    iconAnchor: [17, 34],
    popupAnchor: [0, -36],
  });

const createUserLocationIcon = () =>
  L.divIcon({
    className: 'nh-user-location',
    html: `
      <div style="position:relative;width:22px;height:22px;display:flex;align-items:center;justify-content:center;">
        <div style="position:absolute;inset:-7px;background:rgba(66,133,244,0.25);border-radius:50%;animation:pulse-ring 2s infinite;"></div>
        <div style="width:16px;height:16px;background:#4285f4;border:3px solid #fff;border-radius:50%;box-shadow:0 2px 8px rgba(0,0,0,0.4);"></div>
      </div>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });

// ─── Tile Layers (reuse the same config as SafeRoute) ─────────────────────────

const TILE = {
  url: 'https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}',
  subdomains: ['0', '1', '2', '3'],
  maxZoom: 20,
  attribution: '&copy; Google Maps',
};

// ─── Main Component ───────────────────────────────────────────────────────────

export default function NearbyHelpPage() {
  // Map refs
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const userMarkerRef = useRef<L.Marker | null>(null);
  const placeMarkersRef = useRef<L.Marker[]>([]);
  const routeLayersRef = useRef<L.Layer[]>([]);
  const userCircleRef = useRef<L.Circle | null>(null);
  // Marker cluster group reference
  const clusterGroupRef = useRef<any>(null);

  // Location state
  const [userLocation, setUserLocation] = useState<UserLocation | null>(null);
  const [locationState, setLocationState] = useState<
    'idle' | 'loading' | 'granted' | 'denied' | 'unavailable' | 'timeout'
  >('idle');
  const [locationError, setLocationError] = useState('');

  // Search state
  const [activeCategories, setActiveCategories] = useState<Set<PlaceCategory>>(
    new Set(['police', 'hospital', 'pharmacy', 'fire_station', 'clinic'])
  );
  const [radius, setRadius] = useState<RadiusOption>(5000);
  const [fetchState, setFetchState] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [fetchError, setFetchError] = useState('');
  const [staleDataAt, setStaleDataAt] = useState<string | null>(null);
  const [places, setPlaces] = useState<PlaceResult[]>([]);
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [attribution, setAttribution] = useState('');

  // Directions state
  const [directionsState, setDirectionsState] = useState<
    Record<string, 'idle' | 'loading' | 'active'>
  >({});

  // ─── Map init ─────────────────────────────────────────────────────────────

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: [20.5937, 78.9629],
      zoom: 5,
      zoomControl: true,
    });

    L.tileLayer(TILE.url, {
      subdomains: TILE.subdomains,
      maxZoom: TILE.maxZoom,
      attribution: TILE.attribution,
    }).addTo(map);

    // Initialize marker cluster group
    const clusterGroup = (L as any).markerClusterGroup();
    map.addLayer(clusterGroup);
    clusterGroupRef.current = clusterGroup;

    mapRef.current = map;

    setTimeout(() => map.invalidateSize(), 250);

    return () => {
      // Clean up cluster group
      if (clusterGroupRef.current) {
        clusterGroupRef.current.clearLayers();
        clusterGroupRef.current = null;
      }
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // ─── Update user location marker on map ───────────────────────────────────

  const updateUserOnMap = useCallback((loc: UserLocation, radiusM: number) => {
    const map = mapRef.current;
    if (!map) return;

    if (userMarkerRef.current) {
      userMarkerRef.current.setLatLng([loc.lat, loc.lng]);
    } else {
      userMarkerRef.current = L.marker([loc.lat, loc.lng], {
        icon: createUserLocationIcon(),
        zIndexOffset: 1000,
      })
        .addTo(map)
        .bindTooltip('Your Location', { permanent: false, direction: 'top' });
    }

    if (userCircleRef.current) {
      map.removeLayer(userCircleRef.current);
    }
    userCircleRef.current = L.circle([loc.lat, loc.lng], {
      radius: radiusM,
      color: '#4285f4',
      fillColor: '#4285f4',
      fillOpacity: 0.05,
      weight: 1.5,
      dashArray: '6 4',
    }).addTo(map);

    map.flyTo([loc.lat, loc.lng], 13, { duration: 1.4 });
  }, []);

  // ─── Request browser geolocation ──────────────────────────────────────────

  const requestLocation = useCallback(() => {
    setLocationError('');
    setLocationState('loading');

    if (!navigator.geolocation) {
      setLocationState('unavailable');
      setLocationError('Geolocation is not supported by your browser.');
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const loc = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setUserLocation(loc);
        setLocationState('granted');
        updateUserOnMap(loc, radius);
        toast.success('Location detected — ready to search.');
      },
      (err) => {
        const msgs: Record<number, [string, typeof locationState]> = {
          1: [
            'Location permission denied. Please allow access in browser settings.',
            'denied',
          ],
          2: [
            'Your location is currently unavailable. Check your device GPS or network.',
            'unavailable',
          ],
          3: ['Location request timed out. Please try again.', 'timeout'],
        };
        const [msg, state] = msgs[err.code] ?? [
          'Unknown location error.',
          'unavailable' as const,
        ];
        setLocationError(msg);
        setLocationState(state as typeof locationState);
        toast.error(msg);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 }
    );
  }, [radius, updateUserOnMap]);

  // ─── Clear route layers ───────────────────────────────────────────────────

  const clearRoutes = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    routeLayersRef.current.forEach((l) => map.removeLayer(l));
    routeLayersRef.current = [];
    setDirectionsState({});
  }, []);

  // ─── Clear place markers ──────────────────────────────────────────────────

  const clearPlaceMarkers = useCallback(() => {
    if (clusterGroupRef.current) {
      clusterGroupRef.current.clearLayers();
    }
    placeMarkersRef.current = [];
  }, []);

  // ─── Render markers for found places ──────────────────────────────────────

  const renderMarkers = useCallback((newPlaces: PlaceResult[]) => {
    clearPlaceMarkers();
    if (!clusterGroupRef.current) return;

    const markers: L.Marker[] = [];

    newPlaces.forEach((p) => {
      const catCfg = CATEGORIES.find((c) => c.key === p.category)!;
      const marker = L.marker([p.lat, p.lon], {
        icon: createPlaceIcon(catCfg.markerColor, catCfg.icon),
      })
        .bindPopup(
          `<div style="font-family:system-ui,sans-serif;font-size:0.85rem;min-width:160px;">
            <strong style="color:${catCfg.color};">${catCfg.label}</strong><br/>
            <span style="font-weight:600;">${p.name}</span><br/>
            ${p.distanceKm != null ? `<span style="color:#546e8a;">${p.distanceKm} km away</span><br/>` : ''}
            ${p.phone ? `📞 ${p.phone}<br/>` : ''}
            <span style="font-size:0.75rem;color:#546e8a;">${p.address}</span>
          </div>`
        );
      markers.push(marker);
      clusterGroupRef.current.addLayer(marker);
    });

    placeMarkersRef.current = markers;
  }, [clearPlaceMarkers]);

  // ─── Search for nearby places ─────────────────────────────────────────────

  const searchNearby = useCallback(async () => {
    if (!userLocation) {
      toast.error('Please detect your location first.');
      return;
    }
    if (activeCategories.size === 0) {
      toast.error('Please select at least one category.');
      return;
    }

    setFetchState('loading');
    setFetchError('');
    setStaleDataAt(null);
    setPlaces([]);
    clearRoutes();
    clearPlaceMarkers();
    setSelectedPlaceId(null);

    try {
      const res = await api.get<NearbyHelpResponse>('/api/nearby-help', {
        params: {
          lat: userLocation.lat,
          lng: userLocation.lng,
          radius,
          categories: Array.from(activeCategories).join(','),
        },
      });

      const data = res.data;
      setPlaces(data.places);
      setStaleDataAt(data.stale ? data.cachedAt || new Date().toISOString() : null);
      setAttribution(data.attribution || '');
      setFetchState('success');

      if (data.places.length === 0) {
        toast('No places found in this radius. Try increasing the search area.', {
          icon: '🔍',
        });
      } else {
        if (data.stale) {
          toast('Showing cached places. Verify details before relying on them.', {
            icon: '⚠️',
          });
        } else {
          toast.success(`Found ${data.places.length} places nearby.`);
        }
        renderMarkers(data.places);

        // Update radius circle for new radius
        updateUserOnMap(userLocation, radius);
      }
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data?.message ||
        'Failed to search nearby places. Please check your connection.';
      setFetchError(msg);
      setFetchState('error');
      toast.error(msg);
    }
  }, [userLocation, activeCategories, radius, clearRoutes, clearPlaceMarkers, renderMarkers, updateUserOnMap]);

  // ─── Toggle category filter ───────────────────────────────────────────────

  const toggleCategory = (cat: PlaceCategory) => {
    setActiveCategories((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) {
        if (next.size === 1) return prev; // keep at least one
        next.delete(cat);
      } else {
        next.add(cat);
      }
      return next;
    });
  };

  // ─── Get road directions via OSRM ────────────────────────────────────────

  const getDirections = useCallback(
    async (place: PlaceResult) => {
      if (!userLocation) {
        toast.error('Location not detected.');
        return;
      }

      clearRoutes();
      setSelectedPlaceId(place.id);
      setDirectionsState((prev) => ({ ...prev, [place.id]: 'loading' }));

      const map = mapRef.current;
      if (!map) return;

      try {
        const osrmUrl =
          `https://router.project-osrm.org/route/v1/driving/` +
          `${userLocation.lng},${userLocation.lat};${place.lon},${place.lat}` +
          `?overview=full&geometries=geojson`;

        const res = await fetch(osrmUrl);
        if (!res.ok) throw new Error('Routing service error');
        const data = await res.json();

        if (!data.routes?.length) {
          throw new Error('No route found');
        }

        const route = data.routes[0];
        const latLngs: L.LatLngExpression[] = route.geometry.coordinates.map(
          ([lng, lat]: [number, number]) => [lat, lng] as [number, number]
        );

        const casing = L.polyline(latLngs, {
          color: '#185abc',
          weight: 8,
          opacity: 0.8,
          lineCap: 'round',
          lineJoin: 'round',
        }).addTo(map);

        const line = L.polyline(latLngs, {
          color: '#4285f4',
          weight: 5,
          opacity: 1,
          lineCap: 'round',
          lineJoin: 'round',
        }).addTo(map);

        routeLayersRef.current = [casing, line];
        setDirectionsState((prev) => ({ ...prev, [place.id]: 'active' }));

        const distKm = (route.distance / 1000).toFixed(1);
        const mins = Math.round(route.duration / 60);
        toast.success(`Route: ${distKm} km · ~${mins} min drive`);

        map.fitBounds(line.getBounds(), { padding: [50, 50] });
      } catch {
        toast.error('Could not calculate road route.');
        setDirectionsState((prev) => ({ ...prev, [place.id]: 'idle' }));
      }
    },
    [userLocation, clearRoutes]
  );

  // ─── Google Maps directions fallback ──────────────────────────────────────

  const openGoogleMaps = (place: PlaceResult) => {
    if (!userLocation) {
      toast.error('Location not detected.');
      return;
    }
    const url =
      `https://www.google.com/maps/dir/?api=1` +
      `&origin=${userLocation.lat},${userLocation.lng}` +
      `&destination=${place.lat},${place.lon}` +
      `&travelmode=driving`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  // Pan map to selected place
  const focusPlace = (place: PlaceResult) => {
    setSelectedPlaceId(place.id);
    const map = mapRef.current;
    if (!map) return;
    map.flyTo([place.lat, place.lon], 16, { duration: 1.2 });
    // Open the popup for the corresponding marker using cluster zoom if needed
    const marker = placeMarkersRef.current.find(
      (m) => m.getLatLng().lat === place.lat && m.getLatLng().lng === place.lon
    );
    if (marker && clusterGroupRef.current) {
      (clusterGroupRef.current as any).zoomToShowLayer(marker, () => {
        marker.openPopup();
      });
    } else {
      marker?.openPopup();
    }
  };

  // Update user circle when radius changes
  useEffect(() => {
    if (userLocation) {
      updateUserOnMap(userLocation, radius);
    }
  }, [radius, userLocation, updateUserOnMap]);

  // ─── Rendered place list ──────────────────────────────────────────────────

  const filteredPlaces = places.filter((p) => activeCategories.has(p.category));

  // ─── Location state banner ────────────────────────────────────────────────

  const renderLocationBanner = () => {
    if (locationState === 'idle') return null;
    if (locationState === 'loading') {
      return (
        <div className="ss-alert-info d-flex align-items-center gap-2 p-3 mb-3">
          <span className="spinner-border spinner-border-sm flex-shrink-0" />
          <span>Detecting your location…</span>
        </div>
      );
    }
    if (locationState === 'granted') {
      return (
        <div className="ss-alert-success d-flex align-items-center justify-content-between p-3 mb-3">
          <span>
            <i className="bi bi-geo-alt-fill me-2" />
            {userLocation?.lat.toFixed(5)}, {userLocation?.lng.toFixed(5)}
          </span>
          <button
            className="btn btn-sm"
            style={{ fontSize: '0.75rem', color: 'var(--ss-accent-teal)', padding: 0 }}
            onClick={requestLocation}
          >
            Refresh
          </button>
        </div>
      );
    }
    return (
      <div className="ss-alert-warning d-flex align-items-center justify-content-between p-3 mb-3" style={{ fontSize: '0.85rem' }}>
        <div>
          <i className="bi bi-exclamation-triangle me-2" />
          {locationError}
        </div>
        <button
          className="btn btn-sm btn-outline-warning ms-2 flex-shrink-0"
          style={{ fontSize: '0.75rem', padding: '2px 8px' }}
          onClick={requestLocation}
        >
          Retry
        </button>
      </div>
    );
  };

  // ─── JSX ──────────────────────────────────────────────────────────────────

  return (
    <div className="ss-fade-in">
      {/* Header */}
      <div className="d-flex align-items-center justify-content-between mb-4 flex-wrap gap-2">
        <div className="d-flex align-items-center gap-2">
          <div
            className="ss-logo"
            style={{ background: 'linear-gradient(135deg, #ea4335, #ff9100)' }}
          >
            <i className="bi bi-geo-alt-fill" />
          </div>
          <div>
            <h1 className="h4 fw-bold mb-0">Nearby Help</h1>
            <p style={{ color: 'var(--ss-text-muted)', margin: 0, fontSize: '0.875rem' }}>
              Police, hospitals, pharmacies &amp; more near you
            </p>
          </div>
        </div>
        <span
          className="ss-badge ss-badge-planned"
          style={{ fontSize: '0.7rem', padding: '4px 10px' }}
        >
          <i className="bi bi-database me-1" />
          OpenStreetMap
        </span>
      </div>

      <div className="row g-4">
        {/* ─── Left: Controls + Place List ─────────────────────────────── */}
        <div className="col-lg-4">
          <div className="ss-card p-4 mb-3">
            <h2 className="h6 fw-bold mb-3">
              <i className="bi bi-sliders me-2" style={{ color: 'var(--ss-accent-blue)' }} />
              Search Settings
            </h2>

            {/* Location */}
            {renderLocationBanner()}
            {locationState !== 'granted' && locationState !== 'loading' && (
              <button
                id="nh-detect-location-btn"
                className="btn btn-outline-primary w-100 mb-3"
                onClick={requestLocation}
              >
                <i className="bi bi-geo-alt me-2" />
                Detect My Location
              </button>
            )}

            {/* Category Filters */}
            <div className="mb-3">
              <label className="form-label mb-2">Filter Categories</label>
              <div className="d-flex flex-wrap gap-2">
                {CATEGORIES.map((cat) => {
                  const active = activeCategories.has(cat.key);
                  return (
                    <button
                      key={cat.key}
                      id={`nh-filter-${cat.key}`}
                      type="button"
                      onClick={() => toggleCategory(cat.key)}
                      className="nh-filter-chip"
                      style={{
                        borderColor: active ? cat.color : 'var(--ss-border)',
                        background: active ? cat.bg : 'transparent',
                        color: active ? cat.color : 'var(--ss-text-muted)',
                      }}
                      title={`${active ? 'Hide' : 'Show'} ${cat.label}`}
                    >
                      <i className={`bi ${cat.icon} me-1`} />
                      {cat.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Radius Selector */}
            <div className="mb-4">
              <label className="form-label mb-2">Search Radius</label>
              <div className="d-flex gap-2">
                {RADIUS_OPTIONS.map((r) => (
                  <button
                    key={r.value}
                    id={`nh-radius-${r.value}`}
                    type="button"
                    className={`btn btn-sm flex-fill${radius === r.value ? ' btn-primary' : ' btn-outline-secondary'}`}
                    style={{
                      borderColor: radius === r.value ? 'var(--ss-accent-blue)' : 'var(--ss-border)',
                      background: radius === r.value ? 'var(--ss-accent-blue)' : 'transparent',
                      color: radius === r.value ? '#fff' : 'var(--ss-text-muted)',
                      fontSize: '0.8rem',
                    }}
                    onClick={() => setRadius(r.value)}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Search Button */}
            <button
              id="nh-search-btn"
              className="btn btn-primary w-100 mb-2"
              onClick={searchNearby}
              disabled={fetchState === 'loading' || locationState !== 'granted'}
            >
              {fetchState === 'loading' ? (
                <>
                  <span className="spinner-border spinner-border-sm me-2" role="status" aria-hidden="true" />
                  Searching…
                </>
              ) : (
                <>
                  <i className="bi bi-search me-2" />
                  Find Nearby Help
                </>
              )}
            </button>

            {/* Error state */}
            {fetchState === 'error' && (
              <div
                id="nh-fetch-error"
                className="ss-alert-danger d-flex align-items-center justify-content-between p-2"
                style={{ fontSize: '0.82rem' }}
              >
                <div>
                  <i className="bi bi-exclamation-circle me-1" />
                  {fetchError}
                </div>
                <button
                  id="nh-retry-btn"
                  className="btn btn-sm btn-outline-danger ms-2 flex-shrink-0"
                  style={{ fontSize: '0.72rem', padding: '2px 7px' }}
                  onClick={searchNearby}
                >
                  Retry
                </button>
              </div>
            )}

            {/* Attribution note */}
            {attribution && (
              <div
                style={{
                  fontSize: '0.7rem',
                  color: 'var(--ss-text-muted)',
                  marginTop: '0.5rem',
                  borderTop: '1px solid var(--ss-border)',
                  paddingTop: '0.5rem',
                }}
              >
                <i className="bi bi-info-circle me-1" />
                Data: {attribution}. Not permanently stored.
              </div>
            )}
          </div>

          {/* ─── Place List ─────────────────────────────────────────────── */}
          {fetchState === 'success' && (
            <div>
              {staleDataAt && (
                <div
                  className="ss-alert-warning p-3 mb-2"
                  role="status"
                  style={{ fontSize: '0.82rem' }}
                >
                  <i className="bi bi-exclamation-triangle me-2" />
                  Live map data is unavailable. These results were retrieved at{' '}
                  {new Date(staleDataAt).toLocaleString()}; verify details before relying on them.
                </div>
              )}
              <div
                className="d-flex align-items-center justify-content-between mb-2"
                style={{ fontSize: '0.82rem', color: 'var(--ss-text-muted)' }}
              >
                <span>
                  <i className="bi bi-list-ul me-1" />
                  {filteredPlaces.length} result{filteredPlaces.length !== 1 ? 's' : ''}
                </span>
                {routeLayersRef.current.length > 0 && (
                  <button
                    className="btn btn-sm"
                    style={{
                      fontSize: '0.72rem',
                      color: 'var(--ss-accent-danger)',
                      padding: '0 4px',
                    }}
                    onClick={clearRoutes}
                  >
                    <i className="bi bi-x me-1" />
                    Clear route
                  </button>
                )}
              </div>

              {filteredPlaces.length === 0 ? (
                <div
                  id="nh-empty-state"
                  className="ss-card p-4 text-center"
                  style={{ color: 'var(--ss-text-muted)', fontSize: '0.9rem' }}
                >
                  <i className="bi bi-search" style={{ fontSize: '2rem', opacity: 0.4, display: 'block', marginBottom: '0.75rem' }} />
                  No {[...activeCategories].join(', ')} found within{' '}
                  {RADIUS_OPTIONS.find((r) => r.value === radius)?.label}. Try a larger radius or
                  different category.
                </div>
              ) : (
                <div
                  id="nh-place-list"
                  className="d-flex flex-column gap-2"
                  style={{ maxHeight: 480, overflowY: 'auto', paddingRight: 2 }}
                >
                  {filteredPlaces.map((place) => {
                    const catCfg = CATEGORIES.find((c) => c.key === place.category)!;
                    const isSelected = selectedPlaceId === place.id;
                    const dState = directionsState[place.id] ?? 'idle';
                    return (
                      <div
                        key={place.id}
                        id={`nh-place-${place.id.replace('/', '-')}`}
                        className="nh-place-card"
                        style={{
                          borderColor: isSelected ? catCfg.color : 'var(--ss-border)',
                          background: isSelected
                            ? `${catCfg.bg}`
                            : 'var(--ss-bg-card)',
                        }}
                        onClick={() => focusPlace(place)}
                      >
                        {/* Card header */}
                        <div className="d-flex align-items-start gap-2 mb-2">
                          <div
                            style={{
                              width: 34,
                              height: 34,
                              borderRadius: 8,
                              background: catCfg.bg,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              flexShrink: 0,
                            }}
                          >
                            <i className={`bi ${catCfg.icon}`} style={{ color: catCfg.color, fontSize: '1rem' }} />
                          </div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div
                              style={{
                                fontWeight: 600,
                                fontSize: '0.875rem',
                                color: 'var(--ss-text-primary)',
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              }}
                            >
                              {place.name}
                            </div>
                            <div style={{ fontSize: '0.72rem', color: catCfg.color, fontWeight: 600 }}>
                              {catCfg.label}
                            </div>
                          </div>
                          {place.distanceKm != null && (
                            <span
                              style={{
                                fontSize: '0.75rem',
                                fontWeight: 700,
                                color: 'var(--ss-accent-teal)',
                                flexShrink: 0,
                              }}
                            >
                              {place.distanceKm} km
                            </span>
                          )}
                        </div>

                        {/* Address */}
                        <div
                          style={{
                            fontSize: '0.78rem',
                            color: 'var(--ss-text-muted)',
                            marginBottom: '0.3rem',
                            overflow: 'hidden',
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical' as const,
                          }}
                        >
                          <i className="bi bi-geo me-1" />
                          {place.address}
                        </div>

                        {/* Phone */}
                        {place.phone && (
                          <div style={{ fontSize: '0.78rem', color: 'var(--ss-text-secondary)', marginBottom: '0.4rem' }}>
                            <i className="bi bi-telephone me-1" style={{ color: 'var(--ss-accent-success)' }} />
                            <a
                              href={`tel:${place.phone}`}
                              onClick={(e) => e.stopPropagation()}
                              style={{ color: 'var(--ss-accent-success)' }}
                            >
                              {place.phone}
                            </a>
                          </div>
                        )}

                        {/* Metadata */}
                        <div
                          className="d-flex align-items-center justify-content-between"
                          style={{ fontSize: '0.7rem', color: 'var(--ss-text-muted)', marginBottom: '0.5rem' }}
                        >
                          <span>
                            <i className="bi bi-database me-1" />
                            {place.dataSource}
                            {/* Intentionally NOT labelled "verified" — OSM data is crowd-sourced */}
                          </span>
                          <span title={new Date(place.retrievedAt).toLocaleString()}>
                            <i className="bi bi-clock me-1" />
                            {new Date(place.retrievedAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>

                        {/* Actions */}
                        <div className="d-flex gap-2" onClick={(e) => e.stopPropagation()}>
                          <button
                            id={`nh-directions-${place.id.replace('/', '-')}`}
                            className="btn btn-sm flex-fill"
                            style={{
                              fontSize: '0.75rem',
                              background:
                                dState === 'active'
                                  ? 'rgba(66,133,244,0.15)'
                                  : 'rgba(255,255,255,0.05)',
                              border: `1px solid ${dState === 'active' ? '#4285f4' : 'var(--ss-border)'}`,
                              color: dState === 'active' ? '#4285f4' : 'var(--ss-text-secondary)',
                            }}
                            onClick={() => getDirections(place)}
                            disabled={dState === 'loading'}
                            title="Show road route on map"
                          >
                            {dState === 'loading' ? (
                              <span className="spinner-border spinner-border-sm" />
                            ) : (
                              <>
                                <i className="bi bi-signpost-2 me-1" />
                                Route
                              </>
                            )}
                          </button>
                          <button
                            id={`nh-gmaps-${place.id.replace('/', '-')}`}
                            className="btn btn-sm flex-fill"
                            style={{
                              fontSize: '0.75rem',
                              background: 'rgba(255,255,255,0.05)',
                              border: '1px solid var(--ss-border)',
                              color: 'var(--ss-text-secondary)',
                            }}
                            onClick={() => openGoogleMaps(place)}
                            title="Open in Google Maps"
                          >
                            <i className="bi bi-box-arrow-up-right me-1" />
                            Maps
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Idle state hint */}
          {fetchState === 'idle' && locationState === 'granted' && (
            <div
              className="ss-card p-4 text-center"
              style={{ color: 'var(--ss-text-muted)', fontSize: '0.88rem' }}
            >
              <i
                className="bi bi-search-heart"
                style={{ fontSize: '2.5rem', opacity: 0.35, display: 'block', marginBottom: '0.75rem' }}
              />
              Choose your filters and tap <strong>Find Nearby Help</strong> to discover police
              stations, hospitals, and more.
            </div>
          )}
        </div>

        {/* ─── Right: Map ───────────────────────────────────────────────── */}
        <div className="col-lg-8">
          <div
            className="ss-map-container position-relative"
            style={{ height: 560, borderRadius: 14 }}
          >
            {/* Map loading overlay */}
            {!mapRef.current && (
              <div className="d-flex align-items-center justify-content-center h-100">
                <div className="text-center">
                  <div className="ss-spinner mx-auto mb-3" />
                  <p style={{ color: 'var(--ss-text-muted)' }}>Initialising map…</p>
                </div>
              </div>
            )}
            <div ref={mapContainerRef} style={{ width: '100%', height: '100%' }} />

            {/* Floating legend */}
            <div
              className="position-absolute d-flex flex-column gap-1"
              style={{
                bottom: 14,
                left: 12,
                zIndex: 1000,
                background: 'rgba(13,27,42,0.9)',
                backdropFilter: 'blur(8px)',
                border: '1px solid var(--ss-border)',
                borderRadius: 10,
                padding: '8px 12px',
                fontSize: '0.7rem',
                color: 'var(--ss-text-muted)',
              }}
            >
              {CATEGORIES.filter((c) => activeCategories.has(c.key)).map((c) => (
                <span key={c.key}>
                  <i className={`bi ${c.icon} me-1`} style={{ color: c.color }} />
                  {c.label}
                </span>
              ))}
            </div>
          </div>

          {/* Attribution footer */}
          <div
            style={{ fontSize: '0.72rem', color: 'var(--ss-text-muted)', marginTop: '0.5rem' }}
          >
            <i className="bi bi-info-circle me-1" />
            Map © Google Maps (tiles). Places data © OpenStreetMap contributors, ODbL 1.0. Data
            shown is crowd-sourced and not independently verified. Listing a place does not
            constitute endorsement or confirmation of operating hours or accuracy.
          </div>
        </div>
      </div>
    </div>
  );
}
