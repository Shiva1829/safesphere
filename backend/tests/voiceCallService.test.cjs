const test = require('node:test');
const assert = require('node:assert/strict');
const Incident = require('../dist/models/Incident').default;
const NotificationLog = require('../dist/models/NotificationLog').default;
const TrustedContact = require('../dist/models/TrustedContact').default;
const User = require('../dist/models/User').default;
const VoiceCallCampaign = require('../dist/models/VoiceCallCampaign').default;
const {
  createExotelCallbackCustomField,
  createVoiceCallCampaign,
  handleExotelCallback,
  processPendingVoiceCallCampaigns,
  processVoiceCallCampaign,
  selectEligibleContacts,
} = require('../dist/services/voiceCallService');
const MockVoiceCallProvider = require('../dist/services/voiceCallProviders/MockVoiceCallProvider').default;
const ExotelConnectProvider = require('../dist/services/voiceCallProviders/ExotelConnectProvider').default;

const objectId = (value) => ({ toString: () => value });
const query = (value) => ({
  select() { return this; },
  sort() { return this; },
  limit() { return this; },
  then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); },
});

test('a pending manual SOS campaign is recovered after a backend restart', async () => {
  const incident = makeIncident({ voiceCallCampaignRequested: true });
  const fixture = {
    incident,
    pendingManualIncidents: [incident],
    contacts: [makeContact('1'.repeat(24), 1)],
    logs: [],
    pendingCampaigns: [],
  };
  process.env.VOICE_CALL_PROVIDER = 'mock';

  await withModelStubs(fixture, async () => {
    VoiceCallCampaign.find = () => query(fixture.campaign ? [fixture.campaign] : []);
    await processPendingVoiceCallCampaigns();
  });

  assert.equal(fixture.campaign.source, 'manual_sos');
  assert.equal(fixture.campaign.attempts[0].status, 'no-answer');
  assert.equal(fixture.logs.length, 1);
});

const makeContact = (id, priority, overrides = {}) => ({
  _id: objectId(id),
  owner: objectId('a'.repeat(24)),
  name: `Contact ${priority}`,
  phone: `+141555501${String(priority).padStart(2, '0')}`,
  priority,
  isActive: true,
  voiceCallConsent: true,
  createdAt: new Date(priority),
  ...overrides,
});

const makeIncident = (overrides = {}) => ({
  _id: objectId('b'.repeat(24)),
  owner: objectId('a'.repeat(24)),
  status: 'open',
  source: 'manual',
  incidentType: 'sos',
  ...overrides,
});

const makeCampaign = ({ source = 'manual_sos', provider = 'mock', statuses = ['queued'] } = {}) => ({
  _id: objectId('c'.repeat(24)),
  incident: objectId('b'.repeat(24)),
  owner: objectId('a'.repeat(24)),
  source,
  provider,
  status: 'pending',
  initiatorPhone: '+14155550000',
  acknowledgementDeadlineAt: source === 'automatic_safety' ? new Date(Date.now() - 1_000) : undefined,
  attempts: statuses.map((status, index) => ({
    _id: objectId((index + 1).toString(16).padStart(24, '0')),
    contact: objectId((index + 11).toString(16).padStart(24, '0')),
    contactName: `Contact ${index + 1}`,
    phone: `+141555501${String(index + 1).padStart(2, '0')}`,
    priority: index + 1,
    status,
    ...(status !== 'queued' ? { providerCallId: `call-${index + 1}` } : {}),
  })),
});

