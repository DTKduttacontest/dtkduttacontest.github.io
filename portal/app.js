import { preparePortalUpload, transferPdf } from "./upload-retry.js?v=mobile-1";
import { finishRequest, waitForTransfer, waitingFor, showServices } from "./transfer-status.js?v=queue-1";
import { taskBell } from "./pending-tasks.js?v=prepare-1";
import { PORTAL_CONFIG } from "./portal-config.js";
import { hasPdf, mountUploadControls } from "./upload-controls.js?v=pdf-1";
import { showPortalPdf, closePortalPdf } from "./pdf-reader.js?v=mobile-1";

const INDEPENDENT = "Independent participant";
const SCHOOLS = [
  "St. Joseph's Bhagalpur",
  "Mt. Carmel Bhagalpur",
  "St. Teresa's Aligunj",
  "St. Teresa's Bypass",
  "St. Paul's Bhagalpur",
  "Don Bosco Bhagalpur",
  INDEPENDENT,
];

const SECTIONS = ["A", "B", "C", "D", "E", "F", "G", "H"];

const SUBJECTS = [
  { slug: "history", label: "History", mark: "H", color: "#8e4b3b", pale: "#f8ebe7" },
  { slug: "geography", label: "Geography", mark: "G", color: "#39756c", pale: "#e8f5f1" },
  { slug: "biology", label: "Biology", mark: "B", color: "#4e7b43", pale: "#edf6e9" },
  { slug: "physics", label: "Physics", mark: "P", color: "#4c5c96", pale: "#eceef8" },
  { slug: "chemistry", label: "Chemistry", mark: "C", color: "#9a5d2d", pale: "#fbefe5" },
  { slug: "computer-science", label: "Computer Science", mark: "CS", color: "#276b98", pale: "#e8f3fa" },
  { slug: "english-literature", label: "English Literature", mark: "E", color: "#7d4d83", pale: "#f5ebf6" },
  { slug: "hindi-literature", label: "Hindi Literature", mark: "हि", color: "#a44755", pale: "#faebed" },
];

const flowerReviewUrl = "../tree-of-inquiry/?review=1&v=9e83dd8";
const app = document.querySelector("#portal-app");
const configReady = Boolean(PORTAL_CONFIG.supabaseUrl && PORTAL_CONFIG.supabaseAnonKey);
const functionBase = PORTAL_CONFIG.functionsUrl || (PORTAL_CONFIG.supabaseUrl ? `${PORTAL_CONFIG.supabaseUrl.replace(/\/$/, "")}/functions/v1` : "");
let portalAvailable = configReady;
let supabase = null;

const state = {
  authMode: "sign-in",
  session: null,
  user: null,
  profile: null,
  templates: [],
  myVersions: [],
  submissions: [],
  subjectCounts: null,
  staffPage: null,
  comments: [],
  openSubject: null,
  selectedSubmission: null,
  dashboardNotice: null,
};

let showStudioTask = null;
const bell = taskBell(document.querySelector("#portal-tasks"), {
  async read(signal) {
    const { data, error } = await supabase.rpc("portal_pending_tasks").abortSignal(signal);
    if (error) throw error;
    return data;
  },
  label: slug => subjectBySlug(slug)?.label || "workbook",
  escape: escapeHtml,
  navigate: openPendingTask,
});

function focusTask(target) {
  if (!target) return;
  target.classList.add("portal-task-target");
  if (!target.matches("button")) target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "center" });
}

async function openPendingTask(task) {
  if (!state.profile || !state.session || state.profile.id !== state.session.user.id) return;
  if (app.querySelector('button[type=submit]:disabled, #dtk-class-eight[aria-busy="true"], #dtk-file-dialog[open]')) {
    alert("Please finish your current action before opening another task.");
    return;
  }
  const studio = document.querySelector("#workbook-studio");
  const inStudio = ["prepare","designer","request","peer"].includes(task.kind);
  if (inStudio && studio && showStudioTask) return showStudioTask(task);

  const dirty = [...app.querySelectorAll('input[type=file], textarea, input[type=text]')].some(field =>
    field.files?.length || (!field.readOnly && field.value.trim() && field.value !== field.defaultValue));
  if (dirty && !confirm("Leave this page? Your unsaved changes will be lost.")) return;
  if (task.kind === "flowers") {
    if (state.profile.role === "mentor" && state.profile.approved_at) window.location.assign(flowerReviewUrl);
    return;
  }
  clearStudioRoute();
  if (inStudio && canDesignWorkbooks()) {
    const url = new URL(window.location.href);
    url.searchParams.set("workbook","studio");
    if (task.kind === "peer") url.searchParams.set("review",task.project);
    window.history.replaceState(window.history.state, "", url);
    return openWorkbookStudio(task);
  }
  if (task.kind === "approval" && state.profile.role === "admin") return renderMentorApprovals(task.approval);
  if (subjectBySlug(task.subject)) return loadDashboard(task);
}

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function subjectBySlug(slug) {
  return SUBJECTS.find((subject) => subject.slug === slug);
}

function formatDate(value, includeTime = false) {
  if (!value) return "Not submitted yet";
  const options = includeTime
    ? { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }
    : { day: "numeric", month: "short", year: "numeric" };
  return new Intl.DateTimeFormat("en-IN", options).format(new Date(value));
}

function initials(name) {
  return String(name || "D")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
}

function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function isStaff(profile = state.profile) {
  return ["mentor", "admin"].includes(profile?.role);
}

function canDesignWorkbooks(profile = state.profile) {
  return profile?.role === "admin" || (profile?.role === "mentor" && Boolean(profile.approved_at));
}

function statusPill(status) {
  const label = status === "reviewed" ? "Reviewed" : status === "needs_revision" ? "Needs revision" : status === "submitted" ? "Submitted" : "Uploading";
  const className = status === "reviewed" ? "reviewed" : status === "needs_revision" || status === "uploading" ? "pending" : "";
  return `<span class="portal-pill ${className}">${label}</span>`;
}

function emptyState(title, body) {
  return `<div class="portal-empty-viewer"><div><strong>${escapeHtml(title)}</strong><br><span>${escapeHtml(body)}</span></div></div>`;
}

function studentAffiliation({ school, class_level, section }) {
  return school === INDEPENDENT ? INDEPENDENT : `${school} · Class ${class_level} · ${section}`;
}

function schoolOptions(selected = "") {
  return [`<option value="">Choose a school</option>`, ...SCHOOLS.map((school) => `<option value="${escapeHtml(school)}" ${school === selected ? "selected" : ""}>${escapeHtml(school)}</option>`)].join("");
}

function sectionOptions(selected = "") {
  return [`<option value="">Choose section</option>`, ...SECTIONS.map((section) => `<option value="${section}" ${section === selected ? "selected" : ""}>${section}</option>`)].join("");
}

function configNotice() {
  if (portalAvailable) return "";
  if (!configReady) return `<div class="portal-notice portal-warning"><strong>Portal setup in progress.</strong> Account creation and uploads will open after the secure email and Drive services are connected. The public website itself remains unchanged.</div>`;
  return `<div class="portal-notice portal-warning"><strong>The portal could not be loaded.</strong> Check your internet connection and refresh this page. If it continues, contact the contest team.</div>`;
}

function renderLanding(message = "", type = "", registrationDefaults = {}) {
  bell.connect(null);
  showStudioTask = null;
  const signingIn = state.authMode === "sign-in";
  app.innerHTML = `
    <div class="portal-shell portal-landing">
      <section class="portal-landing-intro">
        <p class="portal-eyebrow">A secure learning workspace</p>
        <h1>Learn, submit, and receive thoughtful feedback.</h1>
        <p class="portal-lede">Use one account to open the current workbook for each subject, submit a scanned PDF, and read mentor feedback in the same place.</p>
        <ol class="portal-landing-points">
          <li><span class="portal-point-number">1</span><strong>Make your profile</strong><span>Join with your school or take part independently.</span></li>
          <li><span class="portal-point-number">2</span><strong>Work subject by subject</strong><span>Open the newest workbook PDF and submit only your completed PDF scan.</span></li>
          <li><span class="portal-point-number">3</span><strong>Keep the conversation together</strong><span>Mentors can review submissions and leave feedback under the right piece of work.</span></li>
        </ol>
      </section>
      <section class="portal-card portal-auth-card" aria-labelledby="auth-title">
        <div class="portal-auth-heading">
          <h2 id="auth-title">${signingIn ? "Sign in" : "Create your account"}</h2>
          <p>${signingIn ? "Use the email address and password connected to your profile." : "Students verify their email. Mentor accounts need email verification and contest approval."}</p>
        </div>
        <div class="portal-auth-tabs" role="tablist" aria-label="Account option">
          <button type="button" id="show-sign-in" role="tab" aria-selected="${signingIn}">Sign in</button>
          <button type="button" id="show-sign-up" role="tab" aria-selected="${!signingIn}">Create account</button>
        </div>
        ${configNotice()}
        ${signingIn ? signInForm() : signUpForm(registrationDefaults)}
        ${message ? `<p class="portal-form-message ${type === "error" ? "portal-error" : type === "success" ? "portal-success" : ""}">${escapeHtml(message)}</p>` : ""}
      </section>
    </div>`;

  document.querySelector("#show-sign-in").addEventListener("click", () => {
    state.authMode = "sign-in";
    renderLanding();
  });
  document.querySelector("#show-sign-up").addEventListener("click", () => {
    state.authMode = "sign-up";
    renderLanding();
  });
  if (signingIn) bindSignIn();
  else bindSignUp();
}

function signInForm() {
  return `
    <form id="sign-in-form" class="portal-form" novalidate>
      <div class="portal-form-grid">
        <div class="portal-field portal-span-two"><label for="sign-in-email">Email address <span class="portal-required">*</span></label><input id="sign-in-email" name="email" type="email" autocomplete="email" required /></div>
        <div class="portal-field portal-span-two"><label for="sign-in-password">Password <span class="portal-required">*</span></label><input id="sign-in-password" name="password" type="password" autocomplete="current-password" required /></div>
      </div>
      <div class="portal-button-row"><button class="portal-button" type="submit" ${portalAvailable ? "" : "disabled"}>Sign in</button><button class="portal-text-button" id="forgot-password" type="button" ${portalAvailable ? "" : "disabled"}>Forgot password?</button></div>
      <p class="portal-form-help">Missing your link? <button class="portal-text-button" id="resend-verification" type="button" ${portalAvailable ? "" : "disabled"}>Resend verification email</button></p>
      <p class="portal-form-message" id="sign-in-message" role="status"></p>
    </form>`;
}

