const STORAGE_STATE_KEY = "rn_hub_local_state_v1";
const STORAGE_QUEUE_KEY = "rn_hub_sync_queue_v1";

const DEFAULT_NOTE =
  "Proud of you for every duty shift and late-night reviewer, Mikay. One step at a time!";

const SAMPLE_DECK = {
  id: "deck-sample-nursing",
  title: "Nursing Fundamentals & Med-Surg Essentials",
  examDate: "",
  cards: [
    {
      id: "c-1",
      front: "Normal serum potassium level",
      back: "3.5 - 5.0 mEq/L (watch for arrhythmias in hypokalemia or hyperkalemia)"
    },
    {
      id: "c-2",
      front: "Antidote for heparin overdose",
      back: "Protamine sulfate"
    },
    {
      id: "c-3",
      front: "Kussmaul respirations",
      back: "Deep, rapid breathing often associated with diabetic ketoacidosis (DKA)"
    },
    {
      id: "c-4",
      front: "Priority action for suspected transfusion reaction",
      back: "Stop the transfusion immediately, keep IV line open with normal saline, and notify the physician"
    }
  ]
};

const DEFAULT_RLE_TASKS = [
  { id: "rle-1", text: "Check duty uniform, ID, and closed shoes", done: false },
  { id: "rle-2", text: "Bring stethoscope, penlight, watch with second hand, and black/blue pens", done: false },
  { id: "rle-3", text: "Review assigned patients' diagnoses and medications", done: false }
];

let state = loadLocalState();
let syncQueue = loadQueue();
let activeDeckId = state.decks[0]?.id || null;
let cardIndex = 0;
let isCardFlipped = false;
let adminPinCache = "";

// Pomodoro state
let timerSeconds = 25 * 60;
let timerTotalSeconds = 25 * 60;
let timerLabel = "Focus";
let timerInterval = null;

function createDefaultState() {
  return {
    loveNote: DEFAULT_NOTE,
    examDate: "",
    decks: [SAMPLE_DECK],
    dutyTasks: DEFAULT_RLE_TASKS,
    progress: {
      streakDays: [],
      totalReviews: 0,
      cards: {},
      recentLogs: []
    },
    lastSyncedAt: null
  };
}

function loadLocalState() {
  try {
    const raw = localStorage.getItem(STORAGE_STATE_KEY);
    if (!raw) return createDefaultState();
    const parsed = JSON.parse(raw);
    const base = createDefaultState();
    return {
      ...base,
      ...parsed,
      decks: Array.isArray(parsed.decks) ? parsed.decks : base.decks,
      dutyTasks: Array.isArray(parsed.dutyTasks) ? parsed.dutyTasks : base.dutyTasks,
      progress: {
        ...base.progress,
        ...(parsed.progress || {}),
        streakDays: Array.isArray(parsed.progress?.streakDays) ? parsed.progress.streakDays : [],
        cards: parsed.progress?.cards && typeof parsed.progress.cards === "object" ? parsed.progress.cards : {},
        recentLogs: Array.isArray(parsed.progress?.recentLogs) ? parsed.progress.recentLogs : []
      }
    };
  } catch {
    return createDefaultState();
  }
}

function saveLocalState() {
  localStorage.setItem(STORAGE_STATE_KEY, JSON.stringify(state));
}

