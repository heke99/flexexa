import assert from 'node:assert/strict';
import test from 'node:test';
import { customerSessionListPath, normalizeCustomerSessions } from '../src/lib/customer-sessions.ts';

const account = '0ce944fc-5677-4f0a-ad93-096a43352d8a';
const cursor = 'account_session-cursor';
const items = Array.from({ length: 10 }, (_, index) => ({
  id: `febdb492-ed0c-4f9d-9ce9-${String(index).padStart(12, '0')}`,
  status: 'completed', created_at: '2026-11-22T10:00:00Z', updated_at: '2026-11-22T10:00:00.001Z',
  provider_session_id: 'never-forward',
}));

test('session list accepts only the existing page size and a bounded opaque cursor', () => {
  const list = (query = '', id = account) => customerSessionListPath(id, new URLSearchParams(query));
  const base = `/v1/accounts/${account}/sessions?limit=10`;
  assert.equal(list(), base);
  assert.equal(list(`after=${cursor}`), `${base}&after=${cursor}`);
  for (const query of ['after=', 'after=a&after=b', 'after=a%26limit%3D99', 'limit=10', `after=${'x'.repeat(513)}`]) {
    assert.equal(list(query), null, query);
  }
  assert.equal(list('', '../other'), null);
});

test('session page preserves the terminal contract and allowlists fields on continuations', () => {
  const first = normalizeCustomerSessions({items, nextCursor: cursor});
  assert.equal(first.nextCursor, cursor);
  assert.equal(first.items.length, 10);
  assert.deepEqual(first.items[0], {
    id: items[0].id, status: 'completed', createdAt: items[0].created_at, updatedAt: items[0].updated_at,
  });
  assert.deepEqual(normalizeCustomerSessions({items, nextCursor: null}), {items:first.items});
  assert.deepEqual(normalizeCustomerSessions({items}), {items:first.items});
  for (const invalid of [{items, nextCursor: '/'}, {items: items.slice(0, 9), nextCursor: cursor},
    {items: [items[0], {...items[0], id: items[0].id.toUpperCase()}]}, {items: [...items, items[0]]}]) {
    assert.equal(normalizeCustomerSessions(invalid), null);
  }
});