function signUpForm(defaults = {}) {
  return `
    <form id="sign-up-form" class="portal-form" novalidate>
      <label aria-hidden="true" style="position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden">Leave this blank
        <input id="signup-website" tabindex="-1" name="website" type="text" autocomplete="off" />
      </label>
      <div class="portal-form-grid">
        <fieldset class="portal-account-type portal-span-two">
          <legend>Account type <span class="portal-required">*</span></legend>
          <div class="portal-role-choices">
            <label class="portal-role-choice"><input type="radio" name="role" value="student" ${defaults.requestedRole !== "mentor" ? "checked" : ""} />Student</label>
            <label class="portal-role-choice"><input type="radio" name="role" value="mentor" ${defaults.requestedRole === "mentor" ? "checked" : ""} />Mentor</label>
          </div>
        </fieldset>
        <div class="portal-field portal-span-two"><label for="full-name">Full name <span class="portal-required">*</span></label><input id="full-name" name="displayName" maxlength="90" value="${escapeHtml(defaults.displayName || "")}" autocomplete="name" required /></div>
        <div class="portal-field portal-span-two"><label for="sign-up-email">Email address <span class="portal-required">*</span></label><input id="sign-up-email" name="email" type="email" value="${escapeHtml(defaults.email || "")}" autocomplete="email" required /></div>
        <div class="portal-field portal-span-two"><label for="sign-up-password">Password <span class="portal-required">*</span></label><input id="sign-up-password" name="password" type="password" minlength="10" autocomplete="new-password" required /></div>
        <div class="portal-field portal-span-two" data-student-field>
          <label for="school">School <span class="portal-required">*</span></label>
          <select id="school" name="school" aria-describedby="school-help">${schoolOptions(defaults.school)}</select>
          <span id="school-help" class="portal-form-help">Joining on your own? Choose “${INDEPENDENT}” to skip class and section.</span>
        </div>
        <div class="portal-field" data-student-field><label for="class-level">Class <span class="portal-required">*</span></label><select id="class-level" name="classLevel"><option value="">Choose class</option><option value="8" ${defaults.classLevel === "8" ? "selected" : ""}>Class 8</option><option value="9" ${defaults.classLevel === "9" ? "selected" : ""}>Class 9</option></select></div>
        <div class="portal-field" data-student-field><label for="section">Section <span class="portal-required">*</span></label><select id="section" name="section">${sectionOptions(defaults.section)}</select></div>
      </div>
      <div class="portal-button-row"><button class="portal-button" type="submit" ${portalAvailable ? "" : "disabled"}>Send verification email</button></div>
      <p id="sign-up-message" class="portal-form-message" role="status"></p>
      <p class="portal-form-help">A mentor applicant does not get access until the contest super-admin approves the request. Student profiles stay within the portal. When a mentor accepts a Tree of Inquiry question, the mentor’s display name and review date appear on its public card.</p>
    </form>`;
}

function bindSignIn() {
  const form = document.querySelector("#sign-in-form");
  const emailInput = document.querySelector("#sign-in-email");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (form.querySelector("button[type=submit]").disabled) return;
    const email = emailInput.value.trim().toLowerCase();
    const password = String(new FormData(form).get("password") || "");
    const message = document.querySelector("#sign-in-message");
    if (!email || !password) return setMessage(message, "Enter both your email address and password.", "error");
    setFormBusy(form, true, "Signing in…");
    try {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
    } catch (error) {
      if (!form.isConnected) return;
      if (error?.code === "email_not_confirmed" || /email not confirmed/i.test(error?.message)) {
        return renderEmailRequest("signup", email);
      }
      setMessage(message, authErrorMessage(error), "error");
      return;
    } finally {
      setFormBusy(form, false);
    }
    await bootAuthenticated();
  });
  document.querySelector("#forgot-password").onclick = () => renderEmailRequest("recovery", emailInput.value);
  document.querySelector("#resend-verification").onclick = () => renderEmailRequest("signup", emailInput.value);
}

function authErrorMessage(error) {
  if (error?.status === 429 || /^over_.*rate_limit$/.test(error?.code)) {
    return "Too many requests. Check your inbox and spam folder, then wait a few minutes before trying again.";
  }
  if (error?.code === "same_password") return "Choose a password different from your current one.";
  if (["otp_expired", "session_expired", "session_not_found"].includes(error?.code)) {
    return "This link is no longer valid. Request a new link and open the most recent email.";
  }
  if (error?.code === "email_address_not_authorized" || error?.code === "unexpected_failure" || error?.status >= 500) {
    return "The portal could not complete your request. Please try again later or contact the contest team.";
  }
  if (!error?.message || error?.status === 0 || /network|fetch|timeout|timed out|load failed|offline/i.test(error.message)) {
    return "We couldn’t reach the portal. Check your internet connection and try again.";
  }
  return humanError(error.message);
}

function emailRedirect() {
  return `${window.location.origin}${window.location.pathname}`;
}

// The server enforces its own limits. Keep a brief, in-memory countdown
// across screen changes, separate for each address and type of email.
const emailWait = new Map();
const emailInFlight = new Set();

function bindEmailForm(form, input, message, kind, send) {
  const button = form.querySelector("button[type=submit]");
  const label = button.textContent;
  const address = () => input.value.trim().toLowerCase();
  const key = () => `${kind}:${address()}`;
  let timer;
  let sending = false;
  function refresh() {
    clearTimeout(timer);
    if (!form.isConnected || sending) return;
    if (emailInFlight.has(key())) {
      button.disabled = true;
      button.textContent = "Sending…";
      timer = setTimeout(refresh, 1000);
      return;
    }
    const until = emailWait.get(key()) || 0;
    const seconds = Math.ceil((until - Date.now()) / 1000);
    button.disabled = !portalAvailable || seconds > 0;
    button.textContent = seconds > 0 ? `${label} (${seconds}s)` : label;
    if (seconds > 0) timer = setTimeout(refresh, 1000);
  }
  input.addEventListener("input", () => {
    setMessage(message, "");
    refresh();
  });
  refresh();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    refresh();
    if (sending || button.disabled) return;
    const email = address();
    if (!/^\S+@\S+\.\S+$/.test(email)) return setMessage(message, "Enter a valid email address.", "error");
    const requestKey = key();
    sending = true;
    emailInFlight.add(requestKey);
    button.disabled = true;
    button.textContent = "Sending…";
    const readOnly = input.readOnly;
    input.readOnly = true;
    setMessage(message, "");
    function pause() {
      const until = Date.now() + 60000;
      emailWait.set(requestKey, until);
      setTimeout(() => {
        if (emailWait.get(requestKey) === until) emailWait.delete(requestKey);
      }, 60000);
    }
    try {
      await send(email, pause);
    } catch (error) {
      if (error?.status === 429 || /^over_.*rate_limit$/.test(error?.code)) pause();
      setMessage(message, authErrorMessage(error), "error");
    } finally {
      emailInFlight.delete(requestKey);
      sending = false;
      input.readOnly = readOnly;
      refresh();
    }
  });
}

function renderEmailRequest(kind, email = "", registration = null) {
  const reset = kind === "recovery";
  const title = reset ? "Reset your password" : registration ? "Check your inbox" : "Verify your email";
  const help = reset ? "Enter your account email to request a password reset link."
    : registration ? "Open the verification link in your email to finish creating your account. Check your spam folder if it hasn’t arrived."
    : "Enter the address you used to create your account. Open the newest verification link to finish signing up.";
  app.innerHTML = `
    <div class="portal-shell">
      <section class="portal-card" style="max-width: 520px; margin: 2rem auto;" aria-labelledby="email-title">
        <div class="portal-auth-heading"><h2 id="email-title" tabindex="-1">${title}</h2><p>${help}</p></div>
        <form id="auth-email-form" class="portal-form" novalidate>
          <div class="portal-field"><label for="auth-email-input">Email address</label><input id="auth-email-input" name="email" type="email" autocomplete="email" required ${registration ? "readonly" : ""} /></div>
          <div class="portal-button-row">
            <button class="portal-button" type="submit">${reset ? "Send reset link" : "Resend verification email"}</button>
            ${registration ? `<button class="portal-text-button" id="back-to-signup" type="button">Edit account details</button>` : ""}
            <button class="portal-text-button" id="back-to-signin" type="button">Back to sign in</button>
          </div>
          <p id="auth-email-message" class="portal-form-message" role="status"></p>
        </form>
      </section>
    </div>`;
  const form = document.querySelector("#auth-email-form");
  const input = document.querySelector("#auth-email-input");
  const message = document.querySelector("#auth-email-message");
  input.value = email.trim();
  document.querySelector("#email-title").focus();
  document.querySelector("#back-to-signin").onclick = () => {
    state.authMode = "sign-in";
    renderLanding();
    document.querySelector("#sign-in-email").value = input.value;
  };
  if (registration) document.querySelector("#back-to-signup").onclick = () => {
    state.authMode = "sign-up";
    renderLanding("", "", registration);
  };
  bindEmailForm(form, input, message, kind, async (address, pause) => {
    const { error } = reset
      ? await supabase.auth.resetPasswordForEmail(address, { redirectTo: emailRedirect() })
      : await supabase.auth.resend({ type: "signup", email: address, options: { emailRedirectTo: emailRedirect() } });
    if (error && !["user_not_found", "email_exists", "user_already_exists", "email_already_confirmed"].includes(error.code)) {
      throw error;
    }
    pause();
    setMessage(message, reset
      ? "If you have an account, check your inbox and spam folder for a reset link. Use the newest email."
      : "If your account still needs verification, check your inbox and spam folder for the newest link.", "success");
  });
}

function renderChooseNewPassword(message = "", type = "") {
  bell.connect(null);
  showStudioTask = null;
  app.innerHTML = `
    <div class="portal-shell">
      <section class="portal-card" style="max-width: 620px; margin: 3rem auto;">
        <div class="portal-auth-heading"><p class="portal-eyebrow">Password reset</p><h2>Choose a new password</h2><p>Choose a new password for your portal account. It must be at least 10 characters.</p></div>
        <form id="new-password-form" class="portal-form" novalidate>
          <div class="portal-form-grid">
            <div class="portal-field portal-span-two"><label for="new-password">New password <span class="portal-required">*</span></label><input id="new-password" name="password" type="password" minlength="10" autocomplete="new-password" required /></div>
            <div class="portal-field portal-span-two"><label for="confirm-password">Confirm new password <span class="portal-required">*</span></label><input id="confirm-password" name="confirmPassword" type="password" minlength="10" autocomplete="new-password" required /></div>
          </div>
          <div class="portal-button-row"><button class="portal-button" type="submit">Save new password</button></div>
          <p id="new-password-message" role="status" class="portal-form-message ${type === "error" ? "portal-error" : ""}">${escapeHtml(message)}</p>
        </form>
      </section>
    </div>`;
  document.querySelector("#new-password-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const password = String(values.get("password") || "");
    const confirmPassword = String(values.get("confirmPassword") || "");
    const messageElement = document.querySelector("#new-password-message");
    if (password.length < 10) return setMessage(messageElement, "Choose a password with at least 10 characters.", "error");
    if (password !== confirmPassword) return setMessage(messageElement, "The two passwords do not match.", "error");
    if (form.querySelector("button[type=submit]").disabled) return;
    setFormBusy(form, true, "Saving…");
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
    } catch (error) {
      setMessage(messageElement, authErrorMessage(error), "error");
      return;
    } finally {
      setFormBusy(form, false);
    }
    if (!form.isConnected) return;
    window.history.replaceState({}, document.title, window.location.pathname);
    await bootAuthenticated();
  });
}

function registrationProfile(registration) {
  const school = registration.requestedRole === "student" ? registration.school : null;
  const withClass = school && school !== INDEPENDENT;
  return {
    display_name: registration.displayName,
    school,
    class_level: withClass ? Number(registration.classLevel) : null,
    section: withClass ? registration.section : null,
    requested_role: registration.requestedRole,
  };
}

