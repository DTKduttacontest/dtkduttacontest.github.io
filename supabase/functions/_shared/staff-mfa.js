// getUser has already established the caller. Check the signed assurance
// claim on that exact token, never a profile field or user-editable metadata.
export async function hasStaffMfa(auth, token, userId) {
  if (!token || !userId) return false;
  try {
    const { data, error } = await auth.getClaims(token);
    return !error && data?.claims?.sub === userId && data.claims.aal === "aal2";
  } catch {
    return false;
  }
}

export const staffMfaMessage = "Please verify your sign-in with the authenticator app in the portal.";