const applySet = (document, queryFilter, update, options = {}) => {
  const set = update.$set || {};
  const matchedAttempt = queryFilter.attempts?.$elemMatch
    ? document.attempts.find((attempt) => {
        const condition = queryFilter.attempts.$elemMatch;
        if (String(attempt._id) !== String(condition._id)) return false;
        if (typeof condition.status === 'string' && attempt.status !== condition.status) return false;
        if (condition.status?.$in && !condition.status.$in.includes(attempt.status)) return false;
        if (condition.callbackEventFingerprints?.$ne
          && attempt.callbackEventFingerprints?.includes(condition.callbackEventFingerprints.$ne)) return false;
        if (condition['pendingCallbackEvents.fingerprint']?.$ne
          && attempt.pendingCallbackEvents?.some(
            (event) => event.fingerprint === condition['pendingCallbackEvents.fingerprint'].$ne
          )) return false;
        if (condition.providerCallId?.$exists === false && attempt.providerCallId) return false;
        if (condition.$or && !condition.$or.some((candidate) =>
          candidate.providerCallId === attempt.providerCallId
          || (candidate.providerCallId?.$exists === false && !attempt.providerCallId)
        )) return false;
        return true;
      })
    : queryFilter['attempts._id']
      ? document.attempts.find((attempt) => String(attempt._id) === String(queryFilter['attempts._id']))
      : null;

  for (const [path, value] of Object.entries(set)) {
    if (path.startsWith('attempts.$.')) {
      if (matchedAttempt) matchedAttempt[path.slice('attempts.$.'.length)] = value;
    } else if (path.startsWith('attempts.$[')) {
      const field = path.slice(path.indexOf('].') + 2);
      const filter = options.arrayFilters?.[0] || {};
      const status = filter['queued.status'];
      for (const attempt of document.attempts) {
        if (!status || attempt.status === status) attempt[field] = value;
      }
    } else {
      document[path] = value;
    }
  }
  const addToSet = update.$addToSet || {};
  for (const [path, value] of Object.entries(addToSet)) {
    if (path.startsWith('attempts.$.')) {
      if (matchedAttempt) {
        const field = path.slice('attempts.$.'.length);
        matchedAttempt[field] ||= [];
        if (!matchedAttempt[field].some((entry) => JSON.stringify(entry) === JSON.stringify(value))) {
          matchedAttempt[field].push(value);
        }
      }
    } else if (path.startsWith('attempts.$[')) {
      const field = path.slice(path.indexOf('].') + 2);
      const filter = options.arrayFilters?.[0] || {};
      const status = filter['queued.status'];
      for (const attempt of document.attempts) {
        if (!status || attempt.status === status) {
          attempt[field] ||= [];
          if (!attempt[field].some((entry) => JSON.stringify(entry) === JSON.stringify(value))) {
            attempt[field].push(value);
          }
        }
      }
    }
  }
  const pull = update.$pull || {};
  for (const [path, condition] of Object.entries(pull)) {
    if (path.startsWith('attempts.$.') && matchedAttempt) {
      const field = path.slice('attempts.$.'.length);
      matchedAttempt[field] = (matchedAttempt[field] || []).filter(
        (entry) => entry.fingerprint !== condition.fingerprint
      );
    } else if (path.startsWith('attempts.$[')) {
      const field = path.slice(path.indexOf('].') + 2);
      const filter = options.arrayFilters?.[0] || {};
      const status = filter['queued.status'];
      for (const attempt of document.attempts) {
        if (!status || attempt.status === status) {
          attempt[field] = (attempt[field] || []).filter(
            (entry) => entry.fingerprint !== condition.fingerprint
          );
        }
      }
    }
  }
  if (queryFilter.attempts?.$elemMatch) return { modifiedCount: matchedAttempt ? 1 : 0 };
  return matchedAttempt || Object.keys(set).some((key) => !key.startsWith('attempts.$'))
    ? { modifiedCount: 1 }
    : { modifiedCount: 0 };
};

