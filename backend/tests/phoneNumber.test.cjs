const test = require('node:test');
const assert = require('node:assert/strict');
const { isValidPhoneNumber, normalizePhoneNumber } = require('../dist/utils/phoneNumber');

test('accepts supported phone number formats and separator spacing', () => {
  assert.equal(isValidPhoneNumber('+91 98765 43210'), true);
  assert.equal(isValidPhoneNumber('(415) 555-0123'), true);
  assert.equal(isValidPhoneNumber('1234567'), true);
});

test('rejects invalid numbers and digits outside the supported range', () => {
  assert.equal(isValidPhoneNumber(''), true);
  assert.equal(isValidPhoneNumber('+123456'), false);
  assert.equal(isValidPhoneNumber('1234567890123456'), false);
  assert.equal(isValidPhoneNumber('91+9876543210'), false);
  assert.equal(isValidPhoneNumber('abc1234567'), false);
});

test('normalizes separators while preserving an optional country-code prefix', () => {
  assert.equal(normalizePhoneNumber('+91 (98765) 43210'), '+919876543210');
  assert.equal(normalizePhoneNumber('  '), undefined);
});
