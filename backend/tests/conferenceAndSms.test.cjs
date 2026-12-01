const test = require('node:test');
const assert = require('node:assert/strict');
const { decideLegTransition } = require('../dist/services/conferenceCallService');
const sms = require('../dist/services/exotelSmsService');
const { toE164 } = require('../dist/utils/phoneNumber');
const { resolveCallMode } = require('../dist/services/voiceCallService');
const { googleMapsUrl } = require('../dist/services/notificationService');

const opts = { incidentOpen: true, maxRetries: 2 };

test('ringing never moves a leg backwards', () => {
  assert.equal(decideLegTransition({ status: 'in-progress' }, 'ringing', 'ringing', opts), null);
  assert.equal(decideLegTransition({ status: 'initiated' }, 'ringing', 'ringing', opts).status, 'ringing');
});

test('answered leg joins the conference exactly once', () => {
  const t = decideLegTransition({ status: 'ringing' }, 'in-progress', 'in-progress', opts);
  assert.equal(t.status, 'in-progress');
  assert.equal(t.joined, true);
  const again = decideLegTransition({ status: 'in-progress', joinedAt: new Date() }, 'in-progress', 'in-progress', opts);
  assert.equal(again.joined, false);
});

test('busy / no-answer before joining is redialled until retries are used up', () => {
  const first = decideLegTransition({ status: 'ringing', retryCount: 0 }, 'no-answer', 'no-answer', opts);
  assert.equal(first.retry, true);
  assert.equal(first.status, 'queued');
  const last = decideLegTransition({ status: 'ringing', retryCount: 2 }, 'busy', 'busy', opts);
  assert.equal(last.retry, false);
  assert.equal(last.status, 'busy');
  assert.equal(last.ended, true);
});

test('no redial once the incident is closed', () => {
  const t = decideLegTransition({ status: 'ringing', retryCount: 0 }, 'failed', 'failed', { incidentOpen: false, maxRetries: 2 });
  assert.equal(t.retry, false);
});

test('a participant who dropped after joining is not redialled', () => {
  const t = decideLegTransition({ status: 'in-progress', joinedAt: new Date(), retryCount: 0 }, 'failed', 'failed', opts);
  assert.equal(t.retry, false);
  assert.equal(t.status, 'connected');
});

test('final legs ignore late events', () => {
  assert.equal(decideLegTransition({ status: 'busy' }, 'in-progress', 'in-progress', opts), null);
});

test('completed call with conversation time is recorded as connected', () => {
  const t = decideLegTransition({ status: 'in-progress', joinedAt: new Date() }, 'connected', 'completed', opts);
  assert.equal(t.status, 'connected');
  assert.equal(t.ended, true);
});

test('conference mode needs the live provider AND a flow URL; mock stays sequential', () => {
  delete process.env.VOICE_CALL_MODE;
  delete process.env.EXOTEL_CONFERENCE_FLOW_URL;
  assert.equal(resolveCallMode('exotel'), 'sequential');
  process.env.EXOTEL_CONFERENCE_FLOW_URL = 'http://my.exotel.com/sid/exoml/start_voice/123';
  assert.equal(resolveCallMode('exotel'), 'conference');
  assert.equal(resolveCallMode('mock'), 'sequential');
  process.env.VOICE_CALL_MODE = 'sequential';
  assert.equal(resolveCallMode('exotel'), 'sequential');
  delete process.env.VOICE_CALL_MODE;
  delete process.env.EXOTEL_CONFERENCE_FLOW_URL;
});

test('SMS body contains name, time, Google Maps and tracking links', () => {
  delete process.env.EXOTEL_SMS_TEMPLATE;
  const body = sms.buildSmsBody({
    name: 'Asha', time: '27 Nov, 20:15',
    mapsUrl: googleMapsUrl(12.9716, 77.5946), trackUrl: 'https://app.example/track/abc?token=t',
  });
  assert.match(body, /Asha/);
  assert.match(body, /https:\/\/www\.google\.com\/maps\?q=12\.9716,77\.5946/);
  assert.match(body, /track\/abc/);
});

test('SMS body degrades gracefully without location', () => {
  const body = sms.buildSmsBody({ name: 'Asha', time: 'now' });
  assert.match(body, /not available/);
});

test('custom DLT template is honoured', () => {
  process.env.EXOTEL_SMS_TEMPLATE = 'SOS {name} {time} {maps} {track}';
  assert.equal(sms.buildSmsBody({ name: 'A', time: 'T', mapsUrl: 'M', trackUrl: 'K' }), 'SOS A T M K');
  delete process.env.EXOTEL_SMS_TEMPLATE;
});

test('SMS callback CustomField is signed and tamper-proof', () => {
  process.env.EXOTEL_API_TOKEN = 'secret-token';
  const id = 'a'.repeat(24);
  const field = sms.signSmsCustomField(id);
  assert.equal(sms.verifySmsCustomField(field), id);
  assert.equal(sms.verifySmsCustomField(field.replace(id, 'b'.repeat(24))), null);
  assert.equal(sms.verifySmsCustomField('garbage'), null);
  assert.equal(sms.verifySmsCustomField(undefined), null);
});

test('toE164 normalises Indian numbers and rejects junk', () => {
  delete process.env.DEFAULT_COUNTRY_CODE;
  assert.equal(toE164('+91 98765 43210'), '+919876543210');
  assert.equal(toE164('9876543210'), '+919876543210');
  assert.equal(toE164('09876543210'), '+919876543210');
  assert.equal(toE164('919876543210'), '+919876543210');
  assert.equal(toE164('12345'), undefined);
  assert.equal(toE164(''), undefined);
});