const withModelStubs = async (fixture, callback) => {
  const contacts = fixture.contacts || [];
  const originals = [
    [Incident, 'findById', Incident.findById],
    [Incident, 'findOne', Incident.findOne],
    [Incident, 'find', Incident.find],
    [TrustedContact, 'find', TrustedContact.find],
    [TrustedContact, 'findOne', TrustedContact.findOne],
    [User, 'findById', User.findById],
    [VoiceCallCampaign, 'findById', VoiceCallCampaign.findById],
    [VoiceCallCampaign, 'findOneAndUpdate', VoiceCallCampaign.findOneAndUpdate],
    [VoiceCallCampaign, 'find', VoiceCallCampaign.find],
    [VoiceCallCampaign, 'updateOne', VoiceCallCampaign.updateOne],
    [NotificationLog, 'create', NotificationLog.create],
    [NotificationLog, 'updateOne', NotificationLog.updateOne],
  ];

  Incident.findById = () => query(fixture.incident);
  Incident.findOne = (filter) => {
    if (filter?._id && !filter._id.$ne) {
      return query(fixture.incident.status === 'open' ? fixture.incident : null);
    }
    return query(null);
  };
  Incident.find = (filter) => query(
    filter?.source === 'safety'
      ? fixture.dueIncidents || []
      : filter?.voiceCallCampaignRequested
        ? fixture.pendingManualIncidents || []
        : []
  );
  TrustedContact.find = () => query(contacts);
  TrustedContact.findOne = (filter) => query(
    contacts.find((contact) =>
      String(contact._id) === String(filter._id)
      && contact.isActive === filter.isActive
      && contact.voiceCallConsent === filter.voiceCallConsent
    ) || null
  );
  User.findById = () => query(fixture.user || { phone: '+14155550000' });
  VoiceCallCampaign.findById = (id) => query(
    fixture.campaign && String(fixture.campaign._id) === String(id) ? fixture.campaign : null
  );
  VoiceCallCampaign.findOneAndUpdate = (_filter, update) => {
    const data = update.$setOnInsert;
    fixture.campaign = {
      ...data,
      _id: objectId('c'.repeat(24)),
      attempts: (data.attempts || []).map((attempt, index) => ({
        ...attempt,
        _id: objectId((index + 1).toString(16).padStart(24, '0')),
      })),
    };
    return query(fixture.campaign);
  };
  VoiceCallCampaign.find = () => query(fixture.pendingCampaigns || []);
  VoiceCallCampaign.updateOne = (filter, update, options) => {
    if (!fixture.campaign) return Promise.resolve({ modifiedCount: 0 });
    const result = applySet(fixture.campaign, filter, update, options);
    return Promise.resolve(result);
  };
  NotificationLog.create = async (data) => {
    const log = { ...data, _id: objectId(`d${String(fixture.logs.length + 1).padStart(23, '0')}`) };
    fixture.logs.push(log);
    return log;
  };
  NotificationLog.updateOne = async (filter, update) => {
    const log = fixture.logs.find((entry) => String(entry._id) === String(filter._id));
    if (log) Object.assign(log, update.$set);
    return { modifiedCount: log ? 1 : 0 };
  };

  try {
    return await callback();
  } finally {
    for (const [model, method, implementation] of originals) model[method] = implementation;
  }
};

test('eligible contacts require active status, valid phone and explicit consent, ordered by priority', () => {
  const contacts = [
    makeContact('1'.repeat(24), 3),
    makeContact('2'.repeat(24), 1, { voiceCallConsent: false }),
    makeContact('3'.repeat(24), 2, { isActive: false }),
    makeContact('4'.repeat(24), 4, { phone: 'not-a-number' }),
    makeContact('5'.repeat(24), 5),
  ];

  assert.deepEqual(selectEligibleContacts(contacts).map((contact) => contact.priority), [3, 5]);
});

test('manual SOS campaign calls contacts sequentially in priority order and stops after connection', async () => {
  const first = makeContact('1'.repeat(24), 1);
  const second = makeContact('2'.repeat(24), 2);
  const fixture = {
    incident: makeIncident(),
    contacts: [second, first],
    logs: [],
    campaign: makeCampaign({ statuses: ['queued', 'queued'] }),
  };
  const providerCalls = [];
  const provider = {
    name: 'mock',
    async startCall(input) {
      providerCalls.push(input.to);
      return {
        providerCallId: `mock-${providerCalls.length}`,
        status: providerCalls.length === 1 ? 'no-answer' : 'connected',
        failureReason: 'Mock call; no phone call was placed.',
      };
    },
  };

  await withModelStubs(fixture, async () => {
    const campaign = await createVoiceCallCampaign(fixture.incident._id.toString(), 'manual_sos', provider);
    assert.equal(campaign.status, 'pending');
    await processVoiceCallCampaign(campaign._id.toString(), provider);
  });

  assert.deepEqual(providerCalls, [first.phone, second.phone]);
  assert.equal(fixture.campaign.status, 'connected');
  assert.deepEqual(fixture.campaign.attempts.map((attempt) => attempt.status), ['no-answer', 'connected']);
});

