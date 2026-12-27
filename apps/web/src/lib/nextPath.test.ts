import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeNext } from './nextPath.ts';

const next = (v: string) => safeNext(`?next=${encodeURIComponent(v)}`);

test('keeps paths inside the app', () => {
  assert.equal(next('/oauth/authorize?client_id=a&state=b#x'), '/oauth/authorize?client_id=a&state=b#x');
  assert.equal(next('/devices'), '/devices');
  assert.equal(safeNext(''), null);
});

test('refuses anything that leads to another host', () => {
  for (const v of ['https://example.com', '//example.com', '/\\example.com', '/\t/example.com', '/\n/example.com', '/a/..//example.com', 'javascript:alert(1)']) {
    assert.equal(next(v), null, JSON.stringify(v));
  }
});
