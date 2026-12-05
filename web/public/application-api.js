// Sends application requests to the Supabase Data API with the current user session.

export function applicationApi({ supabaseUrl, publishableKey, accessToken, signal }) {
  // PostgREST uses separate schema headers for reads and writes.
  async function request(path, body) {
    const headers = { apikey: publishableKey, Authorization: `Bearer ${accessToken}` };
    if (body) {
      headers['Content-Profile'] = 'api';
      headers['Content-Type'] = 'application/json';
    } else {
      headers['Accept-Profile'] = 'api';
    }
    const response = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
      method: body ? 'POST' : 'GET', headers,
      body: body ? JSON.stringify(body) : undefined, signal, cache: 'no-store',
    });
    if (response.ok) return response.json();
    const error = await response.json().catch(() => ({}));
    const messages = {
      '23505': 'You already applied to this opening.',
      '22023': 'Enter a statement of interest.',
      '42501': 'Your account does not have access to this action.',
      PT409: 'This opening is no longer accepting applications.',
    };
    throw new Error(response.status === 401 ? 'Sign in again to continue.'
      : Object.hasOwn(messages, error?.code) ? messages[error.code] : 'The request failed. Try again.');
  }

  // The database resolves the viewer role and the submitter from the access token.
  return {
    viewer: async () => (await request('viewer'))[0]?.role,
    openings: () => request('openings?order=application_deadline.asc,opening_title.asc'),
    myApplications: () => request('my_applications?order=applied_at.desc'),
    projectApplications: () => request('project_applications?order=applied_at.desc'),
    submit: (openingId, statement) => request('rpc/submit_application', {
      p_opening_id: openingId, p_statement: statement,
    }),
  };
}
