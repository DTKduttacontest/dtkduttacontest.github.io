const topics = {
  login: "Signing in",
  pdf: "Opening a PDF",
  upload: "Uploading work",
  feedback: "Feedback and revisions",
  notifications: "Tasks and notifications",
  other: "Something else"
};

const answers = [
  ["login", "I can’t sign in. What should I try?",
    "Use the email you registered with. Choose “Forgot password?” to reset your password. If your verification link expired, choose “Resend verification email” and open the newest message. Check your spam folder too."],
  ["pdf", "The PDF is slow or says “Failed to fetch”.",
    "Check your connection and choose “Download PDF”. Open the saved file from Files or Downloads on your phone. If the download fails too, sign in again and reopen the subject."],
  ["upload", "My upload stopped. Should I start again?",
    "Keep your original file. Open the subject and check “My submitted work” first. If you see “Finish saving your PDF”, choose “Retry saving”. For a new student submission, use one PDF up to 25 MB. A clear scan under 5 MB will upload faster."],
  ["feedback", "Where can I read my mentor’s feedback?",
    "Open the subject and choose your submission under “My submitted work”. Read the Feedback section. If your mentor asks for changes, submit your revised PDF under the same subject."],
  ["notifications", "What does the number on the bell mean?",
    "It counts your pending tasks. Select the bell, then choose a task to go to the page where you can finish it."],
  ["login", "I’m a mentor. Why can’t I get in yet?",
    "Verify your email using the link we sent you. Once the contest team approves your mentor account, sign in with your email and password. If you’re still waiting for approval, contact the team from your registered email."]
];

const contact = '<a href="mailto:dtkduttacontest@gmail.com">dtkduttacontest@gmail.com</a>';
const safety = "Leave out names, passwords, codes, links and personal details.";

// All HTML below is static. Context, errors and submitted reports are inserted as text.
function content(signedIn, admin) {
  const tabs = [["answers","Quick answers"],["form","Report a problem"]];
  if (admin) tabs.push(["reports","Reports"]);
  const tab = ([id, label]) => `<button type="button" role="tab" id="help-tab-${id}" aria-controls="help-${id}">${label}</button>`;
  return `
    <header><h2 id="help-heading">Portal help</h2>
      <button type="button" data-help-close aria-label="Close help">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6"/></svg>
      </button>
    </header>
    <div role="tablist" aria-label="Help options">${tabs.map(tab).join("")}</div>
    <section role="tabpanel" aria-labelledby="help-tab-answers" id="help-answers" tabindex="0">
      ${answers.map(([key, question, answer]) => `<details data-topic="${key}"><summary>${question}</summary><p>${answer}</p></details>`).join("")}
      <p class="help-contact">Still stuck? ${signedIn
        ? '<button type="button" class="portal-text-button" data-start-report>Report a problem</button>'
        : "Email " + contact + "."}</p>
    </section>
    <section role="tabpanel" aria-labelledby="help-tab-form" id="help-form" hidden>
      ${signedIn ? `<form>
        <label for="help-category">What do you need help with?</label>
        <select id="help-category" required>
          <option value="">Choose a topic</option>
          ${Object.entries(topics).map(([id, label]) => `<option value="${id}">${label}</option>`).join("")}
        </select>
        <label for="help-message">What happened?</label>
        <textarea id="help-message" rows="4" required minlength="12" maxlength="1500" autocomplete="off"
          placeholder="What did you try? What did you see instead?" aria-describedby="help-guidance help-length"></textarea>
        <div id="help-length">12–1,500 characters</div>
        <div id="help-guidance">
          <p>Only the super mentor can read your report and see your account email to reply. ${safety}</p>
          <p>Included with your report <strong data-context></strong></p>
        </div>
        <p role="alert" class="help-error"></p>
        <p hidden class="help-contact" data-fallback>You can also email ${contact}.</p>
        <button type="submit" class="portal-button">Send report</button>
      </form>
      <div data-success hidden>
        <h3 tabindex="-1">Report saved</h3>
        <p>The super mentor can now review your report.</p>
        <button class="portal-button" type="button" data-help-close>Done</button>
      </div>` : `<h3>Can’t sign in?</h3>
        <p>Email the contest team at ${contact}. Tell us which step you reached and what went wrong. ${safety}</p>
        <p>When signed in, you can also send a report directly from this tab.</p>`}
    </section>
    ${admin ? `<section role="tabpanel" aria-labelledby="help-tab-reports" id="help-reports" hidden>
      <div class="help-list-head">
        <h3>Open reports</h3>
        <button type="button" class="portal-text-button">Refresh</button>
      </div>
      <p role="status" tabindex="-1"></p>
      <div data-list></div>
    </section>` : ""}`;
}

