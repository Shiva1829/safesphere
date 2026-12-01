import { ISafetySignal, SafetySignalKey } from '../models/SafetyAssessment';

export type SafetyWeights = Record<SafetySignalKey, number>;
export type ConcernBand = 'low' | 'moderate' | 'high' | 'critical' | 'unavailable';

export const DEFAULT_SAFETY_WEIGHTS: SafetyWeights = {
  checkIn: 30,
  eta: 25,
  gps: 20,
  movement: 15,
  connectivity: 10,
};

const configuredWeight = (name: string, fallback: number): number => {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const getSafetyWeights = (): SafetyWeights => {
  const weights: SafetyWeights = {
    checkIn: configuredWeight('SAFETY_WEIGHT_CHECKIN', DEFAULT_SAFETY_WEIGHTS.checkIn),
    eta: configuredWeight('SAFETY_WEIGHT_ETA', DEFAULT_SAFETY_WEIGHTS.eta),
    gps: configuredWeight('SAFETY_WEIGHT_GPS', DEFAULT_SAFETY_WEIGHTS.gps),
    movement: configuredWeight('SAFETY_WEIGHT_MOVEMENT', DEFAULT_SAFETY_WEIGHTS.movement),
    connectivity: configuredWeight('SAFETY_WEIGHT_CONNECTIVITY', DEFAULT_SAFETY_WEIGHTS.connectivity),
  };
  const total = Object.values(weights).reduce((sum, weight) => sum + weight, 0);
  return Object.fromEntries(
    Object.entries(weights).map(([key, weight]) => [key, weight / total * 100])
  ) as SafetyWeights;
};

export const getConcernThresholds = (): { moderate: number; high: number; critical: number } => {
  const moderate = configuredWeight('SAFETY_MODERATE_THRESHOLD', 25);
  const high = configuredWeight('SAFETY_HIGH_THRESHOLD', 50);
  const critical = configuredWeight('SAFETY_CRITICAL_THRESHOLD', 75);
  const validThresholds = moderate < high && high < critical && critical <= 100;
  return validThresholds ? { moderate, high, critical } : { moderate: 25, high: 50, critical: 75 };
};

export const getConcernBand = (score: number | null): ConcernBand => {
  if (score === null || !Number.isFinite(score)) return 'unavailable';
  const thresholds = getConcernThresholds();
  if (score >= thresholds.critical) return 'critical';
  if (score >= thresholds.high) return 'high';
  if (score >= thresholds.moderate) return 'moderate';
  return 'low';
};

export const concernFromElapsed = (elapsedMs: number, intervalMs: number, graceMs: number): number =>
  Math.max(0, Math.min(100, (elapsedMs - intervalMs) / Math.max(1, graceMs) * 100));

export const concernFromDelay = (delayMs: number, concernWindowMs: number): number =>
  Math.max(0, Math.min(100, delayMs / Math.max(1, concernWindowMs) * 100));

export const concernFromGpsAccuracy = (accuracyMeters: number): number =>
  Math.max(0, Math.min(100, (accuracyMeters - 25) / 225 * 100));

export const concernFromHeartbeatAge = (ageMs: number, freshMs: number, lostMs: number): number =>
  Math.max(0, Math.min(100, (ageMs - freshMs) / Math.max(1, lostMs - freshMs) * 100));

export const concernFromStationaryDuration = (
  stoppedMs: number,
  concernAfterMs: number,
  fullConcernAfterMs: number
): number => Math.max(
  0,
  Math.min(100, (stoppedMs - concernAfterMs) / Math.max(1, fullConcernAfterMs - concernAfterMs) * 100)
);

export const scoreSignals = (
  signals: ISafetySignal[],
  weights: SafetyWeights
): { score: number | null; confidence: number; band: ConcernBand } => {
  const available = signals.filter(
    (signal) => signal.available && signal.concern !== null && Number.isFinite(signal.concern)
  );
  const totalWeight = Object.values(weights).reduce((sum, weight) => sum + weight, 0);
  const availableWeight = available.reduce((sum, signal) => sum + weights[signal.key], 0);
  const confidence = totalWeight > 0 ? Math.round(availableWeight / totalWeight * 100) : 0;
  if (available.length === 0) return { score: null, confidence, band: 'unavailable' };

  const weightedConcern = available.reduce(
    (sum, signal) => sum + Math.max(0, Math.min(100, signal.concern as number)) * weights[signal.key],
    0
  );
  const score = Math.round(weightedConcern / availableWeight);
  return { score, confidence, band: getConcernBand(score) };
};
