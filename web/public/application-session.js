// Sign-in integration point. A real provider returns { userId, accessToken }
// for its current user and notifies listeners when the signed-in user changes.
export const applicationSession = {
  async getSession() {
    return null;
  },
  subscribe() {
    return () => {};
  },
};