test('duplicate campaign processing does not initiate a second concurrent attempt', async () => {
  const fixture = {
    incident: makeIncident(),
    contacts: [makeContact('1'.repeat(24), 1)],
    logs: [],
    campaign: makeCampaign(),
  };
  fixture.campaign.attempts[0].contact = fixture.contacts[0]._id;
  let callCount = 0;
  let finishCall;
  const provider = {
    name: 'mock',
    startCall: () => {
      callCount += 1;
      return new Promise((resolve) => { finishCall = resolve; });
    },
  };

  await withModelStubs(fixture, async () => {
    const first = processVoiceCallCampaign(fixture.campaign._id.toString(), provider);
    const second = processVoiceCallCampaign(fixture.campaign._id.toString(), provider);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(callCount, 1);
    finishCall({ providerCallId: 'mock-call', status: 'initiated' });
    await Promise.all([first, second]);
  });
});

test('consent withdrawn after campaign creation prevents the call from starting', async () => {
  const contact = makeContact('1'.repeat(24), 1, { voiceCallConsent: false });
  const fixture = {
    incident: makeIncident(),
    contacts: [contact],
    logs: [],
    campaign: makeCampaign(),
  };
  fixture.campaign.attempts[0].contact = contact._id;
  let callCount = 0;
  const provider = {
    name: 'mock',
    async startCall() {
      callCount += 1;
      return { providerCallId: 'mock-call', status: 'connected' };
    },
  };

  await withModelStubs(fixture, () =>
    processVoiceCallCampaign(fixture.campaign._id.toString(), provider)
  );

  assert.equal(callCount, 0);
  assert.equal(fixture.campaign.attempts[0].status, 'skipped');
});

test('pending automatic safety incidents are called only after their acknowledgement deadline', async () => {
  const incident = makeIncident({
    source: 'safety',
    incidentType: 'safety_incident',
    acknowledgementDeadlineAt: new Date(Date.now() - 1_000),
  });
  const fixture = {
    incident,
    dueIncidents: [incident],
    contacts: [makeContact('1'.repeat(24), 1)],
    logs: [],
    pendingCampaigns: [],
  };
  process.env.VOICE_CALL_PROVIDER = 'mock';

  await withModelStubs(fixture, async () => {
    VoiceCallCampaign.find = () => query(fixture.campaign ? [fixture.campaign] : []);
    await processPendingVoiceCallCampaigns();
  });

  assert.equal(fixture.campaign.source, 'automatic_safety');
  assert.equal(fixture.campaign.attempts[0].status, 'no-answer');
  assert.equal(fixture.logs.length, 1);
});

test('future acknowledgement deadlines do not create or start an automatic call campaign', async () => {
  const incident = makeIncident({
    source: 'safety',
    incidentType: 'safety_incident',
    acknowledgementDeadlineAt: new Date(Date.now() + 60_000),
  });
  const fixture = { incident, dueIncidents: [], contacts: [], logs: [], pendingCampaigns: [] };
  process.env.VOICE_CALL_PROVIDER = 'mock';

  await withModelStubs(fixture, () => processPendingVoiceCallCampaigns());

  assert.equal(fixture.campaign, undefined);
  assert.equal(fixture.logs.length, 0);
});

