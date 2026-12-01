const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const MockVoiceCallTestCampaign = require('../dist/models/MockVoiceCallTestCampaign').default;
const TrustedContact = require('../dist/models/TrustedContact').default;
const { testVoiceCallContact } = require('../dist/routes/contacts');
const { runMockVoiceCallTest } = require('../dist/services/voiceCallService');

const query = (value) => ({
  select() { return this; },
  then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); },
});

const contact = {
  _id: '111111111111111111111111',
  name: 'Trusted Contact',
  phone: '+14155550101',
  priority: 2,
};

const campaign = {
  _id: '222222222222222222222222',
  contactName: contact.name,
  priority: contact.priority,
  status: 'no-answer',
  providerCallId: 'mock-call-123',
  failureReason: 'Mock provider simulated no-answer; no phone call was placed.',
  startedAt: new Date('2026-11-12T10:00:00.000Z'),
  completedAt: new Date('2026-11-12T10:00:01.000Z'),
};

const saveEnvironment = () => {
  const keys = ['NODE_ENV', 'VOICE_CALL_PROVIDER', 'EXOTEL_LIVE_CALLS_ENABLED'];
  const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  process.env.NODE_ENV = 'development';
  process.env.VOICE_CALL_PROVIDER = 'mock';
  process.env.EXOTEL_LIVE_CALLS_ENABLED = 'false';
  return () => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
};

const withStubs = async (stubs, callback) => {
  const originals = stubs.map(([model, method, implementation]) => {
    const original = model[method];
    model[method] = implementation;
    return [model, method, original];
  });
  try {
    return await callback();
  } finally {
    for (const [model, method, original] of originals) model[method] = original;
  }
};

const invokeHandler = async (request) => {
  let responseBody;
  let statusCode;
  let forwardedError;
  const response = {
    json(body) {
      responseBody = body;
      return this;
    },
    status(code) {
      statusCode = code;
      return this;
    },
  };
  await testVoiceCallContact(request, response, (error) => { forwardedError = error; });
  return { responseBody, statusCode, forwardedError };
};

test('route rejects requests without an authenticated user', async () => {
  const { forwardedError } = await invokeHandler({
    params: { id: contact._id },
  });
  assert.equal(forwardedError.statusCode, 401);
});

test('route rejects an invalid contact ID without calling the service', async () => {
  const { forwardedError } = await invokeHandler({
    params: { id: 'invalid' },
    user: { _id: { toString: () => 'aaaaaaaaaaaaaaaaaaaaaaaa' } },
  });
  assert.equal(forwardedError.statusCode, 400);
});

test('production mode denies the mock test before looking up or calling a contact', async () => {
  const restore = saveEnvironment();
  process.env.NODE_ENV = 'production';
  let contactLookupCount = 0;
  try {
    await withStubs([
      [TrustedContact, 'findOne', () => { contactLookupCount += 1; return query(contact); }],
    ], async () => {
      await assert.rejects(
        runMockVoiceCallTest('aaaaaaaaaaaaaaaaaaaaaaaa', contact._id),
        (error) => error.statusCode === 403
      );
    });
    assert.equal(contactLookupCount, 0);
  } finally {
    restore();
  }
});

test('each unsafe provider configuration denies mock testing', async () => {
  const restore = saveEnvironment();
  try {
    for (const [key, value] of [
      ['VOICE_CALL_PROVIDER', 'exotel'],
      ['EXOTEL_LIVE_CALLS_ENABLED', 'true'],
      ['EXOTEL_LIVE_CALLS_ENABLED', ''],
    ]) {
      process.env.VOICE_CALL_PROVIDER = 'mock';
      process.env.EXOTEL_LIVE_CALLS_ENABLED = 'false';
      process.env[key] = value;
      await assert.rejects(
        runMockVoiceCallTest('aaaaaaaaaaaaaaaaaaaaaaaa', contact._id),
        (error) => error.statusCode === 403
      );
    }
  } finally {
    restore();
  }
});

test('contact lookup is scoped to the logged-in owner and requires active confirmed consent', async () => {
  const restore = saveEnvironment();
  const queries = [];
  try {
    await withStubs([
      [TrustedContact, 'findOne', (filter) => {
        queries.push(filter);
        return query(null);
      }],
    ], async () => {
      await assert.rejects(
        runMockVoiceCallTest('aaaaaaaaaaaaaaaaaaaaaaaa', contact._id),
        (error) => error.statusCode === 404
      );
    });
    assert.equal(queries.length, 1);
    assert.equal(queries[0].owner, 'aaaaaaaaaaaaaaaaaaaaaaaa');
    assert.equal(queries[0].isActive, true);
    assert.equal(queries[0].voiceCallConsent, true);
  } finally {
    restore();
  }
});

test('mock test returns persisted simulated attempt details without external requests', async () => {
  const restore = saveEnvironment();
  const originalRequest = https.request;
  const createCalls = [];
  let campaignLookupCount = 0;
  https.request = () => { throw new Error('Mock test attempted an external HTTP request.'); };
  try {
    const result = await withStubs([
      [TrustedContact, 'findOne', () => query(contact)],
      [MockVoiceCallTestCampaign, 'findOne', () => {
        campaignLookupCount += 1;
        return query(campaignLookupCount === 1 ? null : campaign);
      }],
      [MockVoiceCallTestCampaign, 'create', async (data) => {
        createCalls.push(data);
        return { ...data, _id: campaign._id };
      }],
    ], () => runMockVoiceCallTest('aaaaaaaaaaaaaaaaaaaaaaaa', contact._id));

    assert.equal(result.campaignId, campaign._id);
    assert.equal(result.status, 'no-answer');
    assert.equal(result.attempt.contactName, contact.name);
    assert.equal(result.attempt.priority, 2);
    assert.equal(result.attempt.status, 'no-answer');
    assert.match(result.attempt.providerCallId, /^mock-/);
    assert.equal(result.duplicate, false);
    assert.equal(createCalls.length, 1);
  } finally {
    https.request = originalRequest;
    restore();
  }
});

test('repeated mock test for the same owner/contact returns the existing campaign without another mock call', async () => {
  const restore = saveEnvironment();
  let createCount = 0;
  try {
    const result = await withStubs([
      [TrustedContact, 'findOne', () => query(contact)],
      [MockVoiceCallTestCampaign, 'findOne', () => query(campaign)],
      [MockVoiceCallTestCampaign, 'create', async () => { createCount += 1; return campaign; }],
    ], () => runMockVoiceCallTest('aaaaaaaaaaaaaaaaaaaaaaaa', contact._id));

    assert.equal(result.campaignId, campaign._id);
    assert.equal(result.duplicate, true);
    assert.equal(result.status, 'no-answer');
    assert.equal(createCount, 0);
  } finally {
    restore();
  }
});

test('authenticated route returns campaign, simulated status and attempt details', async () => {
  const restore = saveEnvironment();
  try {
    await withStubs([
      [TrustedContact, 'findOne', () => query(contact)],
      [MockVoiceCallTestCampaign, 'findOne', () => query(campaign)],
    ], async () => {
      const { responseBody, forwardedError } = await invokeHandler({
        params: { id: contact._id },
        user: { _id: { toString: () => 'aaaaaaaaaaaaaaaaaaaaaaaa' } },
      });
      assert.equal(forwardedError, undefined);
      assert.equal(responseBody.campaignId, campaign._id);
      assert.equal(responseBody.status, 'no-answer');
      assert.equal(responseBody.attempt.contactName, contact.name);
      assert.equal(responseBody.message, 'Mock call simulated only; no phone call was placed.');
    });
  } finally {
    restore();
  }
});
