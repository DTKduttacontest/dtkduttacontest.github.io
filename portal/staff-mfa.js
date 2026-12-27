// The database and staff functions independently enforce the signed AAL claim.
// Keep setup material in the current view only, with no external QR service.
export async function staffStep(auth, recovery = false) {
  const { data: level, error } = await auth.mfa.getAuthenticatorAssuranceLevel();
  if (error || !["aal1", "aal2"].includes(level?.currentLevel) ||
      !["aal1", "aal2"].includes(level.nextLevel)) throw new Error("Session unavailable");
  if (level.currentLevel === "aal2") {
    if (level.nextLevel !== "aal2") throw new Error("Refresh session");
    return { mode: "ready" };
  }
  const { data, error: listError } = await auth.mfa.listFactors();
  if (listError || !Array.isArray(data?.all)) throw new Error("Factors unavailable");
  const verified = data.all.filter(f => f.status === "verified");
  const factors = verified.filter(f => f.factor_type === "totp" && f.id);
  if (factors.length) return { mode: "challenge", factors };
  // A stale session or a different verified factor must never trigger a replacement.
  if (verified.length || level.nextLevel !== "aal1") throw new Error("Check your authenticator");
  return { mode: recovery ? "ready" : "enroll" };
}

export async function verifyCode(auth, factorId, code) {
  if (!factorId || !/^\d{6}$/.test(code)) throw new Error("Six digits required");
  const { data, error } = await auth.mfa.challenge({ factorId });
  if (error || !data?.id) throw error || new Error("Challenge unavailable");
  const result = await auth.mfa.verify({ factorId, challengeId: data.id, code });
  if (result.error) throw result.error;
}

function problem(error) {
  if (error?.status === 429) return "Too many attempts. Wait a few minutes before trying again.";
  if (error?.code === "mfa_verification_failed" || error?.code === "mfa_challenge_expired") {
    return "That code didn’t work. Wait for a new one and check that your phone’s time is set automatically.";
  }
  if (error?.code === "mfa_totp_enroll_disabled" || error?.code === "mfa_totp_verify_disabled") {
    return "Authenticator sign-in is unavailable. Please contact the contest organiser.";
  }
  return "We couldn’t confirm that request. Check your connection and try again, or sign out and come back.";
}

