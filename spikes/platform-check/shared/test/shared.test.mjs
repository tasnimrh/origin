import assert from 'node:assert/strict';
import { test } from 'node:test';
// Imported file by file: Node strips the types but will not resolve the
// extensionless re-exports in index.ts.
import { sign, verify } from '../src/hmac.ts';
import { findIssueKey } from '../src/types.ts';

const secret = 'test-secret-not-a-real-one';
const body = JSON.stringify({ deliveryId: 'pr-1-abc', issueKey: 'ORIGIN-1' });
const now = 1_800_000_000_000;
const ts = String(now);

test('a correctly signed request verifies', () => {
  const signature = sign(secret, ts, body);
  assert.match(signature, /^sha256=[0-9a-f]{64}$/);
  assert.deepEqual(verify({ secret, timestamp: ts, body, signature, nowMs: now }), { ok: true });
});

test('a changed body is rejected', () => {
  const signature = sign(secret, ts, body);
  const result = verify({ secret, timestamp: ts, body: body.replace('pr-1', 'pr-2'), signature, nowMs: now });
  assert.deepEqual(result, { ok: false, reason: 'mismatch' });
});

test('a signature made with another secret is rejected', () => {
  const signature = sign('other-secret', ts, body);
  assert.deepEqual(verify({ secret, timestamp: ts, body, signature, nowMs: now }), { ok: false, reason: 'mismatch' });
});

test('the timestamp is part of what is signed', () => {
  const signature = sign(secret, ts, body);
  const later = String(now + 1000);
  const result = verify({ secret, timestamp: later, body, signature, nowMs: now + 1000 });
  assert.deepEqual(result, { ok: false, reason: 'mismatch' });
});

test('an old but validly signed request is rejected as stale', () => {
  const old = String(now - 6 * 60 * 1000);
  const signature = sign(secret, old, body);
  assert.deepEqual(verify({ secret, timestamp: old, body, signature, nowMs: now }), { ok: false, reason: 'stale' });
});

test('a request from the future is rejected as stale', () => {
  const future = String(now + 6 * 60 * 1000);
  const signature = sign(secret, future, body);
  assert.deepEqual(verify({ secret, timestamp: future, body, signature, nowMs: now }), { ok: false, reason: 'stale' });
});

test('missing headers and junk timestamps are rejected', () => {
  const signature = sign(secret, ts, body);
  assert.deepEqual(verify({ secret, timestamp: undefined, body, signature, nowMs: now }), { ok: false, reason: 'missing-header' });
  assert.deepEqual(verify({ secret, timestamp: ts, body, signature: undefined, nowMs: now }), { ok: false, reason: 'missing-header' });
  assert.deepEqual(verify({ secret, timestamp: 'soon', body, signature, nowMs: now }), { ok: false, reason: 'bad-timestamp' });
});

test('a signature of the wrong length is rejected without throwing', () => {
  assert.deepEqual(verify({ secret, timestamp: ts, body, signature: 'sha256=abc', nowMs: now }), { ok: false, reason: 'mismatch' });
});

test('issue keys are found in titles and branch names', () => {
  assert.equal(findIssueKey('ORIGIN-1 Guard divide against zero'), 'ORIGIN-1');
  assert.equal(findIssueKey(null, 'fix/origin-42-divide-by-zero'), 'ORIGIN-42');
  assert.equal(findIssueKey('Merged in fix/AB2-7 (pull request #3)'), 'AB2-7');
  assert.equal(findIssueKey('bump version to 1.2-3'), null);
  assert.equal(findIssueKey('no key here', undefined), null);
});

test('text that only looks like a key is still returned, so callers must confirm the issue exists', () => {
  assert.equal(findIssueKey('UTF-8 handling'), 'UTF-8');
});
