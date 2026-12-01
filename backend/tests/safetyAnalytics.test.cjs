const test = require('node:test');
const assert = require('node:assert/strict');
const CheckIn = require('../dist/models/CheckIn').default;
const Incident = require('../dist/models/Incident').default;
const Journey = require('../dist/models/Journey').default;
const JourneyLocationSample = require('../dist/models/JourneyLocationSample').default;
const NotificationLog = require('../dist/models/NotificationLog').default;
const SafetyAssessment = require('../dist/models/SafetyAssessment').default;
const SafetyDetectionEvent = require('../dist/models/SafetyDetectionEvent').default;
const {
  assessJourney,
  getAnalyticsOverview,
  monitorActiveJourneys,
} = require('../dist/services/safetyAnalytics');

const query = (value) => ({
  sort() { return this; },
  limit() { return this; },
  select() { return this; },
  then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); },
});

const withStubs = async (stubs, callback) => {
  const originals = stubs.map(([model, method, implementation]) => {
    const original = model[method];
    model[method] = implementation;
    return [model, method, original];
  });

  try {
    return await callback();
  } finally {
    for (const [model, method, original] of originals) {
      model[method] = original;
    }
  }
};

const assessWithData = (journey, now, checkIn, samples = []) => withStubs([
  [CheckIn, 'findOne', () => query(checkIn)],
  [JourneyLocationSample, 'find', () => query(samples)],
], () => assessJourney(journey, now, false));

const makeJourney = (now, overrides = {}) => ({
  _id: { toString: () => 'journey-id' },
  owner: { toString: () => 'owner-id' },
  status: 'active',
  startTime: new Date(now.getTime() - 60 * 60_000),
  createdAt: new Date(now.getTime() - 60 * 60_000),
  checkInConfig: { intervalMinutes: 30, gracePeriodMinutes: 10 },
  ...overrides,
});

test('an active journey without an actual check-in leaves that signal unavailable', async () => {
  const now = new Date('2026-11-01T10:00:00.000Z');
  const assessment = await assessWithData(makeJourney(now), now, null);
  const checkIn = assessment.signals.find((signal) => signal.key === 'checkIn');

  assert.equal(checkIn.available, false);
  assert.equal(checkIn.concern, null);
  assert.equal(assessment.score, null);
  assert.equal(assessment.confidence, 0);
});

test('an active journey with a real check-in counts that signal as available', async () => {
  const now = new Date('2026-11-01T10:00:00.000Z');
  const assessment = await assessWithData(makeJourney(now), now, {
    checkInTime: new Date(now.getTime() - 60_000),
    status: 'on_time',
  });
  const checkIn = assessment.signals.find((signal) => signal.key === 'checkIn');

  assert.equal(checkIn.available, true);
  assert.equal(checkIn.concern, 0);
  assert.equal(assessment.confidence, Math.round(assessment.weights.checkIn));
});

test('missing GPS is unavailable and does not create concern', async () => {
  const now = new Date('2026-11-01T10:00:00.000Z');
  const assessment = await assessWithData(makeJourney(now), now, null);
  const gps = assessment.signals.find((signal) => signal.key === 'gps');

  assert.equal(gps.available, false);
  assert.equal(gps.concern, null);
});

test('a stale heartbeat is excluded from assessment coverage and concern scoring', async () => {
  const now = new Date('2026-11-01T10:00:00.000Z');
  const journey = makeJourney(now, {
    latestLocationTime: new Date(now.getTime() - 11 * 60_000),
  });
  const assessment = await assessWithData(journey, now, null);
  const heartbeat = assessment.signals.find((signal) => signal.key === 'connectivity');

  assert.equal(heartbeat.available, false);
  assert.equal(heartbeat.concern, null);
  assert.equal(assessment.score, null);
});

test('all unavailable signals produce no risk score and zero weighted coverage', async () => {
  const now = new Date('2026-11-01T10:00:00.000Z');
  const assessment = await assessWithData(makeJourney(now), now, null);

  assert.ok(assessment.signals.every((signal) => !signal.available));
  assert.equal(assessment.score, null);
  assert.equal(assessment.confidence, 0);
  assert.equal(assessment.band, 'unavailable');
});