function bindSignUp() {
  syncRegistrationFields();
  document.querySelector("#school").addEventListener("change", syncRegistrationFields);
  document.querySelectorAll('input[name="role"]').forEach((input) => input.addEventListener("change", syncRegistrationFields));
  const form = document.querySelector("#sign-up-form");
  const message = document.querySelector("#sign-up-message");
  bindEmailForm(form, document.querySelector("#sign-up-email"), message, "signup", async (email, pause) => {
    const values = new FormData(form);
    const password = String(values.get("password") || "");
    if (String(values.get("website") || "").trim()) {
      return setMessage(message, "Please leave the website field empty. If it was autofilled, try again without autofill.", "error");
    }
    const registration = {
      displayName: String(values.get("displayName") || "").trim(),
      email,
      school: String(values.get("school") || ""),
      classLevel: String(values.get("classLevel") || ""),
      section: String(values.get("section") || ""),
      requestedRole: String(values.get("role") || "student"),
    };
    if (/https?:\/\/|www\.|[\u0000-\u001f\u007f]/i.test(registration.displayName)) {
      return setMessage(message, "Enter your name without links.", "error");
    }
    const validationError = validateRegistration({ ...registration, password });
    if (validationError) return setMessage(message, validationError, "error");
    const { data, error } = await supabase.auth.signUp({
      email, password,
      options: {
        emailRedirectTo: emailRedirect(),
        data: registrationProfile(registration),
      },
    });
    if (error) throw error;
    if (data.session) return completeProfile(registration);
    pause();
    if (form.isConnected) renderEmailRequest("signup", email, registration);
  });
}

function validateRegistration(registration) {
  if (registration.displayName.length < 2) return "Enter the full name that should appear on the profile.";
  if (!/^\S+@\S+\.\S+$/.test(registration.email)) return "Enter a valid email address.";
  if (registration.password.length < 10) return "Choose a password with at least 10 characters.";
  if (!["student", "mentor"].includes(registration.requestedRole)) return "Choose Student or Mentor.";
  if (registration.requestedRole === "student") {
    if (!SCHOOLS.includes(registration.school)) return "Choose your school or select “Independent participant”.";
    if (registration.school === INDEPENDENT) return "";
    if (!['8', '9'].includes(registration.classLevel)) return "Choose Class 8 or Class 9.";
    if (!SECTIONS.includes(registration.section)) return "Choose a section from A through H.";
  }
  return "";
}

function syncRegistrationFields() {
  const role = document.querySelector('input[name="role"]:checked')?.value || "student";
  const independent = document.querySelector("#school").value === INDEPENDENT;
  document.querySelectorAll("[data-student-field]").forEach((field) => {
    const control = field.querySelector("select");
    const required = role === "student" && (control.id === "school" || !independent);
    field.classList.toggle("portal-hidden", !required);
    control.disabled = !required;
    control.required = required;
    if (role !== "student") control.value = "";
  });
}

function profileDataFromMetadata(user) {
  const metadata = user?.user_metadata || {};
  return {
    displayName: metadata.display_name || "",
    email: user?.email || "",
    school: metadata.school || "",
    classLevel: String(metadata.class_level || ""),
    section: metadata.section || "",
    requestedRole: metadata.requested_role || "student",
  };
}

async function completeProfile(registration) {
  const validationError = validateRegistration({ ...registration, password: registration.password || "0123456789" });
  if (validationError) {
    state.authMode = "sign-up";
    renderLanding(validationError, "error", registration);
    return;
  }
  app.innerHTML = `<section class="portal-loading" aria-live="polite"><span class="portal-loading-dot"></span>Creating your profile…</section>`;
  const { data, error } = await invokeFunction("complete-profile", registrationProfile(registration));
  if (error) {
    state.authMode = "sign-up";
    renderLanding(humanError(error.message), "error", registration);
    return;
  }
  if (data?.account_status === "mentor_pending") {
    renderPendingMentor({ approvalEmailSent: data?.approval_email_sent !== false });
    return;
  }
  await bootAuthenticated();
}

function renderPendingMentor({ approvalEmailSent = true } = {}) {
  const deliveryNotice = approvalEmailSent
    ? "Your application is waiting for the super mentor. They can approve it at any time using the code sent to the contest inbox."
    : "Your application is saved. The super mentor needs a new approval code."
  const helpText = approvalEmailSent
    ? "You can sign out. You do not need to apply again."
    : "Request a new code below to send it to the contest inbox."
  app.innerHTML = `
    <div class="portal-shell">
      <section class="portal-card" style="max-width: 700px; margin: 3rem auto; padding: 1.5rem;">
        <p class="portal-eyebrow">Mentor request received</p>
        <h1 style="font-size: clamp(2rem, 4vw, 2.8rem);">Your email is verified. One approval remains.</h1>
        <p class="portal-lede">${escapeHtml(deliveryNotice)}</p>
        <div class="portal-notice portal-warning">You do not need to send us your password or forward your own verification code. The approval code is for the contest administrator only.</div>
        <div class="portal-button-row">${approvalEmailSent ? "" : '<button class="portal-button portal-secondary" id="request-fresh-approval" type="button">Request a new code</button>'}<button class="portal-button" id="pending-sign-out" type="button">Sign out</button></div>
        <p id="pending-approval-message" class="portal-form-message">${escapeHtml(helpText)}</p>
      </section>
    </div>`;
  document.querySelector("#request-fresh-approval")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    const message = document.querySelector("#pending-approval-message");
    button.disabled = true;
    button.dataset.originalText = button.textContent;
    button.textContent = "Checking…";
    const result = await invokeFunction("resend-mentor-approval", {});
    if (!result.error) return renderPendingMentor({ approvalEmailSent: true });
    setMessage(message, humanError(result.error.message), "error");
    button.textContent = button.dataset.originalText;
    button.disabled = false;
  });
  document.querySelector("#pending-sign-out").addEventListener("click", signOut);
}

let bootVersion = 0;

// Use fixed, coarse labels. Never attach the current URL, file names, device
// identifiers or the contents of a workbook to a support request.
function helpContext() {
  const p = state.profile;
  const signedIn = Boolean(p?.id && state.user?.id === p.id &&
    (p.role === "student" || canDesignWorkbooks(p)));
  const isAdmin = signedIn && p.role === "admin";
  const page = !signedIn ? "Sign in" : app.querySelector("#workbook-studio") ? "Workbook Studio"
    : state.openSubject ? "Workbook and feedback" : "Dashboard";
  const device = window.innerWidth <= 600 ? "Phone" : window.innerWidth <= 1024 ? "Tablet" : "Computer";
  return { signedIn, isAdmin, page, device, openReports: isAdmin && new URLSearchParams(location.search).get("support") === "reports" };
}