function loadQueue() {
  try {
    const raw = localStorage.getItem(STORAGE_QUEUE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function saveQueue() {
  localStorage.setItem(STORAGE_QUEUE_KEY, JSON.stringify(syncQueue));
}

function todayDateKey() {
  return new Date().toISOString().slice(0, 10);
}

function makeEventId() {
  return "ev-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
}

function updateSyncUI() {
  const online = navigator.onLine;
  const pending = syncQueue.length;
  const label = online
    ? pending > 0
      ? `Syncing (${pending})`
      : "Online • Synced"
    : `Offline (${pending} pending)`;

  const pill = document.getElementById("syncStatusPill");
  const mobilePill = document.getElementById("mobileSyncBadge");

  if (pill) {
    pill.textContent = label;
    pill.className = `status-pill ${online ? "online" : "offline"}`;
  }
  if (mobilePill) {
    mobilePill.textContent = online ? (pending > 0 ? `Sync (${pending})` : "Online") : `Offline (${pending})`;
    mobilePill.className = `status-pill ${online ? "online" : "offline"}`;
  }

  const streakCount = state.progress.streakDays.length;
  const examText = state.examDate ? state.examDate : "Not set";
  const sub = document.getElementById("streakSubtitle");
  if (sub) {
    sub.textContent = `Streak: ${streakCount} ${streakCount === 1 ? "day" : "days"} • Next Exam: ${examText}`;
  }

  const noteEl = document.getElementById("sidebarLoveNote");
  if (noteEl) {
    noteEl.textContent = `"${state.loveNote || DEFAULT_NOTE}"`;
  }
}

function enqueueEvent(type, payload) {
  syncQueue.push({
    eventId: makeEventId(),
    type,
    payload,
    queuedAt: new Date().toISOString()
  });
  saveQueue();
  updateSyncUI();
  if (navigator.onLine) {
    flushSyncQueue();
  }
}

async function flushSyncQueue() {
  if (!navigator.onLine) {
    updateSyncUI();
    return;
  }

  const batch = [...syncQueue];
  try {
    const res = await fetch("/api/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        events: batch,
        snapshot: {
          decks: state.decks,
          dutyTasks: state.dutyTasks,
          examDate: state.examDate
        }
      })
    });
    if (!res.ok) throw new Error("Sync failed");
    const data = await res.json();

    const sentIds = new Set(batch.map((item) => item.eventId));
    syncQueue = syncQueue.filter((item) => !sentIds.has(item.eventId));
    saveQueue();

    if (data.loveNote) {
      state.loveNote = data.loveNote;
    }
    if (data.lastSyncedAt) {
      state.lastSyncedAt = data.lastSyncedAt;
    }
    saveLocalState();
  } catch {
    // Keep queued events in localStorage to retry later
  } finally {
    updateSyncUI();
  }
}

async function hydrateFromServer() {
  if (!navigator.onLine) {
    updateSyncUI();
    return;
  }
  try {
    const res = await fetch("/api/state");
    if (!res.ok) return;
    const remote = await res.json();
    if (remote.loveNote) state.loveNote = remote.loveNote;
    if (typeof remote.examDate === "string" && remote.examDate) state.examDate = remote.examDate;
    if (Array.isArray(remote.decks)) {
     state.decks = remote.decks;
     if (!activeDeckId || !state.decks.some((d) => d.id === activeDeckId)) {
     activeDeckId = state.decks[0]?.id || null;
    }
    }
    if (Array.isArray(remote.dutyTasks)) {
      state.dutyTasks = remote.dutyTasks;
    }
    if (remote.progress && typeof remote.progress === "object") {
      state.progress = {
        streakDays: Array.isArray(remote.progress.streakDays) ? remote.progress.streakDays : state.progress.streakDays,
        totalReviews: Number(remote.progress.totalReviews) || state.progress.totalReviews,
        cards: remote.progress.cards || state.progress.cards,
        recentLogs: Array.isArray(remote.progress.recentLogs) ? remote.progress.recentLogs : state.progress.recentLogs
      };
    }
    if (remote.lastSyncedAt) state.lastSyncedAt = remote.lastSyncedAt;
    saveLocalState();
    renderAll();
    if (syncQueue.length > 0) {
      await flushSyncQueue();
    }
  } catch {
    // Stay on local offline state
  } finally {
    updateSyncUI();
  }
}

// Navigation & Sidebar Drawer
function switchView(viewName) {
  document.querySelectorAll(".view-section").forEach((el) => {
    el.classList.toggle("active", el.id === `view-${viewName}`);
  });
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
  });
  closeSidebar();
}

function openSidebar() {
  document.getElementById("sidebar")?.classList.add("open");
  document.getElementById("sidebarBackdrop")?.classList.add("open");
}

