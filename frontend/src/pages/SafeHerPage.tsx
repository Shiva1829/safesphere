import { useEffect, useState, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import api from '../api/client';
import { Journey, CheckIn } from '../types';
import toast from 'react-hot-toast';

function TimeAgo({ date }: { date: string }) {
  const diff = Date.now() - new Date(date).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return <span>Just now</span>;
  if (minutes < 60) return <span>{minutes}m ago</span>;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return <span>{hours}h ago</span>;
  return <span>{new Date(date).toLocaleDateString()}</span>;
}

function CheckInConfirmModal({
  onConfirm,
  onCancel,
  loading,
}: {
  onConfirm: (notes: string) => void;
  onCancel: () => void;
  loading: boolean;
}) {
  const [notes, setNotes] = useState('');
  return (
    <div className="modal show d-block" style={{ background: 'rgba(0,0,0,0.6)' }} role="dialog" aria-modal="true" aria-label="Check in confirmation">
      <div className="modal-dialog modal-dialog-centered">
        <div className="modal-content">
          <div className="modal-header">
            <h5 className="modal-title"><i className="bi bi-shield-check me-2" style={{ color: 'var(--ss-accent-teal)' }}></i>Check In</h5>
            <button className="btn-close" onClick={onCancel} aria-label="Close" disabled={loading}></button>
          </div>
          <div className="modal-body">
            <p style={{ color: 'var(--ss-text-secondary)' }}>Confirm you are safe and continuing your journey.</p>
            <label htmlFor="checkin-notes" className="form-label">Optional note</label>
            <input id="checkin-notes" type="text" className="form-control" placeholder="e.g. Reached midpoint, all good" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={200} />
          </div>
          <div className="modal-footer">
            <button className="btn btn-outline-light btn-sm" onClick={onCancel} disabled={loading}>Cancel</button>
            <button id="confirm-checkin-btn" className="btn btn-primary btn-sm" onClick={() => onConfirm(notes)} disabled={loading}>
              {loading ? <><span className="spinner-border spinner-border-sm me-1"></span>Saving...</> : <><i className="bi bi-check2 me-1"></i>I'm Safe</>}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function SafeHerPage() {
  const [activeJourney, setActiveJourney] = useState<Journey | null>(null);
  const [checkIns, setCheckIns] = useState<CheckIn[]>([]);
  const [loading, setLoading] = useState(true);
  const [checkInLoading, setCheckInLoading] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [completingJourney, setCompletingJourney] = useState(false);
  const [error, setError] = useState('');
  const [nextCheckIn, setNextCheckIn] = useState<Date | null>(null);
  const [timeLeft, setTimeLeft] = useState('');
  const [gpsStatus, setGpsStatus] = useState('Waiting for location permission');
  const lastGpsSentAt = useRef(0);

  const fetchActiveJourney = useCallback(async () => {
    setError('');
    try {
      const res = await api.get('/api/journeys?status=active&limit=1');
      const journey = res.data.journeys?.[0] || null;
      setActiveJourney(journey);
      if (journey) {
        const detailRes = await api.get(`/api/journeys/${journey._id}`);
        setCheckIns(detailRes.data.checkIns || []);
        // Calculate next check-in deadline
        const lastCI = detailRes.data.checkIns?.[0];
        const ref = lastCI ? new Date(lastCI.checkInTime) : new Date(journey.startTime || journey.createdAt);
        const nextCI = new Date(ref.getTime() + journey.checkInConfig.intervalMinutes * 60000);
        setNextCheckIn(nextCI);
      }
    } catch {
      setError('Failed to load journey data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchActiveJourney(); }, [fetchActiveJourney]);

  useEffect(() => {
    if (!activeJourney) return;
    if (!navigator.geolocation) {
      setGpsStatus('GPS is not supported by this browser');
      return;
    }

    setGpsStatus('Waiting for a fresh GPS fix');
    const watchId = navigator.geolocation.watchPosition(
      (position) => {
        const now = Date.now();
        if (now - lastGpsSentAt.current < 30_000) return;
        lastGpsSentAt.current = now;
        setGpsStatus('Sending fresh location updates while this page is open');
        api.patch(`/api/journeys/${activeJourney._id}/location`, {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: position.coords.accuracy,
          capturedAt: new Date(position.timestamp).toISOString(),
        }).catch(() => setGpsStatus('Location update failed; retrying when GPS reports again'));
      },
      () => setGpsStatus('GPS unavailable or permission denied'),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 }
    );

    return () => navigator.geolocation.clearWatch(watchId);
  }, [activeJourney]);

  // Countdown timer
  useEffect(() => {
    if (!nextCheckIn) return;
    const interval = setInterval(() => {
      const diff = nextCheckIn.getTime() - Date.now();
      if (diff <= 0) {
        setTimeLeft('Check-in overdue!');
        return;
      }
      const mins = Math.floor(diff / 60000);
      const secs = Math.floor((diff % 60000) / 1000);
      setTimeLeft(`${mins}m ${secs.toString().padStart(2, '0')}s`);
    }, 1000);
    return () => clearInterval(interval);
  }, [nextCheckIn]);

  const handleCheckIn = async (notes: string) => {
    if (!activeJourney) return;
    setCheckInLoading(true);
    try {
      await api.post(`/api/journeys/${activeJourney._id}/check-ins`, { notes });
      toast.success("You're safe — check-in recorded!");
      setShowModal(false);
      await fetchActiveJourney();
    } catch {
      toast.error('Check-in failed. Please try again.');
    } finally {
      setCheckInLoading(false);
    }
  };

  const handleCompleteJourney = async () => {
    if (!activeJourney) return;
    setCompletingJourney(true);
    try {
      await api.post(`/api/journeys/${activeJourney._id}/complete`);
      toast.success('Journey completed safely!');
      setActiveJourney(null);
      setCheckIns([]);
    } catch {
      toast.error('Failed to complete journey.');
    } finally {
      setCompletingJourney(false);
    }
  };

  const isOverdue = nextCheckIn && nextCheckIn.getTime() < Date.now();

  return (
    <div className="ss-fade-in">
      {showModal && (
        <CheckInConfirmModal
          onConfirm={handleCheckIn}
          onCancel={() => setShowModal(false)}
          loading={checkInLoading}
        />
      )}

      <div className="d-flex align-items-center gap-2 mb-4">
        <div className="ss-logo" style={{ background: 'linear-gradient(135deg, #00bcd4, #2979ff)' }}><i className="bi bi-shield-check"></i></div>
        <div>
          <h1 className="h4 fw-bold mb-0">SafeHer</h1>
          <p style={{ color: 'var(--ss-text-muted)', margin: 0, fontSize: '0.875rem' }}>Journey monitoring and check-ins</p>
        </div>
      </div>

      {error && <div className="ss-alert-danger p-3 mb-4">{error}</div>}

      {loading ? (
        <div className="d-flex justify-content-center py-5"><div className="ss-spinner"></div></div>
      ) : !activeJourney ? (
        <div className="ss-card p-5 text-center">
          <div className="ss-empty-state">
            <i className="bi bi-shield-check"></i>
            <h3 className="h5 fw-bold mb-2">No active journey</h3>
            <p style={{ color: 'var(--ss-text-muted)', fontSize: '0.9rem' }}>Start a journey in SafeRoute to enable monitoring and check-ins.</p>
            <Link to="/safe-route" className="btn btn-primary" id="safeher-go-route">
              <i className="bi bi-map me-2"></i>Plan a Journey
            </Link>
          </div>
        </div>
      ) : (
        <div className="row g-4">
          {/* Journey Info */}
          <div className="col-lg-5">
            <div className="ss-card p-4 mb-4">
              <div className="d-flex justify-content-between align-items-start mb-3">
                <h2 className="h6 fw-bold mb-0">Active Journey</h2>
                <span className="ss-badge ss-badge-active">Active</span>
              </div>
              <div className="mb-3">
                <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)', textTransform: 'uppercase', marginBottom: '0.25rem' }}>Destination</div>
                <div style={{ fontWeight: 600 }}>{activeJourney.destination.label}</div>
              </div>
              {activeJourney.selectedRoute && (
                <div className="ss-alert-info p-3 mb-3">
                  <div className="fw-bold mb-1">
                    Selected route {String.fromCharCode(65 + activeJourney.selectedRoute.routeIndex)}
                  </div>
                  <div className="d-flex gap-3 flex-wrap" style={{ fontSize: '0.85rem' }}>
                    <span><i className="bi bi-signpost-2 me-1" />
                      {(activeJourney.selectedRoute.distanceMeters / 1000).toFixed(1)} km
                    </span>
                    <span><i className="bi bi-clock me-1" />
                      {Math.round(activeJourney.selectedRoute.durationSeconds / 60)} min estimated
                    </span>
                  </div>
                </div>
              )}
              {activeJourney.expectedArrival && (
                <div className="mb-3">
                  <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)', textTransform: 'uppercase', marginBottom: '0.25rem' }}>Expected Arrival</div>
                  <div style={{ fontWeight: 600 }}>{new Date(activeJourney.expectedArrival).toLocaleString()}</div>
                </div>
              )}
              <div className="row g-2 mb-4">
                <div className="col-6">
                  <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)', textTransform: 'uppercase', marginBottom: '0.25rem' }}>Check-in every</div>
                  <div style={{ fontWeight: 600 }}>{activeJourney.checkInConfig.intervalMinutes} min</div>
                </div>
                <div className="small mb-3" style={{ color: 'var(--ss-text-muted)' }}>
                  <i className="bi bi-geo-alt me-1" />{gpsStatus}
                </div>
                <div className="col-6">
                  <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)', textTransform: 'uppercase', marginBottom: '0.25rem' }}>Grace period</div>
                  <div style={{ fontWeight: 600 }}>{activeJourney.checkInConfig.gracePeriodMinutes} min</div>
                </div>
              </div>

              {/* Next check-in countdown */}
              {nextCheckIn && (
                <div className={`p-3 mb-4 ${isOverdue ? 'ss-alert-danger' : 'ss-alert-info'}`} style={{ borderRadius: '10px', textAlign: 'center' }}>
                  <div style={{ fontSize: '0.75rem', textTransform: 'uppercase', marginBottom: '0.25rem', opacity: 0.8 }}>
                    {isOverdue ? 'OVERDUE!' : 'Next check-in in'}
                  </div>
                  <div style={{ fontSize: '1.5rem', fontWeight: 800, fontFamily: "'Space Grotesk', sans-serif" }}>
                    {isOverdue ? '⚠️ Overdue' : timeLeft}
                  </div>
                </div>
              )}

              {/* Check-in button */}
              <button
                id="check-in-btn"
                className="btn btn-primary w-100 mb-3 py-2"
                onClick={() => setShowModal(true)}
                disabled={checkInLoading}
                style={isOverdue ? { boxShadow: '0 0 20px rgba(0,230,118,0.4)' } : {}}
              >
                <i className="bi bi-shield-check me-2"></i>
                Check In — I'm Safe
              </button>

              <button
                id="complete-journey-btn"
                className="btn w-100"
                style={{ background: 'rgba(0,230,118,0.1)', border: '1px solid rgba(0,230,118,0.25)', color: 'var(--ss-accent-success)' }}
                onClick={handleCompleteJourney}
                disabled={completingJourney}
              >
                {completingJourney
                  ? <><span className="spinner-border spinner-border-sm me-2"></span>Completing...</>
                  : <><i className="bi bi-check-circle me-2"></i>I've Arrived Safely</>}
              </button>
            </div>

            {/* Alert info */}
            <div className="ss-alert-info p-3" style={{ fontSize: '0.85rem' }}>
              <i className="bi bi-info-circle me-2"></i>
              If you miss a check-in (after the grace period), your trusted contacts will be emailed automatically by the server — even if you close this browser.
            </div>
            <div className="small mt-2" style={{ color: 'var(--ss-text-muted)' }}>
              GPS updates require location permission and this monitor page to remain open. Browser background location is not guaranteed.
            </div>
          </div>

          {/* Check-in history */}
          <div className="col-lg-7">
            <div className="ss-card p-4">
              <h2 className="h6 fw-bold mb-3">Check-in History</h2>
              {checkIns.length === 0 ? (
                <div className="ss-empty-state">
                  <i className="bi bi-clock"></i>
                  <p style={{ fontSize: '0.9rem' }}>No check-ins yet. Press "Check In" when you're safe.</p>
                </div>
              ) : (
                <div className="d-flex flex-column gap-2">
                  {checkIns.map((ci, i) => (
                    <div key={ci._id} className="d-flex align-items-start gap-3 p-3" style={{ borderRadius: '10px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--ss-border)' }}>
                      <div style={{
                        width: 36, height: 36, borderRadius: '50%', background: ci.status === 'on_time' ? 'rgba(0,230,118,0.15)' : 'rgba(255,145,0,0.15)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
                      }}>
                        <i className={`bi ${ci.status === 'on_time' ? 'bi-check-circle-fill' : 'bi-clock'}`}
                          style={{ color: ci.status === 'on_time' ? 'var(--ss-accent-success)' : 'var(--ss-accent-warning)', fontSize: '1rem' }}></i>
                      </div>
                      <div className="flex-grow-1">
                        <div className="d-flex justify-content-between align-items-start">
                          <div style={{ fontWeight: 600, fontSize: '0.875rem' }}>Check-in #{checkIns.length - i}</div>
                          <span style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)' }}><TimeAgo date={ci.checkInTime} /></span>
                        </div>
                        {ci.notes && <div style={{ fontSize: '0.8rem', color: 'var(--ss-text-secondary)', marginTop: '0.2rem' }}>{ci.notes}</div>}
                        <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)' }}>{new Date(ci.checkInTime).toLocaleString()}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