test('callbacks reject out-of-order states and only complete after a two-party conversation', async () => {
  const fixture = {
    incident: makeIncident(),
    contacts: [makeContact('1'.repeat(24), 1)],
    logs: [{ _id: objectId('d'.repeat(24)), status: 'initiated' }],
    campaign: makeCampaign({ provider: 'exotel', statuses: ['initiated'] }),
  };
  fixture.campaign.attempts[0].providerCallId = 'exotel-call-sid';
  fixture.campaign.attempts[0].notificationLog = fixture.logs[0]._id;
  fixture.campaign.status = 'calling';
  process.env.EXOTEL_API_TOKEN = 'test-secret';
  const customField = createExotelCallbackCustomField(
    fixture.campaign._id.toString(),
    fixture.campaign.attempts[0]._id.toString()
  );

  await withModelStubs(fixture, async () => {
    await handleExotelCallback({
      CallSid: 'exotel-call-sid',
      Status: 'in-progress',
      EventType: 'answered',
      DateUpdated: '2026-11-12T10:01:00.000Z',
      CustomField: customField,
    });
    assert.equal(fixture.campaign.status, 'calling');
    assert.equal(fixture.campaign.attempts[0].status, 'in-progress');

    await handleExotelCallback({
      CallSid: 'exotel-call-sid',
      Status: 'connected',
      EventType: 'answered',
      CustomField: customField,
    });
    assert.equal(fixture.campaign.status, 'calling');
    assert.equal(fixture.campaign.attempts[0].status, 'in-progress');

    await handleExotelCallback({
      CallSid: 'exotel-call-sid',
      Status: 'queued',
      DateUpdated: '2026-11-12T10:00:00.000Z',
      CustomField: customField,
    });
    assert.equal(fixture.campaign.attempts[0].status, 'in-progress');

    await handleExotelCallback({
      CallSid: 'exotel-call-sid',
      Status: 'completed',
      DateUpdated: '2026-11-12T10:01:30.000Z',
      CustomField: customField,
    });
    assert.equal(fixture.campaign.status, 'calling');
    assert.equal(fixture.campaign.attempts[0].status, 'in-progress');

    await handleExotelCallback({
      CallSid: 'exotel-call-sid',
      Status: 'completed',
      ConversationDuration: 12,
      DateUpdated: '2026-11-12T10:02:00.000Z',
      CustomField: customField,
    });
    assert.equal(fixture.campaign.status, 'connected');
    assert.equal(fixture.campaign.attempts[0].status, 'connected');
    assert.equal(fixture.campaign.attempts[0].callbackEventFingerprints.length, 5);

    await handleExotelCallback({
      CallSid: 'exotel-call-sid',
      Status: 'busy',
      DateUpdated: '2026-11-12T10:03:00.000Z',
      CustomField: customField,
    });
    assert.equal(fixture.campaign.status, 'connected');
  });
});

test('duplicate callbacks are durably deduplicated and stale states cannot regress an attempt', async () => {
  const fixture = {
    incident: makeIncident(),
    contacts: [makeContact('1'.repeat(24), 1)],
    logs: [{ _id: objectId('d'.repeat(24)), status: 'initiated' }],
    campaign: makeCampaign({ provider: 'exotel', statuses: ['initiated'] }),
  };
  fixture.campaign.attempts[0].providerCallId = 'exotel-call-sid';
  fixture.campaign.attempts[0].notificationLog = fixture.logs[0]._id;
  fixture.campaign.status = 'calling';
  process.env.EXOTEL_API_TOKEN = 'test-secret';
  const customField = createExotelCallbackCustomField(
    fixture.campaign._id.toString(),
    fixture.campaign.attempts[0]._id.toString()
  );
  const ringing = {
    CallSid: 'exotel-call-sid',
    Status: 'ringing',
    EventType: 'answered',
    CustomField: customField,
  };

  await withModelStubs(fixture, async () => {
    await handleExotelCallback(ringing);
    await handleExotelCallback(ringing);
    assert.equal(fixture.campaign.attempts[0].status, 'ringing');
    assert.equal(fixture.campaign.attempts[0].callbackEventFingerprints.length, 1);

    await handleExotelCallback({
      ...ringing,
      Status: 'initiated',
      DateUpdated: '2026-11-12T10:00:00.000Z',
    });
    assert.equal(fixture.campaign.attempts[0].status, 'ringing');
    assert.equal(fixture.campaign.attempts[0].callbackEventFingerprints.length, 2);

    await assert.rejects(
      handleExotelCallback({ ...ringing, Status: 'connected', ConversationDuration: 'NaN' }),
      /Malformed Exotel callback conversation duration/
    );
    assert.equal(fixture.campaign.attempts[0].status, 'ringing');
  });
});