async function helpRequest(name, params = {}) {
  const identity = state.user?.id;
  const submitting = name === "submit_portal_problem";
  const allowed = () => state.user?.id === identity && (submitting ? helpContext().signedIn : helpContext().isAdmin);
  if (!supabase || !allowed()) throw Error("Sign in again to continue.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  let result;
  try {
    result = await supabase.rpc(name, params).abortSignal(controller.signal);
  } catch {
    result = null;
  } finally {
    clearTimeout(timer);
  }
  if (!allowed()) throw Error("Your session has changed. Sign in again.");
  if (!result || result.error || (name === "portal_open_problems" ? !Array.isArray(result.data) : result.data !== true)) {
    const code = result?.error?.code;
    if (code === "P1301") throw Error("Wait one minute before sending another report.");
    if (code === "P1302") throw Error("You’ve reached three reports in 24 hours. You can still email the contest.");
    if (code === "42501") throw Error("Sign in again to continue.");
    throw Error(submitting ? "We couldn’t confirm receipt. Check your connection and try again or email the contest."
      : "Couldn’t check the reports. Please try again.");
  }
  return result.data;
}

// Help loads independently so it cannot block portal sign-in.
let supportPanel;
const helpTrigger = document.querySelector("[data-portal-help]");
const helpReady = helpTrigger && import("./help.js?v=password-1").then(({ mountHelp }) => {
  supportPanel = mountHelp({
    getContext: helpContext,
    submit: ({category, message, page, device}) => helpRequest("submit_portal_problem", {
      p_category: category, p_message: message, p_page: page, p_device: device,
    }),
    loadReports: () => helpRequest("portal_open_problems"),
    resolveReport: id => helpRequest("resolve_portal_problem", { p_id: id }),
  });
  helpTrigger.disabled = false;
  return supportPanel;
}).catch(() => {
  helpTrigger.disabled = false;
  helpTrigger.textContent = "Email for help";
  helpTrigger.removeAttribute("aria-haspopup");
  helpTrigger.onclick = () => { window.location.href = "mailto:dtkduttacontest@gmail.com"; };
});

async function openLinkedReports(version) {
  if (!helpContext().openReports) return;
  const panel = await helpReady;
  if (!panel || version !== bootVersion || !helpContext().openReports) return;
  panel.open();
  const url = new URL(location.href);
  url.searchParams.delete("support");
  history.replaceState(history.state, "", url);
}

function clearWorkspace() {
  supportPanel?.close();
  ++bootVersion;
  bell.connect(null);
  showStudioTask = null;
  closePortalPdf();
  Object.assign(state, {
    session: null, user: null, profile: null, templates: [], myVersions: [],
    submissions: [], subjectCounts: null, staffPage: null, comments: [], openSubject: null, selectedSubmission: null,
    dashboardNotice: null, authMode: "sign-in",
  });
}

async function bootAuthenticated({ recovery = false } = {}) {
  supportPanel?.close();
  const version = ++bootVersion;
  bell.connect(null);
  showStudioTask = null;
  closePortalPdf();
  if (!supabase) return renderLanding("The portal is not connected yet.", "error");
  app.innerHTML = `<section class="portal-loading" aria-live="polite"><span class="portal-loading-dot"></span>Opening your workspace…</section>`;
  const { data: { session } } = await supabase.auth.getSession();
  if (version !== bootVersion) return;
  if (!session) return renderLanding();
  state.session = session;
  state.user = session.user;
  if (recovery) {
    renderChooseNewPassword();
    return;
  }
  const { data: profile, error } = await supabase.from("profiles").select("*").eq("id", session.user.id).maybeSingle();
  if (version !== bootVersion || state.user?.id !== session.user.id) return;
  if (error) return renderErrorPage(humanError(error.message));
  if (!profile) {
    await completeProfile(profileDataFromMetadata(session.user));
    return;
  }
  state.profile = profile;
  if (profile.role === "mentor_pending") {
    await completeProfile(profileDataFromMetadata(session.user));
    return;
  }
  if (profile.role === "mentor" && !profile.approved_at) {
    renderPendingMentor({ approvalEmailSent: false });
    return;
  }
  bell.connect(profile.role === "student" || canDesignWorkbooks() ? profile.id : null);
  if (canDesignWorkbooks() && new URLSearchParams(window.location.search).get("workbook") === "studio") {
    return openWorkbookStudio();
  }
  await loadDashboard();
  await openLinkedReports(version);
}

let studioStyles;

function loadStudioStyles() {
  if (!studioStyles) {
    studioStyles = new Promise((resolve, reject) => {
      const sheet = document.createElement("link");
      sheet.rel = "stylesheet";
      sheet.href = new URL("./workbook-studio.css?v=studio-desk-1", import.meta.url).href;
      sheet.onload = resolve;
      sheet.onerror = () => {
        sheet.remove();
        studioStyles = null;
        reject(new Error("Workbook styles could not load."));
      };
      document.head.append(sheet);
    });
  }
  return studioStyles;
}

function clearStudioRoute() {
  const url = new URL(window.location.href);
  if (url.searchParams.get("workbook") === "studio") {
    url.searchParams.delete("workbook");
    url.searchParams.delete("review");
    window.history.replaceState(window.history.state, "", url);
  }
}

async function openWorkbookStudio(task = null) {
  showStudioTask = null;
  if (!canDesignWorkbooks()) return loadDashboard();
  const profile = state.profile;
  app.innerHTML = `<div class="portal-shell">
    <div class="portal-dashboard-toolbar" style="flex-direction:row;align-items:center;flex-wrap:wrap;margin:0 0 1rem">
      <button class="portal-back-link" style="margin:0;min-height:44px" id="back-dashboard" type="button">← Back to dashboard</button>
      <button class="portal-link-button portal-small" style="min-height:44px" id="sign-out" type="button">Sign out</button>
    </div>
    <div id="workbook-studio"><div role="status" class="portal-loading">Opening the workbook studio…</div></div>
  </div>`;
  const root = document.querySelector("#workbook-studio");
  const onBack = () => {
    if (!root.isConnected) return;
    clearStudioRoute();
    return loadDashboard();
  };
  document.querySelector("#back-dashboard").addEventListener("click", onBack);
  document.querySelector("#sign-out").addEventListener("click", signOut);
  try {
    const [{ mountStudio }, { studioClient }] = await Promise.all([
      import("./workbook-studio.js?v=class8-chem-1"),
      import("./workbook-client.js?v=studio-desk-1"),
      loadStudioStyles(),
    ]);
    if (!root.isConnected || state.profile !== profile) return;
    const client = studioClient(supabase, profile.id, PORTAL_CONFIG.supabaseUrl);
    let first = true;
    const showTask = await mountStudio(root, { profile, onBack, task, ...client,
      onData() {
        // A new proposal can arrive between the dashboard and the first Studio load.
        if ((!first || profile.role === "admin") && root.isConnected && state.profile === profile) void bell.refresh();
        first = false;
      },
    });
    if (root.isConnected && state.profile === profile) showStudioTask = showTask;
  } catch {
    if (!root.isConnected) return;
    root.innerHTML = `<p class="portal-notice portal-error" role="alert">The studio couldn’t open. Check your connection and try again.</p>
      <button type="button" class="portal-button" id="retry-studio">Try again</button>`;
    root.querySelector("#retry-studio").addEventListener("click", () => openWorkbookStudio(task));
  }
}

function workbookQuery() {
  const query = supabase.from("workbook_versions").select("*").order("version_number", { ascending: false });
  return isStaff() ? query.or(`is_current.eq.true,uploaded_by.eq.${state.profile.id}`) : query.eq("is_current", true);
}

function setWorkbooks(versions) {
  state.templates = versions.filter(row => row.is_current && hasPdf(row));
  state.myVersions = isStaff() ? versions.filter(row => row.uploaded_by === state.profile.id) : [];
}

// Staff only need eight subject totals until they open a subject. Student
// dashboards still load the signed-in pupil's own history and feedback.
async function submissionSummary(profile) {
  if (profile.role === "student") return dashboardSubmissions(profile);
  const {data,error} = await supabase.rpc("portal_subject_counts");
  // Older deployments can still serve the full, paginated subject list.
  if (error?.code === "PGRST202" || error?.code === "42883") return dashboardSubmissions(profile);
  if (error || !Array.isArray(data)) return {error:error || Error("Could not load submission totals.")};
  const counts = new Map(data.map(row => [row.subject_slug, {
    total:Number(row.total), active:Number(row.active), reviewed:Number(row.reviewed),
  }]));
  return {data:[],counts};
}

const staffPageSize = 60;
async function readStaffPage(slug, term = "", offset = 0, targetId = null) {
  const bySubject = () => supabase.from("submissions")
    .select("id,subject_slug,submitted_at,status,student_display_name,school,class_level,section,original_filename,byte_size,drive_file_id,pdf_removed_at,pdf_removal_pending")
    .eq("subject_slug",slug).neq("status","uploading");
  const query = bySubject().order("submitted_at",{ascending:false}).order("id",{ascending:false});
  if (term) query.ilike("student_display_name","%" + term.replace(/[\\%_*]/g, "\\$&") + "%");
  // Request one extra row to decide whether to show Next without a count.
  const {data,error} = await query.range(offset,offset+staffPageSize);
  if (error || !data) throw Error("Could not load submissions.");
  const rows = data.slice(0,staffPageSize);
  let target = null;
  if (targetId) {
    target = rows.find(row => row.id === targetId);
    if (!target) {
      // The bell can refer to a submission much older than the first page.
      const exact = await bySubject().eq("id",targetId).maybeSingle();
      if (exact.error) throw Error("Could not load the selected submission.");
      target = exact.data;
    }
  }
  return {rows,target,term,offset,next:data.length>staffPageSize};
}

// Unfinished PDFs have a separate recovery panel. Avoid the Data API's row
// limit hiding earlier pupils' work when a class has many rounds of revisions.
async function dashboardSubmissions(profile) {
  const rows = new Map();
  const pageSize = 500;
  for (let offset=0; profile === state.profile; offset+=pageSize) {
    const query = supabase.from("submissions").select("*").neq("status","uploading")
      .order("submitted_at",{ascending:false}).order("id",{ascending:false});
    if (profile.role === "student") query.eq("student_id",profile.id);
    const {data,error} = await query.range(offset,offset+pageSize-1);
    if (error || !data) return {error:error || Error("Could not load submissions.")};
    const previous = rows.size;
    for (const row of data) rows.set(row.id,row);
    if (data.length < pageSize) break;
    if (previous === rows.size) return {error:Error("Could not load older submissions. Please refresh.")};
  }
  return {data:[...rows.values()]};
}

// If storage was unavailable during the final acknowledgement, ask the server
// to remove only the uploader's temporary copy of a confirmed PDF.
async function retryStagingCleanup(profile) {
  const student = profile.role === "student";
  const rows = student ? state.submissions : state.myVersions;
  const eligible = rows.filter(row => row.staging_path && hasPdf(row) && (student
    ? row.student_id === profile.id && row.status !== "uploading" && row.submitted_at
    : row.uploaded_by === profile.id && row.is_current));
  for (const row of eligible.slice(0,3)) {
    if (profile !== state.profile) return;
    const [name,body] = finishRequest({kind:student ? "submission" : "workbook",id:row.id});
    await invokeFunction(name,{...body,cleanup_only:true}).catch(() => {});
  }
}

async function loadDashboard(task = null) {
  const profile = state.profile;
  showStudioTask = null;
  app.innerHTML = `<section class="portal-loading" aria-live="polite"><span class="portal-loading-dot"></span>Loading your subjects…</section>`;
  const [templatesResult, submissionsResult] = await Promise.all([
    workbookQuery(),
    submissionSummary(profile),
  ]);
  if (profile !== state.profile) return;
  if (templatesResult.error || submissionsResult.error) {
    return renderErrorPage(humanError(templatesResult.error?.message || submissionsResult.error?.message || "The portal data could not be loaded."));
  }
  setWorkbooks(templatesResult.data || []);
  state.submissions = submissionsResult.data || [];
  state.subjectCounts = submissionsResult.counts || null;
  state.staffPage = null;
  void retryStagingCleanup(profile);
  state.openSubject = null;
  state.selectedSubmission = null;
  if (task?.kind && subjectBySlug(task.subject)) {
    if (state.subjectCounts && task.kind === "submission") return openSubject(task.subject,task);
    const version = state.templates.find(row => row.subject_slug === task.subject);
    const row = state.submissions.find(item => item.id === task.submission && item.subject_slug === task.subject);
    const student = profile.role === "student";
    const current = student && version?.id === task.version
      ? state.submissions.find(item => item.workbook_version_id === version.id && item.subject_slug === task.subject && item.status !== "uploading" && hasPdf(item)) : null;
    const valid = student
      ? version?.id === task.version && (task.kind === "submit" ? !current : task.kind === "revise" && current?.status === "needs_revision" && current === row)
      : task.kind === "submission" && row?.status === "submitted" && hasPdf(row);
    if (valid) return openSubject(task.subject, task);
    state.dashboardNotice = {message:"This task has changed or is already complete. Check Pending tasks for the latest list."};
  }
  renderDashboard();
}

function renderErrorPage(message) {
  app.innerHTML = `<div class="portal-shell"><div class="portal-notice portal-error"><strong>We could not open the portal.</strong><br>${escapeHtml(message)}</div><button class="portal-button" id="retry-load" type="button">Try again</button></div>`;
  document.querySelector("#retry-load").addEventListener("click", bootAuthenticated);
}

function portalHeader() {
  const roleLabel = state.profile.role === "admin" ? "Super-admin" : state.profile.role === "mentor" ? "Mentor" : "Student";
  const profileLine = state.profile.role === "student"
    ? studentAffiliation(state.profile)
    : `${roleLabel} account`;
  return `
    <header class="portal-header">
      <h1>${state.profile.role === "student" ? `Hello, ${escapeHtml(state.profile.display_name.split(" ")[0])}` : "Workbook portal"}</h1>
      <div class="portal-profile-actions">
        <div class="portal-profile-chip"><span class="portal-profile-initial">${escapeHtml(initials(state.profile.display_name))}</span><span><strong>${escapeHtml(state.profile.display_name)}</strong><span>${escapeHtml(profileLine)}</span></span></div>
        <button id="sign-out" class="portal-link-button portal-small" type="button" style="min-height:44px">Sign out</button>
      </div>
    </header>`;
}

function renderDashboard() {
  const student = state.profile.role === "student";
  const notice = state.dashboardNotice
    ? `<div class="portal-notice ${state.dashboardNotice.type === "error" ? "portal-error" : ""}">${escapeHtml(state.dashboardNotice.message)}</div>`
    : "";
  state.dashboardNotice = null;
  app.innerHTML = `<div class="portal-shell">${portalHeader()}${notice}<div id="transfer-list" class="portal-transfers" aria-live="polite"></div>${state.profile.role === "admin" ? `<div class="portal-service-warning" hidden></div>` : ""}${student ? studentDashboard() : mentorDashboard()}<p class="portal-footer-note">Only the student and approved staff can see a submitted PDF.</p></div>`;
  document.querySelector("#sign-out").addEventListener("click", signOut);
  document.querySelectorAll("[data-open-subject]").forEach((button) => button.addEventListener("click", () => openSubject(button.dataset.openSubject)));
  if (state.profile.role === "admin") bell.attachPreparation(document.querySelector("#portal-preparation"));
  void readTransfers();
  if (!student) {
    document.querySelectorAll("[data-mentor-action]").forEach((button) => button.addEventListener("click", () => handleMentorAction(button.dataset.mentorAction)));
  }
}

function studentDashboard() {
  return `
    <section aria-labelledby="subject-list-title">
      <div class="portal-dashboard-toolbar">
        <div><h2 id="subject-list-title">My subjects</h2><p class="portal-muted portal-small">Choose a subject to read the workbook, submit your PDF or check feedback.</p></div>
      </div>
      <div class="portal-subject-grid">${SUBJECTS.map(subjectCard).join("")}</div>
    </section>`;
}

function subjectSubmissions(subject) {
  return state.submissions.filter(row => row.subject_slug === subject.slug && row.status !== "uploading");
}

function subjectCard(subject) {
  const template = state.templates.find(row => row.subject_slug === subject.slug);
  const submissions = state.subjectCounts ? [] : subjectSubmissions(subject);
  const count = state.subjectCounts?.get(subject.slug);
  const active = count?.active ?? submissions.filter(hasPdf).length;
  const latest = submissions[0];
  const status = template ? "Workbook available" : "No workbook yet";
  const studentInfo = latest ? (hasPdf(latest) ? `${latest.status === "reviewed" ? "Reviewed" : latest.status === "needs_revision" ? "Needs revision" : "Submitted"} · ${formatDate(latest.submitted_at)}` : "View past feedback") : "";
  const staffInfo = active ? plural(active, "student PDF") : (count?.total ?? submissions.length) ? "View past feedback" : "";
  const detail = isStaff() ? staffInfo : studentInfo;
  return `<button type="button" class="portal-subject-card" data-open-subject="${subject.slug}" style="--portal-subject:${subject.color};--portal-subject-pale:${subject.pale};">
    <span class="portal-subject-icon" aria-hidden="true">${subject.mark}</span>
    <h3>${subject.label}</h3>
    <div class="portal-card-meta">${status}${detail ? `<br><strong>${detail}</strong>` : ""}</div>
  </button>`;
}

function mentorDashboard() {
  const current = state.submissions.filter(row => row.status !== "uploading" && hasPdf(row));
  const sum = field => [...state.subjectCounts.values()].reduce((n,row) => n+row[field],0);
  const active = state.subjectCounts ? sum("active") : current.length;
  const reviewed = state.subjectCounts ? sum("reviewed") : current.filter(row => row.status === "reviewed").length;
  return `
    ${canDesignWorkbooks() ? `<section class="portal-panel portal-dashboard-toolbar portal-studio-entry" aria-labelledby="portal-studio-title">
      <div>
        <h2 id="portal-studio-title">Class 8 workbook studio</h2>
        <p class="portal-muted portal-small">${state.profile.role === "admin" ? "Prepare questionnaires and drafts, or review a mentor’s proposal." : "Propose a workbook, answer your questionnaire or review a draft."}</p>
      </div>
      <a class="portal-button" href="?workbook=studio">Open workbook studio <span aria-hidden="true">→</span></a>
      ${state.profile.role === "admin" ? '<div id="portal-preparation" role="region" aria-label="Pending workbook tasks" hidden></div>' : ""}
    </section>` : ""}
    <section aria-labelledby="subject-list-title">
      <div class="portal-dashboard-toolbar">
        <div><h2 id="subject-list-title">Workbooks and student submissions</h2>
        <p class="portal-muted portal-small">${plural(state.templates.length, "workbook")} available · ${plural(active, "student PDF")} · ${reviewed} reviewed</p></div>
      </div>
      <div class="portal-subject-grid">${SUBJECTS.map(subjectCard).join("")}</div>
    </section>
    ${state.profile.role === "admin" ? `<details class="portal-admin-tools">
      <summary>Administration</summary>
      <div class="portal-button-row">
        <button class="portal-button portal-secondary" type="button" data-mentor-action="approvals">Mentor approvals</button>
        <button class="portal-button portal-secondary" type="button" data-mentor-action="drive-setup">Connect Google Drive folders</button>
      </div>
      <section class="portal-services" tabindex="-1" aria-live="polite">Checking portal services…</section>
    </details>` : ""}
    ${state.profile.role === "mentor" && state.profile.approved_at ? `
    <section aria-labelledby="portal-flower-heading" class="portal-flowers">
      <svg viewBox="0 0 128 94" width="124" height="92" aria-hidden="true" focusable="false">
        <defs>
          <g id="portal-petal">
            <path d="M0 2 C-4 -2 -17 -10 -12 -19 Q-7 -27 0 -23 C9 -27 16 -19 12 -11 Q10 -4 0 2Z" stroke-width="1.2"/>
            <path d="M0 0 Q-2 -9 1 -19 M-1 -2 Q-5 -8 -7 -14 M0 -3 Q6 -12 7 -15" fill="none" opacity=".5" stroke-width=".8"/>
          </g>
          <g id="portal-bloom">
            <use href="#portal-petal"/><use href="#portal-petal" transform="rotate(72)"/>
            <use href="#portal-petal" transform="rotate(144)"/><use href="#portal-petal" transform="rotate(216)"/>
            <use href="#portal-petal" transform="rotate(288)"/>
            <circle r="7" fill="#efb348" stroke="#835234"/>
            <circle r="4.5" stroke="#875028" stroke-width="2" stroke-dasharray="1.5 2" fill="#fff0a8"/>
          </g>
        </defs>
        <path d="M12 88 Q28 72 67 58 T101 24 M57 62 Q33 56 31 35 M73 55 Q97 68 116 63" stroke="#715032" stroke-width="3" stroke-linecap="round" fill="none"/>
        <g fill="#73915e" stroke="#345b41" stroke-width="1.5">
          <path d="M33 73 Q11 79 4 55 Q24 54 33 73Z M62 58 Q42 37 58 10 Q77 35 62 58Z M76 56 Q96 50 111 83 Q88 81 76 56Z"/>
          <path d="M40 70Q50 86 73 85Q62 67 40 70Z M99 62Q108 46 125 49Q116 65 99 62Z" fill="#aac279"/>
        </g>
        <path d="M33 73 L11 60 M62 58 L58 17 M76 56 L105 78 M40 70L68 83 M99 62L120 51" fill="none" stroke="#ecedb9" stroke-width="1.4"/>
        <use href="#portal-bloom" transform="translate(29 35) rotate(-14) scale(.94)" fill="#ffbfc7" stroke="#a64a61"/>
        <use href="#portal-bloom" transform="translate(93 29) rotate(17) scale(1.1)" fill="#ffdd50" stroke="#935514"/>
      </svg>
      <div>
        <h2 id="portal-flower-heading">Tree of Inquiry</h2>
        <p>Review questions on the pink flowers. Students see your name when you approve a question.</p>
        <details><summary>Who can see my comments?</summary><p>Approved mentors can read your comments. You can make approval comments public or edit them under My comments. Rejection comments always stay private.</p></details>
      </div>
      <a class="portal-link-button" href="${escapeHtml(flowerReviewUrl)}">Review flowers <span aria-hidden="true">→</span></a>
    </section>` : ""}`;
}

async function openSubject(slug, task = null) {
  const subject = subjectBySlug(slug);
  if (!subject) return;
  if (state.subjectCounts) {
    const profile = state.profile;
    app.innerHTML = '<section class="portal-loading" role="status">Loading student submissions…</section>';
    const loading = app.firstElementChild;
    const page = await readStaffPage(slug, "", 0, task?.submission).catch(() => null);
    if (profile !== state.profile || !loading.isConnected) return;
    if (!page || (task && (!page.target || page.target.status !== "submitted" || !hasPdf(page.target)))) {
      state.dashboardNotice = page
        ? {message:"This task has changed or is already complete. Check Pending tasks for the latest list."}
        : {type:"error",message:"Couldn’t load this subject. Please try opening it again."};
      return renderDashboard();
    }
    state.staffPage = {...page,drafts:new Map()};
    state.submissions = page.rows;
  }
  state.openSubject = subject;
  const records = subjectSubmissions(subject);
  state.selectedSubmission = state.staffPage?.target || (task?.submission && records.find(row => row.id === task.submission)) || records.find(hasPdf) || records[0] || null;
  state.comments = state.selectedSubmission ? null : [];
  renderSubject();
  if (task) {
    if (task.kind === "submit") {
      // Keep the current workbook link and the upload form together on a small screen.
      focusTask(document.querySelector(".portal-current-workbook"));
    } else focusTask(document.querySelector("#feedback-title"));
  } else window.scrollTo(0, 0);
  if (state.selectedSubmission) await loadComments(state.selectedSubmission.id);
}

function renderSubject() {
  const subject = state.openSubject;
  const template = state.templates.find(row => row.subject_slug === subject.slug);
  const student = state.profile.role === "student";
  const files = document.querySelector("#my-pdfs") && app.querySelector('input[type="file"]')?.files;
  app.innerHTML = `
    <div class="portal-shell" style="--portal-subject:${subject.color};--portal-subject-pale:${subject.pale};">
      <button class="portal-back-link" id="back-dashboard" type="button">← All subjects</button>
      <section class="portal-subject-heading"><h1>${escapeHtml(subject.label)}</h1></section>
      <article class="portal-panel portal-current-workbook">
        <div>
          <h2>${template ? "Current workbook" : "No workbook yet"}</h2>
          <p class="portal-muted portal-small" style="overflow-wrap:anywhere">${template
            ? `${escapeHtml(template.original_filename || "Workbook.pdf")}${template.byte_size ? ` · ${formatBytes(template.byte_size)}` : ""} · Version ${template.version_number} · ${formatDate(template.uploaded_at)}`
            : student ? "You can submit your work once a mentor uploads the workbook." : "Upload a PDF below to share it with students."}</p>
        </div>
        ${template ? pdfActions("workbook", template) : ""}
      </article>
      <div class="portal-subject-page" style="margin-top:1rem">
        <section>
          <div class="portal-transfers" id="transfer-list" aria-live="polite"></div>
          ${student ? (template ? studentSubmissionPanel() : "") : mentorSubjectPanel(template)}
          ${submissionList(subject, student)}
        </section>
        <aside>${feedbackPanel(student)}</aside>
      </div>
    </div>`;
  document.querySelector("#back-dashboard").addEventListener("click", loadDashboard);
  document.querySelectorAll("[data-pdf-kind]").forEach(button => {
    button.addEventListener("click", () => openDrivePdf(button.dataset.pdfKind, button.dataset.pdfId, button.dataset.pdfAction === "download"));
  });
  bindSubmissionList(subject);
  bindSubjectActions(subject);
  void readTransfers(subject);
  bindUploadControls(subject, student);
  const input = app.querySelector('input[type="file"]');
  if (files?.length && input) {
    input.files = files;
    input.dispatchEvent(new Event("change"));
    if (!student) document.querySelector("#workbook-uploads").open = true;
  }
}

function bindSubmissionList(subject) {
  if (state.staffPage) bindStaffPages(subject);
  document.querySelectorAll("[data-open-submission]").forEach(button => button.addEventListener("click", () => {
    const submission = subjectSubmissions(subject).find(item => item.id === button.dataset.openSubmission);
    if (!submission || app.querySelector("button[type=submit]:disabled")) return;
    if (state.selectedSubmission !== submission) {
      if (state.selectedSubmission) {
        const draft = document.querySelector("#comment-body").value;
        if (state.staffPage) {
          if (draft) state.staffPage.drafts.set(state.selectedSubmission.id,draft);
          else state.staffPage.drafts.delete(state.selectedSubmission.id);
        } else state.selectedSubmission.draftComment = draft;
      }
      state.selectedSubmission = submission;
      state.comments = null;
      renderSubject();
      document.querySelector("#comment-body").value = state.staffPage?.drafts.get(submission.id) || submission.draftComment || "";
      loadComments(submission.id);
    }
    document.querySelector("#feedback-title").focus();
  }));
}

function staffPageControls() {
  const {term,offset,next,rows} = state.staffPage;
  return `<form id="submission-search" class="portal-button-row" role="search">
      <input type="search" name="student" value="${escapeHtml(term)}" placeholder="Student name" aria-label="Student name" maxlength="100" style="flex:1;min-width:8rem;min-height:44px">
      <button type="submit" class="portal-button portal-secondary">Search</button>
      ${term ? '<button type="button" class="portal-link-button" data-page="clear">Clear</button>' : ""}
    </form>
    ${offset || next ? `<div class="portal-button-row">
      <button type="button" class="portal-link-button" data-page="previous" ${offset ? "" : "disabled"}>← Previous</button>
      <span class="portal-small">${offset+1}–${offset+rows.length}</span>
      <button type="button" class="portal-link-button" data-page="next" ${next ? "" : "disabled"}>Next →</button>
    </div>` : ""}
    <p id="submission-page-status" class="portal-form-message" role="status"></p>`;
}

function bindStaffPages(subject) {
  const form = document.querySelector("#submission-search");
  const profile = state.profile;
  const {term,offset} = state.staffPage;
  const message = document.querySelector("#submission-page-status");
  const buttons = document.querySelectorAll("[data-page]");
  const load = async (search,start) => {
    if (!form.isConnected || profile !== state.profile || app.querySelector("button[type=submit]:disabled")) return;
    setFormBusy(form,true,"Loading…");
    for (const button of buttons) button.disabled = true;
    const page = await readStaffPage(subject.slug,search,start).catch(() => null);
    if (!form.isConnected || profile !== state.profile) return;
    setFormBusy(form,false);
    for (const button of buttons) button.disabled = button.dataset.page === "previous" ? !offset
      : button.dataset.page === "next" && !state.staffPage.next;
    if (!page || (start && !page.rows.length)) {
      setMessage(message, page ? "There are no more submissions." : "Couldn’t load submissions. Please try again.", "error");
      return;
    }
    // Replace just the list. Preserve pending uploads, comments and keyboard focus.
    state.staffPage = {...page,drafts:state.staffPage.drafts};
    state.submissions = page.rows;
    document.querySelector("#submission-list").outerHTML = submissionList(subject,false);
    bindSubmissionList(subject);
    const target = document.querySelector("[data-open-submission]") || document.querySelector("#submission-search input");
    target?.focus();
  };
  form.addEventListener("submit",event => {
    event.preventDefault();
    void load(form.elements.student.value.trim(),0);
  });
  for (const button of buttons) button.addEventListener("click",() => {
    const action = button.dataset.page;
    if (action === "clear") void load("",0);
    else void load(term,offset + (action === "next" ? staffPageSize : -staffPageSize));
  });
}

function submissionList(subject, student) {
  const records = subjectSubmissions(subject);
  return `<article id="submission-list" class="portal-panel"><h2>${student ? "My submitted work" : "Student submissions"}</h2>
    ${state.staffPage ? staffPageControls() : ""}
    ${records.length ? `<p class="portal-muted portal-small">Choose a submission to read or leave feedback.</p>
      <div class="portal-submission-list">${records.map(row => {
        const name = escapeHtml(row.original_filename || "Completed workbook.pdf");
        const selected = state.selectedSubmission?.id === row.id;
        return `<button type="button" class="portal-submission-item ${selected ? "selected" : ""}" data-open-submission="${row.id}" aria-pressed="${selected}" style="flex-wrap:wrap">
          <span style="flex:1 1 12rem;overflow-wrap:anywhere"><strong>${student ? name : escapeHtml(row.student_display_name)}</strong>
            ${student ? "" : `<span>${escapeHtml(studentAffiliation(row))}</span><span>${name}</span>`}
            <span>${formatDate(row.submitted_at, true)}</span>
          </span>
          ${hasPdf(row) ? statusPill(row.status) : '<span class="portal-pill">PDF removed</span>'}
        </button>`;
      }).join("")}</div>` : `<p class="portal-muted portal-small">${state.staffPage?.term ? "No matching students." : "No submissions yet."}</p>`}
    ${student ? '<div id="my-pdfs"></div>' : ""}
  </article>`;
}

function studentSubmissionPanel() {
  return `<article class="portal-panel">
    <h2>Submit completed work</h2>
    <form id="student-upload-form">
      <div class="portal-upload-drop">
        <label for="student-pdf">One PDF scan, up to 25 MB</label>
        <p class="portal-small portal-muted">For a faster upload, aim for 5 MB or less. Make sure each page is easy to read.</p>
        <details class="portal-small portal-muted"><summary>Upload limits</summary>
          Up to 12 PDFs or 100 MB in 24 hours, including pending uploads. You can start six uploads in ten minutes and submit the same workbook three times in an hour. Finish pending uploads before starting more than three at once. If interrupted, try the same PDF with the same name within two hours of starting. It will use the same slot while this workbook is current.
        </details>
        <input id="student-pdf" name="pdf" type="file" accept="application/pdf,.pdf" required />
        <p id="student-file-name" class="portal-file-name"></p>
        <div class="portal-progress" id="student-progress" role="progressbar" aria-label="Upload progress"><span></span></div>
      </div>
      <div class="portal-button-row"><button class="portal-button" type="submit">Submit PDF</button></div>
      <p id="student-upload-message" class="portal-form-message" role="status"></p>
    </form>
  </article>`;
}

function mentorSubjectPanel(template) {
  return `<article class="portal-panel">
    <details id="workbook-uploads" ${template ? "" : "open"}>
      <summary style="cursor:pointer;font-weight:700">${template ? "Upload a new workbook version" : "Upload a workbook"}</summary>
      <p class="portal-muted portal-small">Students see the latest PDF. Earlier versions stay in the archive.</p>
      <form id="workbook-upload-form">
        <div class="portal-upload-drop">
          <label for="workbook-pdf">Choose a workbook PDF</label>
          <input id="workbook-pdf" name="pdf" type="file" accept="application/pdf,.pdf" required />
          <p id="workbook-file-name" class="portal-file-name"></p>
          <div class="portal-progress" id="workbook-progress" role="progressbar" aria-label="Upload progress"><span></span></div>
        </div>
        <div class="portal-button-row"><button class="portal-button" type="submit">${template ? "Upload new version" : "Upload workbook"}</button></div>
        <p id="workbook-upload-message" class="portal-form-message" role="status"></p>
      </form>
    </details>
    <div id="my-pdfs"></div>
  </article>`;
}

function feedbackPanel(student) {
  const row = state.selectedSubmission;
  if (!row) return "";
  const name = escapeHtml(row.original_filename || "Completed workbook.pdf");
  return `<article class="portal-panel">
    <h2 tabindex="-1" id="feedback-title">Feedback</h2>
    <p class="portal-muted portal-small" style="overflow-wrap:anywhere">
      ${student ? "" : `<strong>${escapeHtml(row.student_display_name)}</strong><br>`}
      ${name}${hasPdf(row) && row.byte_size ? ` · ${formatBytes(row.byte_size)}` : ""} · ${formatDate(row.submitted_at, true)}
    </p>
    ${hasPdf(row) ? `<div class="portal-button-row">
      ${pdfActions("submission", row)}
      ${student || row.status === "reviewed" ? "" : `<button class="portal-link-button" data-mark-reviewed="${row.id}" type="button">Mark reviewed</button>`}
    </div>` : '<p class="portal-muted portal-small">The PDF was removed. You can still read and add comments.</p>'}
    <div id="submission-comments">${renderComments()}</div>${commentComposer()}
  </article>`;
}

function renderComments() {
  if (state.comments === null) return '<p class="portal-muted portal-small" role="status">Loading feedback…</p>';
  if (state.comments === undefined) return '<p class="portal-muted portal-small" role="status">Feedback could not load. Reopen the subject to try again.</p>';
  if (!state.comments.length) return `<div class="portal-comment-list" style="margin-top:1rem;"><p class="portal-muted portal-small">No comments yet.</p></div>`;
  return `<div class="portal-comment-list" style="margin-top:1rem;">${state.comments.map((comment) => `<article class="portal-comment ${["mentor", "admin"].includes(comment.author_role) ? "is-mentor" : ""}"><div class="portal-comment-head"><strong>${escapeHtml(comment.author_display_name)} ${["mentor", "admin"].includes(comment.author_role) ? "(Mentor)" : ""}</strong><time datetime="${escapeHtml(comment.created_at)}">${formatDate(comment.created_at, true)}</time></div><p>${escapeHtml(comment.body)}</p></article>`).join("")}</div>`;
}

function commentComposer() {
  return `<form id="comment-form" class="portal-comment-form"><div class="portal-field"><label for="comment-body">Add a comment</label><textarea id="comment-body" name="body" maxlength="2000" placeholder="Write a useful question, observation, or response…" required></textarea></div><div class="portal-button-row"><button class="portal-button portal-secondary" type="submit">Post comment</button></div><p id="comment-message" class="portal-form-message"></p></form>`;
}

function bindSubjectActions(subject) {
  const fileInput = document.querySelector("#student-pdf");
  if (fileInput) {
    fileInput.addEventListener("change", () => {
      document.querySelector("#student-upload-form button[type=submit]").textContent = "Submit PDF";
      setMessage(document.querySelector("#student-upload-message"), "");
      document.querySelector("#student-file-name").textContent = fileInput.files?.[0] ? `${fileInput.files[0].name} (${formatBytes(fileInput.files[0].size)})` : "No file selected.";
    });
    document.querySelector("#student-upload-form").addEventListener("submit", (event) => submitPortalPdf(event, subject, true));
  }
  const workbookInput = document.querySelector("#workbook-pdf");
  if (workbookInput) {
    workbookInput.addEventListener("change", () => {
      document.querySelector("#workbook-file-name").textContent = workbookInput.files?.[0] ? `${workbookInput.files[0].name} (${formatBytes(workbookInput.files[0].size)})` : "No file selected.";
    });
    document.querySelector("#workbook-upload-form").addEventListener("submit", (event) => submitPortalPdf(event, subject, false));
  }
  document.querySelector("#comment-form")?.addEventListener("submit", postComment);
  document.querySelectorAll("[data-mark-reviewed]").forEach((button) => button.addEventListener("click", () => markReviewed(button.dataset.markReviewed)));
}

function bindUploadControls(subject, student) {
  const panel = document.querySelector("#my-pdfs");
  const profile = state.profile;
  mountUploadControls(panel, {
    profile,
    subject,
    kind: student ? "submission" : "workbook",
    rows: student ? state.submissions : state.myVersions,
    describe: row => student ? formatDate(row.submitted_at, true)
      : `Version ${row.version_number} · ${row.is_current ? "Current" : row.pdf_removal_pending ? "Removed" : "Archived"} · ${formatDate(row.uploaded_at)}`,
    open: openDrivePdf,
    download: (kind, id) => openDrivePdf(kind, id, true),
    request: async body => {
      if (app.querySelector("button[type=submit]:disabled")) throw new Error("Wait for your upload or comment to finish first.");
      const { data } = await supabase.auth.getSession();
      if (!panel.isConnected || state.profile !== profile || data?.session?.user?.id !== profile.id) {
        throw new Error("Sign in again before managing your PDFs.");
      }
      return invokeFunction("delete-portal-upload", body);
    },
    refresh: async (row, result) => {
      // Keep the selected conversation. Only the PDF was removed.
      let message = result.pending ? "The PDF is hidden. Retry deletion to finish moving it to Drive trash."
        : `Deleted “${row.original_filename || "Workbook.pdf"}”.`;
      let warning = Boolean(result.pending);
      if (!student) {
        // The server may have restored another mentor’s workbook as current.
        try {
          const { data, error } = await workbookQuery();
          if (error) throw error;
          if (!panel.isConnected || state.profile !== profile) return;
          setWorkbooks(data);
        } catch {
          if (!panel.isConnected || state.profile !== profile) return;
          state.templates = state.templates.filter(item => item.id !== row.id);
          message += " Return to all subjects to reload the workbook list.";
          warning = true;
        }
      }
      if (!panel.isConnected || state.profile !== profile) return;
      Object.assign(row, { drive_file_id: null, pdf_removal_pending: Boolean(result.pending) });
      void bell.refresh();
      if (!student) row.is_current = false;
      const draft = document.querySelector("#comment-body")?.value;
      renderSubject();
      const comment = document.querySelector("#comment-body");
      if (comment && draft) comment.value = draft;
      const target = document.querySelector("#my-pdfs");
      const details = target.querySelector("details");
      if (details) details.open = true;
      const notice = document.createElement("p");
      notice.setAttribute("role", "status");
      notice.tabIndex = -1;
      notice.style.overflowWrap = "anywhere";
      setMessage(notice, message, warning ? "error" : "success");
      target.prepend(notice);
      notice.focus();
    },
  });
}

// PDF actions are usable as soon as the subject renders. A late comments
// response must never replace a different conversation or a draft in progress.
let commentRequest = 0;
async function loadComments(submissionId) {
  const ticket = ++commentRequest;
  let comments;
  try {
    const { data, error } = await supabase.from("submission_comments").select("*")
      .eq("submission_id", submissionId).order("created_at", { ascending: true });
    if (!error) comments = data || [];
  } catch { /* Keep file actions and the comment composer available offline. */ }
  if (ticket !== commentRequest || state.selectedSubmission?.id !== submissionId) return;
  state.comments = comments;
  const target = document.querySelector("#submission-comments");
  if (target) target.innerHTML = renderComments();
}

async function postComment(event) {
  event.preventDefault();
  if (!state.selectedSubmission || event.currentTarget.querySelector("button[type=submit]").disabled) return;
  const form = event.currentTarget;
  const body = String(new FormData(form).get("body") || "").trim();
  const message = document.querySelector("#comment-message");
  if (!body) {
    message.textContent = "Write a comment before posting it.";
    message.className = "portal-form-message portal-error";
    return;
  }
  setFormBusy(form, true, "Posting…");
  const { error } = await supabase.from("submission_comments").insert({ submission_id: state.selectedSubmission.id, body });
  if (error) {
    message.textContent = humanError(error.message);
    message.className = "portal-form-message portal-error";
    setFormBusy(form, false);
    return;
  }
  if (!form.isConnected) return;
  await loadComments(state.selectedSubmission.id);
  if (!form.isConnected) return;
  delete state.selectedSubmission.draftComment;
  state.staffPage?.drafts.delete(state.selectedSubmission.id);
  renderSubject();
}

async function markReviewed(submissionId) {
  const { error } = await invokeFunction("mark-submission-reviewed", { submission_id: submissionId });
  if (error) return alert(humanError(error.message));
  const current = state.submissions.find((item) => item.id === submissionId);
  if (current) current.status = "reviewed";
  void bell.refresh();
  if (state.selectedSubmission?.id !== submissionId) return;
  state.selectedSubmission.status = "reviewed";
  const draft = document.querySelector("#comment-body")?.value;
  renderSubject();
  if (draft) document.querySelector("#comment-body").value = draft;
}

async function readTransfers(subject = null) {
  const panel = document.querySelector("#transfer-list");
  const profile = state.profile;
  if (!panel || !profile) return;
  const student = profile.role === "student";
  const result = await Promise.resolve(supabase.rpc("portal_transfer_status")).catch(() => null);
  if (!panel.isConnected || profile !== state.profile || panel.dataset.local) return;
  if (!subject && profile.role === "admin") {
    showServices(document.querySelector(".portal-services"), document.querySelector(".portal-service-warning"),
      result?.data?.health, escapeHtml, formatDate);
  }
  if (!result?.data) {
    if (subject) panel.textContent = "Couldn’t check for unfinished PDFs. If you uploaded one earlier, refresh before starting again.";
    return;
  }
  const items = waitingFor(result.data.pending, student, subject?.slug);
  if (items.length) drawTransfers(panel, profile, subject, items);
}

function drawTransfers(panel, profile, subject, items) {
  if (!panel?.isConnected || profile !== state.profile) return;
  panel.innerHTML = `<strong>${subject ? "Finish saving your PDF" : "Unfinished PDF uploads"}</strong>
    <p class="portal-small">${subject ? "Keep your original until saving is confirmed. You can retry without uploading the file again." : "Open the subject to finish saving your work."}</p>
    ${items.map((item,i) => `<div class="portal-button-row">
      <span class="portal-small">${escapeHtml(subjectBySlug(item.subject)?.label || item.subject)} · ${escapeHtml(item.name || "PDF")}
      ${item.at ? `<br>${escapeHtml(formatDate(item.at,true))}` : ""}</span>
      <button type="button" class="portal-button portal-secondary" data-transfer="${i}">${subject ? "Retry saving" : "Open subject"}</button>
    </div>`).join("")}
    <p class="portal-form-message" role="status"></p>`;
  panel.querySelectorAll("[data-transfer]").forEach(button => button.onclick = async () => {
    if (!panel.isConnected || state.profile !== profile || button.disabled) return;
    const item = items[Number(button.dataset.transfer)];
    if (!subject) return openSubject(item.subject);
    const form = document.querySelector(profile.role === "student" ? "#student-upload-form" : "#workbook-upload-form");
    if (!form || form.querySelector("button[type=submit]").disabled || document.querySelector("#comment-form button[type=submit]:disabled")) return;
    const message = panel.querySelector("[role=status]");
    setMessage(message, "Checking your saved PDF…");
    blockTransfer(form, true);
    try {
      await finishTransfer(item, profile, panel, message);
    } catch (error) {
      if (panel.isConnected && profile === state.profile) setMessage(message, saveError(error), "error");
    } finally {
      if (form.isConnected) blockTransfer(form, false);
    }
  });
}

function blockTransfer(form, busy) {
  setFormBusy(form, busy, "Saving…");
  form.querySelector('input[type="file"]').disabled = busy;
  // Replacing this form before the final acknowledgement can leave the
  // file in temporary storage with no submission for the student.
  document.querySelectorAll("#transfer-list button, #back-dashboard, #comment-form button[type=submit], [data-mark-reviewed]")
    .forEach(button => button.disabled = busy);
}

function saveError(error) {
  const detail = String(error?.message || "");
  if (/already being saved/i.test(detail)) return "Your PDF is already being saved. Wait a moment and refresh to check it. You don’t need to upload it again.";
  if (/newer workbook|has been removed|not valid|not found/i.test(detail)) return detail + " Refresh to see the current files.";
  return "We couldn’t confirm the save yet. Keep your original and choose Retry saving in a few minutes. You don’t need to upload again.";
}

async function finishTransfer(item, profile, panel, message) {
  const active = () => panel.isConnected && profile === state.profile;
  const data = await waitForTransfer(finishRequest(item), {
    invoke:invokeFunction, active,
    waiting:() => setMessage(message, "Your PDF is in line. We have a temporary copy and will check again automatically. Keep your original until the portal confirms the save."),
  });
  if (!active()) return;
  if (!(item.kind === "submission" ? data?.submitted : data?.published)) throw Error("Unconfirmed");
  void bell.refresh();
  await loadDashboard();
  if (profile === state.profile && !state.openSubject && document.querySelector("[data-open-subject]")) {
    await openSubject(item.subject);
    if (profile !== state.profile || state.openSubject?.slug !== item.subject) return;
    const message = document.querySelector("#" + (item.kind === "submission" ? "student" : "workbook") + "-upload-message");
    if (message) {
      setMessage(message, data.already_saved ? "This PDF was already saved." :
        item.kind === "submission" ? "Your PDF has been submitted." : "The workbook has been published.", "success");
      message.scrollIntoView({block:"center"});
    }
  }
}

async function submitPortalPdf(event, subject, student) {
  event.preventDefault();
  const form = event.currentTarget, profile = state.profile;
  const prefix = student ? "student" : "workbook";
  const kind = student ? "submission" : "workbook";
  const file = form.querySelector(`#${prefix}-pdf`).files?.[0];
  const message = form.querySelector(`#${prefix}-upload-message`);
  const progress = form.querySelector(`#${prefix}-progress`);
  const panel = document.querySelector("#transfer-list");
  if (form.querySelector("button[type=submit]").disabled) return;
  if (document.querySelector("#comment-form button[type=submit]:disabled")) {
    return setMessage(message, "Wait for your comment to finish posting, then try again.", "error");
  }
  if (!file) return setMessage(message, "Choose a PDF first.", "error");
  let pending, interrupted = false;
  blockTransfer(form, true);
  try {
    const validation = await validatePdf(file);
    if (validation) return setMessage(message, validation, "error");
    if (!form.isConnected || profile !== state.profile) return;
    setMessage(message, "Checking your PDF…");
    const identity = await preparePortalUpload(file, student);
    if (!form.isConnected || profile !== state.profile) return;
    updateProgress(progress, 0);
    progress.classList.add("active");
    setMessage(message, "Preparing your upload…");
    const started = await waitForTransfer([`start-${kind}-upload`, {
      subject_slug: subject.slug, original_filename:file.name, byte_size:file.size, mime_type:file.type || "application/pdf", ...identity,
    }], {
      invoke:invokeFunction,
      active:() => form.isConnected && profile === state.profile,
      waiting:() => setMessage(message, "Waiting for upload space. Your PDF is still on your device. Keep this page open and the upload will start when space is available."),
    });
    if (profile !== state.profile || !form.isConnected) return;
    const id = student ? started?.submission_id : started?.workbook_version_id;
    if (!started?.staging_path || !id) throw Error("The upload could not start. Please try again.");
    const staged = student && started.already_staged === true;
    if (!staged) setMessage(message, "Uploading your PDF… Keep this page open until the save is confirmed.");
    try {
      await putStagingPdf(started.staging_path, file, percent => updateProgress(progress, percent), identity.upload_key, staged);
    } catch {
      interrupted = student;
      throw Error(student
        ? "Upload interrupted. Check your connection and choose Retry upload. If you reopen this page, select the same PDF with the same name."
        : "The PDF upload was interrupted. Check your connection and try again.");
    }
    if (profile !== state.profile || !form.isConnected) return;
    pending = {id, kind, name:file.name, subject:subject.slug};
    panel.dataset.local = "true";
    updateProgress(progress, 85);
    setMessage(message,"PDF received. Confirming the save…");
    await finishTransfer(pending, profile, panel, message);
  } catch (error) {
    if (profile !== state.profile || !form.isConnected) return;
    if (pending) {
      drawTransfers(panel,profile,subject,[pending]);
      form.reset();
      form.querySelector(`#${prefix}-file-name`).textContent = "";
      setMessage(message, saveError(error), "error");
      panel.scrollIntoView({block:"nearest"});
    } else {
      setMessage(message, humanError(error?.message || "The PDF could not be uploaded."), "error");
    }
  } finally {
    progress.classList.remove("active");
    if (form.isConnected && !pending && message.textContent) message.scrollIntoView({block:"nearest"});
    if (form.isConnected) {
      blockTransfer(form, false);
      if (interrupted) form.querySelector("button[type=submit]").textContent = "Retry upload";
      else if (student && pending) form.querySelector("button[type=submit]").textContent = "Submit PDF";
    }
  }
}

async function validatePdf(file) {
  if (file.size > PORTAL_CONFIG.maxPdfBytes) return "The PDF must be 25 MB or smaller.";
  if (!file.name.toLowerCase().endsWith(".pdf")) return "Choose a file whose name ends in .pdf.";
  if (file.type && file.type !== "application/pdf") return "This file is not marked as a PDF by your device.";
  const signature = new TextDecoder().decode(await file.slice(0, 5).arrayBuffer());
  if (signature !== "%PDF-") return "This does not appear to be a PDF file.";
  return "";
}

async function putStagingPdf(stagingPath, file, onProgress, fileKey, alreadyStaged = false) {
  if (!stagingPath || !state.session) throw new Error("The secure upload session could not be started. Please try again.");
  const projectHost = new URL(PORTAL_CONFIG.supabaseUrl).hostname.replace(".supabase.co", ".storage.supabase.co");
  return transferPdf({
    endpoint: `https://${projectHost}/storage/v1/upload/resumable`,
    stagingPath, file, fileKey, onProgress, alreadyStaged,
    headers: {
      authorization: `Bearer ${state.session.access_token}`,
      apikey: PORTAL_CONFIG.supabaseAnonKey,
      "x-upsert": "false",
    },
  });
}

function updateProgress(container, percent) {
  const value = Math.max(0, Math.min(percent, 100));
  container.querySelector("span").style.width = value + "%";
  container.setAttribute("aria-valuenow", String(value));
}

function pdfActions(kind, row) {
  const label = kind === "workbook" ? "workbook" : "submitted PDF";
  const attrs = `data-pdf-kind="${kind}" data-pdf-id="${escapeHtml(row.id)}" aria-haspopup="dialog"`;
  return `<span class="pdf-choices">
    <button type="button" class="portal-button" ${attrs} data-pdf-action="download" aria-label="Download ${label}">
      <svg width="16" height="16" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg>Download PDF
    </button>
    <button type="button" class="portal-button portal-secondary" ${attrs} data-pdf-action="preview" aria-label="Preview ${label}">Preview</button>
  </span>`;
}

function openDrivePdf(kind, id, downloadOnly = false) {
  const workbook = kind === "workbook";
  const row = (workbook ? [...state.templates, ...state.myVersions] : [state.selectedSubmission, ...state.submissions])
    .find(item => item?.id === id && hasPdf(item));
  if (!row || !state.profile) return;
  const param = workbook ? "workbook_version_id" : "submission_id";
  const subject = SUBJECTS.find(s => s.slug === row.subject_slug)?.label;
  const title = (subject ? subject + " · " : "") + (workbook ? "Workbook" : "Submitted PDF");
  const filename = (row.original_filename || (workbook ? "Workbook.pdf" : "Submission.pdf"))
    .replace(/[\\/\x00-\x1f\x7f]/g, "_").replace(/(?:\.pdf)?$/i, ".pdf");
  showPortalPdf({
    title, filename, downloadOnly,
    url: functionBase + "/get-drive-pdf?" + param + "=" + encodeURIComponent(id),
    userId: state.profile.id, auth: supabase.auth, apiKey: PORTAL_CONFIG.supabaseAnonKey,
    size: row.byte_size
  });
}

async function handleMentorAction(action) {
  if (action === "approvals") await renderMentorApprovals();
  if (action === "drive-setup") {
    app.innerHTML = `<section class="portal-loading" aria-live="polite"><span class="portal-loading-dot"></span>Connecting the contest Google Drive folders…</section>`;
    const response = await invokeFunction("bootstrap-drive", {});
    state.dashboardNotice = response.error
      ? { type: "error", message: humanError(response.error.message) }
      : { type: "success", message: "Google Drive is connected. The portal can now create the protected contest folders as students and mentors upload PDFs." };
    renderDashboard();
  }
}

async function renderMentorApprovals(requestId = null, sent = false) {
  const profile = state.profile;
  if (profile?.role !== "admin") return;
  app.innerHTML = `<section class="portal-loading" aria-live="polite"><span class="portal-loading-dot"></span>Loading mentor requests…</section>`;
  const response = await invokeFunction("list-mentor-approvals", {});
  if (state.profile !== profile) return;
  if (response.error) return renderErrorPage(humanError(response.error.message));
  const requests = response.data?.requests || [];
  const cards = requests.map((request) => {
    const ready = request.status === "pending" && !request.locked;
    const id = escapeHtml(request.id);
    return `<article class="portal-submission-item">
      <span><strong>${escapeHtml(request.display_name)}</strong>
        <span>${escapeHtml(request.email)} · requested ${formatDate(request.created_at, true)}</span>
        <span>${ready ? "Waiting for approval" : request.locked ? "Code locked after five incorrect attempts" : "New code needed"}</span>
      </span>
      <div class="portal-button-row">
        ${ready ? `<button class="portal-button" type="button" data-approve-mentor="${id}">Approve</button>` : ""}
        <button class="portal-button${ready ? " portal-secondary" : ""}" type="button" data-send-approval="${id}">Email a new code</button>
      </div>
    </article>`;
  }).join("");
  app.innerHTML = `<div class="portal-shell">
    <button class="portal-back-link" id="back-dashboard" type="button">← Back to dashboard</button>
    <section class="portal-panel">
      <p class="portal-eyebrow">Super mentor only</p>
      <h1 style="font-size:clamp(2rem,4vw,3rem);">Mentor approvals</h1>
      <p class="portal-lede">There is no deadline. To approve an applicant, enter their latest eight-digit code from ${escapeHtml(PORTAL_CONFIG.supportEmail)}. A new code replaces the previous one.</p>
      <p id="approval-feedback" role="status" class="portal-form-message"></p>
      ${requests.length ? `<div class="portal-submission-list">${cards}</div>` : `<p class="portal-muted">There are no mentor requests.</p>`}
    </section>
  </div>`;
  document.querySelector("#back-dashboard").addEventListener("click", loadDashboard);
  const buttons = [...document.querySelectorAll("[data-approve-mentor]")];
  buttons.forEach(button => button.addEventListener("click", () => promptMentorApproval(button.dataset.approveMentor)));
  const sendButtons = [...document.querySelectorAll("[data-send-approval]")];
  const feedback = document.querySelector("#approval-feedback");
  if (sent) setMessage(feedback, "A new code was sent to the contest inbox. Use the latest email for this applicant.", "success");
  sendButtons.forEach(button => button.addEventListener("click", async () => {
    const id = button.dataset.sendApproval;
    const current = requests.find(item => item.id === id);
    if (!current || button.disabled || state.profile !== profile) return;
    if (current.status === "pending" && !current.locked &&
        !window.confirm("Replace the current code for " + current.display_name + "? Only the new code will work.")) return;
    button.disabled = true;
    button.textContent = "Sending…";
    const result = await invokeFunction("resend-mentor-approval", { approval_request_id: id });
    if (!button.isConnected || state.profile !== profile) return;
    if (result.error) {
      button.disabled = false;
      button.textContent = "Email a new code";
      setMessage(feedback, humanError(result.error.message), "error");
      focusTask(feedback);
      return;
    }
    await renderMentorApprovals(id, true);
  }));
  if (requestId) {
    const target = buttons.find(button => button.dataset.approveMentor === requestId)
      || sendButtons.find(button => button.dataset.sendApproval === requestId);
    if (target) focusTask(target);
    else {
      const notice = document.createElement("p");
      notice.className = "portal-notice";
      notice.textContent = "That application is no longer waiting for approval.";
      app.querySelector(".portal-panel").prepend(notice);
      focusTask(notice);
    }
  }
}

function promptMentorApproval(requestId) {
  const modal = document.createElement("div");
  modal.className = "portal-modal-backdrop";
  modal.innerHTML = `<section class="portal-modal" role="dialog" aria-modal="true" aria-labelledby="approve-title"><div class="portal-modal-head"><h2 id="approve-title">Approve mentor</h2><button class="portal-icon-button" type="button" aria-label="Close">×</button></div><form id="approve-form" class="portal-form" style="padding:0;"><div class="portal-field"><label for="approval-code">Code sent to the contest Gmail <span class="portal-required">*</span></label><input id="approval-code" name="code" inputmode="numeric" maxlength="8" autocomplete="one-time-code" required /></div><div class="portal-button-row"><button class="portal-button" type="submit">Approve mentor</button></div><p class="portal-form-message"></p></form></section>`;
  const close = () => modal.remove();
  modal.querySelector(".portal-icon-button").addEventListener("click", close);
  modal.querySelector("#approve-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const code = String(new FormData(form).get("code") || "").trim();
    const message = form.querySelector(".portal-form-message");
    if (!/^\d{8}$/.test(code)) return setMessage(message, "Enter the eight-digit approval code from the contest email.", "error");
    setFormBusy(form, true, "Approving…");
    const result = await invokeFunction("approve-mentor", { approval_request_id: requestId, code });
    if (result.error) { setMessage(message, humanError(result.error.message), "error"); setFormBusy(form, false); return; }
    close();
    void bell.refresh();
    await renderMentorApprovals();
  });
  document.body.append(modal);
}

