// Tests the browser session and Data API adapters with local mocks.

import assert from 'node:assert/strict';
import test from 'node:test';
import { applicationApi } from '../public/application-api.js';
import { createApplicationSession } from '../public/application-session.js';

const config = {
  supabaseUrl: 'https://researchdb.example.invalid',
  publishableKey: 'sb_publishable_example',
};

test('the session adapter maps Supabase sign-in and sign-out', async () => {
  let session = null;
  let onChange;
  let unsubscribed = false;
  const adapter = createApplicationSession({
    getSession: async () => ({ data: { session }, error: null }),
    onAuthStateChange(callback) {
      onChange = callback;
      return { data: { subscription: { unsubscribe() { unsubscribed = true; } } } };
    },
  });
  const users = [];
  const unsubscribe = adapter.subscribe((userId, event) => users.push([userId, event]));
  assert.equal(await adapter.getSession(), null);
  session = { user: { id: 'student-id' }, access_token: 'session-token' };
  onChange('SIGNED_IN', session);
  assert.deepEqual(await adapter.getSession(), { userId: 'student-id', accessToken: 'session-token' });
  onChange('PASSWORD_RECOVERY', session);
  onChange('SIGNED_OUT', null);
  assert.deepEqual(users, [['student-id', 'SIGNED_IN'], ['student-id', 'PASSWORD_RECOVERY'], [null, 'SIGNED_OUT']]);
  unsubscribe();
  assert.equal(unsubscribed, true);
});

test('Data API requests target the api schema and submit only an opening and statement', async t => {
  const accessToken = 'test-session-token';
  const fetchMock = t.mock.method(globalThis, 'fetch', async (_, request) => {
    if (request.method === 'GET') return Response.json([{ role: 'student' }]);
    return Response.json('42');
  });
  const api = applicationApi({ ...config, accessToken });
  assert.equal(await api.viewer(), 'student');
  assert.equal(await api.submit('9007199254740993', 'My statement'), '42');

  const [[getUrl, getRequest], [postUrl, postRequest]] = fetchMock.mock.calls.map(call => call.arguments);
  assert.equal(getUrl, `${config.supabaseUrl}/rest/v1/viewer`);
  assert.equal(getRequest.headers['Accept-Profile'], 'api');
  assert.equal(getRequest.headers.Authorization, `Bearer ${accessToken}`);
  assert.equal(postUrl, `${config.supabaseUrl}/rest/v1/rpc/submit_application`);
  assert.equal(postRequest.headers['Content-Profile'], 'api');
  assert.equal(postRequest.headers.Authorization, `Bearer ${accessToken}`);
  assert.deepEqual(JSON.parse(postRequest.body), {
    p_opening_id: '9007199254740993',
    p_statement: 'My statement',
  });
});
