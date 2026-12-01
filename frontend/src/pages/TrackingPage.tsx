/**
 * TrackingPage.tsx — Secure live journey tracking page for trusted contacts.
 *
 * Accessed via: /track/:incidentId?token=<rawToken>
 *
 * Security: No authentication required — token is validated server-side.
 * The raw token is sent only over HTTPS in the query string (standard for
 * link-based access). Tokens are time-limited (24h) and contact-scoped.
 *
 * This page is NOT wrapped in AppLayout or ProtectedRoute.
 */

import { useEffect, useRef, useState, useCallback } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';

// ─── Types ────────────────────────────────────────────────────────────────────

interface LocationPoint {
  lat: number;
  lng: number;
  accuracy?: number;
  time: string;
  source?: string;
}

interface TrackingData {
  userName: string;
  incidentId: string;
  incidentStatus: string;
  incidentCreatedAt: string;
  sosLocation: { lat: number; lng: number; accuracy?: number; capturedAt: string } | null;
  journey: {
    journeyId: string;
    originLabel: string;
    destinationLabel: string;
    status: string;
    startTime?: string;
    expectedArrival?: string;
    actualCompletion?: string;
    latestLocation: { lat: number; lng: number; time: string } | null;
  } | null;
  tokenExpiresAt: string;
  tokenExpiresSoon: boolean;
  accessGrantedTo: string;
}