export function showStaffStep(root, auth, step, { retry, signOut, recovery = false }) {
  root.innerHTML = `<div class="portal-shell">
    <section class="portal-card staff-check" aria-labelledby="staff-title">
      <div class="staff-top"><p class="portal-eyebrow">${recovery ? "Password reset" : "Mentor sign-in"}</p>
        <button class="portal-link-button" type="button" id="staff-exit">Sign out</button></div>
      <h1 id="staff-title" tabindex="-1"></h1>
      <div id="staff-step"></div>
      <p role="alert" class="portal-form-message portal-error" id="staff-status"></p>
    </section></div>`;
  const find = selector => root.querySelector(selector);
  const card = find(".staff-check"), title = find("#staff-title"), body = find("#staff-step");
  const message = find("#staff-status"), exit = find("#staff-exit");
  const active = () => card.isConnected;
  exit.onclick = () => {
    body.replaceChildren();
    exit.disabled = true;
    signOut();
  };
  function heading(text) {
    title.textContent = text;
    title.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  function codeForm(factors, setup) {
    heading(setup ? "Link your authenticator" : "Check your authenticator");
    body.innerHTML = `${setup ? `
      <p>In your authenticator app, add an account and scan this QR code.</p>
      <img alt="Private setup code for your authenticator" id="staff-qr" width="180" height="180">
      <details id="staff-key"><summary>Using this phone? Enter a setup key instead</summary>
        <p>Choose “Enter a setup key” in your app. Name it D.T.K. Dutta Contest and choose “Time based”.</p>
        <code></code>
      </details>
      <p class="staff-note">Keep the QR code and key private. Enter the code from your app below to finish.</p>` :
      `<p>Enter the current code for D.T.K. Dutta Contest from your authenticator app.</p>`}
      <form novalidate>
        ${factors.length > 1 ? `<div class="portal-field"><label for="staff-factor">Authenticator</label>
          <select id="staff-factor"></select></div>` : ""}
        <div class="portal-field"><label for="staff-code">6-digit code</label>
          <input id="staff-code" type="text" inputmode="numeric" autocomplete="one-time-code" spellcheck="false"
            required aria-describedby="staff-status" autocapitalize="off" placeholder="000000">
        </div>
        <button class="portal-button" type="submit">${setup ? "Finish setup" : "Verify and continue"}</button>
      </form>
      ${setup ? "" : `<details><summary>Lost access to your phone?</summary>
        <p>Try your authenticator backup. If you still can’t sign in, contact the contest organiser for an identity check. A password reset keeps this step in place.</p></details>`}`;
    const picker = find("#staff-factor");
    if (picker) factors.forEach((f, i) => picker.add(new Option(f.friendly_name || `Authenticator ${i + 1}`, f.id)));
    const field = find("#staff-code");
    if (setup) {
      const qr = find("#staff-qr");
      if (/^data:image\/svg\+xml[;,]/i.test(setup.qr_code || "")) qr.src = setup.qr_code;
      else qr.hidden = true;
      qr.onerror = () => { qr.hidden = true; find("#staff-key").open = true; };
      find("#staff-key code").textContent = setup.secret;
      if (qr.hidden) find("#staff-key").open = true;
    } else field.focus();
    const button = find("form button");
    find("form").onsubmit = async event => {
      event.preventDefault();
      if (button.disabled || !active()) return;
      const code = field.value.replace(/\s/g, "");
      if (!/^\d{6}$/.test(code)) {
        message.textContent = "Enter all six digits from your app.";
        field.focus();
        return;
      }
      message.textContent = "";
      button.disabled = field.disabled = true;
      if (picker) picker.disabled = true;
      const label = button.textContent;
      button.textContent = "Checking…";
      try {
        await verifyCode(auth, picker?.value || factors[0].id, code);
      } catch (error) {
        if (!active()) return;
        message.textContent = problem(error);
        button.disabled = field.disabled = false;
        if (picker) picker.disabled = false;
        button.textContent = label;
        field.value = "";
        field.focus();
        return;
      }
      if (active()) {
        body.replaceChildren();
        retry(); // Re-read session, profile and assurance before opening any staff data.
      }
    };
  }

  if (step.mode === "challenge") return codeForm(step.factors);
  if (step.mode !== "enroll") {
    heading("We couldn’t check your sign-in");
    body.innerHTML = `<p>Check your connection and try again. If this continues, sign out and sign in again, or contact the contest organiser.</p>
      <button type="button" class="portal-button">Try again</button>`;
    find("#staff-step button").onclick = retry;
    return;
  }
  heading("Protect your mentor account");
  body.innerHTML = `<p>Mentors need a second step to open student work. Set it up once, then use a six-digit code each time you sign in.</p>
    <p>Open an authenticator app such as Google Authenticator or Microsoft Authenticator. Enable its secure backup so you can change phones later.</p>
    <button class="portal-button" type="button">Set up authenticator</button>`;
  const button = find("#staff-step button");
  button.onclick = async () => {
    if (button.disabled || !active()) return;
    message.textContent = "";
    button.disabled = true;
    button.textContent = "Preparing setup…";
    try {
      // Recheck in case setup was completed in another tab or on another device.
      if ((await staffStep(auth)).mode !== "enroll") return active() && retry();
      if (!active()) return;
      const { data, error } = await auth.mfa.enroll({
        factorType: "totp", issuer: "D.T.K. Dutta Contest",
        friendlyName: "DTK portal " + crypto.randomUUID().slice(0, 8),
      });
      if (error || !data?.id || !data.totp?.secret) throw error || new Error("Setup unavailable");
      if (active()) codeForm([{ id: data.id }], data.totp);
    } catch (error) {
      if (!active()) return;
      button.disabled = false;
      button.textContent = "Try again";
      message.textContent = problem(error);
    }
  };
}
