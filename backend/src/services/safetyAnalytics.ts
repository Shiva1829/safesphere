import mongoose from 'mongoose';
import crypto from 'crypto';
import CheckIn from '../models/CheckIn';
import Incident from '../models/Incident';
import Journey, { IJourney } from '../models/Journey';
import JourneyLocationSample from '../models/JourneyLocationSample';
import NotificationLog from '../models/NotificationLog';
import SafetyAssessment, { ISafetySignal, SafetySignalKey } from '../models/SafetyAssessment';
import SafetyDetectionEvent from '../models/SafetyDetectionEvent';
import {
  concernFromDelay,
  concernFromElapsed,
  concernFromGpsAccuracy,
  concernFromHeartbeatAge,
  concernFromStationaryDuration,
  getConcernThresholds,
  getSafetyWeights,
  scoreSignals,
} from './safetyScoring';

const SIGNALS: Array<{ key: SafetySignalKey; label: string }> = [
  { key: 'checkIn', label: 'Check-in' },
  { key: 'eta', label: 'ETA' },
  { key: 'gps', label: 'GPS quality' },
  { key: 'movement', label: 'Movement' },
  { key: 'connectivity', label: 'Device heartbeat' },
];

const envMinutes = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

const clamp = (value: number): number => Math.max(0, Math.min(100, value));
const distanceMeters = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): number => {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const dLat = radians(b.lat - a.lat);
  const dLng = radians(b.lng - a.lng);
  const lat1 = radians(a.lat);
  const lat2 = radians(b.lat);
  const haversine = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
};

const unavailableSignal = (key: SafetySignalKey, label: string, reason: string): ISafetySignal => ({
  key,
  label,
  available: false,
  concern: null,
  status: 'unavailable',
  reason,
});