async function invokeFunction(name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (!error) return { data, error: null };

  // Supabase retains the server-written explanation on a failed Function
  // response. Show that explanation instead of a generic status message.
  const response = error.context;
  if (response && typeof response.json === "function") {
    try {
      const payload = await response.json();
      const message = String(payload?.error || payload?.message || "").trim();
      if (message) return { data, error: new Error(message) };
    } catch {
      // Keep the original error if the response does not contain JSON.
    }
  }
  return { data, error };
}

function setFormBusy(form, busy, busyText = "Working…") {
  const button = form.querySelector("button[type=submit]");
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.textContent;
    button.textContent = busyText;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.originalText || button.textContent;
    button.disabled = false;
  }
}

function setMessage(element, text, type = "") {
  element.textContent = text;
  element.className = `portal-form-message ${type === "error" ? "portal-error" : type === "success" ? "portal-success" : ""}`;
}

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function humanError(message = "") {
  const lower = String(message).toLowerCase();
  if (/failed to fetch|networkerror|network request failed|failed to send a request|load failed|timed out|offline|timeout/.test(lower)) {
    return "We couldn’t reach the portal. Check your internet connection and try again.";
  }
  if (lower.includes("email not confirmed")) return "Check your email and open the verification link before signing in.";
  if (lower.includes("invalid login")) return "That email address or password was not recognised.";
  if (lower.includes("already registered")) return "An account already exists for this email address. Sign in instead.";
  return message || "Something went wrong. Please try again.";
}

