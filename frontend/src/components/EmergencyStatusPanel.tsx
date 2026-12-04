import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import api from '../api/client';
import { EmergencyStatus, NotificationRow } from '../types';

const badgeClass = (status: string): string => {
  if (['sent', 'delivered', 'connected', 'in-progress'].includes(status)) return 'bg-success';
  if (['failed', 'busy', 'no-answer', 'skipped', 'cancelled', 'exhausted'].includes(status)) return 'bg-danger';
  if (['ringing', 'initiated', 'initiating', 'calling'].includes(status)) return 'bg-warning text-dark';
  return 'bg-secondary';
};

const label = (status: string): string =>
  ({ 'in-progress': 'on the call', connected: 'spoke / finished', queued: 'waiting to dial' } as Record<string, string>)[status] || status;

const fmt = (iso?: string | null): string =>
  iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';

function Rows({ title, icon, rows }: { title: string; icon: string; rows: NotificationRow[] }) {
  return (
    <div className="mb-3">
      <div className="fw-semibold mb-1" style={{ fontSize: '0.85rem' }}><i className={`bi ${icon} me-2`}></i>{title}</div>
      {rows.length === 0 && <div style={{ fontSize: '0.78rem', color: 'var(--ss-text-muted)' }}>None sent (no contact configured for this channel).</div>}
      {rows.map((r) => (
        <div key={r.id} className="py-1" style={{ fontSize: '0.8rem' }}>
          <div className="d-flex justify-content-between align-items-center">
            <span>{r.name} <span style={{ color: 'var(--ss-text-muted)' }}>{r.to}</span></span>
            <span title={r.error || r.detail || ''}>
              <span className={`badge ${badgeClass(r.status)}`}>{label(r.status)}</span>
              {r.retryCount > 0 && <span className="ms-1" style={{ color: 'var(--ss-text-muted)' }}>retry {r.retryCount}</span>}
            </span>
          </div>
          {r.status === 'failed' && r.error && (
            <div style={{ fontSize: '0.72rem', color: 'var(--ss-text-muted)', wordBreak: 'break-word' }}>Reason: {r.error}</div>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Live emergency dashboard: location + Google Maps, tracking, SMS / e-mail delivery,
 * Exotel call and conference participant status. Polls every 5 s while the SOS is active.
 */
export default function EmergencyStatusPanel({ incidentId, active }: { incidentId: string; active: boolean }) {
  const [status, setStatus] = useState<EmergencyStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ message: string; recipients: { name: string; phone: string }[] } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.get(`/api/incidents/${incidentId}/status`);
      setStatus(res.data as EmergencyStatus);
    } catch { /* keep last known state */ }
  }, [incidentId]);

  useEffect(() => {
    void load();
    if (!active) return undefined;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load, active]);

  const act = async (key: string, path: string, body: object, ok: string) => {
    setBusy(key);
    try {
      const res = await api.post(path, body);
      toast.success(res.data?.message || ok);
      void load();
    } catch {
      toast.error('Action failed. Please try again.');
    } finally { setBusy(null); }
  };

  const smsHref = (numbers: string, message: string): string => {
    const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    return `sms:${numbers}${ios ? '&' : '?'}body=${encodeURIComponent(message)}`;
  };

  /** Prepares the message + contacts, then opens the phone's messaging app (user taps Send). */
  const prepareSms = async (openNow: boolean) => {
    setBusy('sms');
    try {
      const res = await api.get(`/api/incidents/${incidentId}/sms-draft`);
      const d = res.data as { message: string; recipients: { name: string; phone: string }[] };
      setDraft({ message: d.message, recipients: d.recipients });
      if (!d.recipients.length) { toast.error('No contact with a valid phone number to text.'); return; }
      if (openNow) window.location.href = smsHref(d.recipients.map((r) => r.phone).join(','), d.message);
    } catch {
      toast.error('Could not prepare the SMS. Please try again.');
    } finally { setBusy(null); }
  };

  const copyMessage = async () => {
    if (!draft) return;
    try { await navigator.clipboard.writeText(draft.message); toast.success('Message copied.'); }
    catch { toast.error('Copy failed — select the text and copy it manually.'); }
  };

  if (!status) return <div className="text-center py-3"><div className="ss-spinner mx-auto"></div></div>;
  const conf = status.call?.conference;
  const participants = status.call?.participants ?? [];

  return (
    <div className="text-start">
      {/* Location */}
      <div className="ss-card p-3 mb-3">
        <div className="fw-semibold mb-1" style={{ fontSize: '0.85rem' }}><i className="bi bi-geo-alt-fill me-2"></i>Location &amp; live tracking</div>
        {status.location && typeof status.location.lat === 'number' && typeof status.location.lng === 'number' ? (
          <>
            <div style={{ fontSize: '0.8rem' }}>
              <code>{status.location.lat.toFixed(6)}, {status.location.lng.toFixed(6)}</code>
              {status.location.accuracy != null && <> · ±{Math.round(status.location.accuracy)} m</>}
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)' }}>
              Last updated {fmt(status.location.capturedAt)} · {status.tracking.active ? 'tracking ON' : 'tracking stopped'} · {status.tracking.activeLinks} active link(s)
            </div>
            <a className="btn btn-sm btn-outline-light mt-2" href={status.location.googleMapsUrl} target="_blank" rel="noopener noreferrer">
              <i className="bi bi-map me-1"></i>Open in Google Maps
            </a>
          </>
        ) : (
          <div className="ss-alert-warning p-2" style={{ fontSize: '0.8rem' }}>
            No GPS fix yet. Enable location for this site — contacts were told the location is unavailable and will get updates once GPS works.
          </div>
        )}
      </div>

      {/* Call / conference */}
      <div className="ss-card p-3 mb-3">
        <div className="fw-semibold mb-1" style={{ fontSize: '0.85rem' }}>
          <i className="bi bi-telephone-fill me-2"></i>Emergency call{conf?.roomId ? ` — conference ${conf.roomId}` : ''}
        </div>
        {!status.call && <div style={{ fontSize: '0.8rem', color: 'var(--ss-text-muted)' }}>Call workflow is starting…</div>}
        {status.call && (
          <>
            <div style={{ fontSize: '0.78rem' }} className="mb-2">
              <span className={`badge ${badgeClass(status.call.status)} me-2`}>{status.call.status}</span>
              {status.call.provider === 'mock' && <span className="badge bg-secondary me-2">simulated — no real call</span>}
              {conf && <>In conference now: <strong>{conf.activeParticipants}</strong>{conf.announcementPlayedAt && <> · announcement played {fmt(conf.announcementPlayedAt)}</>}</>}
            </div>
            {status.call.failureReason && <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)' }}>{status.call.failureReason}</div>}
            {participants.map((p, i) => (
              <div key={`${p.name}-${i}`} className="d-flex justify-content-between py-1" style={{ fontSize: '0.8rem' }}>
                <span>{p.name} <span style={{ color: 'var(--ss-text-muted)' }}>{p.phone}</span></span>
                <span title={p.error || ''}><span className={`badge ${badgeClass(p.status)}`}>{label(p.status)}</span></span>
              </div>
            ))}
            {active && (
              <div className="d-flex gap-2 mt-2 flex-wrap">
                <button className="btn btn-sm btn-outline-light" disabled={busy !== null}
                  onClick={() => act('replay', '/api/v1/voice-calls/replay-alert', { incidentId }, 'Redialling.')}>
                  <i className="bi bi-megaphone me-1"></i>Replay alert / redial missing
                </button>
                <button className="btn btn-sm btn-outline-light" disabled={busy !== null}
                  onClick={() => act('conf', '/api/v1/voice-calls/conference', { incidentId }, 'Conference updated.')}>
                  <i className="bi bi-people me-1"></i>Bring everyone into conference
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* Delivery */}
      <div className="ss-card p-3 mb-3">
        {status.smsViaPhone ? (
          <div className="mb-3">
            <div className="fw-semibold mb-1" style={{ fontSize: '0.85rem' }}><i className="bi bi-chat-dots-fill me-2"></i>Emergency SMS — from your phone</div>
            <div style={{ fontSize: '0.78rem', color: 'var(--ss-text-muted)' }}>
              SMS is sent from your own SIM (no SMS service needed). Tap the button, your messaging app opens with the message ready, then press Send.
            </div>
          </div>
        ) : (
          <Rows title="Emergency SMS" icon="bi-chat-dots-fill" rows={status.sms} />
        )}
        <Rows title="Emergency e-mail" icon="bi-envelope-fill" rows={status.email} />
        {active && (
          <div className="mb-3">
            <button className="btn btn-sm btn-danger me-2" disabled={busy !== null} onClick={() => void prepareSms(true)}>
              <i className="bi bi-phone me-1"></i>Send SMS from my phone
            </button>
            <button className="btn btn-sm btn-outline-light" disabled={busy !== null} onClick={() => void prepareSms(false)}>
              <i className="bi bi-card-text me-1"></i>Show message
            </button>
            {draft && (
              <div className="mt-2 p-2" style={{ border: '1px solid var(--ss-border, rgba(255,255,255,.15))', borderRadius: 8 }}>
                <pre style={{ whiteSpace: 'pre-wrap', fontSize: '0.74rem', margin: 0, fontFamily: 'inherit' }}>{draft.message}</pre>
                <div className="d-flex flex-wrap gap-2 mt-2">
                  <button className="btn btn-sm btn-outline-light" onClick={() => void copyMessage()}>
                    <i className="bi bi-clipboard me-1"></i>Copy message
                  </button>
                  {draft.recipients.map((r) => (
                    <a key={r.phone} className="btn btn-sm btn-outline-light" href={smsHref(r.phone, draft.message)}>
                      <i className="bi bi-send me-1"></i>Text {r.name}
                    </a>
                  ))}
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--ss-text-muted)' }} className="mt-1">
                  On a computer the sms: buttons may do nothing — use Copy message and paste it into your phone or WhatsApp.
                </div>
              </div>
            )}
          </div>
        )}
        {active && (
          <button className="btn btn-sm btn-outline-light" disabled={busy !== null}
            onClick={() => act('notify', `/api/incidents/${incidentId}/notify`, {}, 'Alerts re-sent.')}>
            <i className="bi bi-arrow-repeat me-1"></i>Re-send all alerts
          </button>
        )}
      </div>
    </div>
  );
}