function reportList(panel, live, loadReports, resolveReport) {
  const status = panel.querySelector('[role="status"]');
  const list = panel.querySelector("[data-list]");
  const refresh = panel.querySelector("button");
  let busy = false;
  function lock(value) {
    busy = value;
    refresh.disabled = value;
    for (const button of list.querySelectorAll("button")) button.disabled = value;
  }
  function row(item) {
    const entry = document.createElement("article");
    const date = new Date(item.created_at);
    const when = Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined, {dateStyle:"medium", timeStyle:"short"});
    function add(tag, value, style) {
      const el = document.createElement(tag);
      if (style) el.className = style;
      el.textContent = value;
      entry.append(el);
      return el;
    }
    add("h4", topics[item.category] || topics.other);
    add("p", [item.page, item.device, when].filter(Boolean).join(" · "), "help-meta");
    add("p", item.message, "help-body");
    add("p", item.email, "help-email");
    const resolve = add("button", "Mark resolved", "portal-button portal-secondary");
    resolve.type = "button";
    resolve.onclick = () => update(item.id);
    return entry;
  }
  async function update(id) {
    if (busy || !live()) return;
    lock(true);
    let saved = false;
    status.textContent = id ? "Updating report…" : "Loading reports…";
    try {
      if (id) {
        await resolveReport(id);
        if (!live()) return;
        saved = true;
      }
      list.replaceChildren();
      const reports = await loadReports();
      if (!live()) return;
      list.replaceChildren(...reports.map(row));
      const count = reports.length;
      const summary = count === 50 ? "Showing 50 open reports." : count ? `${count} open.` : "No open reports.";
      status.textContent = (saved ? "Report resolved. " : "") + summary;
    } catch {
      if (live()) status.textContent = saved ? "Report resolved. Refresh to see the latest list."
        : id ? "Couldn’t update this report. Please try again." : "Couldn’t load reports. Try refreshing the list.";
    } finally {
      if (live()) {
        lock(false);
        if (id && !panel.hidden) status.focus();
      }
    }
  }
  refresh.onclick = () => update();
  return update;
}

function bindForm(panel, context, live, submit) {
  const form = panel.querySelector("form");
  const topic = form.querySelector("select");
  const description = form.querySelector("textarea");
  const send = form.querySelector('[type="submit"]');
  const error = form.querySelector('[role="alert"]');
  const fallback = form.querySelector("[data-fallback]");
  form.querySelector("[data-context]").textContent = [context.page,context.device].join(" · ");
  topic.value = context.category || "";
  description.oninput = () => {
    description.setCustomValidity("");
    form.querySelector("#help-length").textContent = description.value ? `${description.value.length} / 1,500` : "12–1,500 characters";
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (send.disabled || form.hidden || !live()) return;
    const message = description.value.trim();
    if (message.length < 12 || message.length > 1500) {
      description.setCustomValidity("Please describe the problem in 12 to 1,500 characters.");
      return description.reportValidity();
    }
    if (/https?:\/\/|www\.|\S+@\S+\.\S+/i.test(message)) {
      description.setCustomValidity("Please remove links and email addresses from the report.");
      return description.reportValidity();
    }
    send.disabled = topic.disabled = description.readOnly = true;
    send.textContent = "Saving…";
    error.textContent = "";
    fallback.hidden = true;
    try {
      await submit({category:topic.value, message, page:context.page, device:context.device});
      if (!live()) return;
      description.value = "";
      form.hidden = true;
      const notice = panel.querySelector("[data-success]");
      notice.hidden = false;
      if (!panel.hidden) notice.querySelector("h3").focus();
    } catch (reason) {
      if (!live()) return;
      error.textContent = reason?.message || "Couldn’t save your report. Please try again.";
      fallback.hidden = false;
      send.disabled = topic.disabled = description.readOnly = false;
      send.textContent = "Send report";
      if (!panel.hidden) error.scrollIntoView({block:"nearest"});
    }
  };
}

export function mountHelp({getContext, submit, loadReports, resolveReport}) {
  let active;
  function close() {
    if (!active) return;
    const dialog = active;
    active = null;
    if (dialog.open) dialog.close();
    dialog.remove();
  }
  function open() {
    close();
    const context = getContext();
    const admin = context.signedIn && context.isAdmin;
    const dialog = document.createElement("dialog");
    active = dialog;
    dialog.className = "portal-help";
    dialog.setAttribute("aria-labelledby","help-heading");
    dialog.innerHTML = content(context.signedIn, admin);
    document.body.append(dialog);
    function live() {
      if (active !== dialog || !dialog.open) return false;
      const current = getContext();
      if (current.signedIn !== context.signedIn || current.isAdmin !== context.isAdmin) {
        close();
        return false;
      }
      return true;
    }
    const tabs = [...dialog.querySelectorAll('[role="tab"]')];
    const panels = [...dialog.querySelectorAll('[role="tabpanel"]')];
    const refresh = admin && reportList(panels[2], live, loadReports, resolveReport);
    if (context.signedIn) bindForm(panels[1],context,live,submit);
    const match = [...panels[0].querySelectorAll("details")].find(el=>el.dataset.topic===context.category);
    if (match) match.open = true;
    function choose(index) {
      tabs.forEach((tab,i) => {
        tab.setAttribute("aria-selected", String(i === index));
        tab.tabIndex = i === index ? 0 : -1;
        panels[i].hidden = i !== index;
      });
      tabs[index].focus({preventScroll:true});
      if (index === 2) refresh();
    }
    tabs.forEach((tab,i) => {
      tab.onclick = () => choose(i);
      tab.onkeydown = e => {
        const next = {ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:tabs.length-1}[e.key];
        if (typeof next !== "number") return;
        e.preventDefault();
        choose((next+tabs.length)%tabs.length);
      };
    });
    const start = dialog.querySelector("[data-start-report]");
    if (start) start.onclick = () => choose(1);
    dialog.querySelectorAll("[data-help-close]").forEach(button=>button.onclick=close);
    dialog.onclose = () => { if (active === dialog) close(); };
    dialog.showModal();
    choose(admin && context.openReports ? 2 : 0);
  }
  document.addEventListener("click", event => {
    if (event.target.closest?.("[data-portal-help]")) {
      event.preventDefault();
      open();
    }
  });
  return {open,close};
}
