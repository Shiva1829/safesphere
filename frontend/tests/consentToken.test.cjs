const test = require('node:test');
const assert = require('node:assert/strict');

test('preserves a 64-character token from the consent path into the submission body', async () => {
  const { createConsentRequestBody, extractConsentToken } = await import('../src/utils/consentToken.mjs');
  const token = '0123456789abcdef'.repeat(4);
  const consentUrl = new URL(`/contact-consent/${encodeURIComponent(token)}`, 'https://safesphere.example');
  const pathToken = consentUrl.pathname.split('/').pop();
  const extractedToken = extractConsentToken(pathToken, consentUrl.search);
  const requestBody = createConsentRequestBody(extractedToken, 'confirm');

  assert.equal(extractedToken.length, 64);
  assert.equal(extractedToken, token);
  assert.deepEqual(requestBody, { token, decision: 'confirm' });
});

test('continues reading query-token links already delivered to contacts', async () => {
  const { extractConsentToken } = await import('../src/utils/consentToken.mjs');
  const token = 'fedcba9876543210'.repeat(4);
  const consentUrl = new URL('https://safesphere.example/contact-consent');
  consentUrl.searchParams.set('token', token);

  const extractedToken = extractConsentToken(undefined, consentUrl.search);

  assert.equal(extractedToken.length, 64);
  assert.equal(extractedToken, token);
});