test('an active journey with all valid signals derives full weighted coverage', async () => {
  const now = new Date('2026-11-01T10:00:00.000Z');
  const journey = makeJourney(now, {
    expectedArrival: new Date(now.getTime() + 10 * 60_000),
    latestLocationTime: new Date(now.getTime() - 30_000),
  });
  const checkIn = { checkInTime: new Date(now.getTime() - 60_000), status: 'on_time' };
  const samples = [
    { lat: 10, lng: 10, accuracy: 10, capturedAt: new Date(now.getTime() - 60_000) },
    { lat: 10.002, lng: 10, accuracy: 10, capturedAt: new Date(now.getTime() - 30_000) },
  ];
  const assessment = await assessWithData(journey, now, checkIn, samples);
  const totalWeight = Object.values(assessment.weights).reduce((sum, weight) => sum + weight, 0);

  assert.ok(assessment.signals.every((signal) => signal.available));
  assert.equal(assessment.confidence, Math.round(totalWeight));
});

test('no active journeys produce no overall assessment', async () => {
  const emptyQuery = () => query([]);
  const assessmentMethods = [
    [Journey, 'find', emptyQuery],
    [SafetyAssessment, 'find', emptyQuery],
    [SafetyDetectionEvent, 'find', emptyQuery],
    [SafetyDetectionEvent, 'aggregate', async () => []],
    [Incident, 'find', emptyQuery],
    [Incident, 'countDocuments', async () => 0],
    [NotificationLog, 'find', emptyQuery],
    [CheckIn, 'find', emptyQuery],
  ];

  const overview = await withStubs(assessmentMethods, () =>
    getAnalyticsOverview({ toString: () => 'owner-id' })
  );

  assert.deepEqual(overview.activeJourneys, []);
  assert.equal(overview.overall, null);
});

test('a critical journey assessment creates a SafetyIncident with a two-minute acknowledgement deadline', async () => {
  const now = new Date();
  const journey = makeJourney(now, {
    checkInConfig: { intervalMinutes: 5, gracePeriodMinutes: 1 },
    expectedArrival: new Date(now.getTime() - 60 * 60_000),
    latestLocation: { lat: 10, lng: 10 },
    latestLocationAccuracy: 250,
    latestLocationTime: new Date(now.getTime() - 9 * 60_000),
  });
  const samples = [
    { lat: 10, lng: 10, accuracy: 250, capturedAt: new Date(now.getTime() - 31 * 60_000) },
    { lat: 10, lng: 10, accuracy: 250, capturedAt: new Date(now.getTime() - 60_000) },
  ];
  let createdIncident;
  const assessmentStubs = [
    [Journey, 'find', () => query([journey])],
    [CheckIn, 'findOne', () => query({
      checkInTime: new Date(now.getTime() - 60 * 60_000),
      status: 'on_time',
    })],
    [JourneyLocationSample, 'find', () => query(samples)],
    [SafetyDetectionEvent, 'updateOne', async () => ({ modifiedCount: 1 })],
    [SafetyAssessment, 'findOne', () => query(null)],
    [SafetyAssessment, 'create', async (value) => value],
    [Incident, 'findOne', () => query(null)],
    [Incident, 'findOneAndUpdate', async (_filter, update) => {
      createdIncident = update.$setOnInsert;
      return createdIncident;
    }],
  ];
  const before = Date.now();

  await withStubs(assessmentStubs, () => monitorActiveJourneys());

  assert.equal(createdIncident.incidentType, 'safety_incident');
  assert.equal(createdIncident.source, 'safety');
  assert.equal(createdIncident.status, 'open');
  assert.ok(createdIncident.acknowledgementDeadlineAt.getTime() >= before + 120_000);
  assert.ok(createdIncident.acknowledgementDeadlineAt.getTime() <= Date.now() + 120_000);
});