test('callbacks with mismatched campaign, attempt or provider Call SID are rejected', async () => {
  const fixture = {
    incident: makeIncident(),
    contacts: [makeContact('1'.repeat(24), 1)],
    logs: [],
    campaign: makeCampaign({ provider: 'exotel', statuses: ['initiated'] }),
  };
  fixture.campaign.attempts[0].providerCallId = 'expected-call-sid';
  fixture.campaign.status = 'calling';
  process.env.EXOTEL_API_TOKEN = 'test-secret';
  const attemptId = fixture.campaign.attempts[0]._id.toString();
  const payload = {
    CallSid: 'expected-call-sid',
    Status: 'ringing',
  };

  await withModelStubs(fixture, async () => {
    await assert.rejects(
      handleExotelCallback({
        ...payload,
        CustomField: createExotelCallbackCustomField('d'.repeat(24), attemptId),
      }),
      /does not match an active call campaign/
    );
    await assert.rejects(
      handleExotelCallback({
        ...payload,
        CustomField: createExotelCallbackCustomField(fixture.campaign._id.toString(), 'e'.repeat(24)),
      }),
      /does not match an active call attempt/
    );
    await assert.rejects(
      handleExotelCallback({
        ...payload,
        CallSid: 'different-call-sid',
        CustomField: createExotelCallbackCustomField(fixture.campaign._id.toString(), attemptId),
      }),
      /does not match the provider call identifier/
    );
  });
});

test('callback arriving before Connect response is buffered and applied only after Call SID confirmation', async () => {
  const contact = makeContact('1'.repeat(24), 1);
  const fixture = {
    incident: makeIncident(),
    contacts: [contact],
    logs: [],
    campaign: makeCampaign({ provider: 'exotel', statuses: ['queued'] }),
  };
  fixture.campaign.attempts[0].contact = contact._id;
  fixture.campaign.attempts[0].phone = contact.phone;
  fixture.campaign.status = 'pending';
  process.env.EXOTEL_API_TOKEN = 'test-secret';
  const attemptId = fixture.campaign.attempts[0]._id.toString();
  const customField = createExotelCallbackCustomField(
    fixture.campaign._id.toString(),
    attemptId
  );
  let resolveStartCall;
  const provider = {
    name: 'exotel',
    startCall: () => new Promise((resolve) => { resolveStartCall = resolve; }),
  };

  await withModelStubs(fixture, async () => {
    const processing = processVoiceCallCampaign(fixture.campaign._id.toString(), provider);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fixture.campaign.attempts[0].status, 'initiating');
    assert.equal(fixture.campaign.attempts[0].providerCallId, undefined);

    await handleExotelCallback({
      CallSid: 'unconfirmed-call-sid',
      Status: 'completed',
      ConversationDuration: '20',
      EventId: 'exotel-event-unmatched',
      CustomField: customField,
    });
    await handleExotelCallback({
      CallSid: 'confirmed-by-connect-response',
      Status: 'completed',
      ConversationDuration: '12',
      EventId: 'exotel-event-1',
      DateUpdated: '2026-11-12T10:02:00.000Z',
      CustomField: customField,
    });
    assert.equal(fixture.campaign.attempts[0].status, 'initiating');
    assert.equal(fixture.campaign.attempts[0].pendingCallbackEvents.length, 2);

    resolveStartCall({
      providerCallId: 'confirmed-by-connect-response',
      status: 'initiated',
    });
    await processing;
  });

  assert.equal(fixture.campaign.attempts[0].providerCallId, 'confirmed-by-connect-response');
  assert.equal(fixture.campaign.attempts[0].status, 'connected');
  assert.equal(fixture.campaign.status, 'connected');
  assert.equal(fixture.campaign.attempts[0].pendingCallbackEvents.length, 0);
  assert.equal(fixture.campaign.attempts[0].callbackEventFingerprints.length, 1);
});

