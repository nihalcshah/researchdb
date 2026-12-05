// Adapts Supabase Auth sessions and events for the applications workspace.

export function createApplicationSession(auth) {
  return {
    async getSession() {
      const { data, error } = await auth.getSession();
      if (error) throw error;
      const session = data.session;
      return session ? { userId: session.user.id, accessToken: session.access_token } : null;
    },
    // Forward the user ID and event, and return a function that removes the listener.
    subscribe(callback) {
      const { data: { subscription } } = auth.onAuthStateChange((event, session) => {
        callback(session?.user.id ?? null, event);
      });
      return () => subscription.unsubscribe();
    },
  };
}