const buildSignals = async (journey: IJourney, now: Date): Promise<ISafetySignal[]> => {
  const [lastCheckIn, recentSamples] = await Promise.all([
    CheckIn.findOne({
      journey: journey._id,
      owner: journey.owner,
      checkInTime: { $lte: now },
      status: { $in: ['on_time', 'late'] },
    }).sort({ checkInTime: -1 }).select('checkInTime status'),
    JourneyLocationSample.find({
      journey: journey._id,
      owner: journey.owner,
      capturedAt: {
        $gte: new Date(now.getTime() - 45 * 60 * 1000),
        $lte: now,
      },
    }).sort({ capturedAt: 1 }).limit(100).select('lat lng accuracy capturedAt receivedAt'),
  ]);
  const byKey = new Map<SafetySignalKey, ISafetySignal>();

  const checkInReference = lastCheckIn?.checkInTime;
  if (checkInReference instanceof Date && Number.isFinite(checkInReference.getTime())) {
    const intervalMs = (journey.checkInConfig?.intervalMinutes || 30) * 60_000;
    const graceMs = (journey.checkInConfig?.gracePeriodMinutes || 10) * 60_000;
    const checkInElapsed = Math.max(0, now.getTime() - checkInReference.getTime());
    const checkInConcern = concernFromElapsed(checkInElapsed, intervalMs, graceMs);
    byKey.set('checkIn', {
      key: 'checkIn',
      label: 'Check-in',
      available: true,
      concern: checkInConcern,
      status: checkInConcern >= 100 ? 'missed' : checkInConcern > 0 ? 'grace period' : 'on schedule',
      reason: checkInConcern >= 100
        ? 'The configured check-in interval and grace period have elapsed.'
        : checkInConcern > 0
          ? 'The check-in interval elapsed; the configured grace period is in progress.'
          : 'The most recent check-in is within its configured interval.',
      observedAt: checkInReference,
    });
  } else {
    byKey.set('checkIn', unavailableSignal(
      'checkIn',
      'Check-in',
      'No valid check-in record has been recorded for this journey.'
    ));
  }

  if (journey.expectedArrival && Number.isFinite(journey.expectedArrival.getTime())) {
    const delayMs = Math.max(0, now.getTime() - journey.expectedArrival.getTime());
    const delayWindowMs = envMinutes('SAFETY_ETA_CONCERN_WINDOW_MINUTES', 30) * 60_000;
    const etaConcern = concernFromDelay(delayMs, delayWindowMs);
    byKey.set('eta', {
      key: 'eta',
      label: 'ETA',
      available: true,
      concern: etaConcern,
      status: delayMs > 0 ? 'delayed' : 'on time',
      reason: delayMs > 0
        ? `Expected arrival was exceeded by ${Math.floor(delayMs / 60_000)} minute(s).`
        : 'Expected arrival has not passed.',
      observedAt: journey.expectedArrival,
    });
  } else {
    byKey.set('eta', unavailableSignal('eta', 'ETA', 'No valid expected arrival time is available.'));
  }

  const latestSample = recentSamples[recentSamples.length - 1];
  if (latestSample
    && Number.isFinite(latestSample.lat) && Number.isFinite(latestSample.lng)
    && Number.isFinite(latestSample.accuracy) && latestSample.accuracy >= 0
    && latestSample.capturedAt instanceof Date && Number.isFinite(latestSample.capturedAt.getTime())) {
    const gpsAgeMs = now.getTime() - latestSample.capturedAt.getTime();
    const maxGpsAgeMs = envMinutes('SAFETY_GPS_FRESH_MINUTES', 5) * 60_000;
    if (gpsAgeMs >= 0 && gpsAgeMs <= maxGpsAgeMs) {
      const accuracy = latestSample.accuracy;
      const gpsConcern = concernFromGpsAccuracy(accuracy);
      byKey.set('gps', {
        key: 'gps',
        label: 'GPS quality',
        available: true,
        concern: gpsConcern,
        status: accuracy <= 25 ? 'good' : accuracy <= 100 ? 'approximate' : 'poor',
        reason: `Latest reported horizontal accuracy is ±${Math.round(accuracy)} m.`,
        observedAt: latestSample.capturedAt,
      });
    } else {
      byKey.set('gps', unavailableSignal('gps', 'GPS quality', 'The last GPS accuracy reading is stale.'));
    }
  } else {
    byKey.set('gps', unavailableSignal('gps', 'GPS quality', 'No recent GPS accuracy reading is available.'));
  }

  const heartbeat = journey.latestLocationTime;
  if (heartbeat instanceof Date && Number.isFinite(heartbeat.getTime())) {
    const ageMs = now.getTime() - heartbeat.getTime();
    const freshMs = envMinutes('SAFETY_HEARTBEAT_FRESH_MINUTES', 2) * 60_000;
    const lostMs = envMinutes('SAFETY_HEARTBEAT_LOST_MINUTES', 10) * 60_000;
    if (ageMs >= 0 && ageMs <= lostMs) {
      const connectivityConcern = concernFromHeartbeatAge(ageMs, freshMs, lostMs);
      byKey.set('connectivity', {
        key: 'connectivity',
        label: 'Device heartbeat',
        available: true,
        concern: connectivityConcern,
        status: ageMs <= freshMs ? 'connected' : 'delayed',
        reason: `Last location heartbeat was ${Math.floor(ageMs / 60_000)} minute(s) ago.`,
        observedAt: heartbeat,
      });
    } else {
      byKey.set('connectivity', unavailableSignal(
        'connectivity',
        'Device heartbeat',
        'The last journey location heartbeat is stale.'
      ));
    }
  } else {
    byKey.set('connectivity', unavailableSignal(
      'connectivity',
      'Device heartbeat',
      'No journey location heartbeat has been received; connectivity cannot be confirmed.'
    ));
  }

  const recentGps = recentSamples.filter((sample) =>
    Number.isFinite(sample.lat) && Number.isFinite(sample.lng)
      && Number.isFinite(sample.accuracy) && sample.accuracy <= 500
      && sample.capturedAt instanceof Date && Number.isFinite(sample.capturedAt.getTime())
      && sample.capturedAt.getTime() <= now.getTime()
  );
  const movementFreshMs = envMinutes('SAFETY_MOVEMENT_FRESH_MINUTES', 3) * 60_000;
  if (recentGps.length >= 2 && latestSample
    && now.getTime() - latestSample.capturedAt.getTime() >= 0
    && now.getTime() - latestSample.capturedAt.getTime() <= movementFreshMs) {
    const last = recentGps[recentGps.length - 1];
    let firstStationary = last;
    for (let index = recentGps.length - 2; index >= 0; index -= 1) {
      const candidate = recentGps[index];
      if (distanceMeters(candidate, last) > envMinutes('SAFETY_STOP_RADIUS_METERS', 50)) break;
      firstStationary = candidate;
    }
    const stoppedMs = Math.max(0, last.capturedAt.getTime() - firstStationary.capturedAt.getTime());
    const stopStartMs = envMinutes('SAFETY_STOP_CONCERN_MINUTES', 15) * 60_000;
    const fullStopMs = envMinutes('SAFETY_STOP_MAX_CONCERN_MINUTES', 30) * 60_000;
    const movementConcern = concernFromStationaryDuration(stoppedMs, stopStartMs, fullStopMs);
    byKey.set('movement', {
      key: 'movement',
      label: 'Movement',
      available: true,
      concern: movementConcern,
      status: movementConcern > 0 ? 'prolonged stop signal' : 'movement data available',
      reason: movementConcern > 0
        ? `Recent reliable GPS samples show less than ${Math.round(envMinutes('SAFETY_STOP_RADIUS_METERS', 50))} m movement for ${Math.floor(stoppedMs / 60_000)} minute(s).`
        : 'Recent GPS samples do not indicate a prolonged stop.',
      observedAt: firstStationary.capturedAt,
    });
  } else {
    byKey.set('movement', unavailableSignal(
      'movement',
      'Movement',
      'Insufficient recent, accurate location samples to assess movement.'
    ));
  }

  return SIGNALS.map(({ key }) => byKey.get(key) as ISafetySignal);
};