test('SMS config demands DLT entity id (India compliance)', () => {
  Object.assign(process.env, {
    EXOTEL_ACCOUNT_SID: 'sid', EXOTEL_API_KEY: 'k', EXOTEL_API_TOKEN: 't', EXOTEL_SMS_SENDER: 'SAFSPH',
  });
  delete process.env.EXOTEL_DLT_ENTITY_ID;
  assert.throws(() => sms.readSmsConfig(), /DLT/);
  process.env.EXOTEL_DLT_ENTITY_ID = '1234567890';
  assert.equal(sms.readSmsConfig().dltEntityId, '1234567890');
});

// ─── Twilio SMS provider ──────────────────────────────────────────────────────
test('Twilio SMS body follows the FR-02 template and fills all variables', () => {
  const tw = require('../dist/services/twilioSmsService');
  delete process.env.SMS_TEMPLATE;
  const body = tw.buildTwilioSmsBody({
    name: 'Asha', time: '30 Nov, 20:00', lat: 12.9716, lng: 77.5946,
    mapsUrl: 'https://www.google.com/maps?q=12.9716,77.5946', trackUrl: 'https://app.example/track/1?token=abc',
  });
  assert.match(body, /EMERGENCY SOS ALERT/);
  assert.match(body, /Name: Asha/);
  assert.match(body, /Current Location: 12\.971600, 77\.594600/);
  assert.match(body, /Google Maps Location: https:\/\/www\.google\.com\/maps/);
  assert.match(body, /Live Location Tracking: https:\/\/app\.example\/track/);
  assert.doesNotMatch(body, /\{(name|time|coords|maps|track)\}/);
});

test('Twilio SMS body degrades gracefully with no GPS fix', () => {
  const tw = require('../dist/services/twilioSmsService');
  const body = tw.buildTwilioSmsBody({ name: 'Asha', time: 'now' });
  assert.match(body, /Current Location: not available/);
});

test('Twilio signature verifies only for the right token, URL and params', () => {
  const tw = require('../dist/services/twilioSmsService');
  process.env.TWILIO_AUTH_TOKEN = 'secrettoken';
  const url = 'https://api.example.com/api/callbacks/twilio/sms';
  const params = { MessageSid: 'SM123456789012', MessageStatus: 'delivered' };
  const sig = tw.computeTwilioSignature('secrettoken', url, params);
  assert.equal(tw.verifyTwilioSignature(sig, url, params), true);
  assert.equal(tw.verifyTwilioSignature(sig, url, { ...params, MessageStatus: 'failed' }), false);
  assert.equal(tw.verifyTwilioSignature(sig, url + 'x', params), false);
  assert.equal(tw.verifyTwilioSignature(undefined, url, params), false);
});

test('Twilio config demands credentials and a sender', () => {
  const tw = require('../dist/services/twilioSmsService');
  for (const k of ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM_NUMBER', 'TWILIO_MESSAGING_SERVICE_SID']) delete process.env[k];
  assert.throws(() => tw.readTwilioConfig(), /TWILIO_ACCOUNT_SID/);
  process.env.TWILIO_ACCOUNT_SID = 'ACxxxxxxxx'; process.env.TWILIO_AUTH_TOKEN = 't';
  assert.throws(() => tw.readTwilioConfig(), /TWILIO_FROM_NUMBER/);
  process.env.TWILIO_FROM_NUMBER = '12345';
  assert.throws(() => tw.readTwilioConfig(), /E\.164/);
  process.env.TWILIO_FROM_NUMBER = '+15551234567';
  assert.equal(tw.readTwilioConfig().from, '+15551234567');
});

// ─── Twilio voice provider wiring ─────────────────────────────────────────────
test('Twilio is always conference mode and only live in explicit production', () => {
  const vc = require('../dist/services/voiceCallService');
  assert.equal(vc.resolveCallMode('twilio'), 'conference');
  const saved = { ...process.env };
  try {
    process.env.VOICE_CALL_PROVIDER = 'twilio';
    process.env.NODE_ENV = 'development';
    assert.equal(vc.getConfiguredProviderName(), 'mock');
    process.env.NODE_ENV = 'production';
    delete process.env.TWILIO_LIVE_CALLS_ENABLED;
    assert.equal(vc.getConfiguredProviderName(), 'mock');
    process.env.TWILIO_LIVE_CALLS_ENABLED = 'true';
    assert.equal(vc.getConfiguredProviderName(), 'twilio');
    assert.equal(vc.liveProviderName(), 'twilio');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test('Twilio conference room names are validated', () => {
  const { isSafeRoom } = require('../dist/services/voiceCallProviders/TwilioVoiceProvider');
  assert.equal(isSafeRoom('SOS-1A2B3C4D'), true);
  assert.equal(isSafeRoom('bad room'), false);
  assert.equal(isSafeRoom('x"><Hangup/>'), false);
  assert.equal(isSafeRoom(undefined), false);
});

test('Twilio call provider refuses to dial outside production', async () => {
  const P = require('../dist/services/voiceCallProviders/TwilioVoiceProvider').default;
  const saved = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  try {
    await assert.rejects(
      new P().startCall({ campaignId: 'c', attemptId: 'a', from: '+919876543210', to: '', callbackUrl: '', customField: 'x', conferenceRoom: 'SOS-1' }),
      /disabled/
    );
  } finally { process.env.NODE_ENV = saved; }
});