interface LiveLocation {
  googleMapsUrl?: string | null;
  lastUpdated?: string | null;
  location: LocationPoint | null;
  journeyStatus: string | null;
  incidentStatus: string | null;
  trackingActive: boolean;
  serverTime: string;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const API_BASE = import.meta.env.VITE_API_URL || '';
const POLL_INTERVAL_MS = 30_000; // poll every 30 seconds
const STALE_THRESHOLD_MS = 3 * 60 * 1000; // 3 minutes = stale

// ─── Helpers ──────────────────────────────────────────────────────────────────

const fmtTime = (iso?: string | null) => {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const osmMapUrl = (lat: number, lng: number) =>
  `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=17/${lat}/${lng}`;

const isStale = (isoTime?: string | null): boolean => {
  if (!isoTime) return true;
  return Date.now() - new Date(isoTime).getTime() > STALE_THRESHOLD_MS;
};

// ─── Component ────────────────────────────────────────────────────────────────

export default function TrackingPage() {
  const { incidentId } = useParams<{ incidentId: string }>();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');

  const [trackingData, setTrackingData] = useState<TrackingData | null>(null);
  const [liveLocation, setLiveLocation] = useState<LiveLocation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastPollTime, setLastPollTime] = useState<Date | null>(null);
  const [revoked, setRevoked] = useState(false);
  const mapRef = useRef<HTMLDivElement>(null);
  const mapInstance = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const originMarkerRef = useRef<L.Marker | null>(null);
  const destMarkerRef = useRef<L.Marker | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // ── Fetch initial tracking data ───────────────────────────────────────────
  const fetchTrackingData = useCallback(async () => {
    if (!incidentId || !token) {
      setError('Invalid tracking link. Required parameters are missing.');
      setLoading(false);
      return;
    }

    try {
      const res = await fetch(
        `${API_BASE}/api/track/${encodeURIComponent(incidentId)}?token=${encodeURIComponent(token)}`
      );

      if (res.status === 401) {
        setError('Access denied. This tracking link is invalid, expired, or has been revoked.');
        setLoading(false);
        return;
      }

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.message || 'Failed to load tracking data.');
        setLoading(false);
        return;
      }

      const data = await res.json();
      setTrackingData(data.tracking);
      setLoading(false);
    } catch {
      setError('Network error. Please check your connection and try again.');
      setLoading(false);
    }
  }, [incidentId, token]);

  // ── Poll for live location ────────────────────────────────────────────────
  const pollLocation = useCallback(async () => {
    if (!incidentId || !token || revoked) return;

    try {
      const res = await fetch(
        `${API_BASE}/api/track/${encodeURIComponent(incidentId)}/location?token=${encodeURIComponent(token)}`
      );

      if (res.status === 401) {
        setRevoked(true);
        if (pollTimerRef.current) clearInterval(pollTimerRef.current);
        return;
      }

      if (!res.ok) return;

      const data: LiveLocation = await res.json();
      setLiveLocation(data);
      setLastPollTime(new Date());

      // Stop polling when tracking is no longer active
      if (!data.trackingActive) {
        if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      }
    } catch {
      // Silent — polling failures don't need to surface as errors
    }
  }, [incidentId, token, revoked]);

  // ── Init Leaflet map ──────────────────────────────────────────────────────
  const initMap = useCallback(async () => {
    if (!mapRef.current || mapInstance.current) return;

    // Dynamically import Leaflet to avoid SSR issues
    const L = (await import('leaflet')).default;
    await import('leaflet/dist/leaflet.css');

    // Fix Leaflet default icon path in Vite
    const iconUrl = 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png';
    const iconRetinaUrl = 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png';
    const shadowUrl = 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png';

    const DefaultIcon = L.icon({ iconUrl, iconRetinaUrl, shadowUrl, iconSize: [25, 41], iconAnchor: [12, 41] });
    const RedIcon = L.icon({
      iconUrl: 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-red.png',
      shadowUrl,
      iconSize: [25, 41],
      iconAnchor: [12, 41],
      popupAnchor: [1, -34],
    });
    const GreenIcon = L.icon({
      iconUrl: 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-green.png',
      shadowUrl,
      iconSize: [25, 41],
      iconAnchor: [12, 41],
      popupAnchor: [1, -34],
    });

    L.Marker.prototype.options.icon = DefaultIcon;

    const map = L.map(mapRef.current, { zoomControl: true }).setView([20.5937, 78.9629], 5);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
    }).addTo(map);

    mapInstance.current = map;
    (mapInstance.current as unknown as { _redIcon: L.Icon; _greenIcon: L.Icon })._redIcon = RedIcon;
    (mapInstance.current as unknown as { _greenIcon: L.Icon })._greenIcon = GreenIcon;
    (mapInstance.current as unknown as { _defaultIcon: L.Icon })._defaultIcon = DefaultIcon;
  }, []);

  // ── Update map markers whenever we get new data ───────────────────────────
  const updateMapMarkers = useCallback(async () => {
    if (!mapInstance.current) return;
    const L = (await import('leaflet')).default;
    const map = mapInstance.current;
    const icons = mapInstance.current as unknown as {
      _redIcon: L.Icon; _greenIcon: L.Icon; _defaultIcon: L.Icon;
    };

    // Determine the best current location point
    const liveLat = liveLocation?.location?.lat;
    const liveLng = liveLocation?.location?.lng;
    const liveTime = liveLocation?.location?.time;

    const sosLat = trackingData?.sosLocation?.lat;
    const sosLng = trackingData?.sosLocation?.lng;

    const currentLat = liveLat ?? sosLat;
    const currentLng = liveLng ?? sosLng;

    if (currentLat != null && currentLng != null) {
      if (markerRef.current) {
        markerRef.current.setLatLng([currentLat, currentLng]);
      } else {
        markerRef.current = L.marker([currentLat, currentLng], { icon: icons._redIcon })
          .bindPopup(`
            <strong>📍 Current Location</strong><br>
            <small>${currentLat.toFixed(5)}, ${currentLng.toFixed(5)}</small><br>
            <small>Updated: ${liveTime ? fmtTime(liveTime) : fmtTime(trackingData?.sosLocation?.capturedAt)}</small>
          `)
          .addTo(map);
      }
      map.setView([currentLat, currentLng], Math.max(map.getZoom(), 14));
    }

    // Origin marker
    const originCoords = trackingData?.journey?.originLabel;
    const destCoords = trackingData?.journey?.destinationLabel;

    if (originCoords && !originMarkerRef.current && trackingData?.sosLocation) {
      // We don't have origin coordinates directly — skip map marker for origin label
    }

    // If journey has latest GPS location from journey updates
    const jLoc = trackingData?.journey?.latestLocation;
    if (jLoc && !markerRef.current) {
      markerRef.current = L.marker([jLoc.lat, jLoc.lng], { icon: icons._redIcon })
        .bindPopup(`<strong>📍 Last Known Position</strong><br><small>${fmtTime(jLoc.time)}</small>`)
        .addTo(map);
      map.setView([jLoc.lat, jLoc.lng], 15);
    }

    // Suppress unused variable warnings
    void originCoords; void destCoords;
  }, [trackingData, liveLocation]);

  // ── Effects ───────────────────────────────────────────────────────────────
  useEffect(() => {
    fetchTrackingData();
  }, [fetchTrackingData]);

  useEffect(() => {
    if (!loading && !error && trackingData) {
      initMap().then(() => updateMapMarkers());
    }
  }, [loading, error, trackingData, initMap, updateMapMarkers]);

  useEffect(() => {
    if (liveLocation) {
      updateMapMarkers();
    }
  }, [liveLocation, updateMapMarkers]);

  useEffect(() => {
    // Start polling after initial data load
    if (!loading && !error && trackingData && !revoked) {
      pollLocation(); // immediate first poll
      pollTimerRef.current = setInterval(pollLocation, POLL_INTERVAL_MS);
    }
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, [loading, error, trackingData, pollLocation, revoked]);

  // ── Freshness of latest location ──────────────────────────────────────────
  const bestLocationTime = liveLocation?.location?.time ?? trackingData?.sosLocation?.capturedAt;
  const locationStale = isStale(bestLocationTime);
  const trackingActive = liveLocation?.trackingActive ?? (trackingData?.incidentStatus === 'open');

  // ── Render ────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div style={styles.loadingScreen}>
        <div style={styles.loadingCard}>
          <div style={styles.spinner} />
          <div style={{ fontWeight: 700, fontSize: '1.1rem', marginBottom: 4 }}>Loading Tracking Data…</div>
          <div style={{ color: '#9ca3af', fontSize: '0.85rem' }}>Verifying secure access token</div>
        </div>
      </div>
    );
  }

  if (error || revoked) {
    return (
      <div style={styles.loadingScreen}>
        <div style={styles.errorCard}>
          <div style={{ fontSize: '3rem', marginBottom: 12 }}>🔒</div>
          <div style={{ fontWeight: 700, fontSize: '1.2rem', marginBottom: 8, color: '#ef4444' }}>
            {revoked ? 'Tracking Access Revoked' : 'Access Denied'}
          </div>
          <div style={{ color: '#6b7280', fontSize: '0.9rem', lineHeight: 1.6 }}>
            {revoked
              ? 'Location sharing has been stopped by the user. This link is no longer valid.'
              : error}
          </div>
          <div style={{ marginTop: 20, fontSize: '0.8rem', color: '#9ca3af' }}>
            If you believe you should have access, please contact the person who sent you this link.
          </div>
        </div>
      </div>
    );
  }

  const td = trackingData!;
  const hasLocation = liveLocation?.location || td.sosLocation;
  const currentLat = liveLocation?.location?.lat ?? td.sosLocation?.lat;
  const currentLng = liveLocation?.location?.lng ?? td.sosLocation?.lng;

  return (
    <div style={styles.page}>
      {/* Header */}
      <div style={styles.header}>
        <div style={styles.headerInner}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={styles.sosBadge}>🚨 SOS</div>
            <div>
              <div style={{ fontWeight: 800, fontSize: '1.1rem', color: '#fff' }}>
                Live Journey Tracking
              </div>
              <div style={{ fontSize: '0.78rem', color: 'rgba(255,255,255,0.7)' }}>
                SafeSphere Emergency Tracking
              </div>
            </div>
          </div>

          <div style={styles.statusPill(trackingActive)}>
            <div style={styles.pulseDot(trackingActive)} />
            {trackingActive ? 'LIVE' : td.incidentStatus === 'open' ? 'MONITORING' : 'ENDED'}
          </div>
        </div>
      </div>

      <div style={styles.body}>
        {/* Person card */}
        <div style={styles.card}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <div style={styles.avatar}>{td.userName.charAt(0).toUpperCase()}</div>
            <div>
              <div style={{ fontWeight: 800, fontSize: '1.15rem', color: '#1f2937' }}>{td.userName}</div>
              <div style={{ fontSize: '0.8rem', color: '#6b7280', marginTop: 2 }}>
                SOS activated: {fmtTime(td.incidentCreatedAt)}
              </div>
              <div style={{ fontSize: '0.78rem', color: '#9ca3af', marginTop: 2 }}>
                Incident: <code style={{ background: '#f3f4f6', padding: '1px 5px', borderRadius: 3, fontSize: '0.72rem' }}>
                  {td.incidentId}
                </code>
              </div>
            </div>
          </div>

          {/* Expiry notice */}
          {td.tokenExpiresSoon && (
            <div style={styles.warningBar}>
              ⚠️ This tracking link expires soon ({fmtTime(td.tokenExpiresAt)}).
            </div>
          )}
        </div>

        {/* Map */}
        <div style={styles.card}>
          <div style={styles.cardTitle}>📍 Current Location</div>

          {/* Location status */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            {hasLocation ? (
              <>
                <div style={{ width: 8, height: 8, borderRadius: '50%', background: locationStale ? '#f59e0b' : '#22c55e' }} />
                <span style={{ fontSize: '0.82rem', color: locationStale ? '#d97706' : '#16a34a', fontWeight: 600 }}>
                  {locationStale ? 'Location may be stale (>3 min old)' : 'Location recently updated'}
                </span>
              </>
            ) : (
              <>
                <div style={{ width: 8, height: 8, borderRadius: '50%', background: '#ef4444' }} />
                <span style={{ fontSize: '0.82rem', color: '#ef4444', fontWeight: 600 }}>
                  Location unavailable
                </span>
              </>
            )}
          </div>

          {/* Leaflet map container */}
          <div
            ref={mapRef}
            style={{ height: 340, borderRadius: 10, overflow: 'hidden', border: '1px solid #e5e7eb', background: '#f3f4f6' }}
          />

          {hasLocation && currentLat != null && currentLng != null && (
            <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <a
                href={osmMapUrl(currentLat, currentLng)}
                target="_blank"
                rel="noopener noreferrer"
                style={styles.mapBtn}
              >
                🗺️ Open on OpenStreetMap
              </a>
              <a
                href={liveLocation?.googleMapsUrl || `https://www.google.com/maps?q=${currentLat},${currentLng}`}
                target="_blank"
                rel="noopener noreferrer"
                style={{ ...styles.mapBtn, background: '#fff', color: '#1d4ed8', border: '1px solid #bfdbfe' }}
              >
                📍 Open in Google Maps
              </a>
            </div>
          )}

          {/* Coordinates */}
          {hasLocation && currentLat != null && currentLng != null && (
            <table style={styles.table}>
              <tbody>
                <tr>
                  <td style={styles.tdLabel}>Latitude</td>
                  <td style={styles.tdValue}><code>{currentLat.toFixed(6)}</code></td>
                </tr>
                <tr>
                  <td style={styles.tdLabel}>Longitude</td>
                  <td style={styles.tdValue}><code>{currentLng.toFixed(6)}</code></td>
                </tr>
                {(liveLocation?.location?.accuracy ?? td.sosLocation?.accuracy) && (
                  <tr>
                    <td style={styles.tdLabel}>GPS Accuracy</td>
                    <td style={styles.tdValue}>±{Number(liveLocation?.location?.accuracy ?? td.sosLocation?.accuracy).toFixed(0)} m</td>
                  </tr>
                )}
                <tr>
                  <td style={styles.tdLabel}>Last updated</td>
                  <td style={styles.tdValue}>{fmtTime(bestLocationTime)}</td>
                </tr>
                <tr>
                  <td style={styles.tdLabel}>Data source</td>
                  <td style={styles.tdValue}>
                    {liveLocation?.location?.source === 'sos_snapshot'
                      ? 'SOS location snapshot'
                      : liveLocation?.location?.source === 'live_journey'
                        ? 'Live journey GPS'
                        : 'Live GPS from the phone'}
                  </td>
                </tr>
              </tbody>
            </table>
          )}

          {/* Poll info */}
          {lastPollTime && (
            <div style={{ fontSize: '0.72rem', color: '#9ca3af', marginTop: 8 }}>
              Last checked: {lastPollTime.toLocaleTimeString()} · Auto-refreshes every 30 s
            </div>
          )}
        </div>

        {/* Journey details */}
        {td.journey && (
          <div style={styles.card}>
            <div style={styles.cardTitle}>🗺️ Journey Information</div>
            <table style={styles.table}>
              <tbody>
                <tr>
                  <td style={styles.tdLabel}>Starting point</td>
                  <td style={styles.tdValue}>{td.journey.originLabel}</td>
                </tr>
                <tr>
                  <td style={styles.tdLabel}>Destination</td>
                  <td style={styles.tdValue}>{td.journey.destinationLabel}</td>
                </tr>
                {td.journey.startTime && (
                  <tr>
                    <td style={styles.tdLabel}>Journey started</td>
                    <td style={styles.tdValue}>{fmtTime(td.journey.startTime)}</td>
                  </tr>
                )}
                {td.journey.expectedArrival && (
                  <tr>
                    <td style={styles.tdLabel}>Expected arrival</td>
                    <td style={styles.tdValue}>{fmtTime(td.journey.expectedArrival)}</td>
                  </tr>
                )}
                <tr>
                  <td style={styles.tdLabel}>Journey status</td>
                  <td style={{ ...styles.tdValue, color: '#dc2626', fontWeight: 700 }}>
                    ⚠️ EMERGENCY
                  </td>
                </tr>
                {td.journey.actualCompletion && (
                  <tr>
                    <td style={styles.tdLabel}>Completed</td>
                    <td style={styles.tdValue}>{fmtTime(td.journey.actualCompletion)}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Tracking ended notice */}
        {!trackingActive && td.incidentStatus !== 'open' && (
          <div style={styles.endedCard}>
            <div style={{ fontSize: '2rem', marginBottom: 8 }}>✅</div>
            <div style={{ fontWeight: 700, fontSize: '1rem', color: '#065f46' }}>Tracking Ended</div>
            <div style={{ color: '#6b7280', fontSize: '0.85rem', marginTop: 4 }}>
              The SOS incident has been marked as <strong>{td.incidentStatus}</strong>.
              Live updates have stopped.
            </div>
          </div>
        )}

        {/* Access info + emergency numbers */}
        <div style={styles.footerCard}>
          <div style={{ fontSize: '0.78rem', color: '#6b7280', marginBottom: 10 }}>
            🔒 This link was issued only to <strong>{td.accessGrantedTo}</strong>.
            Please do not share it. Access expires: {fmtTime(td.tokenExpiresAt)}.
          </div>
          <div style={{ fontSize: '0.78rem', color: '#6b7280', borderTop: '1px solid #e5e7eb', paddingTop: 10 }}>
            <strong>Emergency numbers:</strong> Police 112 · Ambulance 108 · Women Helpline 1091
          </div>
          <div style={{ fontSize: '0.72rem', color: '#9ca3af', marginTop: 8 }}>
            Powered by <strong>SafeSphere</strong> · Map data © OpenStreetMap contributors
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Inline styles ────────────────────────────────────────────────────────────
// Using inline styles to avoid polluting the global index.css for this page.

const styles = {
  page: {
    minHeight: '100vh',
    background: '#f9fafb',
    fontFamily: "'Inter', 'Arial', sans-serif",
    color: '#1f2937',
  } as React.CSSProperties,

  loadingScreen: {
    minHeight: '100vh',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: '#f9fafb',
    fontFamily: "'Inter', 'Arial', sans-serif",
  } as React.CSSProperties,

  loadingCard: {
    background: '#fff',
    borderRadius: 16,
    padding: '40px 32px',
    textAlign: 'center' as const,
    boxShadow: '0 4px 24px rgba(0,0,0,0.08)',
    maxWidth: 360,
    width: '90%',
  } as React.CSSProperties,

  errorCard: {
    background: '#fff',
    borderRadius: 16,
    padding: '40px 32px',
    textAlign: 'center' as const,
    boxShadow: '0 4px 24px rgba(0,0,0,0.08)',
    maxWidth: 400,
    width: '90%',
  } as React.CSSProperties,

  spinner: {
    width: 44,
    height: 44,
    borderRadius: '50%',
    border: '4px solid #e5e7eb',
    borderTopColor: '#dc2626',
    animation: 'spin 0.8s linear infinite',
    margin: '0 auto 20px',
  } as React.CSSProperties,

  header: {
    background: 'linear-gradient(135deg, #991b1b, #dc2626)',
    padding: '16px 0',
    position: 'sticky' as const,
    top: 0,
    zIndex: 100,
    boxShadow: '0 2px 12px rgba(185,28,28,0.4)',
  } as React.CSSProperties,

  headerInner: {
    maxWidth: 700,
    margin: '0 auto',
    padding: '0 16px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
  } as React.CSSProperties,

  sosBadge: {
    background: 'rgba(255,255,255,0.15)',
    border: '1.5px solid rgba(255,255,255,0.3)',
    borderRadius: 8,
    padding: '5px 10px',
    fontWeight: 800,
    fontSize: '0.85rem',
    color: '#fff',
    letterSpacing: 1,
  } as React.CSSProperties,

  statusPill: (active: boolean): React.CSSProperties => ({
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    background: active ? 'rgba(0,200,83,0.2)' : 'rgba(255,255,255,0.1)',
    border: `1.5px solid ${active ? 'rgba(0,200,83,0.5)' : 'rgba(255,255,255,0.2)'}`,
    borderRadius: 20,
    padding: '5px 12px',
    fontSize: '0.78rem',
    fontWeight: 700,
    color: active ? '#4ade80' : 'rgba(255,255,255,0.7)',
    letterSpacing: 0.5,
  }),

  pulseDot: (active: boolean): React.CSSProperties => ({
    width: 7,
    height: 7,
    borderRadius: '50%',
    background: active ? '#4ade80' : 'rgba(255,255,255,0.5)',
    animation: active ? 'pulse 1.4s ease-in-out infinite' : 'none',
  }),

  body: {
    maxWidth: 700,
    margin: '0 auto',
    padding: '20px 16px 40px',
    display: 'flex',
    flexDirection: 'column' as const,
    gap: 16,
  } as React.CSSProperties,

  card: {
    background: '#fff',
    borderRadius: 14,
    padding: '20px 20px',
    boxShadow: '0 1px 8px rgba(0,0,0,0.07)',
    border: '1px solid #e5e7eb',
  } as React.CSSProperties,

  cardTitle: {
    fontWeight: 700,
    fontSize: '0.92rem',
    color: '#111827',
    marginBottom: 14,
    textTransform: 'uppercase' as const,
    letterSpacing: 0.5,
    borderBottom: '2px solid #fee2e2',
    paddingBottom: 8,
  } as React.CSSProperties,

  avatar: {
    width: 52,
    height: 52,
    borderRadius: '50%',
    background: 'linear-gradient(135deg, #dc2626, #991b1b)',
    color: '#fff',
    fontWeight: 800,
    fontSize: '1.4rem',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  } as React.CSSProperties,

  warningBar: {
    background: '#fff3cd',
    border: '1px solid #ffc107',
    borderRadius: 8,
    padding: '8px 12px',
    marginTop: 12,
    fontSize: '0.8rem',
    color: '#856404',
  } as React.CSSProperties,

  table: {
    width: '100%',
    borderCollapse: 'collapse' as const,
    marginTop: 12,
    fontSize: '0.85rem',
  } as React.CSSProperties,

  tdLabel: {
    padding: '6px 8px',
    color: '#6b7280',
    width: '38%',
    verticalAlign: 'top' as const,
  } as React.CSSProperties,

  tdValue: {
    padding: '6px 8px',
    color: '#1f2937',
    fontWeight: 500,
    wordBreak: 'break-all' as const,
  } as React.CSSProperties,

  mapBtn: {
    display: 'inline-block',
    background: '#1d4ed8',
    color: '#fff',
    textDecoration: 'none',
    padding: '8px 16px',
    borderRadius: 8,
    fontSize: '0.82rem',
    fontWeight: 600,
    border: 'none',
  } as React.CSSProperties,

  endedCard: {
    background: '#d1fae5',
    borderRadius: 14,
    padding: '24px 20px',
    textAlign: 'center' as const,
    border: '1px solid #a7f3d0',
  } as React.CSSProperties,

  footerCard: {
    background: '#f9fafb',
    borderRadius: 14,
    padding: '16px 20px',
    border: '1px solid #e5e7eb',
  } as React.CSSProperties,
};