function closeSidebar() {
  document.getElementById("sidebar")?.classList.remove("open");
  document.getElementById("sidebarBackdrop")?.classList.remove("open");
}
function closeSidebar() {
  document.getElementById("sidebar")?.classList.remove("open");
  document.getElementById("sidebarBackdrop")?.classList.remove("open");
}

function openCreateDeckPanel() {
  const panel = document.getElementById("createDeckPanel");
  if (!panel) return;
  panel.classList.add("open");
  panel.scrollIntoView({ behavior: "smooth" });
  document.getElementById("deckNameInput")?.focus();
}
// Reviewer Parsing (.txt, .md, .csv or pasted text)
function parseReviewerNotes(rawText) {
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const cards = [];
  lines.forEach((line, idx) => {
    let front = "";
    let back = "";

    if (line.includes("|")) {
      const parts = line.split("|");
      front = parts[0].trim();
      back = parts.slice(1).join("|").trim();
    } else if (line.includes(",")) {
      const match = line.match(/^"?(.*?)"?\s*,\s*"?(.*?)"?$/);
      if (match) {
        front = match[1].trim();
        back = match[2].trim();
      }
    } else if (/^[^:]{2,70}:\s+.+/.test(line)) {
      const colonIdx = line.indexOf(":");
      front = line.slice(0, colonIdx).trim();
      back = line.slice(colonIdx + 1).trim();
    }

    if (front && back) {
      cards.push({
        id: `card-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        front,
        back
      });
    }
  });

  return cards;
}

function getDeckMasteryPercent(deck) {
  if (!deck || !deck.cards || !deck.cards.length) return 0;
  let mastered = 0;
  for (const card of deck.cards) {
    const rec = state.progress.cards[card.id];
    if (rec && rec.correct > 0 && rec.correct >= rec.missed) {
      mastered += 1;
    }
  }
  return Math.round((mastered / deck.cards.length) * 100);
}

function renderRecentDecks() {
  const grid = document.getElementById("recentDecksGrid");
  if (!grid) return;

  const tiles = state.decks.slice(0, 5).map((deck) => {
    const mastery = getDeckMasteryPercent(deck);
    return `
      <button type="button" class="deck-tile" data-open-deck="${escapeHtml(deck.id)}">
        <div>
          <p class="deck-tile-title">${escapeHtml(deck.title)}</p>
          <div class="deck-tile-meta">${deck.cards.length} cards${deck.examDate ? ` • Exam: ${escapeHtml(deck.examDate)}` : ""}</div>
        </div>
        <div class="deck-tile-meta">${mastery}% mastered</div>
      </button>
    `;
  });

  tiles.push(`
    <button type="button" id="tileCreateDeckBtn" class="new-set-tile">
      <span>+ New study set</span>
    </button>
  `);

  grid.innerHTML = tiles.join("");

  grid.querySelectorAll("[data-open-deck]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeDeckId = btn.dataset.openDeck;
      cardIndex = 0;
      isCardFlipped = false;
      switchView("decks");
      renderStudyTab();
    });
  });

  document.getElementById("tileCreateDeckBtn")?.addEventListener("click", () => {
  openCreateDeckPanel();
});
}
  function deleteDeckById(deckId) {
  if (!deckId) return;
  const target = state.decks.find((d) => d.id === deckId);
  if (!target) return;

  const confirmed = confirm(`Delete deck "${target.title}"?`);
  if (!confirmed) return;

  state.decks = state.decks.filter((d) => d.id !== deckId);

  if (activeDeckId === deckId) {
    activeDeckId = state.decks[0]?.id || null;
    cardIndex = 0;
    isCardFlipped = false;
  }

  saveLocalState();
  renderAll();
  enqueueEvent("DECK_DELETED", {
    deckId,
    decks: state.decks
  });
}

function deleteCurrentCard(deckId, targetCardId) {
  const deck = state.decks.find((d) => d.id === deckId);
  if (!deck || !Array.isArray(deck.cards)) return;

  const idx = deck.cards.findIndex((c) => c.id === targetCardId);
  if (idx === -1) return;

  const confirmed = confirm("Delete this flashcard?");
  if (!confirmed) return;

  deck.cards.splice(idx, 1);
  delete state.progress.cards[targetCardId];

  if (cardIndex >= deck.cards.length) {
    cardIndex = Math.max(0, deck.cards.length - 1);
  }
  isCardFlipped = false;

  saveLocalState();
  renderRecentDecks();
  renderStudyTab();
  updateSyncUI();

  enqueueEvent("CARD_DELETED", {
    deckId: deck.id,
    cardId: targetCardId,
    decks: state.decks
  });
}
function renderStudyTab() {
  const listEl = document.getElementById("deckListContainer");
  const titleEl = document.getElementById("activeDeckTitle");
  const badgeEl = document.getElementById("deckMasteryBadge");
  const stageEl = document.getElementById("studyStage");
  if (!listEl || !titleEl || !badgeEl || !stageEl) return;

  listEl.innerHTML = state.decks
    .map((deck) => {
      const active = deck.id === activeDeckId ? "active" : "";
      const pct = getDeckMasteryPercent(deck);
      return `
        <button type="button" class="deck-select-btn ${active}" data-select-deck="${escapeHtml(deck.id)}">
          <span>${escapeHtml(deck.title)}</span>
          <span class="pill-tag">${pct}%</span>
        </button>
      `;
    })
    .join("");

  listEl.querySelectorAll("[data-select-deck]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeDeckId = btn.dataset.selectDeck;
      cardIndex = 0;
      isCardFlipped = false;
      renderStudyTab();
    });
  });

  const deck = state.decks.find((d) => d.id === activeDeckId) || state.decks[0];
  if (!deck || !deck.cards.length) {
    titleEl.textContent = "No Flashcards in Deck";
    badgeEl.textContent = "0% mastered";
    stageEl.innerHTML = `<p class="muted-text">Add reviewer notes to generate cards for this deck.</p>`;
    return;
  }

  if (cardIndex >= deck.cards.length) cardIndex = 0;
  const card = deck.cards[cardIndex];
  titleEl.textContent = deck.title;
  badgeEl.textContent = `${getDeckMasteryPercent(deck)}% mastered`;

stageEl.innerHTML = `
    <div class="action-row" style="justify-content: flex-end; margin-bottom: 10px;">
      <button type="button" id="deleteDeckBtn" class="mini-btn">Delete Deck</button>
    </div>
    <div id="flashcardBox" class="flashcard-box" role="button" tabindex="0" aria-label="Flip flashcard">
      <div class="card-side-label">${isCardFlipped ? "Answer" : "Question"} (${cardIndex + 1} of ${deck.cards.length}) • Tap to flip</div>
      <p class="card-main-text">${escapeHtml(isCardFlipped ? card.back : card.front)}</p>
    </div>
    <div class="action-row">
      <button type="button" id="flipCardBtn" class="secondary-btn">Flip Card</button>
      <button type="button" id="markGotItBtn" class="primary-btn">Got It ✓</button>
      <button type="button" id="markReviewBtn" class="secondary-btn">Review Again ↻</button>
      <button type="button" id="deleteCardBtn" class="mini-btn">Delete Card</button>
    </div>
  `;

  const toggleFlip = () => {
    isCardFlipped = !isCardFlipped;
    renderStudyTab();
  };

  document.getElementById("flashcardBox")?.addEventListener("click", toggleFlip);
  document.getElementById("flashcardBox")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggleFlip();
    }
  });
  document.getElementById("flipCardBtn")?.addEventListener("click", toggleFlip);
  document.getElementById("deleteDeckBtn")?.addEventListener("click", () => {
    deleteDeckById(deck.id);
  });
  document.getElementById("deleteCardBtn")?.addEventListener("click", () => {
    deleteCurrentCard(deck.id, card.id);
  });
  const recordAnswer = (isCorrect) => {
    const dateKey = todayDateKey();
    const timestamp = new Date().toISOString();
    if (!state.progress.streakDays.includes(dateKey)) {
      state.progress.streakDays.push(dateKey);
    }
    state.progress.totalReviews += 1;

    if (!state.progress.cards[card.id]) {
      state.progress.cards[card.id] = {
        correct: 0,
        missed: 0,
        front: card.front,
        deckTitle: deck.title
      };
    }
    if (isCorrect) state.progress.cards[card.id].correct += 1;
    else state.progress.cards[card.id].missed += 1;

    state.progress.recentLogs.unshift({
      deckTitle: deck.title,
      cardFront: card.front,
      result: isCorrect ? "Got It" : "Needs Review",
      timestamp
    });
    state.progress.recentLogs = state.progress.recentLogs.slice(0, 30);

    saveLocalState();
    renderRecentDecks();
    updateSyncUI();

    enqueueEvent("CARD_REVIEW", {
      cardId: card.id,
      deckTitle: deck.title,
      cardFront: card.front,
      isCorrect,
      dateKey,
      timestamp
    });

    cardIndex = (cardIndex + 1) % deck.cards.length;
    isCardFlipped = false;
    renderStudyTab();
  };

  document.getElementById("markGotItBtn")?.addEventListener("click", () => recordAnswer(true));
  document.getElementById("markReviewBtn")?.addEventListener("click", () => recordAnswer(false));
}

// IV Drip Calculator
function setupIvCalculator() {
  document.getElementById("calcIvBtn")?.addEventListener("click", () => {
    const vol = parseFloat(document.getElementById("ivVolume")?.value || "");
    const mins = parseFloat(document.getElementById("ivMinutes")?.value || "");
    const dropFactor = parseFloat(document.getElementById("ivDropFactor")?.value || "20");
    const box = document.getElementById("ivResultBox");
    if (!box) return;

    if (!vol || vol <= 0 || !mins || mins <= 0) {
      box.innerHTML = `
        <div class="result-main">Please enter valid positive numbers for volume and time.</div>
        <div class="result-sub">Formula: (Volume in mL × Drop Factor) ÷ Time in minutes</div>
      `;
      return;
    }

    const gttsPerMin = Math.round((vol * dropFactor) / mins);
    const mlPerHr = ((vol / mins) * 60).toFixed(1);

    box.innerHTML = `
      <div class="result-main"><strong>${gttsPerMin}</strong> gtts/min • <strong>${mlPerHr}</strong> mL/hr</div>
      <div class="result-sub">Based on ${vol} mL over ${mins} min at ${dropFactor} gtts/mL</div>
    `;
  });
}

// RLE Checklist
function renderRleTasks() {
  const list = document.getElementById("rleTaskList");
  if (!list) return;

  list.innerHTML = state.dutyTasks
    .map(
      (task) => `
      <li class="checklist-item">
        <label class="checklist-label">
          <input type="checkbox" data-toggle-task="${escapeHtml(task.id)}" ${task.done ? "checked" : ""} />
          <span class="${task.done ? "done-text" : ""}">${escapeHtml(task.text)}</span>
        </label>
        <button type="button" class="mini-btn" data-delete-task="${escapeHtml(task.id)}">✕</button>
      </li>
    `
    )
    .join("");

  list.querySelectorAll("[data-toggle-task]").forEach((chk) => {
    chk.addEventListener("change", () => {
      const target = state.dutyTasks.find((t) => t.id === chk.dataset.toggleTask);
      if (!target) return;
      target.done = chk.checked;
      saveLocalState();
      renderRleTasks();
      renderHubRlePreview();
      enqueueEvent("RLE_UPDATE", { dutyTasks: state.dutyTasks });
    });
  });

    list.querySelectorAll("[data-delete-task]").forEach((btn) => {
      btn.addEventListener("click", () => {
      state.dutyTasks = state.dutyTasks.filter((t) => t.id !== btn.dataset.deleteTask);
      saveLocalState();
      renderRleTasks();
      renderHubRlePreview();
      enqueueEvent("RLE_UPDATE", { dutyTasks: state.dutyTasks });
    });
  });
}

function setupRleForm() {
  document.getElementById("rleTaskForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = document.getElementById("rleTaskInput");
    const text = input?.value.trim();
    if (!text) return;
    state.dutyTasks.unshift({
      id: `rle-${Date.now()}`,
      text,
      done: false
    });
    input.value = "";
    saveLocalState();
    renderRleTasks();
    enqueueEvent("RLE_UPDATE", { dutyTasks: state.dutyTasks });
  });
}
function renderHubRlePreview() {
  const container = document.getElementById("hubRlePreview");
  if (!container) return;

  if (!Array.isArray(state.dutyTasks) || state.dutyTasks.length === 0) {
    container.innerHTML = `<p class="muted-text">No RLE tasks yet! All clear for now 🌸🩺</p>`;
    return;
  }

  container.innerHTML = `
    <ul class="checklist-list">
      ${state.dutyTasks
        .map(
          (task) => `
          <li class="checklist-item">
            <label class="checklist-label">
              <input type="checkbox" data-hub-toggle-task="${escapeHtml(task.id)}" ${task.done ? "checked" : ""} />
              <span class="${task.done ? "done-text" : ""}">${escapeHtml(task.text)}</span>
            </label>
          </li>
        `
        )
        .join("")}
    </ul>
  `;

  container.querySelectorAll("[data-hub-toggle-task]").forEach((chk) => {
    chk.addEventListener("change", () => {
      const target = state.dutyTasks.find((t) => t.id === chk.dataset.hubToggleTask);
      if (!target) return;
      target.done = chk.checked;
      saveLocalState();
      renderRleTasks();
      renderHubRlePreview();
      enqueueEvent("RLE_UPDATE", { dutyTasks: state.dutyTasks });
    });
  });
}
// Pomodoro Timer
function formatSeconds(sec) {
  const safe = Math.max(0, sec);
  const m = String(Math.floor(safe / 60)).padStart(2, "0");
  const s = String(safe % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function updateTimerDisplay() {
  const readout = document.getElementById("timerReadout");
  const modeEl = document.getElementById("timerModeLabel");
  if (readout) readout.textContent = formatSeconds(timerSeconds);
  if (modeEl) modeEl.textContent = timerLabel;
}

function setupPomodoro() {
  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      clearInterval(timerInterval);
      timerInterval = null;
      document.getElementById("timerStartPauseBtn").textContent = "Start";
      document.querySelectorAll(".mode-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const mins = parseInt(btn.dataset.minutes, 10) || 25;
      timerLabel = btn.dataset.label || "Focus";
      timerTotalSeconds = mins * 60;
      timerSeconds = timerTotalSeconds;
      updateTimerDisplay();
    });
  });

  document.getElementById("timerStartPauseBtn")?.addEventListener("click", (e) => {
    const btn = e.currentTarget;
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
      btn.textContent = "Start";
    } else {
      btn.textContent = "Pause";
      timerInterval = setInterval(() => {
        if (timerSeconds > 0) {
          timerSeconds -= 1;
          updateTimerDisplay();
        } else {
          clearInterval(timerInterval);
          timerInterval = null;
          btn.textContent = "Start";
          const dateKey = todayDateKey();
          if (!state.progress.streakDays.includes(dateKey)) {
            state.progress.streakDays.push(dateKey);
            saveLocalState();
            updateSyncUI();
          }
        }
      }, 1000);
    }
  });

  document.getElementById("timerResetBtn")?.addEventListener("click", () => {
    clearInterval(timerInterval);
    timerInterval = null;
    document.getElementById("timerStartPauseBtn").textContent = "Start";
    timerSeconds = timerTotalSeconds;
    updateTimerDisplay();
  });
}

// Admin Dashboard
async function fetchAdminDashboard(pin) {
  const errEl = document.getElementById("adminErrorMsg");
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }

  try {
    const res = await fetch("/api/admin/dashboard", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      if (errEl) {
        errEl.textContent = data.message || "Invalid Admin PIN";
        errEl.hidden = false;
      }
      return;
    }

    adminPinCache = pin;
    document.getElementById("adminLockBox").hidden = true;
    document.getElementById("adminDashboardPanel").hidden = false;

    const d = data.data || {};
    document.getElementById("adminTotalReviews").textContent = String(d.progress?.totalReviews ?? 0);
    document.getElementById("adminStreakDays").textContent = String(d.progress?.streakDays?.length ?? 0);
    document.getElementById("adminDeckCount").textContent = String(d.decks?.length ?? 0);
    document.getElementById("adminLastSync").textContent = d.lastSyncedAt
      ? new Date(d.lastSyncedAt).toLocaleString()
      : "Not yet";
    document.getElementById("adminNoteInput").value = d.loveNote || "";

    const logs = Array.isArray(d.progress?.recentLogs) ? d.progress.recentLogs : [];
    const actList = document.getElementById("adminActivityList");
    if (actList) {
      actList.innerHTML = logs.length
        ? logs
            .slice(0, 12)
            .map(
              (item) =>
                `<li><strong>${escapeHtml(item.result)}</strong> — ${escapeHtml(item.cardFront)} <em>(${escapeHtml(item.deckTitle)})</em></li>`
            )
            .join("")
        : `<li class="muted-text">No synced review activity yet.</li>`;
    }
  } catch {
    if (errEl) {
      errEl.textContent = "Unable to reach server. Make sure you are online.";
      errEl.hidden = false;
    }
  }
}

function setupAdmin() {
  document.getElementById("unlockAdminBtn")?.addEventListener("click", () => {
    const pin = document.getElementById("adminPinInput")?.value.trim() || "";
    fetchAdminDashboard(pin);
  });

  document.getElementById("refreshAdminBtn")?.addEventListener("click", () => {
    if (adminPinCache) fetchAdminDashboard(adminPinCache);
  });

  document.getElementById("updateNoteForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const note = document.getElementById("adminNoteInput")?.value.trim() || "";
    if (!note || !adminPinCache) return;

    const res = await fetch("/api/admin/note", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: adminPinCache, loveNote: note })
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      state.loveNote = data.loveNote;
      saveLocalState();
      updateSyncUI();
      await fetchAdminDashboard(adminPinCache);
    }
  });
}

// Deck Creation Form & File Upload
function setupDeckCreation() {
  const fileInput = document.getElementById("reviewerFileInput");
  const textInput = document.getElementById("reviewerTextInput");

fileInput?.addEventListener("change", async () => {
  const file = fileInput.files?.[0];
  if (!file) return;

  try {
    const text = await extractFileText(file);
    const cards = parseReviewerNotes(text);
    if (textInput) {
      textInput.value = textInput.value.trim() ? `${textInput.value}\n\n${text}` : text;
    }
    const nameInput = document.getElementById("deckNameInput");
    if (nameInput && !nameInput.value.trim()) {
      nameInput.value = file.name.replace(/\.(docx|pdf|txt|md|csv)$/i, "");
    }
    if (!cards.length) {
      console.warn("Uploaded text did not match Question | Answer or Term: Definition lines yet.");
    }
  } catch (err) {
    alert(err.message || "Could not read file");
  }
});
 

  document.getElementById("createDeckForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const title = document.getElementById("deckNameInput")?.value.trim() || "";
    const examDate = document.getElementById("deckDateInput")?.value || "";
    const rawNotes = textInput?.value || "";

    const cards = parseReviewerNotes(rawNotes);
    if (!title || !cards.length) {
      alert("Please enter a deck name and at least one flashcard line (Question | Answer or Term: Definition).");
      return;
    }

    const newDeck = {
      id: `deck-${Date.now()}`,
      title,
      examDate,
      cards
    };

    state.decks.unshift(newDeck);
    if (examDate) state.examDate = examDate;
    activeDeckId = newDeck.id;
    cardIndex = 0;
    isCardFlipped = false;

    saveLocalState();
    renderAll();
    enqueueEvent("DECK_CREATED", { deck: newDeck, examDate: state.examDate });

    e.target.reset();
    switchView("decks");
  });

  document.getElementById("loadSampleDeckBtn")?.addEventListener("click", () => {
    if (!state.decks.some((d) => d.id === SAMPLE_DECK.id)) {
      state.decks.unshift(SAMPLE_DECK);
    }
    activeDeckId = SAMPLE_DECK.id;
    cardIndex = 0;
    isCardFlipped = false;
    saveLocalState();
    renderAll();
    flushSyncQueue();
    switchView("decks");
  });
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderAll() {
  renderRecentDecks();
  renderStudyTab();
  renderRleTasks();
  renderHubRlePreview()
  updateTimerDisplay();
  updateSyncUI();
}

// Event Listeners & Init
  document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });
  document.getElementById("hubGoRleBtn")?.addEventListener("click", () => {
  switchView("rle"); // replace "rle" if your RLE nav item uses a different data-view name
  });
  document.querySelectorAll("[data-jump-view]").forEach((card) => {
    card.addEventListener("click", () => {
      const targetView = card.dataset.jumpView;
      const focusKey = card.dataset.focus;
      switchView(targetView);

    if (focusKey === "create") {
      switchView("hub");
      openCreateDeckPanel();
      } else if (focusKey === "iv") {
        document.getElementById("ivCalcCard")?.scrollIntoView({ behavior: "smooth" });
      } else if (focusKey === "labs") {
        document.getElementById("labsCheatCard")?.scrollIntoView({ behavior: "smooth" });
      } else if (focusKey === "timer") {
        document.getElementById("pomodoroCard")?.scrollIntoView({ behavior: "smooth" });
      } else if (focusKey === "checklist") {
        document.getElementById("rleChecklistCard")?.scrollIntoView({ behavior: "smooth" });
      }
    });
  });
  

document.getElementById("heroCreateBtn")?.addEventListener("click", () => {
  switchView("hub");
  openCreateDeckPanel();
});

document.getElementById("backToCreateBtn")?.addEventListener("click", () => {
  switchView("hub");
  openCreateDeckPanel();
});

  document.getElementById("menuToggleBtn")?.addEventListener("click", openSidebar);
  document.getElementById("closeSidebarBtn")?.addEventListener("click", closeSidebar);
  document.getElementById("sidebarBackdrop")?.addEventListener("click", closeSidebar);
  document.getElementById("syncNowBtn")?.addEventListener("click", flushSyncQueue);

  window.addEventListener("online", () => {
    updateSyncUI();
    flushSyncQueue();
  });
  window.addEventListener("offline", updateSyncUI);

setupDeckCreation();
  setupIvCalculator();
  setupRleForm();
  setupPomodoro();
  setupAdmin();
  renderAll();
  hydrateFromServer();

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    });
  }
});

async function extractPdfText(file) {
  if (!window.pdfjsLib) {
    throw new Error("PDF reader is not loaded yet.");
  }
  window.pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

  const arrayBuffer = await file.arrayBuffer();
  const pdf = await window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const pages = [];

  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum += 1) {
    const page = await pdf.getPage(pageNum);
    const content = await page.getTextContent();
    const pageText = content.items
      .map((item) => ("str" in item ? item.str : ""))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (pageText) pages.push(pageText);
  }

  return pages.join("\n\n");
}

async function extractFileText(file) {
  const fileName = (file.name || "").toLowerCase();

  if (fileName.endsWith(".docx")) {
    if (!window.mammoth) {
      throw new Error("Word (.docx) reader is not loaded yet.");
    }
    const buffer = await file.arrayBuffer();
    const result = await window.mammoth.extractRawText({ arrayBuffer: buffer });
    return result.value || "";
  }

  if (fileName.endsWith(".pdf")) {
    const pdfText = await extractPdfText(file);
    if (!pdfText.trim()) {
      throw new Error("No readable text found in this PDF (it may be a scanned image).");
    }
    return pdfText;
  }

  if (fileName.endsWith(".txt") || file.type === "text/plain" || !fileName.includes(".")) {
    return await file.text();
  }

  throw new Error("Unsupported file type. Please upload a .pdf, .docx, or .txt file.");
}