const buildStateKey = (
  journeyStatus: string,
  score: number | null,
  band: string,
  confidence: number,
  signals: ISafetySignal[]
): string => JSON.stringify({
  journeyStatus,
  score,
  band,
  confidence,
  signals: signals.map(({ key, available, concern, status }) => ({
    key,
    available,
    concern: concern === null ? null : Math.round(concern),
    status,
  })),
});

const isDuplicateKeyError = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;

const persistDetectionEvents = async (
  journey: IJourney,
  signals: ISafetySignal[],
  now: Date
): Promise<void> => {
  const configuredThresholds = getConcernThresholds();
  const thresholds: Array<{ concern: number; level: 'moderate' | 'high' | 'critical' }> = [
    { concern: configuredThresholds.moderate, level: 'moderate' },
    { concern: configuredThresholds.high, level: 'high' },
    { concern: configuredThresholds.critical, level: 'critical' },
  ];

  for (const signal of signals) {
    if (!signal.available || signal.concern === null) continue;
    for (const threshold of thresholds) {
      if (signal.concern < threshold.concern) continue;
      const anchor = signal.observedAt?.getTime() ?? now.getTime();
      const eventKey = `${journey._id}:${signal.key}:${threshold.level}:${anchor}`;
      try {
        await SafetyDetectionEvent.updateOne(
          { eventKey },
          {
            $setOnInsert: {
              eventKey,
              owner: journey.owner,
              journey: journey._id,
              signal: signal.key,
              level: threshold.level,
              concern: Math.round(signal.concern),
              message: signal.reason,
              detectedAt: now,
            },
          },
          { upsert: true }
        );
      } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
      }
    }
  }
};

export interface JourneyAssessment {
  journeyId: string;
  journeyStatus: string;
  score: number | null;
  band: string;
  confidence: number;
  weights: ReturnType<typeof getSafetyWeights>;
  signals: ISafetySignal[];
  reasons: string[];
  evaluatedAt: Date;
  lastHeartbeatAt?: Date;
}