async function signOut() {
  clearWorkspace();
  clearStudioRoute();
  app.replaceChildren();
  try {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
  } catch {
    renderLanding("Sign-out could not be confirmed. Reconnect and sign out again before sharing this device.", "error");
    return;
  }
  renderLanding();
}

async function initialize() {
  if (!configReady) return renderLanding();
  const linkError = [window.location.hash.slice(1), window.location.search].some(part => {
    const params = new URLSearchParams(part);
    return params.get("error_code") === "otp_expired" || params.get("error") === "access_denied";
  });
  const recoveryLink = /(?:^|[&#])type=recovery(?:&|$)/.test(window.location.hash);
  try {
    const { createClient } = window.supabase;
    supabase = createClient(PORTAL_CONFIG.supabaseUrl, PORTAL_CONFIG.supabaseAnonKey);
  } catch {
    portalAvailable = false;
    return renderLanding("The portal interface could not be loaded. Check your internet connection and refresh.", "error");
  }
  const { data: { session } } = await supabase.auth.getSession();
  supabase.auth.onAuthStateChange((event, nextSession) => {
    if (event === "PASSWORD_RECOVERY" && nextSession) {
      clearWorkspace();
      setTimeout(() => bootAuthenticated({ recovery: true }), 0);
      return;
    }
    if (event === "SIGNED_OUT" || (state.user && nextSession?.user?.id !== state.user.id)) {
      clearWorkspace();
      renderLanding("Your session changed. Sign in again to open the portal.");
      return;
    }
    if (!nextSession) return;
    state.session = nextSession;
    state.user = nextSession.user;
  });
  if (session) await bootAuthenticated({ recovery: recoveryLink });
  else if (linkError) {
    window.history.replaceState({}, document.title, window.location.pathname);
    renderLanding("That email link has expired or was already used. Sign in, or choose “Forgot password?” or “Resend verification email” for a new link.", "error");
  } else renderLanding();
}

initialize();