test('callback HMAC is required before campaign state can change', async () => {
  const fixture = {
    incident: makeIncident(),
    contacts: [makeContact('1'.repeat(24), 1)],
    logs: [],
    campaign: makeCampaign({ provider: 'exotel', statuses: ['initiated'] }),
  };
  process.env.EXOTEL_API_TOKEN = 'test-secret';
  const customField = createExotelCallbackCustomField(
    fixture.campaign._id.toString(),
    fixture.campaign.attempts[0]._id.toString()
  );

  await withModelStubs(fixture, async () => {
    await assert.rejects(
      handleExotelCallback({
        CallSid: 'exotel-call-sid',
        Status: 'busy',
        CustomField: `${customField.slice(0, -1)}0`,
      }),
      /Invalid Exotel callback/
    );
    assert.equal(fixture.campaign.attempts[0].status, 'initiated');
  });
});

test('closed incidents cancel campaigns before another contact is called', async () => {
  const fixture = {
    incident: makeIncident({ status: 'cancelled' }),
    contacts: [makeContact('1'.repeat(24), 1), makeContact('2'.repeat(24), 2)],
    logs: [],
    campaign: makeCampaign({ statuses: ['queued', 'queued'] }),
  };
  let callCount = 0;
  const provider = {
    name: 'mock',
    async startCall() {
      callCount += 1;
      return { providerCallId: 'mock-call', status: 'connected' };
    },
  };

  await withModelStubs(fixture, () =>
    processVoiceCallCampaign(fixture.campaign._id.toString(), provider)
  );

  assert.equal(callCount, 0);
  assert.equal(fixture.campaign.status, 'cancelled');
  assert.deepEqual(fixture.campaign.attempts.map((attempt) => attempt.status), ['cancelled', 'cancelled']);
});

test('mock provider returns a simulation result without making any network request', async () => {
  const provider = new MockVoiceCallProvider();
  const result = await provider.startCall({
    campaignId: 'campaign',
    attemptId: 'attempt',
    from: '+14155550000',
    to: '+14155550101',
    callbackUrl: '',
    customField: '',
  });

  assert.equal(provider.name, 'mock');
  assert.match(result.providerCallId, /^mock-/);
  assert.equal(result.status, 'no-answer');
});

test('Exotel provider refuses all outbound requests outside explicitly enabled production', async () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalLiveFlag = process.env.EXOTEL_LIVE_CALLS_ENABLED;
  process.env.NODE_ENV = 'test';
  process.env.EXOTEL_LIVE_CALLS_ENABLED = 'true';
  try {
    await assert.rejects(
      new ExotelConnectProvider().startCall({
        campaignId: 'campaign',
        attemptId: 'attempt',
        from: '+14155550000',
        to: '+14155550101',
        callbackUrl: 'https://example.test/callback',
        customField: 'test',
      }),
      /disabled outside explicitly enabled production/
    );
  } finally {
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalLiveFlag === undefined) delete process.env.EXOTEL_LIVE_CALLS_ENABLED;
    else process.env.EXOTEL_LIVE_CALLS_ENABLED = originalLiveFlag;
  }
});

test('Exotel provider refuses outbound requests when the live-call flag is disabled in production', async () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalLiveFlag = process.env.EXOTEL_LIVE_CALLS_ENABLED;
  process.env.NODE_ENV = 'production';
  process.env.EXOTEL_LIVE_CALLS_ENABLED = 'false';
  try {
    await assert.rejects(
      new ExotelConnectProvider().startCall({
        campaignId: 'campaign',
        attemptId: 'attempt',
        from: '+14155550000',
        to: '+14155550101',
        callbackUrl: 'https://example.test/callback',
        customField: 'test',
      }),
      /disabled outside explicitly enabled production/
    );
  } finally {
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalLiveFlag === undefined) delete process.env.EXOTEL_LIVE_CALLS_ENABLED;
    else process.env.EXOTEL_LIVE_CALLS_ENABLED = originalLiveFlag;
  }
});
