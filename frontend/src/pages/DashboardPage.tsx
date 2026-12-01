import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import api from '../api/client';
import EmergencyStatusPanel from '../components/EmergencyStatusPanel';
import {
  Journey,
  JourneySafetyAssessment,
  Pagination,
  SafetyAnalyticsOverview,
} from '../types';

interface ListResponse<T> {
  journeys?: T[];
  pagination: Pagination;
}

interface ScoreTrendRecord {
  journeyId: string;
  journeyStatus: string;
  score: number | null;
  confidence: number;
  evaluatedAt: string;
}

interface TrendPoint {
  date: string;
  score: number;
  confidence: number;
}

type TrendView = 'overall' | 'journey';
type DashboardDetail = 'risk' | 'confidence' | null;

const chartBounds = { left: 54, right: 734, top: 24, bottom: 220 };

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function formatTime(value?: string): string {
  if (!value) return 'Not set';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not set';
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function formatDate(value: string): string {
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00` : value);
  if (Number.isNaN(date.getTime())) return 'Date unavailable';
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function scoreBandLabel(band?: string): string {
  if (!band || band === 'unavailable') return 'Score unavailable';
  return `${band[0].toUpperCase()}${band.slice(1)}`;
}

function signalFor(
  assessment: JourneySafetyAssessment | null | undefined,
  key: JourneySafetyAssessment['signals'][number]['key']
) {
  return assessment?.signals.find((signal) => signal.key === key);
}

function makeLinePath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  return points.reduce((path, point, index) => {
    if (index === 0) return `M ${point.x} ${point.y}`;
    const previous = points[index - 1];
    const distance = point.x - previous.x;
    return `${path} C ${previous.x + distance / 3} ${previous.y}, ${point.x - distance / 3} ${point.y}, ${point.x} ${point.y}`;
  }, '');
}

function SafetyTrendChart({
  points,
  days,
  loading,
  error,
  journeyUnavailable,
  onRetry,
}: {
  points: TrendPoint[];
  days: 7 | 30;
  loading: boolean;
  error: string;
  journeyUnavailable: boolean;
  onRetry: () => void;
}) {
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);
  const [focusedDate, setFocusedDate] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const now = Date.now();
  const start = now - days * 24 * 60 * 60 * 1000;
  const coordinates = points.map((point) => {
    const timestamp = new Date(`${point.date}T12:00:00Z`).getTime();
    const ratio = Math.max(0, Math.min(1, (timestamp - start) / (now - start)));
    return {
      ...point,
      x: chartBounds.left + ratio * (chartBounds.right - chartBounds.left),
      y: chartBounds.bottom - point.score / 100 * (chartBounds.bottom - chartBounds.top),
    };
  });
  const activePoint = coordinates.find((point) => point.date === selectedDate)
    ?? coordinates.find((point) => point.date === focusedDate)
    ?? coordinates.find((point) => point.date === hoveredDate);
  const linePath = makeLinePath(coordinates);
  const areaPath = coordinates.length > 1
    ? `${linePath} L ${coordinates[coordinates.length - 1].x} ${chartBounds.bottom} L ${coordinates[0].x} ${chartBounds.bottom} Z`
    : '';
  const loadingChart = loading;

  return (
    <article className="dashboard-panel dashboard-trend-panel">
      <div className="dashboard-panel-header dashboard-trend-header">
        <div>
          <span className="dashboard-section-overline">HISTORICAL ASSESSMENTS</span>
          <h2>Safety concern trend</h2>
        </div>
        <span className="dashboard-trend-scale">Concern score · 0–100</span>
      </div>
      {loadingChart ? (
        <div className="dashboard-chart-skeleton" aria-label="Loading risk-score history" />
      ) : error ? (
        <div className="dashboard-chart-empty" role="alert">
          <span>{error}</span>
          <button type="button" onClick={onRetry}>Try again</button>
        </div>
      ) : journeyUnavailable ? (
        <p className="dashboard-chart-empty">Start a journey to view its recorded risk-score history.</p>
      ) : points.length === 0 ? (
        <p className="dashboard-chart-empty">No historical assessments are available for this period yet.</p>
      ) : (
        <>
          <div className="dashboard-chart-wrap">
            <svg
              className="dashboard-risk-chart"
              viewBox="0 0 760 270"
              role="group"
              aria-label={`Historical ${days}-day safety concern trend`}
            >
              <defs>
                <linearGradient id="dashboard-risk-fill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="#8c7bff" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="#8c7bff" stopOpacity="0" />
                </linearGradient>
              </defs>
              {[0, 25, 50, 75, 100].map((tick) => {
                const y = chartBounds.bottom - tick / 100 * (chartBounds.bottom - chartBounds.top);
                return (
                  <g key={tick}>
                    <line x1={chartBounds.left} x2={chartBounds.right} y1={y} y2={y} className="dashboard-chart-gridline" />
                    <text x={chartBounds.left - 12} y={y + 4} textAnchor="end" className="dashboard-chart-y-label">{tick}</text>
                  </g>
                );
              })}
              {areaPath && <path d={areaPath} fill="url(#dashboard-risk-fill)" />}
              {linePath && <path d={linePath} className="dashboard-chart-line" />}
              {coordinates.map((point) => (
                <g
                  key={point.date}
                  role="button"
                  tabIndex={0}
                  aria-label={`${formatDate(point.date)}: concern score ${point.score} of 100, monitoring confidence ${point.confidence}%`}
                  className="dashboard-chart-point"
                  onMouseEnter={() => setHoveredDate(point.date)}
                  onMouseLeave={() => setHoveredDate(null)}
                  onFocus={() => setFocusedDate(point.date)}
                  onBlur={() => setFocusedDate(null)}
                  onClick={() => setSelectedDate((current) => current === point.date ? null : point.date)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelectedDate((current) => current === point.date ? null : point.date);
                    }
                  }}
                >
                  <circle cx={point.x} cy={point.y} r="10" className="dashboard-chart-point-hit" />
                  <circle cx={point.x} cy={point.y} r="4.5" className="dashboard-chart-point-dot" />
                </g>
              ))}
              <text x={chartBounds.left} y="252" className="dashboard-chart-x-label">
                {formatDate(new Date(start).toISOString().slice(0, 10))}
              </text>
              <text x={chartBounds.right} y="252" textAnchor="end" className="dashboard-chart-x-label">Today</text>
            </svg>
          </div>
          <div className="dashboard-chart-readout" aria-live="polite">
            {activePoint ? (
              <>
                <strong>{formatDate(activePoint.date)}</strong>
                <span>Concern score <b>{activePoint.score}</b></span>
                <span>Monitoring confidence <b>{activePoint.confidence}%</b></span>
              </>
            ) : (
              <span>Select or focus a chart point to inspect its recorded score.</span>
            )}
          </div>
        </>
      )}
    </article>
  );
}

export default function DashboardPage() {
  const { user } = useAuth();
  const [now, setNow] = useState(() => new Date());
  const [activeJourney, setActiveJourney] = useState<Journey | null>(null);
  const [activeTotal, setActiveTotal] = useState(0);
  const [completedTotal, setCompletedTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [analytics, setAnalytics] = useState<SafetyAnalyticsOverview | null>(null);
  const [analyticsError, setAnalyticsError] = useState('');
  const [analyticsLoading, setAnalyticsLoading] = useState(true);
  const [detail, setDetail] = useState<DashboardDetail>(null);
  const [trendView, setTrendView] = useState<TrendView>('overall');
  const [trendDays, setTrendDays] = useState<7 | 30>(7);
  const [trendRecords, setTrendRecords] = useState<ScoreTrendRecord[]>([]);
  const [trendLoading, setTrendLoading] = useState(false);
  const [trendError, setTrendError] = useState('');
  const [trendReload, setTrendReload] = useState(0);
  const requestController = useRef<AbortController | null>(null);

  const fetchAnalytics = useCallback(async () => {
    setAnalyticsError('');
    try {
      const response = await api.get<{ analytics: SafetyAnalyticsOverview }>('/api/analytics/overview');
      setAnalytics(response.data.analytics);
    } catch {
      setAnalyticsError('Safety analytics are temporarily unavailable.');
    } finally {
      setAnalyticsLoading(false);
    }
  }, []);

  const fetchData = useCallback(async (silent = false) => {
    requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    if (!silent) {
      setLoading(true);
      setError('');
      setAnalyticsLoading(true);
    }
    void fetchAnalytics();
    try {
      const [activeResponse, completedResponse] = await Promise.all([
        api.get<ListResponse<Journey>>('/api/journeys?status=active&limit=1', { signal: controller.signal }),
        api.get<ListResponse<Journey>>('/api/journeys?status=completed&limit=1', { signal: controller.signal }),
      ]);
      setActiveJourney(activeResponse.data.journeys?.[0] ?? null);
      setActiveTotal(activeResponse.data.pagination.total);
      setCompletedTotal(completedResponse.data.pagination.total);
      setError('');
    } catch {
      if (controller.signal.aborted) return;
      setError('We could not load your journey summary. Check your connection and try again.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [fetchAnalytics]);

  useEffect(() => {
    void fetchData();
    return () => requestController.current?.abort();
  }, [fetchData]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(new Date());
      void fetchData(true);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [fetchData]);

  useEffect(() => {
    const controller = new AbortController();
    const journeyId = activeJourney?._id;
    if (trendView === 'journey' && (!journeyId || loading)) {
      setTrendRecords([]);
      setTrendError('');
      setTrendLoading(false);
      return () => controller.abort();
    }

    setTrendLoading(true);
    setTrendError('');
    api.get<{ trend: ScoreTrendRecord[] }>('/api/analytics/trends', {
      params: {
        days: trendDays,
        ...(trendView === 'journey' && journeyId ? { journeyId } : {}),
      },
      signal: controller.signal,
    }).then((response) => {
      setTrendRecords(response.data.trend);
    }).catch(() => {
      if (!controller.signal.aborted) setTrendError('Historical scores could not be loaded.');
    }).finally(() => {
      if (!controller.signal.aborted) setTrendLoading(false);
    });
    return () => controller.abort();
  }, [activeJourney?._id, loading, trendDays, trendReload, trendView]);

  const firstName = user?.name?.trim().split(/\s+/)[0] || 'there';
  const dateLabel = now.toLocaleDateString([], {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
  const timeLabel = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const activeAssessments = analyticsError ? [] : analytics?.activeJourneys ?? [];
  const displayedAssessment = activeAssessments.find((item) => item.journeyId === activeJourney?._id) ?? null;
  const overallAssessment = activeAssessments.find((item) => item.journeyId === analytics?.overall?.journeyId)
    ?? activeAssessments[0]
    ?? null;
  const overallScore = analyticsError ? null : analytics?.overall?.score ?? null;
  const gpsSignal = signalFor(overallAssessment, 'gps');
  const heartbeatSignal = signalFor(overallAssessment, 'connectivity');
  const monitoringStatus = error
    ? 'Journey summary unavailable'
    : analyticsError
    ? 'Monitoring data unavailable'
    : loading || analyticsLoading
      ? 'Checking monitoring status'
      : activeTotal === 0
        ? 'No active journey'
        : heartbeatSignal?.status === 'connected'
          ? 'Journey updates received'
          : heartbeatSignal?.available
            ? 'Journey updates delayed'
            : 'No recent journey updates';
  const trendPoints = useMemo(() => {
    const daily = new Map<string, TrendPoint>();
    for (const record of trendRecords) {
      if (record.score === null || !Number.isFinite(record.score)) continue;
      const date = new Date(record.evaluatedAt).toISOString().slice(0, 10);
      const existing = daily.get(date);
      if (!existing || record.score > existing.score) {
        daily.set(date, { date, score: record.score, confidence: record.confidence });
      }
    }
    return [...daily.values()].sort((a, b) => a.date.localeCompare(b.date));
  }, [trendRecords]);
  const recentAlertCount = analyticsError ? undefined : analytics?.recentAlertCount;
  const openAlertCount = analyticsError ? undefined : analytics?.openIncidentCount;

  // Active manual SOS → show the live emergency panel (location, SMS, calls, conference) on the dashboard.
  const [sosIncidentId, setSosIncidentId] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const check = () => api.get('/api/incidents?status=open&limit=5')
      .then((r) => {
        const open = (r.data.incidents || []).find((i: { incidentType: string }) => i.incidentType === 'sos');
        if (alive) setSosIncidentId(open?._id ?? null);
      }).catch(() => {});
    void check();
    const t = window.setInterval(check, 15000);
    return () => { alive = false; window.clearInterval(t); };
  }, []);
  const overallScoreStatus = analyticsLoading
    ? 'Assessing signals'
    : analyticsError
      ? 'Assessment unavailable'
      : activeAssessments.length === 0
        ? 'No active journey'
        : overallScore === null
          ? 'Score unavailable'
          : scoreBandLabel(analytics?.overall?.band);

  return (
    <div className="dashboard-page dashboard-command-page ss-fade-in">
      {sosIncidentId && (
        <section className="ss-card p-3 mb-3" style={{ borderColor: 'rgba(255,23,68,0.5)' }} aria-label="Active SOS">
          <div className="d-flex justify-content-between align-items-center mb-2">
            <strong style={{ color: 'var(--ss-accent-danger)' }}><i className="bi bi-exclamation-octagon-fill me-2"></i>SOS ACTIVE</strong>
            <Link to="/sos" className="btn btn-sm btn-outline-light">Manage / resolve</Link>
          </div>
          <EmergencyStatusPanel incidentId={sosIncidentId} active />
        </section>
      )}
      <header className="dashboard-header dashboard-command-header">
        <div>
          <div className="dashboard-eyebrow">
            <span className={`dashboard-live-dot${analyticsError ? ' dashboard-live-dot-muted' : ''}`} />
            SAFETY COMMAND CENTRE
          </div>
          <h1>{greeting()}, {firstName}</h1>
          <p>{dateLabel}<span aria-hidden="true">·</span>Your SafeSphere overview.</p>
        </div>
        <div className="dashboard-header-actions">
          <div className="dashboard-system-status" role="status">
            <span className={`dashboard-status-indicator${analyticsError ? ' is-muted' : activeTotal > 0 ? ' is-active' : ''}`} />
            <span>{monitoringStatus}</span>
          </div>
          <span className="dashboard-clock" aria-label={`Local time ${timeLabel}`}>
            <i className="bi bi-clock" />
            <span>{timeLabel}</span>
          </span>
          <Link
            to="/sos"
            className={`dashboard-notification-button${openAlertCount ? ' has-alerts' : ''}`}
            aria-label={analyticsLoading ? 'Loading safety alerts' : openAlertCount === undefined ? 'Alert count unavailable' : `${openAlertCount} open safety alerts`}
            title="Open safety alerts"
          >
            <i className="bi bi-bell" />
            {openAlertCount ? <span>{openAlertCount > 99 ? '99+' : openAlertCount}</span> : null}
          </Link>
          <button
            className="dashboard-icon-button"
            type="button"
            onClick={() => void fetchData()}
            aria-label="Refresh dashboard"
            title="Refresh dashboard"
            disabled={loading}
          >
            <i className={`bi bi-arrow-clockwise${loading ? ' dashboard-spin' : ''}`} />
          </button>
          <Link to="/safe-route" className="dashboard-plan-button">
            <i className="bi bi-signpost-2" />
            <span>Start journey</span>
          </Link>
        </div>
      </header>

      {error && (
        <div className="dashboard-error" role="alert">
          <div><i className="bi bi-wifi-off" /> {error}</div>
          <button type="button" onClick={() => void fetchData()}>Try again</button>
        </div>
      )}
      {analyticsError && (
        <div className="dashboard-analytics-error" role="alert">
          {analyticsError}
          <button type="button" onClick={() => void fetchAnalytics()}>Retry analytics</button>
        </div>
      )}

      <section className="dashboard-command-summary" aria-label="Safety summary">
        <button
          type="button"
          className={`dashboard-command-card dashboard-command-risk dashboard-risk-${analytics?.overall?.band ?? 'unavailable'}`}
          onClick={() => setDetail((current) => current === 'risk' ? null : 'risk')}
          aria-expanded={detail === 'risk'}
          aria-controls="dashboard-risk-breakdown"
        >
          <span className="dashboard-command-card-icon"><i className="bi bi-shield-check" /></span>
          <span className="dashboard-command-card-label">Overall safety concern</span>
          <strong className="dashboard-command-score">
            {analyticsLoading ? '—' : overallScore === null ? '—' : overallScore}
            {overallScore !== null && <small>/100</small>}
          </strong>
          <span className="dashboard-command-card-foot">{overallScoreStatus}</span>
          <span className="dashboard-command-card-action">{detail === 'risk' ? 'Hide breakdown' : 'View breakdown'} <i className="bi bi-arrow-up-right" /></span>
        </button>

        <Link
          to={activeJourney && !error ? '/safe-her' : '/safe-route'}
          className="dashboard-command-card dashboard-command-active"
          aria-label={activeJourney ? `Open active journey to ${activeJourney.destination.label}` : 'Start a journey'}
        >
          <span className="dashboard-command-card-icon"><i className="bi bi-signpost-split" /></span>
          <span className="dashboard-command-card-label">Active journey</span>
          <strong className="dashboard-command-score">{loading || error ? '—' : activeTotal}</strong>
          <span className="dashboard-command-card-foot">
            {error
              ? 'Journey data unavailable'
              : activeJourney
              ? `${activeJourney.destination.label} · ETA ${formatTime(activeJourney.expectedArrival)}`
              : 'No journey in progress'}
          </span>
          <span className="dashboard-command-card-action">{activeJourney ? 'Open journey details' : 'Plan a journey'} <i className="bi bi-arrow-up-right" /></span>
        </Link>

        <button
          type="button"
          className="dashboard-command-card dashboard-command-confidence"
          onClick={() => setDetail((current) => current === 'confidence' ? null : 'confidence')}
          aria-expanded={detail === 'confidence'}
          aria-controls="dashboard-confidence-breakdown"
        >
          <span className="dashboard-command-card-icon"><i className="bi bi-reception-4" /></span>
          <span className="dashboard-command-card-label">Monitoring confidence</span>
          <strong className="dashboard-command-score">
            {analyticsLoading ? '—' : overallAssessment ? `${overallAssessment.confidence}%` : '—'}
          </strong>
          <span className="dashboard-command-card-foot">
            {error ? 'Journey summary unavailable' : activeAssessments.length === 0 && !analyticsLoading ? 'No active journey to assess' : `GPS ${gpsSignal?.available ? gpsSignal.status : 'unavailable'} · Updates ${heartbeatSignal?.available ? heartbeatSignal.status : 'unavailable'}`}
          </span>
          <span className="dashboard-command-card-action">{detail === 'confidence' ? 'Hide signal status' : 'View signal status'} <i className="bi bi-arrow-up-right" /></span>
        </button>
      </section>

      {detail === 'risk' && (
        <section className="dashboard-panel dashboard-detail-panel" id="dashboard-risk-breakdown" aria-label="Overall concern breakdown">
          <div className="dashboard-panel-header">
            <div><span className="dashboard-section-overline">EXPLAINABLE ASSESSMENT</span><h2>Overall concern breakdown</h2></div>
            <button type="button" className="dashboard-detail-close" onClick={() => setDetail(null)} aria-label="Close risk breakdown"><i className="bi bi-x-lg" /></button>
          </div>
          {overallAssessment ? (
            <div className="dashboard-breakdown-grid">
              {overallAssessment.signals.map((signal) => (
                <div className="dashboard-breakdown-signal" key={signal.key}>
                  <span>{signal.label}</span>
                  <strong>{signal.available ? signal.status : 'Unavailable'}</strong>
                  <small>{signal.available && signal.concern !== null ? `${Math.round(signal.concern)} concern` : signal.reason}</small>
                </div>
              ))}
            </div>
          ) : (
            <p className="dashboard-chart-empty">{activeTotal === 0 ? 'No active journey. A current score will appear when journey monitoring starts.' : 'The current assessment is not available.'}</p>
          )}
          <p className="dashboard-analytics-disclaimer">This score summarizes available system signals. It is not a danger probability or an emergency determination.</p>
        </section>
      )}

      {detail === 'confidence' && (
        <section className="dashboard-panel dashboard-detail-panel" id="dashboard-confidence-breakdown" aria-label="Monitoring confidence breakdown">
          <div className="dashboard-panel-header">
            <div><span className="dashboard-section-overline">SIGNAL AVAILABILITY</span><h2>Monitoring confidence details</h2></div>
            <button type="button" className="dashboard-detail-close" onClick={() => setDetail(null)} aria-label="Close confidence details"><i className="bi bi-x-lg" /></button>
          </div>
          {overallAssessment ? (
            <>
              <div className="dashboard-breakdown-grid">
                {overallAssessment.signals.map((signal) => (
                  <div className="dashboard-breakdown-signal" key={signal.key}>
                    <span>{signal.label}</span>
                    <strong>{signal.available ? signal.status : 'Unavailable'}</strong>
                    <small>{signal.reason}</small>
                  </div>
                ))}
              </div>
              <p className="dashboard-heartbeat-detail">
                Last journey heartbeat: {overallAssessment.lastHeartbeatAt
                  ? new Date(overallAssessment.lastHeartbeatAt).toLocaleString()
                  : 'Not received'}
              </p>
            </>
          ) : (
            <p className="dashboard-chart-empty">Monitoring confidence is not calculated without an active journey.</p>
          )}
          <p className="dashboard-analytics-disclaimer">Missing or stale monitoring data lowers confidence; it does not by itself mean that an emergency is occurring.</p>
        </section>
      )}

      <section className="dashboard-command-main" aria-label="Journey and risk analytics">
        <article className="dashboard-panel dashboard-journey-preview">
          <div className="dashboard-panel-header">
            <div><span className="dashboard-section-overline">LIVE JOURNEY</span><h2>Active journey preview</h2></div>
            {!error && activeJourney
              ? <span className="dashboard-live-chip"><i /> {activeJourney.status}</span>
              : <span className="dashboard-status-pill">No active journey</span>}
          </div>
          {loading ? (
            <div className="dashboard-preview-skeleton" aria-label="Loading journey details"><span /><span /><span /></div>
          ) : error ? (
            <div className="dashboard-journey-empty"><strong>Journey details are unavailable</strong><p>Refresh the dashboard to try again.</p></div>
          ) : activeJourney ? (
            <>
              <div className="dashboard-route-summary">
                <div className="dashboard-route-endpoint">
                  <span className="dashboard-route-dot dashboard-route-start" />
                  <div><small>FROM</small><strong title={activeJourney.origin.label}>{activeJourney.origin.label}</strong></div>
                </div>
                <i className="bi bi-arrow-right dashboard-route-arrow" aria-hidden="true" />
                <div className="dashboard-route-endpoint">
                  <span className="dashboard-route-dot dashboard-route-end" />
                  <div><small>TO</small><strong title={activeJourney.destination.label}>{activeJourney.destination.label}</strong></div>
                </div>
              </div>
              <div className="dashboard-preview-meta">
                <div><small>EXPECTED ARRIVAL</small><strong>{formatTime(activeJourney.expectedArrival)}</strong></div>
                <div><small>JOURNEY CONCERN</small><strong className={`dashboard-risk-${displayedAssessment?.band ?? 'unavailable'}`}>
                  {displayedAssessment?.score === null || !displayedAssessment ? 'Unavailable' : `${displayedAssessment.score} · ${scoreBandLabel(displayedAssessment.band)}`}
                </strong></div>
              </div>
              <div className="dashboard-preview-signal-row">
                <span className="dashboard-signal-pill">
                  <i className="bi bi-geo-alt" />
                  GPS {signalFor(displayedAssessment, 'gps')?.available ? signalFor(displayedAssessment, 'gps')?.status : 'unavailable'}
                </span>
                <span className="dashboard-signal-pill">
                  <i className="bi bi-broadcast" />
                  Updates {signalFor(displayedAssessment, 'connectivity')?.available ? signalFor(displayedAssessment, 'connectivity')?.status : 'unavailable'}
                </span>
                <span className="dashboard-signal-pill">
                  <i className="bi bi-check2-circle" />
                  Check-in {signalFor(displayedAssessment, 'checkIn')?.status ?? 'unavailable'}
                </span>
              </div>
              <Link to="/safe-her" className="dashboard-wide-action">View complete journey details <i className="bi bi-arrow-up-right" /></Link>
            </>
          ) : (
            <div className="dashboard-journey-empty">
              <span className="dashboard-empty-icon dashboard-empty-safe"><i className="bi bi-signpost-2" /></span>
              <strong>No active journey right now</strong>
              <p>Start a SafeRoute journey when you are ready to travel.</p>
              <Link to="/safe-route" className="dashboard-wide-action">Start a journey <i className="bi bi-arrow-right" /></Link>
            </div>
          )}
          {!error && activeTotal > 1 && <p className="dashboard-multiple-journeys">Showing one journey preview. {activeTotal} active journeys are included in the overall assessment.</p>}
        </article>

        <div className="dashboard-trend-column">
          <div className="dashboard-trend-controls">
            <div className="dashboard-segmented-control" role="group" aria-label="Risk trend view">
              <button type="button" className={trendView === 'overall' ? 'is-selected' : ''} aria-pressed={trendView === 'overall'} onClick={() => setTrendView('overall')}>Overall</button>
              <button type="button" className={trendView === 'journey' ? 'is-selected' : ''} aria-pressed={trendView === 'journey'} onClick={() => setTrendView('journey')}>Active journey</button>
            </div>
            <div className="dashboard-segmented-control dashboard-period-control" role="group" aria-label="Risk trend time range">
              <button type="button" className={trendDays === 7 ? 'is-selected' : ''} aria-pressed={trendDays === 7} onClick={() => setTrendDays(7)}>7 days</button>
              <button type="button" className={trendDays === 30 ? 'is-selected' : ''} aria-pressed={trendDays === 30} onClick={() => setTrendDays(30)}>30 days</button>
            </div>
          </div>
          <SafetyTrendChart
            points={trendPoints}
            days={trendDays}
            loading={trendLoading || (trendView === 'journey' && loading)}
            error={trendError}
            journeyUnavailable={trendView === 'journey' && !loading && !activeJourney}
            onRetry={() => setTrendReload((value) => value + 1)}
          />
        </div>
      </section>

      <section className="dashboard-command-footer" aria-label="Quick statistics and actions">
        <div className="dashboard-quick-stats">
          <Link to="/sos" className="dashboard-stat-tile">
            <span className="dashboard-stat-icon dashboard-stat-alert"><i className="bi bi-bell" /></span>
            <span><small>RECENT SAFETY ALERTS · 7 DAYS</small><strong>{analyticsLoading ? '—' : recentAlertCount ?? 'Unavailable'}</strong></span>
            <i className="bi bi-arrow-up-right dashboard-stat-arrow" />
          </Link>
          <Link to="/history" className="dashboard-stat-tile">
            <span className="dashboard-stat-icon dashboard-stat-journey"><i className="bi bi-check2-circle" /></span>
            <span><small>COMPLETED JOURNEYS</small><strong>{loading || error ? '—' : completedTotal}</strong></span>
            <i className="bi bi-arrow-up-right dashboard-stat-arrow" />
          </Link>
        </div>
        <article className="dashboard-panel dashboard-actions-panel">
          <div className="dashboard-panel-header">
            <div><span className="dashboard-section-overline">READY WHEN YOU ARE</span><h2>Quick actions</h2></div>
          </div>
          <div className="dashboard-command-actions">
            <Link to="/safe-route" className="dashboard-command-action">
              <span><i className="bi bi-signpost-2" /></span><strong>Start journey</strong><i className="bi bi-arrow-right" />
            </Link>
            <Link to={activeJourney && !error ? '/safe-her' : '/safe-route'} className="dashboard-command-action">
              <span><i className="bi bi-map" /></span><strong>SafeRoute</strong><i className="bi bi-arrow-right" />
            </Link>
            <Link to="/sos" className="dashboard-command-action dashboard-command-action-sos">
              <span><i className="bi bi-exclamation-octagon" /></span><strong>Emergency SOS</strong><i className="bi bi-arrow-right" />
            </Link>
          </div>
        </article>
      </section>

      <footer className="dashboard-footer dashboard-command-disclaimer">
        <span><i className="bi bi-info-circle" /> Concern scores are system indicators, not predictions. Missing data alone is not an emergency.</span>
        <Link to="/settings">Privacy &amp; safety settings <i className="bi bi-arrow-up-right" /></Link>
      </footer>
    </div>
  );
}
