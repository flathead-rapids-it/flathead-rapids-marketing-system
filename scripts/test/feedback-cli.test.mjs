import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionInsert, listQuery, showQueries } from '../lib/feedback-cli.mjs';

const ID = '11111111-2222-4333-8444-555555555555';

test('an agent action is an INSERT only, with actor agent', () => {
  const r = actionInsert({ id: ID, status: 'actioned', note: ' Fixed the label \u0000', link: 'https://github.com/o/r/pull/3' });
  assert.match(r.sql, /^INSERT INTO feedback_actions/);
  assert.match(r.sql, /'agent'/);
  assert.deepEqual(r.params, [ID, 'agent', 'actioned', 'Fixed the label', 'https://github.com/o/r/pull/3']);
});

test('bad id, status or link is refused', () => {
  assert.throws(() => actionInsert({ id: 'x', status: 'actioned' }), /full id/);
  assert.throws(() => actionInsert({ id: ID, status: 'done' }), /--status/);
  assert.throws(() => actionInsert({ id: ID, status: 'actioned', link: 'javascript:alert(1)' }), /--link/);
  assert.throws(() => actionInsert({ id: ID, status: 'actioned', note: 'x'.repeat(2001) }), /--note/);
});

test('list escapes search wildcards and only accepts known statuses', () => {
  const q = listQuery({ q: '50%_', status: 'new' });
  assert.equal(q.params[0], '%50\\%\\_%');
  assert.match(q.sql, /t\.status = 'new'/);
  assert.throws(() => listQuery({ status: "new' OR 1=1" }), /--status/);
  assert.throws(() => showQueries('nope'), /full id/);
});
