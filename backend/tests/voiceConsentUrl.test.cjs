const test = require('node:test');
const assert = require('node:assert/strict');
const { buildVoiceConsentUrl } = require('../dist/utils/voiceConsentUrl');

test('builds a path-based consent URL that round-trips the full 64-character token', () => {
  const token = '0123456789abcdef'.repeat(4);
  const consentUrl = new URL(buildVoiceConsentUrl('https://safesphere.example', token));
  const pathToken = consentUrl.pathname.split('/').pop();

  assert.equal(consentUrl.pathname, `/contact-consent/${token}`);
  assert.equal(pathToken.length, 64);
  assert.equal(pathToken, token);
});

test('rejects malformed consent tokens when constructing links', () => {
  assert.throws(
    () => buildVoiceConsentUrl('https://safesphere.example', 'abc'),
    /64 hexadecimal characters/
  );
});
