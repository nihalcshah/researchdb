import assert from 'node:assert/strict';
import test from 'node:test';
import { applicationApi } from '../public/application-api.js';
import { applicationSession } from '../public/application-session.js';

const config = {
  supabaseUrl: 'https://researchdb.example.invalid',
  publishableKey: 'sb_publishable_example',
};

test('the sign-in stub starts signed out', async () => {
  assert.equal(await applicationSession.getSession(), null);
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
