import { useEffect, useState } from 'react';
import api from '../api/client';
import { Journey, Incident, CheckIn, Pagination } from '../types';

type Tab = 'journeys' | 'incidents';

const statusBadge = (status: string) => {
  const map: Record<string, string> = {
    active: 'ss-badge-active', planned: 'ss-badge-planned', completed: 'ss-badge-completed',
    cancelled: 'ss-badge-cancelled', open: 'ss-badge-danger', resolved: 'ss-badge-completed',
  };
  return <span className={`ss-badge ${map[status] || 'ss-badge-completed'}`}>{status}</span>;
};

function JourneyDetail({ journey }: { journey: Journey }) {
  const [checkIns, setCheckIns] = useState<CheckIn[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get(`/api/journeys/${journey._id}`)
      .then((r) => setCheckIns(r.data.checkIns || []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [journey._id]);

  return (
    <div className="p-3" style={{ borderTop: '1px solid var(--ss-border)', background: 'rgba(255,255,255,0.02)' }}>
      <div className="row g-3 mb-3">
        <div className="col-sm-6">
          <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)', textTransform: 'uppercase' }}>From</div>
          <div style={{ fontSize: '0.875rem' }}>{journey.origin.label}</div>
        </div>
        <div className="col-sm-6">
          <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)', textTransform: 'uppercase' }}>To</div>
          <div style={{ fontSize: '0.875rem' }}>{journey.destination.label}</div>
        </div>
        {journey.startTime && (
          <div className="col-sm-6">
            <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)', textTransform: 'uppercase' }}>Started</div>
            <div style={{ fontSize: '0.875rem' }}>{new Date(journey.startTime).toLocaleString()}</div>
          </div>
        )}
        {journey.expectedArrival && (
          <div className="col-sm-6">
            <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)', textTransform: 'uppercase' }}>Expected arrival</div>
            <div style={{ fontSize: '0.875rem' }}>{new Date(journey.expectedArrival).toLocaleString()}</div>
          </div>
        )}
      </div>
      <div style={{ fontSize: '0.8rem', color: 'var(--ss-text-muted)', marginBottom: '0.5rem' }}>
        Check-ins: every {journey.checkInConfig.intervalMinutes}min (grace: {journey.checkInConfig.gracePeriodMinutes}min)
      </div>
      {loading ? (
        <div className="ss-spinner" style={{ width: 24, height: 24, borderWidth: 2 }}></div>
      ) : checkIns.length > 0 ? (
        <div>
          <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)', textTransform: 'uppercase', marginBottom: '0.5rem' }}>Check-in timeline</div>
          <div className="d-flex flex-column gap-1">
            {checkIns.map((ci) => (
              <div key={ci._id} style={{ fontSize: '0.8rem', color: 'var(--ss-text-secondary)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <i className="bi bi-check-circle-fill" style={{ color: 'var(--ss-accent-success)', fontSize: '0.7rem', flexShrink: 0 }}></i>
                {new Date(ci.checkInTime).toLocaleString()} · {ci.status}
                {ci.notes && ` — "${ci.notes}"`}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div style={{ fontSize: '0.8rem', color: 'var(--ss-text-muted)' }}>No check-ins recorded.</div>
      )}
    </div>
  );
}

export default function HistoryPage() {
  const [tab, setTab] = useState<Tab>('journeys');
  const [journeys, setJourneys] = useState<Journey[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [journeyPagination, setJourneyPagination] = useState<Pagination>({ page: 1, limit: 10, total: 0, pages: 1 });
  const [incidentPagination, setIncidentPagination] = useState<Pagination>({ page: 1, limit: 10, total: 0, pages: 1 });
  const [loading, setLoading] = useState(false);
  const [expandedJourney, setExpandedJourney] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('');

  useEffect(() => {
    const fetchData = async () => {
      setLoading(true);
      try {
        if (tab === 'journeys') {
          const params = new URLSearchParams({ page: String(journeyPagination.page), limit: '10' });
          if (statusFilter) params.append('status', statusFilter);
          const r = await api.get(`/api/journeys?${params}`);
          setJourneys(r.data.journeys || []);
          setJourneyPagination(r.data.pagination);
        } else {
          const r = await api.get(`/api/incidents?page=${incidentPagination.page}&limit=10`);
          setIncidents(r.data.incidents || []);
          setIncidentPagination(r.data.pagination);
        }
      } catch {
        // silent
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, [tab, journeyPagination.page, incidentPagination.page, statusFilter]);

  return (
    <div className="ss-fade-in">
      <div className="d-flex align-items-center gap-2 mb-4">
        <div className="ss-logo"><i className="bi bi-clock-history"></i></div>
        <div>
          <h1 className="h4 fw-bold mb-0">History</h1>
          <p style={{ color: 'var(--ss-text-muted)', margin: 0, fontSize: '0.875rem' }}>Your journey and incident records</p>
        </div>
      </div>

      {/* Tabs */}
      <div className="d-flex gap-2 mb-4">
        <button className={`btn btn-sm px-4 ${tab === 'journeys' ? 'btn-primary' : 'btn-outline-light'}`} onClick={() => setTab('journeys')} id="tab-journeys">
          <i className="bi bi-map me-2"></i>Journeys
        </button>
        <button className={`btn btn-sm px-4 ${tab === 'incidents' ? 'btn-danger' : 'btn-outline-light'}`} onClick={() => setTab('incidents')} id="tab-incidents">
          <i className="bi bi-exclamation-octagon me-2"></i>Incidents
        </button>
      </div>

      {/* Filters */}
      {tab === 'journeys' && (
        <div className="d-flex gap-2 mb-4 flex-wrap">
          {['', 'active', 'planned', 'completed', 'cancelled'].map((s) => (
            <button key={s || 'all'} id={`filter-${s || 'all'}`} className={`btn btn-sm ${statusFilter === s ? 'btn-primary' : 'btn-outline-light'}`} onClick={() => setStatusFilter(s)}>
              {s || 'All'}
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <div className="d-flex justify-content-center py-5"><div className="ss-spinner"></div></div>
      ) : tab === 'journeys' ? (
        <>
          {journeys.length === 0 && <div className="ss-empty-state"><i className="bi bi-map"></i><p>No journeys found.</p></div>}
          <div className="ss-card overflow-hidden">
            {journeys.map((j, i) => (
              <div key={j._id} style={{ borderBottom: i < journeys.length - 1 ? '1px solid var(--ss-border)' : 'none' }}>
                <div
                  className="d-flex align-items-center justify-content-between p-3"
                  style={{ cursor: 'pointer' }}
                  onClick={() => setExpandedJourney(expandedJourney === j._id ? null : j._id)}
                  aria-expanded={expandedJourney === j._id}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => e.key === 'Enter' && setExpandedJourney(expandedJourney === j._id ? null : j._id)}
                >
                  <div className="d-flex align-items-center gap-3">
                    <i className="bi bi-map" style={{ color: 'var(--ss-accent-blue)', fontSize: '1.1rem', flexShrink: 0 }}></i>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: '0.875rem' }}>{j.destination.label}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)' }}>{new Date(j.createdAt).toLocaleDateString()}</div>
                    </div>
                  </div>
                  <div className="d-flex align-items-center gap-2">
                    {statusBadge(j.status)}
                    <i className={`bi bi-chevron-${expandedJourney === j._id ? 'up' : 'down'}`} style={{ color: 'var(--ss-text-muted)', fontSize: '0.75rem' }}></i>
                  </div>
                </div>
                {expandedJourney === j._id && <JourneyDetail journey={j} />}
              </div>
            ))}
          </div>
          {/* Pagination */}
          {journeyPagination.pages > 1 && (
            <div className="d-flex justify-content-center gap-2 mt-4">
              {Array.from({ length: journeyPagination.pages }, (_, i) => i + 1).map((p) => (
                <button key={p} className={`btn btn-sm ${journeyPagination.page === p ? 'btn-primary' : 'btn-outline-light'}`}
                  onClick={() => setJourneyPagination((prev) => ({ ...prev, page: p }))}>
                  {p}
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          {incidents.length === 0 && <div className="ss-empty-state"><i className="bi bi-shield-check"></i><p>No incidents on record.</p></div>}
          <div className="ss-card overflow-hidden">
            {incidents.map((inc, i) => (
              <div key={inc._id} style={{ borderBottom: i < incidents.length - 1 ? '1px solid var(--ss-border)' : 'none' }} className="p-3">
                <div className="d-flex align-items-start justify-content-between">
                  <div className="d-flex align-items-start gap-3">
                    <i className="bi bi-exclamation-octagon" style={{ color: 'var(--ss-accent-danger)', fontSize: '1.1rem', flexShrink: 0, marginTop: 2 }}></i>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: '0.875rem' }}>{inc.incidentType.replace(/_/g, ' ').toUpperCase()}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)' }}>{new Date(inc.createdAt).toLocaleString()}</div>
                      {inc.notificationStatus.attempted && (
                        <div style={{ fontSize: '0.78rem', color: 'var(--ss-text-secondary)', marginTop: 2 }}>
                          Contacts notified: {inc.notificationStatus.contactsNotified} · Failed: {inc.notificationStatus.contactsFailed}
                        </div>
                      )}
                      {inc.locationSnapshot && (
                        <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)' }}>
                          <i className="bi bi-geo-alt me-1"></i>
                          {Number.isFinite(inc.locationSnapshot.lat) && Number.isFinite(inc.locationSnapshot.lng)
                            ? `${inc.locationSnapshot.lat.toFixed(4)}, ${inc.locationSnapshot.lng.toFixed(4)}`
                            : 'Location unavailable'}
                        </div>
                      )}
                      {inc.resolutionTime && (
                        <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)' }}>
                          Resolved: {new Date(inc.resolutionTime).toLocaleString()}
                        </div>
                      )}
                    </div>
                  </div>
                  {statusBadge(inc.status)}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
