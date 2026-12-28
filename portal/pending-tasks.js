// Pending work lives in the portal, never in browser storage or a read/unread flag.
const day = new Intl.DateTimeFormat("en-IN",{day:"numeric",month:"short",timeZone:"Asia/Kolkata"});
const time = new Intl.DateTimeFormat("en-IN",{hour:"numeric",minute:"2-digit",timeZone:"Asia/Kolkata"});

const paths = {
  bell:'M18 9a6 6 0 0 0-12 0c0 6-2.5 6.5-2.5 8h17c0-1.5-2.5-2-2.5-8ZM10 20a2.4 2.4 0 0 0 4 0',
  refresh:'M20 5v5h-5M4 19v-5h5M5 9a7.5 7.5 0 0 1 14.5-.5L20 10M4 14l.5 1.5A7.5 7.5 0 0 0 19 15',
  document:'M14 3H5v18h14V8l-5-5ZM14 3v6h5M9 13h6M9 17h4',
  review:'M4 4h16v13H9l-5 4V4Zm4 6 2.5 2.5L16 8',
  flower:'M12 9a3 3 0 1 0 .01 6A3 3 0 0 0 12 9ZM9 5a3 3 0 0 1 6 0v1a3.6 3.6 0 0 1 5 5l-1 1 1 1a3.6 3.6 0 0 1-5 5v1a3 3 0 0 1-6 0v-1a3.6 3.6 0 0 1-5-5l1-1-1-1a3.6 3.6 0 0 1 5-5Z',
  person:'M14 20v-1a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v1M8 4a3.5 3.5 0 1 0 .01 7A3.5 3.5 0 0 0 8 4ZM16 11h6m-3-3v6',
  arrow:'m9 6 6 6-6 6',
};
const icon = name => `<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;

function stage(turn) {
  if (turn <= 1) return "questionnaire";
  if (turn <= 3) return "Draft 1";
  if (turn <= 5) return "Draft 2";
  return turn <= 7 ? "final draft" : "corrected final draft";
}

export function describeTask(item, subject, now = Date.now()) {
  const {kind,title,turn,name} = item;
  let action, detail, symbol = "document";
  switch (kind) {
    case "submit":
    case "revise":
      action = (kind === "revise" ? "Revise your " : "Submit your ") + subject + " workbook";
      detail = "Version " + item.number + (kind === "revise" ? " · Check the feedback" : "");
      break;
    case "flowers":
      action = "Review flowers";
      detail = "Tree of Inquiry · " + item.count.toLocaleString("en-IN") + (item.count === 1 ? " question pending" : " questions pending");
      symbol = "flower";
      break;
    case "submission":
      action = "Review " + subject + " submission";
      detail = [name, item.class && "Class " + item.class + (item.section || ""), item.since && day.format(new Date(item.since)) + " · " + time.format(new Date(item.since)) + " IST"].filter(Boolean).join(" · ");
      symbol = "review";
      break;
    case "designer":
      action = turn === 1 ? "Complete the questionnaire" : turn >= 7 ? "Check the " + stage(turn) : "Review " + stage(turn);
      detail = title + " · Lead designer";
      break;
    case "prepare":
      action = turn === 0 ? "Prepare the " + title + " questionnaire" :
        "Prepare " + (turn >= 6 ? "the " : "") + stage(turn);
      detail = turn === 0 ? "Open the proposal and copy the prompt" : title + " · Workbook Studio";
      break;
    case "peer":
      action = "Give feedback on " + (turn === 1 || turn >= 7 ? "the " : "") + stage(turn);
      detail = title + " · Peer review";
      symbol = "review";
      break;
    case "request":
      action = "Review " + name + "’s request";
      detail = title + " · Join as a peer reviewer";
      symbol = "person";
      break;
    case "approval":
      action = "Review mentor application";
      detail = name;
      symbol = "person";
      break;
    default: throw new Error("Unknown task");
  }
  const due = Date.parse(item.due);
  const overdue = due < now;
  const deadline = Number.isFinite(due) ?
    (overdue ? "Overdue · " : "Due ") + day.format(due) + ", " + time.format(due) + " IST" : "";
  return {action,detail,symbol,deadline,overdue};
}

function key(t) {
  return [t.kind,t.project,t.reviewer,t.turn,t.rev,t.revision,t.approval,t.version,t.submission].join("/");
}

const group = task => task?.kind === "submission" ? 2 : task?.kind === "flowers" ? 1 : 0;

export function orderTasks(rows, flowerCount = 0) {
  const due = t => Date.parse(t.due) || Infinity;
  const tasks = rows.slice();
  if (Number.isSafeInteger(flowerCount) && flowerCount > 0) {
    tasks.push({kind:"flowers",count:flowerCount});
  }
  return tasks.sort((a,b) =>
    group(a) - group(b) ||
    due(a) - due(b) || Date.parse(a.since) - Date.parse(b.since) || key(a).localeCompare(key(b)));
}

export function taskListHtml(rows, label, escape) {
  if (!rows.length) return `<div class="portal-task-empty">${icon("review")}<strong>You’re all caught up</strong><span>No pending tasks.</span></div>`;
  let html = "";
  rows.forEach((task,i) => {
    const {action,detail,symbol,deadline,overdue} = describeTask(task, label(task.subject));
    if (group(task) && !group(rows[i-1])) {
      html += task.kind === "flowers" ? '<h3>Shared reviews</h3>' : '<h3>Shared student reviews</h3>';
    }
    html += `<button type="button" class="portal-task-item" data-task="${i}">
      <span class="portal-task-symbol is-${symbol}">${icon(symbol)}</span>
      <span class="portal-task-copy"><strong>${escape(action)}</strong><span>${escape(detail)}</span>
      ${deadline ? `<span class="portal-task-deadline${overdue ? " is-overdue" : ""}">${escape(deadline)}</span>` : ""}</span>
      ${icon("arrow")}</button>`;
  });
  return html;
}

// The account and the request number are both checked. A late response can
// never repaint the previous person's list or undo a completed task.
export function taskBell(host, {read, navigate, label, escape}) {
  host.innerHTML = `<button type="button" id="portal-task-toggle" aria-controls="portal-task-panel" aria-expanded="false" title="Pending tasks">
      ${icon("bell")}<span class="portal-task-count" aria-hidden="true" hidden></span>
    </button>
    <section id="portal-task-panel" aria-labelledby="portal-task-heading" hidden>
      <div class="portal-task-head"><h2 id="portal-task-heading">Pending tasks</h2>
        <button type="button" aria-label="Refresh pending tasks" title="Refresh pending tasks">${icon("refresh")}</button>
      </div>
      <div class="portal-task-status" role="status"></div>
      <div class="portal-task-list"></div>
    </section>`;
  const get = selector => host.querySelector(selector);
  const toggle = get("#portal-task-toggle"), badge = get(".portal-task-count");
  const panel = get("#portal-task-panel"), status = get(".portal-task-status");
  const list = get(".portal-task-list"), retry = get(".portal-task-head button");
  let account = null, number = 0, rows = null, busy = false, last = 0, navigating = false;
  let timer, preparationPanel = null;

  function close(focus = false) {
    panel.hidden = true;
    toggle.setAttribute("aria-expanded","false");
    if (focus) toggle.focus({preventScroll:true});
  }
  function updateBadge() {
    const count = rows?.length;
    const message = rows ? count + (count === 1 ? " pending task" : " pending tasks") : "Pending tasks";
    toggle.setAttribute("aria-label",message);
    toggle.title = message;
    badge.hidden = !count;
    badge.textContent = count ? String(count) : "";
  }
  // The dashboard and bell share a single snapshot. Keep the full task for
  // each button so a refresh cannot redirect a click to another proposal.
  function showPreparation() {
    if (!preparationPanel?.isConnected) { preparationPanel = null; return; }
    const tasks = rows?.filter(t => t.kind === "prepare") || [];
    const warning = status.textContent;
    const html = [
      warning ? `<p role="status">${escape(warning)}${busy ? "" : ' <button type="button" class="portal-link-button" data-retry-tasks>Refresh</button>'}</p>` : "",
      ...tasks.map((task,index) => {
        const {action} = describeTask(task);
        const heading = task.turn === 0 ? action : task.title + " · " + action;
        const hint = task.turn === 0 ? "Open proposal and prompt" : "Open workbook";
        return `<button type="button" class="portal-preparation-item" data-prepare="${index}">
          <strong>${escape(heading)}</strong><span>${hint} ${icon("arrow")}</span>
        </button>`;
      }),
    ].join("");
    const snapshot = JSON.stringify([warning,busy && !!warning,tasks]);
    if (preparationPanel.snapshot === snapshot) return;
    preparationPanel.snapshot = snapshot;
    preparationPanel.hidden = !html;
    preparationPanel.innerHTML = html;
    preparationPanel.querySelector("[data-retry-tasks]")?.addEventListener("click", () => refresh(true));
    preparationPanel.querySelectorAll("[data-prepare]").forEach((button, index) => {
      button.addEventListener("click", () => {
        if (button.isConnected) return visit(tasks[index]);
      });
    });
  }
  function attachPreparation(panel) {
    preparationPanel = panel;
    showPreparation();
    if (panel && !busy && (!rows || Date.now()-last >= 3000)) void refresh(true);
  }
  async function refresh(force = false) {
    if (!account || (!force && (busy || Date.now()-last < 3000))) return;
    const id = ++number;
    busy = true;
    if (!rows) {
      status.textContent = "Checking your tasks…";
      showPreparation();
    }
    list.setAttribute("aria-busy","true");
    retry.classList.add("is-checking");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(),15000);
    try {
      const data = await read(controller.signal);
      if (id !== number) return;
      if (data?.account !== account || !Array.isArray(data.items)) {
        rows = null;
        list.replaceChildren();
        updateBadge();
        throw new Error("Session changed");
      }
      const next = orderTasks(data.items, data.flowerCount);
      const markup = taskListHtml(next,label,escape);
      const selected = document.activeElement?.dataset?.task;
      const prior = rows?.[selected];
      if (JSON.stringify(next) !== JSON.stringify(rows) || list.querySelectorAll(".is-overdue").length !== next.filter(t=>Date.parse(t.due)<Date.now()).length) {
        list.innerHTML = markup;
        if (prior && !panel.hidden) {
          const index = next.findIndex(t => key(t) === key(prior));
          (list.querySelector('[data-task="' + index + '"]') || retry).focus({preventScroll:true});
        }
      }
      rows = next;
      last = Date.now();
      status.textContent = "";
      updateBadge();
    } catch {
      if (id === number) status.textContent = rows ? "Couldn’t refresh. Showing the last update." : "Tasks couldn’t load. Use the refresh button to try again.";
    } finally {
      clearTimeout(timeout);
      if (id === number) {
        busy = false;
        list.setAttribute("aria-busy","false");
        retry.classList.remove("is-checking");
        showPreparation();
      }
    }
  }
  function connect(id) {
    if (account === id) return;
    close();
    clearInterval(timer);
    if (preparationPanel) {
      preparationPanel.replaceChildren();
      preparationPanel.hidden = true;
      delete preparationPanel.snapshot;
      preparationPanel = null;
    }
    account = id;
    number++;
    rows = null;
    busy = false;
    last = 0;
    host.hidden = !id;
    status.textContent = "";
    list.replaceChildren();
    updateBadge();
    if (id) {
      void refresh();
      timer = setInterval(() => { if (!document.hidden) void refresh(); },60000);
    }
  }
  function open() {
    panel.hidden = false;
    toggle.setAttribute("aria-expanded","true");
    // Opening the bell is an explicit request for the latest work.
    void refresh(true);
  }
  toggle.addEventListener("click", () => panel.hidden ? open() : close());
  retry.addEventListener("click", () => refresh(true));
  list.addEventListener("click", event => {
    const button = event.target.closest("[data-task]");
    return visit(rows?.[button?.dataset.task]);
  });
  async function visit(task) {
    if (!task || !account || navigating) return;
    const owner = account;
    close(true);
    navigating = true;
    try {
      await navigate(task);
    } catch {
      if (owner === account) {
        open();
        status.textContent = "Couldn’t open that task. Please try again.";
      }
    } finally {
      navigating = false;
      if (owner === account) void refresh(true);
    }
  }
  document.addEventListener("pointerdown", e => { if (!panel.hidden && !host.contains(e.target)) close(); });
  document.addEventListener("focusin", e => { if (!panel.hidden && !host.contains(e.target)) close(); });
  host.addEventListener("keydown", e => {
    if (e.key === "Escape" && !panel.hidden) { e.preventDefault(); close(true); }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    if (panel.hidden) open();
    const items = [...list.querySelectorAll("button")];
    const i = items.indexOf(document.activeElement);
    const down = e.key === "ArrowDown";
    (items[i < 0 ? down ? 0 : items.length-1 : (i + (down ? 1 : -1) + items.length) % items.length] || retry).focus();
  });
  window.addEventListener("focus", () => refresh());
  window.addEventListener("pageshow", event => { if (event.persisted) void refresh(true); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(); });
  return {connect, attachPreparation, refresh:() => refresh(true)};
}
