const test = require('node:test');
const assert = require('node:assert/strict');
const {
  concernFromDelay,
  concernFromElapsed,
  concernFromGpsAccuracy,
  concernFromHeartbeatAge,
  concernFromStationaryDuration,
  getConcernBand,
  scoreSignals,
} = require('../dist/services/safetyScoring');

const weights = {
  checkIn: 30,
  eta: 25,
  gps: 20,
  movement: 15,
  connectivity: 10,
};

const signal = (key, concern) => ({
  key,
  label: key,
  available: true,
  concern,
  status: 'test',
  reason: 'test signal',
});

test('scores only available valid signals and calculates confidence from their configured weights', () => {
  const result = scoreSignals([
    signal('checkIn', 100),
    signal('eta', 0),
    { key: 'gps', label: 'gps', available: false, concern: null, status: 'unavailable', reason: 'missing' },
    { key: 'movement', label: 'movement', available: false, concern: null, status: 'unavailable', reason: 'missing' },
    { key: 'connectivity', label: 'connectivity', available: false, concern: null, status: 'unavailable', reason: 'missing' },
  ], weights);

  assert.equal(result.score, 55);
  assert.equal(result.confidence, 55);
  assert.equal(result.band, 'high');
});

test('full confidence is derived from complete signal-weight coverage', () => {
  const result = scoreSignals([
    signal('checkIn', 0),
    signal('eta', 0),
    signal('gps', 0),
    signal('movement', 0),
    signal('connectivity', 0),
  ], weights);

  assert.equal(result.confidence, Math.round(
    Object.values(weights).reduce((sum, weight) => sum + weight, 0)
  ));
});

test('returns unavailable instead of an artificial zero when no signal is valid', () => {
  const result = scoreSignals([
    { key: 'checkIn', label: 'check-in', available: false, concern: null, status: 'unavailable', reason: 'missing' },
  ], weights);

  assert.equal(result.score, null);
  assert.equal(result.confidence, 0);
  assert.equal(result.band, 'unavailable');
});

test('uses the configured concern band boundaries', () => {
  const original = {
    moderate: process.env.SAFETY_MODERATE_THRESHOLD,
    high: process.env.SAFETY_HIGH_THRESHOLD,
    critical: process.env.SAFETY_CRITICAL_THRESHOLD,
  };
  delete process.env.SAFETY_MODERATE_THRESHOLD;
  delete process.env.SAFETY_HIGH_THRESHOLD;
  delete process.env.SAFETY_CRITICAL_THRESHOLD;
  assert.equal(getConcernBand(0), 'low');
  assert.equal(getConcernBand(24), 'low');
  assert.equal(getConcernBand(25), 'moderate');
  assert.equal(getConcernBand(50), 'high');
  assert.equal(getConcernBand(75), 'critical');
  assert.equal(getConcernBand(null), 'unavailable');

  process.env.SAFETY_MODERATE_THRESHOLD = '20';
  process.env.SAFETY_HIGH_THRESHOLD = '60';
  process.env.SAFETY_CRITICAL_THRESHOLD = '90';
  assert.equal(getConcernBand(20), 'moderate');
  assert.equal(getConcernBand(60), 'high');
  assert.equal(getConcernBand(90), 'critical');
  if (original.moderate === undefined) delete process.env.SAFETY_MODERATE_THRESHOLD;
  else process.env.SAFETY_MODERATE_THRESHOLD = original.moderate;
  if (original.high === undefined) delete process.env.SAFETY_HIGH_THRESHOLD;
  else process.env.SAFETY_HIGH_THRESHOLD = original.high;
  if (original.critical === undefined) delete process.env.SAFETY_CRITICAL_THRESHOLD;
  else process.env.SAFETY_CRITICAL_THRESHOLD = original.critical;
});

test('normal and missed check-in timing produces bounded concern signals', () => {
  assert.equal(concernFromElapsed(10 * 60_000, 30 * 60_000, 5 * 60_000), 0);
  assert.equal(concernFromElapsed(32.5 * 60_000, 30 * 60_000, 5 * 60_000), 50);
  assert.equal(concernFromElapsed(40 * 60_000, 30 * 60_000, 5 * 60_000), 100);
});

test('ETA delay, GPS loss, GPS quality, and prolonged stops are normalized', () => {
  assert.equal(concernFromDelay(0, 30 * 60_000), 0);
  assert.equal(concernFromDelay(15 * 60_000, 30 * 60_000), 50);
  assert.equal(concernFromGpsAccuracy(25), 0);
  assert.equal(concernFromGpsAccuracy(250), 100);
  assert.equal(concernFromHeartbeatAge(60_000, 2 * 60_000, 10 * 60_000), 0);
  assert.equal(concernFromHeartbeatAge(6 * 60_000, 2 * 60_000, 10 * 60_000), 50);
  assert.equal(concernFromStationaryDuration(22.5 * 60_000, 15 * 60_000, 30 * 60_000), 50);
});