export const assessJourney = async (
  journey: IJourney,
  now = new Date(),
  persist = true
): Promise<JourneyAssessment> => {
  const signals = await buildSignals(journey, now);
  const weights = getSafetyWeights();
  const { score, confidence, band } = scoreSignals(signals, weights);
  const reasons = signals.filter((signal) => !signal.available || (signal.concern ?? 0) > 0)
    .map((signal) => `${signal.label}: ${signal.reason}`);

  if (persist) {
    await persistDetectionEvents(journey, signals, now);
    const stateKey = buildStateKey(journey.status, score, band, confidence, signals);
    const previous = await SafetyAssessment.findOne({
      owner: journey.owner,
      journey: journey._id,
    }).sort({ evaluatedAt: -1 }).select('stateKey evaluatedAt');
    const minimumSnapshotMs = envMinutes('SAFETY_ASSESSMENT_INTERVAL_MINUTES', 15) * 60_000;
    const changed = !previous || previous.stateKey !== stateKey;
    const due = !previous || now.getTime() - previous.evaluatedAt.getTime() >= minimumSnapshotMs;

    if (changed || due) {
      const stateHash = crypto.createHash('sha256').update(stateKey).digest('hex');
      const assessmentKey = `${journey._id}:${Math.floor(now.getTime() / 60_000)}:${stateHash}`;
      try {
        await SafetyAssessment.create({
          assessmentKey,
          owner: journey.owner,
          journey: journey._id,
          journeyStatus: journey.status,
          score,
          band,
          confidence,
          weights,
          signals,
          reasons,
          evaluatedAt: now,
          stateKey,
        });
      } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
      }
    }
  }

  return {
    journeyId: journey._id.toString(),
    journeyStatus: journey.status,
    score,
    band,
    confidence,
    weights,
    signals,
    reasons,
    evaluatedAt: now,
    lastHeartbeatAt: journey.latestLocationTime,
  };
};

export const monitorActiveJourneys = async (): Promise<void> => {
  const journeys = await Journey.find({ status: 'active' });
  for (const journey of journeys) {
    try {
      const evaluatedAt = new Date();
      const assessment = await assessJourney(journey, evaluatedAt, true);
      if (assessment.band === 'critical') {
        await createSafetyIncident(journey, assessment, evaluatedAt);
      }
    } catch (error) {
      console.error(`[SafetyAnalytics] Assessment failed for journey ${journey._id}:`, error);
    }
  }
};

