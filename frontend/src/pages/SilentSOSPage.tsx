import { useEffect, useState, useCallback, useRef } from 'react';
import api from '../api/client';
import { Incident, Journey } from '../types';
import toast from 'react-hot-toast';
import { useVoiceSOS } from '../hooks/useVoiceSOS';
import EmergencyStatusPanel from '../components/EmergencyStatusPanel';

type SOSPhase = 'ready' | 'confirming' | 'sending' | 'active' | 'error';

const recognizedTextVisible = (text: string): boolean => text.trim().length > 0;

export default function SilentSOSPage() {
  const [phase, setPhase] = useState<SOSPhase>('ready');
  const [activeIncident, setActiveIncident] = useState<Incident | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [resolving, setResolving] = useState<string | null>(null);
  const [location, setLocation] = useState<{ lat: number; lng: number; accuracy?: number } | null>(null);
  const [activeJourney, setActiveJourney] = useState<Journey | null>(null);
  const countdownRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [countdown, setCountdown] = useState(5);
  const activeLocationIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const voiceTriggeredSendRef = useRef(false);
  // Ref for in-progress geolocation request — allows sendSOS to await the result
  const locationResolverRef = useRef<((loc: { lat: number; lng: number; accuracy?: number } | null) => void) | null>(null);

  useEffect(() => () => {
    if (countdownRef.current) clearTimeout(countdownRef.current);
    if (activeLocationIntervalRef.current) clearInterval(activeLocationIntervalRef.current);
  }, []);

  // ── Live tracking: while an SOS is open, push a GPS fix to the incident every 15 s ──
  // (works while this page/tab is open; the Android app does this in the background.)
  const activeIncidentId = activeIncident?._id;
  useEffect(() => {
    if (!activeIncidentId || !navigator.geolocation) return undefined;
    const push = () => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const fix = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy };
          setLocation(fix);
          api.post(`/api/incidents/${activeIncidentId}/location`, {
            ...fix, capturedAt: new Date(pos.timestamp).toISOString(), source: 'web',
          }).catch(() => {});
        },
        () => {},
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 }
      );
    };
    push();
    const timer = setInterval(push, 15_000);
    return () => clearInterval(timer);
  }, [activeIncidentId]);

  const fetchIncidents = useCallback(async () => {
    try {
      const incRes = await api.get('/api/incidents?limit=10');
      const all: Incident[] = incRes.data.incidents || [];
      const open = all.find((i) => i.status === 'open');
      if (open) { setActiveIncident(open); setPhase('active'); }
      else { setActiveIncident(null); if (phase === 'active') setPhase('ready'); }
    } catch {
      // Silently fail on background refresh.
    }
  }, [phase]);

  useEffect(() => { fetchIncidents(); }, [fetchIncidents]);

  // Start geolocation immediately on mount — do NOT wait for SOS button.
  // We store any pending resolver so sendSOS can await the result if GPS hasn't finished.
  useEffect(() => {
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const loc = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy };
          setLocation(loc);
          // Resolve any waiting sendSOS call
          locationResolverRef.current?.(loc);
          locationResolverRef.current = null;
        },
        () => {
          setLocation(null);
          locationResolverRef.current?.(null);
          locationResolverRef.current = null;
        },
        { enableHighAccuracy: true, timeout: 10000 }
      );
    }
  }, []);

  // Fetch active journey so we can push GPS updates during an active SOS
  useEffect(() => {
    api.get('/api/journeys?status=active&limit=1').then((r) => {
      const j: Journey[] = r.data.journeys || [];
      setActiveJourney(j[0] ?? null);
    }).catch(() => {});
  }, []);

  const startConfirming = () => {
    setPhase('confirming');
    setCountdown(5);
    let remaining = 5;
    const tick = () => {
      remaining -= 1;
      setCountdown(remaining);
      if (remaining > 0) {
        countdownRef.current = setTimeout(tick, 1000);
      } else {
        sendSOS();
      }
    };
    countdownRef.current = setTimeout(tick, 1000);
  };

  const cancelConfirming = () => {
    if (countdownRef.current) clearTimeout(countdownRef.current);
    setPhase('ready');
    setCountdown(5);
  };

  const sendSOS = useCallback(async () => {
    setPhase('sending');
    setStatusMessage('');
    try {
      // ── Wait up to 4 s for GPS if it hasn't resolved yet ──────────────
      let finalLocation = location;
      if (!finalLocation && navigator.geolocation) {
        finalLocation = await new Promise<{ lat: number; lng: number; accuracy?: number } | null>((resolve) => {
          // If geolocation is still pending, attach our resolver
          locationResolverRef.current = resolve;
          // Hard cap: don't block SOS for more than 4 seconds
          setTimeout(() => {
            locationResolverRef.current = null;
            resolve(null);
          }, 4000);
        });
        if (finalLocation) setLocation(finalLocation);
      }

      const res = await api.post('/api/incidents', {
        location: finalLocation ? { lat: finalLocation.lat, lng: finalLocation.lng, accuracy: finalLocation.accuracy } : undefined,
        incidentType: 'sos',
        triggerSource: voiceTriggeredSendRef.current ? 'voice' : 'web',
        ...(voiceTriggeredSendRef.current
          ? { notes: 'Triggered by Voice SOS: double Hello detection' }
          : {}),
      });

      if (res.data.alreadyActive) {
        setActiveIncident(res.data.incident);
        setPhase('active');
        setStatusMessage('An SOS alert is already active.');
        return;
      }

      setActiveIncident(res.data.incident);
      setPhase('active');
      setStatusMessage(res.data.message || 'SOS alert sent.');
      toast.success('SOS alert activated.', { duration: 6000 });

      // ── If there's an active journey, start pushing GPS updates ───────
      if (activeJourney && finalLocation) {
        const journeyId = activeJourney._id;
        const pushLocation = () => {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              api.patch(`/api/journeys/${journeyId}/location`, {
                lat: pos.coords.latitude,
                lng: pos.coords.longitude,
                accuracy: pos.coords.accuracy,
                capturedAt: new Date(pos.timestamp).toISOString(),
              }).catch(() => {});
            },
            () => {}
          );
        };
        pushLocation(); // immediate
        // Continue pushing every 30s — this runs until the tab is closed.
        if (activeLocationIntervalRef.current) clearInterval(activeLocationIntervalRef.current);
        activeLocationIntervalRef.current = setInterval(pushLocation, 30_000);
      }
      voiceTriggeredSendRef.current = false;
    } catch {
      setPhase('error');
      setStatusMessage('SOS could not be sent. Check your connection and try again.');
      toast.error('SOS failed — please try again or call emergency services directly.');
      voiceTriggeredSendRef.current = false;
    }
  }, [activeJourney, location]);

  const voiceSOS = useVoiceSOS({
    onTriggered: () => {
      voiceTriggeredSendRef.current = true;
      void sendSOS();
    },
  });

  const resolveIncident = async (id: string, status: 'resolved' | 'cancelled') => {
    setResolving(id);
    try {
      await api.patch(`/api/incidents/${id}/status`, { status });
      toast.success(`Incident marked as ${status}.`);
      if (activeIncident?._id === id) { setActiveIncident(null); setPhase('ready'); }
      await fetchIncidents();
    } catch {
      toast.error('Failed to update incident status.');
    } finally {
      setResolving(null);
    }
  };

  return (
    <div className="ss-fade-in">
      <div className="d-flex align-items-center gap-2 mb-2">
        <div className="ss-logo" style={{ background: 'linear-gradient(135deg, #ff1744, #d50000)' }}><i className="bi bi-exclamation-octagon"></i></div>
        <div>
          <h1 className="h4 fw-bold mb-0">SilentSOS</h1>
          <p style={{ color: 'var(--ss-text-muted)', margin: 0, fontSize: '0.875rem' }}>Emergency alert system</p>
        </div>
      </div>

      {/* Always-visible emergency notice */}
      <div className="ss-alert-warning p-3 mb-4 d-flex align-items-start gap-2">
        <i className="bi bi-exclamation-triangle-fill flex-shrink-0 mt-1"></i>
        <div style={{ fontSize: '0.85rem' }}>
          <strong>In a life-threatening emergency, call emergency services immediately.</strong><br />
          Police: <strong>100</strong> · Ambulance: <strong>108</strong> · Women Helpline: <strong>1091</strong> · Emergency: <strong>112</strong><br />
          SafeSphere notifies your trusted contacts but does not dispatch emergency services.
        </div>
      </div>

      <div className="row g-4 justify-content-center">
        {/* SOS Button Area */}
        <div className="col-12 col-xl-9 col-xxl-8">
          <div className="ss-card p-4 text-center mb-4" style={{ borderColor: phase === 'active' ? 'rgba(255,23,68,0.4)' : 'var(--ss-border)' }}>

            {/* READY */}
            {phase === 'ready' && (
              <>
                <h2 className="h5 fw-bold mb-2">Activate SOS Alert</h2>
                <p style={{ color: 'var(--ss-text-secondary)', fontSize: '0.9rem', marginBottom: '2rem' }}>
                  Your trusted contacts will be immediately notified with your available location.
                </p>
                <div className="d-flex justify-content-center mb-3">
                  <button id="sos-activate-btn" className="ss-sos-btn btn" onClick={startConfirming} aria-label="Activate SOS emergency alert">
                    <i className="bi bi-bell-fill" aria-hidden="true"></i>
                    <span>SOS</span>
                  </button>
                </div>
                {location && <p style={{ fontSize: '0.75rem', color: 'var(--ss-accent-success)' }}><i className="bi bi-geo-alt-fill me-1"></i>Location available</p>}
                {!location && <p style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)' }}><i className="bi bi-geo-alt me-1"></i>Location not detected (alert will still be sent)</p>}
              </>
            )}

            {/* CONFIRMING — cancellable countdown */}
            {phase === 'confirming' && (
              <>
                <div style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--ss-accent-danger)', marginBottom: '1rem' }}>
                  Sending SOS in...
                </div>
                <div style={{
                  width: 120, height: 120, borderRadius: '50%', margin: '0 auto 1.5rem',
                  background: 'rgba(255,23,68,0.15)', border: '3px solid rgba(255,23,68,0.4)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: '3rem', fontWeight: 900, fontFamily: "'Space Grotesk', sans-serif", color: 'var(--ss-accent-danger)'
                }}>
                  {countdown}
                </div>
                <button id="sos-cancel-btn" className="btn btn-outline-light w-100 py-2" onClick={cancelConfirming}>
                  <i className="bi bi-x-circle me-2"></i>Cancel
                </button>
              </>
            )}

            {/* SENDING */}
            {phase === 'sending' && (
              <>
                <div className="ss-spinner mx-auto mb-3"></div>
                <div style={{ fontWeight: 600 }}>Sending SOS alert...</div>
                <div style={{ fontSize: '0.85rem', color: 'var(--ss-text-muted)' }}>Notifying your trusted contacts</div>
              </>
            )}

            {/* ACTIVE */}
            {phase === 'active' && activeIncident && (
              <>
                <div style={{ width: 80, height: 80, borderRadius: '50%', background: 'rgba(255,23,68,0.15)', margin: '0 auto 1rem', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <i className="bi bi-exclamation-octagon-fill" style={{ fontSize: '2rem', color: 'var(--ss-accent-danger)' }}></i>
                </div>
                <h2 className="h5 fw-bold mb-1" style={{ color: 'var(--ss-accent-danger)' }}>SOS Active</h2>
                {statusMessage && <div className="ss-alert-info p-2 my-3" style={{ fontSize: '0.85rem' }}>{statusMessage}</div>}
                <div className="text-start mb-3">
                  <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)', textTransform: 'uppercase' }}>Incident ID</div>
                  <code style={{ fontSize: '0.75rem', color: 'var(--ss-text-secondary)' }}>{activeIncident._id}</code>
                </div>
                <EmergencyStatusPanel incidentId={activeIncident._id} active />
                <div className="d-flex gap-2">
                  <button className="btn btn-sm flex-fill" style={{ background: 'rgba(0,230,118,0.1)', color: 'var(--ss-accent-success)', border: '1px solid rgba(0,230,118,0.25)' }}
                    onClick={() => resolveIncident(activeIncident._id, 'resolved')} disabled={resolving === activeIncident._id} id="resolve-incident-btn">
                    {resolving === activeIncident._id ? <span className="spinner-border spinner-border-sm"></span> : <><i className="bi bi-check-circle me-1"></i>Resolved</>}
                  </button>
                  <button className="btn btn-sm flex-fill btn-outline-light"
                    onClick={() => resolveIncident(activeIncident._id, 'cancelled')} disabled={resolving === activeIncident._id} id="cancel-incident-btn">
                    <i className="bi bi-x-circle me-1"></i>Cancel
                  </button>
                </div>
              </>
            )}

            {/* ERROR */}
            {phase === 'error' && (
              <>
                <div className="ss-alert-danger p-3 mb-3"><i className="bi bi-exclamation-circle me-2"></i>{statusMessage}</div>
                <button className="btn btn-primary w-100" onClick={() => setPhase('ready')}>Try Again</button>
              </>
            )}
          </div>

          <div className="ss-alert-info p-3" style={{ fontSize: '0.8rem' }}>
            <i className="bi bi-info-circle me-2"></i>
            <strong>How it works:</strong> Clicking SOS starts a 5-second countdown. Your trusted contacts immediately get an SMS and e-mail with your location, a Google Maps link and a live tracking link, and Exotel calls you and them into an emergency conference. Your location keeps updating while the SOS is active. Press Resolved once you're safe — tracking links then stop working.
          </div>

          <div className={`ss-card ss-voice-sos-panel p-4 mt-4${voiceSOS.isListening ? ' is-listening' : ''}${voiceSOS.stage === 'triggered' ? ' is-triggered' : ''}`}>
            <div className="d-flex align-items-start justify-content-between gap-3 mb-3">
              <div>
                <h2 className="h6 fw-bold mb-1">
                  <i className="bi bi-mic-fill me-2" style={{ color: 'var(--ss-accent-violet)' }}></i>
                  Voice SOS
                </h2>
                <p className="mb-0" style={{ color: 'var(--ss-text-muted)', fontSize: '0.82rem' }}>
                  Say “Hello” twice within five seconds.
                </p>
              </div>
              <span className={`ss-voice-status-badge ${voiceSOS.stage}`} role="status">
                {voiceSOS.stage === 'off' && 'Disabled'}
                {voiceSOS.stage === 'waiting' && 'Listening'}
                {voiceSOS.stage === 'first_hello' && `Hello 1 · ${voiceSOS.countdown}s`}
                {voiceSOS.stage === 'triggered' && 'SOS Triggered'}
                {voiceSOS.stage === 'error' && 'Error'}
              </span>
            </div>

            <div className="ss-voice-waveform" aria-hidden="true">
              {[8, 14, 22, 31, 18, 38, 26, 44, 20, 34, 16, 27, 12, 21, 9].map((height, index) => (
                <span
                  key={index}
                  className={voiceSOS.stage === 'triggered' ? 'voice-triggered' : ''}
                  style={{ '--voice-bar-height': `${height}px`, '--voice-bar-delay': `${index * 45}ms` } as React.CSSProperties}
                />
              ))}
            </div>

            <div className="ss-voice-readout mb-3" aria-live="polite">
              {voiceSOS.stage === 'off' && 'Voice monitoring is off.'}
              {voiceSOS.stage === 'waiting' && 'Listening for the first “Hello”.'}
              {voiceSOS.stage === 'first_hello' && 'First Hello detected. Say “Hello” once more.'}
              {voiceSOS.stage === 'triggered' && 'Two valid Hello detections confirmed. SOS is being sent.'}
              {voiceSOS.stage === 'error' && (voiceSOS.error || 'Voice SOS could not start.')}
            </div>

            {voiceSOS.permissionStatus === 'granted' && voiceSOS.stage !== 'triggered' && (
              <div style={{ color: 'var(--ss-accent-success)', fontSize: '0.78rem' }} className="mb-3">
                <i className="bi bi-mic-fill me-1"></i>
                Microphone permission granted
              </div>
            )}
            {voiceSOS.permissionStatus === 'denied' && (
              <div className="ss-alert-danger p-2 mb-3" role="alert" style={{ fontSize: '0.78rem' }}>
                {voiceSOS.error}
              </div>
            )}
            {voiceSOS.permissionStatus === 'unavailable' && (
              <div className="ss-alert-danger p-2 mb-3" role="alert" style={{ fontSize: '0.78rem' }}>
                {voiceSOS.error}
              </div>
            )}
            {voiceSOS.stage === 'error' && voiceSOS.permissionStatus !== 'denied' && voiceSOS.permissionStatus !== 'unavailable' && (
              <div className="ss-alert-danger p-2 mb-3" role="alert" style={{ fontSize: '0.78rem' }}>
                {voiceSOS.error}
              </div>
            )}

            {recognizedTextVisible(voiceSOS.recognizedText) && (
              <div className="ss-voice-recognized mb-3">
                <span>Last recognized:</span> “{voiceSOS.recognizedText}”
              </div>
            )}

            {voiceSOS.stage === 'off' ? (
              <button
                id="voice-sos-enable-btn"
                type="button"
                className="btn btn-primary w-100"
                onClick={() => void voiceSOS.enable()}
              >
                <i className="bi bi-mic-fill me-2"></i>
                Enable Voice SOS
              </button>
            ) : (
              <button
                id="voice-sos-disable-btn"
                type="button"
                className="btn btn-outline-light w-100"
                onClick={voiceSOS.disable}
              >
                <i className="bi bi-mic-mute-fill me-2"></i>
                Disable Voice SOS
              </button>
            )}

            <p className="mt-3 mb-0" style={{ color: 'var(--ss-text-muted)', fontSize: '0.72rem' }}>
              Voice monitoring is disabled after SOS is triggered. Browser speech recognition may use an internet-based browser speech service and can stop if the tab is suspended or closed.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
