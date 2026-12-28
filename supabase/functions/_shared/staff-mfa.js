// The server has already validated the bearer token with getUser. Bind the
// signed session to that same user. Check permissions against the database.
export async function hasStaffSession(auth, token, userId) {
  if (!token || !userId) return false;
  try {
    const { data, error } = await auth.getClaims(token);
    return !error && data?.claims?.sub === userId && ["aal1", "aal2"].includes(data.claims.aal);
  } catch {
    return false;
  }
}

export const staffSessionMessage = "Your portal session could not be verified. Please sign in again.";