const createSafetyIncident = async (
  journey: IJourney,
  assessment: JourneyAssessment,
  detectedAt: Date
): Promise<void> => {
  const activeIncident = await Incident.findOne({
    owner: journey.owner,
    status: { $in: ['open', 'acknowledged'] },
  }).select('_id');
  if (activeIncident) return;

  const stateKey = buildStateKey(
    journey.status,
    assessment.score,
    assessment.band,
    assessment.confidence,
    assessment.signals
  );
  const sourceKey = crypto.createHash('sha256')
    .update(`${journey._id}:${stateKey}`)
    .digest('hex');
  const acknowledgementMinutes = envMinutes('SAFETY_INCIDENT_ACK_WINDOW_MINUTES', 2);

  try {
    await Incident.findOneAndUpdate(
      { sourceKey },
      {
        $setOnInsert: {
          owner: journey.owner,
          journey: journey._id,
          incidentType: 'safety_incident',
          source: 'safety',
          sourceKey,
          status: 'open',
          notes: assessment.reasons.join(' ').slice(0, 500),
          locationSnapshot: journey.latestLocation
            ? {
                lat: journey.latestLocation.lat,
                lng: journey.latestLocation.lng,
                accuracy: journey.latestLocationAccuracy,
                capturedAt: journey.latestLocationTime || detectedAt,
              }
            : undefined,
          acknowledgementDeadlineAt: new Date(detectedAt.getTime() + acknowledgementMinutes * 60_000),
          notificationStatus: {
            attempted: false,
            contactsNotified: 0,
            contactsFailed: 0,
          },
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
  }
};

const summarizeByDay = (
  records: Array<{ evaluatedAt: Date; score: number | null; confidence: number }>
): Array<{ date: string; score: number; confidence: number }> => {
  const points = new Map<string, { score: number; confidence: number }>();
  for (const record of records) {
    if (record.score === null) continue;
    const date = record.evaluatedAt.toISOString().slice(0, 10);
    const existing = points.get(date);
    if (!existing || record.score > existing.score) {
      points.set(date, { score: record.score, confidence: record.confidence });
    }
  }
  return [...points.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([date, value]) => ({ date, ...value }));
};

export const getAnalyticsOverview = async (owner: mongoose.Types.ObjectId) => {
  const now = new Date();
  const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const recentAlertSince = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const activeJourneys = await Journey.find({ owner, status: 'active' }).sort({ startTime: 1 });
  const assessments = await Promise.all(activeJourneys.map((journey) => assessJourney(journey, now, true)));
  const overall = assessments.filter((item) => item.score !== null)
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1))[0] ?? null;

  const [assessmentHistory, events, incidents, openIncidentCount, recentAlertCount, notificationLogs, completedJourneys, checkIns, detectionDaily] =
    await Promise.all([
      SafetyAssessment.find({ owner, evaluatedAt: { $gte: since } })
        .sort({ evaluatedAt: -1 }).limit(1000).select('evaluatedAt score confidence'),
      SafetyDetectionEvent.find({ owner, detectedAt: { $gte: since } })
        .sort({ detectedAt: -1 }).limit(50)
        .select('journey signal level concern message detectedAt'),
      Incident.find({ owner }).sort({ createdAt: -1 }).limit(10)
        .select('journey incidentType status createdAt resolutionTime notificationStatus'),
      Incident.countDocuments({ owner, status: { $in: ['open', 'acknowledged'] } }),
      Incident.countDocuments({ owner, createdAt: { $gte: recentAlertSince } }),
      NotificationLog.find({ owner }).sort({ attemptTime: -1 }).limit(10)
        .select('relatedIncident relatedJourney notificationType channel status attemptTime'),
      Journey.find({ owner, status: 'completed', actualCompletion: { $gte: since } })
        .sort({ actualCompletion: 1 }).limit(20)
        .select('destination startTime expectedArrival actualCompletion'),
      CheckIn.find({ owner, checkInTime: { $gte: since } }).sort({ checkInTime: -1 }).limit(20)
        .select('journey status checkInTime'),
      SafetyDetectionEvent.aggregate([
        { $match: { owner, detectedAt: { $gte: since } } },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$detectedAt' } }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
    ]);

  const timeline = [
    ...events.map((event) => ({
      id: `detection-${event._id}`,
      kind: 'detection' as const,
      title: `${event.level} ${event.signal} concern`,
      detail: event.message,
      journeyId: event.journey.toString(),
      at: event.detectedAt,
    })),
    ...incidents.map((incident) => ({
      id: `incident-${incident._id}`,
      kind: 'incident' as const,
      title: `${incident.incidentType} incident · ${incident.status}`,
      detail: `${incident.notificationStatus.contactsNotified} contact(s) notified, ${incident.notificationStatus.contactsFailed} failed`,
      journeyId: incident.journey?.toString(),
      at: incident.createdAt,
    })),
    ...checkIns.map((checkIn) => ({
      id: `checkin-${checkIn._id}`,
      kind: 'checkIn' as const,
      title: 'Journey check-in',
      detail: `Check-in recorded (${checkIn.status}).`,
      journeyId: checkIn.journey.toString(),
      at: checkIn.checkInTime,
    })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 30);

  return {
    evaluatedAt: now,
    overall: overall
      ? { score: overall.score, band: overall.band, confidence: overall.confidence, journeyId: overall.journeyId }
      : null,
    activeJourneys: assessments,
    openIncidentCount,
    recentAlertCount,
    scoreTrend: summarizeByDay(assessmentHistory),
    detectionEvents: events.map((event) => ({
      id: event._id.toString(),
      journeyId: event.journey.toString(),
      signal: event.signal,
      level: event.level,
      concern: event.concern,
      message: event.message,
      detectedAt: event.detectedAt,
    })),
    detectionTrend: detectionDaily.map((point) => ({ date: point._id, count: point.count })),
    journeyDurations: completedJourneys.map((journey) => ({
      journeyId: journey._id.toString(),
      destination: journey.destination.label,
      plannedMinutes: journey.startTime && journey.expectedArrival
        ? Math.max(0, Math.round((journey.expectedArrival.getTime() - journey.startTime.getTime()) / 60_000))
        : null,
      actualMinutes: journey.startTime && journey.actualCompletion
        ? Math.max(0, Math.round((journey.actualCompletion.getTime() - journey.startTime.getTime()) / 60_000))
        : null,
    })),
    timeline,
    incidents: incidents.map((incident) => ({
      id: incident._id.toString(),
      journeyId: incident.journey?.toString(),
      incidentType: incident.incidentType,
      status: incident.status,
      createdAt: incident.createdAt,
      resolutionTime: incident.resolutionTime,
      notificationStatus: incident.notificationStatus,
    })),
    notifications: notificationLogs.map((log) => ({
      id: log._id.toString(),
      incidentId: log.relatedIncident?.toString(),
      journeyId: log.relatedJourney?.toString(),
      type: log.notificationType,
      channel: log.channel,
      status: log.status,
      attemptTime: log.attemptTime,
    })),
  };
};

export const getJourneyAnalytics = async (owner: mongoose.Types.ObjectId, journeyId: string) => {
  if (!mongoose.Types.ObjectId.isValid(journeyId)) return null;
  const journey = await Journey.findOne({ _id: journeyId, owner });
  if (!journey) return null;
  const [assessment, history, events] = await Promise.all([
    assessJourney(
      journey,
      journey.status === 'active' ? new Date() : journey.actualCompletion ?? journey.updatedAt,
      journey.status === 'active'
    ),
    SafetyAssessment.find({ owner, journey: journey._id }).sort({ evaluatedAt: 1 }).limit(1000)
      .select('score band confidence signals reasons evaluatedAt journeyStatus'),
    SafetyDetectionEvent.find({ owner, journey: journey._id }).sort({ detectedAt: -1 }).limit(50)
      .select('signal level concern message detectedAt'),
  ]);
  return {
    assessment,
    history,
    events,
  };
};

export const getScoreTrend = async (
  owner: mongoose.Types.ObjectId,
  days: number,
  journeyId?: string
) => {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const filter: Record<string, unknown> = { owner, evaluatedAt: { $gte: since } };
  if (journeyId) {
    if (!mongoose.Types.ObjectId.isValid(journeyId)) return null;
    const journey = await Journey.findOne({ _id: journeyId, owner }).select('_id');
    if (!journey) return null;
    filter.journey = journey._id;
  }
  const records = await SafetyAssessment.find(filter)
    .sort({ evaluatedAt: -1 }).limit(2000).select('evaluatedAt score confidence journey journeyStatus');
  return records.reverse().map((record) => ({
    journeyId: record.journey.toString(),
    journeyStatus: record.journeyStatus,
    score: record.score,
    confidence: record.confidence,
    evaluatedAt: record.evaluatedAt,
  }));
};

export const getDetectionHistory = async (
  owner: mongoose.Types.ObjectId,
  journeyId: string | undefined,
  limit: number
) => {
  const filter: Record<string, unknown> = { owner };
  if (journeyId) {
    if (!mongoose.Types.ObjectId.isValid(journeyId)) return null;
    const journey = await Journey.findOne({ _id: journeyId, owner }).select('_id');
    if (!journey) return null;
    filter.journey = journey._id;
  }
  return SafetyDetectionEvent.find(filter).sort({ detectedAt: -1 }).limit(limit)
    .select('journey signal level concern message detectedAt');
};

export const getIncidentAnalytics = async (owner: mongoose.Types.ObjectId) => {
  const [incidents, notifications] = await Promise.all([
    Incident.find({ owner }).sort({ createdAt: -1 }).limit(50)
      .select('journey incidentType status createdAt resolutionTime notificationStatus'),
    NotificationLog.find({ owner }).sort({ attemptTime: -1 }).limit(50)
      .select('relatedIncident relatedJourney notificationType channel status attemptTime'),
  ]);
  return {
    incidents,
    notifications: notifications.map((log) => ({
      id: log._id.toString(),
      incidentId: log.relatedIncident?.toString(),
      journeyId: log.relatedJourney?.toString(),
      type: log.notificationType,
      channel: log.channel,
      status: log.status,
      attemptTime: log.attemptTime,
    })),
  };
};

export const persistFinalJourneyAssessment = async (journey: IJourney): Promise<void> => {
  try {
    await assessJourney(journey, new Date(), true);
  } catch (error) {
    console.error(`[SafetyAnalytics] Could not persist final assessment for journey ${journey._id}:`, error);
  }
};
