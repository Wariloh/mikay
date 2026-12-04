const STORAGE_STATE_KEY = "rn_hub_local_state_v1";
const STORAGE_QUEUE_KEY = "rn_hub_sync_queue_v1";
const RECENT_UPLOADS_KEY = "mikay_recent_uploads_v1";
const BELL_POS_KEY = "mikay_bell_pos_v3";

const CUTE_EMPTY_EVENTS_MSG =
  "Nothing going on right now—cozy calm before the storm, Mikay! Take a little breather. ✨🌸";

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

const DEFAULT_NOTE =
  "Proud of you for every duty shift and late-night reviewer, Mikay. One step at a time!";

const DEFAULT_RLE_TASKS = [
  { id: "rle-1", text: "Check duty uniform, ID, and closed shoes", done: false },
  { id: "rle-2", text: "Bring stethoscope, penlight, watch with second hand, and black/blue pens", done: false },
  { id: "rle-3", text: "Review assigned patients' diagnoses and medications", done: false }
];

function sanitizeEventsList(rawEvents) {
  if (!Array.isArray(rawEvents)) return [];
  return rawEvents.filter((ev) => {
    if (!ev || typeof ev !== "object") return false;
    const title = String(ev.title || "").trim().toLowerCase();
    return title && !title.includes("thesis proposal");
  });
}

function createDefaultState() {
  return {
    loveNote: DEFAULT_NOTE,
    examDate: "",
    decks: [SAMPLE_DECK],
    notes: [],
    dutyTasks: DEFAULT_RLE_TASKS.map((t) => ({ ...t })),
    events: [],
    progress: {
      streakDays: [],
      totalReviews: 0,
      cards: {},
      recentLogs: []
    },
    lastSyncedAt: null
  };
}

function normalizeNotes(rawNotes) {
  if (!Array.isArray(rawNotes)) return [];
  return rawNotes
    .filter((n) => n && typeof n === "object")
    .map((n, idx) => ({
      id: String(n.id || `note-${Date.now()}-${idx}`),
      title: String(n.title || "Untitled Note"),
      body: typeof n.body === "string" ? n.body : "",
      checklist: Array.isArray(n.checklist)
        ? n.checklist
            .filter((item) => item && typeof item === "object")
            .map((item, cIdx) => ({
              id: String(item.id || `chk-${Date.now()}-${idx}-${cIdx}`),
              text: String(item.text || ""),
              done: Boolean(item.done)
            }))
            .filter((item) => item.text.trim().length > 0)
        : [],
      updatedAt: n.updatedAt || new Date().toISOString()
    }));
}

function normalizeDutyTasks(rawTasks) {
  if (!Array.isArray(rawTasks)) return DEFAULT_RLE_TASKS.map((t) => ({ ...t }));
  return rawTasks
    .filter((t) => t && typeof t === "object" && String(t.text || "").trim())
    .map((t, idx) => ({
      id: String(t.id || `rle-${Date.now()}-${idx}`),
      text: String(t.text).trim(),
      done: Boolean(t.done)
    }));
}

function loadLocalState() {
  try {
    const raw = localStorage.getItem(STORAGE_STATE_KEY);
    if (!raw) return createDefaultState();
    const parsed = JSON.parse(raw);
    const base = createDefaultState();
    const parsedDecks = Array.isArray(parsed.decks) && parsed.decks.length ? parsed.decks : base.decks;
    const parsedTasks = Array.isArray(parsed.dutyTasks) && parsed.dutyTasks.length
      ? normalizeDutyTasks(parsed.dutyTasks)
      : base.dutyTasks;

    const cleaned = {
      ...base,
      ...parsed,
      decks: parsedDecks,
      notes: normalizeNotes(parsed.notes),
      dutyTasks: parsedTasks,
      events: sanitizeEventsList(parsed.events),
      progress: {
        ...base.progress,
        ...(parsed.progress || {}),
        streakDays: Array.isArray(parsed.progress?.streakDays) ? parsed.progress.streakDays : [],
        cards: parsed.progress?.cards && typeof parsed.progress.cards === "object" ? parsed.progress.cards : {},
        recentLogs: Array.isArray(parsed.progress?.recentLogs) ? parsed.progress.recentLogs : []
      }
    };
    localStorage.setItem(STORAGE_STATE_KEY, JSON.stringify(cleaned));
    return cleaned;
  } catch {
    return createDefaultState();
  }
}

function saveLocalState() {
  state.events = sanitizeEventsList(state.events);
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

let state = loadLocalState();
let syncQueue = loadQueue();
let activeDeckId = state.decks[0]?.id || null;
let activeNoteId = state.notes[0]?.id || null;
let cardIndex = 0;
let isCardFlipped = false;
let maxFlashcardsLimit = 20;
let adminPinCache = "";

// Local Quick Quiz state
let quizSelectedDeckId = "all";
let quizCurrentCard = null;
let quizShowAnswer = false;
let quizScore = 0;
let quizAttempted = 0;
let quizStreak = 0;

// Pomodoro state
let timerSeconds = 25 * 60;
let timerTotalSeconds = 25 * 60;
let timerLabel = "Focus";
let timerInterval = null;

function todayDateKey() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function makeEventId() {
  return "ev-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getDaysUntilEvent(dateStr) {
  if (!dateStr) return Infinity;
  const parts = String(dateStr).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return Infinity;
  const [y, m, d] = parts;
  const eventDay = new Date(y, m - 1, d);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((eventDay - today) / (1000 * 60 * 60 * 24));
}

function getEventsData() {
  return sanitizeEventsList(state.events);
}

function setEventsData(next) {
  state.events = sanitizeEventsList(next);
}

function saveAndSyncEvents() {
  saveLocalState();
  enqueueEvent("EVENTS_UPDATE", { events: getEventsData() });
}

function getRecentUploads() {
  try {
    const raw = localStorage.getItem(RECENT_UPLOADS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function recordUploadedItem(name, kind = "Reviewer") {
  if (!name) return;
  const current = getRecentUploads().filter(
    (item) => !(item.name === name && item.kind === kind)
  );
  current.unshift({
    name,
    kind,
    at: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  });
  localStorage.setItem(RECENT_UPLOADS_KEY, JSON.stringify(current.slice(0, 8)));
  renderAssistiveBellContent();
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
          notes: state.notes,
          dutyTasks: state.dutyTasks,
          examDate: state.examDate,
          events: getEventsData()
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
    if (Array.isArray(remote.decks) && remote.decks.length > 0) {
      state.decks = remote.decks;
      if (!activeDeckId || !state.decks.some((d) => d.id === activeDeckId)) {
        activeDeckId = state.decks[0]?.id || null;
      }
    }
    if (Array.isArray(remote.notes) && remote.notes.length > 0) {
      state.notes = normalizeNotes(remote.notes);
      if (!activeNoteId || !state.notes.some((n) => n.id === activeNoteId)) {
        activeNoteId = state.notes[0]?.id || null;
      }
    }
    if (Array.isArray(remote.dutyTasks) && remote.dutyTasks.length > 0) {
      state.dutyTasks = normalizeDutyTasks(remote.dutyTasks);
    } else if (!Array.isArray(state.dutyTasks) || state.dutyTasks.length === 0) {
      state.dutyTasks = DEFAULT_RLE_TASKS.map((t) => ({ ...t }));
    }
    const cleanRemoteEvents = sanitizeEventsList(remote.events);
    if (cleanRemoteEvents.length > 0) {
      state.events = cleanRemoteEvents;
    }
    if (remote.progress && typeof remote.progress === "object") {
      state.progress = {
        streakDays: Array.isArray(remote.progress.streakDays) ? remote.progress.streakDays : state.progress.streakDays,
        totalReviews: Number(remote.progress.totalReviews) || state.progress.totalReviews,
        cards: remote.progress.cards && typeof remote.progress.cards === "object" ? remote.progress.cards : state.progress.cards,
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
    const isMatch = el.id === `view-${viewName}`;
    el.classList.toggle("active", isMatch);
    el.classList.toggle("hidden", !isMatch);
  });
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
  });
  if (viewName === "quiz") {
    renderQuickQuiz();
  } else if (viewName === "notes") {
    renderNotesView();
  } else if (viewName === "events") {
    renderEventsTab();
  }
  renderHubEvents();
  renderAssistiveBellContent();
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

function openCreateDeckPanel() {
  const panel = document.getElementById("createDeckPanel");
  if (!panel) return;
  panel.classList.add("open");
  panel.scrollIntoView({ behavior: "smooth" });
  document.getElementById("deckNameInput")?.focus();
}

// Smart Reviewer Analyzer & Card Builder (10-100 card limit)
function analyzeAndBuildCards(rawText, limit = maxFlashcardsLimit) {
  const safeLimit = Math.min(100, Math.max(10, Number(limit) || 20));
  const cleanedRaw = String(rawText || "")
    .replace(/\u00a0/g, " ")
    .replace(/[•●▪■◆►]/g, "\n• ");

  const rawLines = cleanedRaw.split(/\r?\n/);
  const lines = rawLines
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => {
      if (!line) return false;
      if (/^(page\s*\d+|slide\s*\d+|\d+\s*\/\s*\d+|table of contents|references?)$/i.test(line)) return false;
      return true;
    });

  const cards = [];
  const seenFronts = new Set();

  const normalizeKey = (s) =>
    String(s || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();

  const pushCard = (front, back) => {
    const cleanFront = String(front || "")
      .replace(/^[•\-*\d.)]+\s*/, "")
      .replace(/\s+/g, " ")
      .trim();
    const cleanBack = String(back || "")
      .replace(/^[•\-*]\s*/, "")
      .replace(/\s+/g, " ")
      .trim();

    if (cleanFront.length < 3 || cleanBack.length < 2) return;
    if (cleanFront.toLowerCase() === cleanBack.toLowerCase()) return;

    const key = normalizeKey(cleanFront);
    if (!key || seenFronts.has(key)) return;
    seenFronts.add(key);

    cards.push({
      id: `card-${Date.now()}-${cards.length}-${Math.random().toString(36).slice(2, 6)}`,
      front: cleanFront,
      back: cleanBack
    });
  };

  let currentHeading = "";
  let currentBullets = [];
  let pendingQ = "";

  const flushBlock = () => {
    if (currentHeading && currentBullets.length) {
      pushCard(currentHeading, currentBullets.join(" • "));
    }
    currentHeading = "";
    currentBullets = [];
  };

  for (const line of lines) {
    if (cards.length >= safeLimit) break;

    if (/^(?:q|question)\s*[:\-–—]\s*/i.test(line)) {
      flushBlock();
      pendingQ = line.replace(/^(?:q|question)\s*[:\-–—]\s*/i, "").trim();
      continue;
    }

    if (/^(?:a|answer)\s*[:\-–—]\s*/i.test(line) && pendingQ) {
      const ans = line.replace(/^(?:a|answer)\s*[:\-–—]\s*/i, "").trim();
      pushCard(pendingQ, ans);
      pendingQ = "";
      continue;
    }

    if (pendingQ) {
      pushCard(pendingQ, line);
      pendingQ = "";
      continue;
    }

    if (line.includes("|")) {
      flushBlock();
      const [rawFront, ...rest] = line.split("|");
      pushCard(rawFront, rest.join(" | "));
      continue;
    }

    const defMatch = line.match(/^[•\-*]?\s*([^:–—]{2,80}?)\s*(?::|\s[–—-]\s)\s+(.+)$/);
    const isRatioOrTime =
      defMatch && /^\d+$/.test(defMatch[1].trim()) && /^\d+$/.test(defMatch[2].trim());
    if (defMatch && !isRatioOrTime && defMatch[2].trim().length >= 3) {
      flushBlock();
      pushCard(defMatch[1], defMatch[2]);
      continue;
    }

    const isBullet = /^[•\-*]\s+/.test(line);
    const isShortHeading =
      !isBullet &&
      line.length <= 75 &&
      !/[.!?]$/.test(line) &&
      line.split(" ").length <= 10;

    if (isShortHeading) {
      flushBlock();
      currentHeading = line;
      continue;
    }

    if (isBullet && currentHeading) {
      currentBullets.push(line.replace(/^[•\-*]\s+/, ""));
      continue;
    }

    flushBlock();

    const sentences = line.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [line];
    for (const rawSentence of sentences) {
      if (cards.length >= safeLimit) break;
      const s = rawSentence.trim();
      if (s.length < 18) continue;

      const isMatch = s.match(
        /^([A-Z][^,.;:]{2,65}?)\s+(?:is|are|refers to|is defined as|means|represents)\s+(.{8,})$/i
      );
      if (isMatch) {
        pushCard(`What is ${isMatch[1].trim()}?`, s);
        continue;
      }

      const clinicalMatch = s.match(
        /^(.{4,70}?)\s+(normal (?:range|level|value)|antidote|priority action|treatment|causes?|symptoms?|signs?)\b(.+)$/i
      );
      if (clinicalMatch) {
        pushCard(`${clinicalMatch[1].trim()} — ${clinicalMatch[2].trim()}?`, s);
        continue;
      }

      if (s.endsWith("?")) {
        pendingQ = s;
      }
    }
  }

  flushBlock();
  return cards.slice(0, safeLimit);
}

async function buildFlashcardsSmart(rawText, limit = maxFlashcardsLimit) {
  const safeLimit = Math.min(100, Math.max(5, Number(limit) || 20));
  const cleanedText = String(rawText || "").trim();
  if (!cleanedText) return [];

  if (navigator.onLine) {
    try {
      const apiBase =
        window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1"
          ? "/api"
          : `${window.location.origin}/api`;

      const res = await fetch(`${apiBase}/generate-cards`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: cleanedText, limit: safeLimit })
      });

      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.cards) && data.cards.length > 0) {
          return data.cards;
        }
      }
    } catch (_) {
      // Fall back to local parser when offline or if the AI request fails
    }
  }

  return typeof analyzeAndBuildCards === "function"
    ? analyzeAndBuildCards(cleanedText, safeLimit)
    : [];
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

  if (!confirm(`Delete deck "${target.title}"?`)) return;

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

  if (!confirm("Delete this flashcard?")) return;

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

  const visibleCards = deck.cards.slice(0, maxFlashcardsLimit);
  if (cardIndex >= visibleCards.length) cardIndex = 0;
  const card = visibleCards[cardIndex];
  titleEl.textContent = deck.title;
  badgeEl.textContent = `${getDeckMasteryPercent(deck)}% mastered`;

  stageEl.innerHTML = `
    <div class="action-row" style="justify-content: space-between; align-items: center; margin-bottom: 10px;">
      <label style="display:flex; align-items:center; gap:8px; font-size:0.85rem;">
        <span>Cards: <strong id="cardLimitValue">${maxFlashcardsLimit}</strong> (10–100)</span>
        <input
          type="range"
          id="cardCountSlider"
          min="10"
          max="100"
          value="${maxFlashcardsLimit}"
          style="width:120px; min-height:24px;"
        />
      </label>
      <button type="button" id="deleteDeckBtn" class="mini-btn">Delete Deck</button>
    </div>

    <div id="flashcardBox" class="flashcard-box" role="button" tabindex="0" aria-label="Flip flashcard">
      <div class="card-side-label">${isCardFlipped ? "Answer" : "Question"} (${cardIndex + 1} of ${visibleCards.length}) • Tap to flip</div>
      <p class="card-main-text">${escapeHtml(isCardFlipped ? card.back : card.front)}</p>
    </div>

    <div class="action-row" style="margin-bottom: 10px;">
      <button type="button" id="prevCardBtn" class="secondary-btn">← Previous</button>
      <button type="button" id="nextCardBtn" class="secondary-btn">Next →</button>
      <button type="button" id="flipCardBtn" class="secondary-btn">Flip Card</button>
    </div>

    <div class="action-row">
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

  document.getElementById("prevCardBtn")?.addEventListener("click", () => {
    cardIndex = (cardIndex - 1 + visibleCards.length) % visibleCards.length;
    isCardFlipped = false;
    renderStudyTab();
  });

  document.getElementById("nextCardBtn")?.addEventListener("click", () => {
    cardIndex = (cardIndex + 1) % visibleCards.length;
    isCardFlipped = false;
    renderStudyTab();
  });

  document.getElementById("cardCountSlider")?.addEventListener("input", (e) => {
    maxFlashcardsLimit = Math.min(100, Math.max(10, Number(e.target.value) || 20));
    const valEl = document.getElementById("cardLimitValue");
    if (valEl) valEl.textContent = String(maxFlashcardsLimit);
  });

  document.getElementById("cardCountSlider")?.addEventListener("change", () => {
    cardIndex = 0;
    isCardFlipped = false;
    renderStudyTab();
  });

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

    cardIndex = (cardIndex + 1) % visibleCards.length;
    isCardFlipped = false;
    renderStudyTab();
  };

  document.getElementById("markGotItBtn")?.addEventListener("click", () => recordAnswer(true));
  document.getElementById("markReviewBtn")?.addEventListener("click", () => recordAnswer(false));
}

// Local Quick Quiz (No AI)
function getQuizPool() {
  if (quizSelectedDeckId && quizSelectedDeckId !== "all") {
    const deck = state.decks.find((d) => d.id === quizSelectedDeckId);
    return (deck?.cards || []).map((c) => ({ ...c, deckTitle: deck.title }));
  }
  const all = [];
  for (const deck of state.decks || []) {
    for (const c of deck.cards || []) {
      all.push({ ...c, deckTitle: deck.title });
    }
  }
  return all;
}

function pickNextQuizCard() {
  const pool = getQuizPool();
  if (!pool.length) {
    quizCurrentCard = null;
    quizShowAnswer = false;
    return;
  }
  const candidates =
    pool.length > 1 && quizCurrentCard
      ? pool.filter((c) => c.id !== quizCurrentCard.id)
      : pool;
  quizCurrentCard = candidates[Math.floor(Math.random() * candidates.length)];
  quizShowAnswer = false;
}

function renderQuickQuiz() {
  const selectEl = document.getElementById("quizDeckSelect");
  const scoreEl = document.getElementById("quizScoreText");
  const streakEl = document.getElementById("quizStreakText");
  const stageEl = document.getElementById("quizStage");
  if (!stageEl) return;

  if (selectEl) {
    const options = [
      `<option value="all">All Saved Decks</option>`,
      ...(state.decks || []).map(
        (d) => `<option value="${escapeHtml(d.id)}">${escapeHtml(d.title)}</option>`
      )
    ];
    selectEl.innerHTML = options.join("");
    selectEl.value = state.decks.some((d) => d.id === quizSelectedDeckId) ? quizSelectedDeckId : "all";
    quizSelectedDeckId = selectEl.value;
  }

  if (scoreEl) scoreEl.textContent = `${quizScore} / ${quizAttempted}`;
  if (streakEl) streakEl.textContent = String(quizStreak);

  const pool = getQuizPool();
  if (!pool.length) {
    stageEl.innerHTML = `<p class="muted-text">No flashcards available yet. Create a deck or load the sample nursing deck first.</p>`;
    return;
  }

  if (!quizCurrentCard || !pool.some((c) => c.id === quizCurrentCard.id)) {
    pickNextQuizCard();
  }

  const card = quizCurrentCard;
  stageEl.innerHTML = `
    <div class="flashcard-box" id="quizCardBox" role="button" tabindex="0">
      <div class="card-side-label">${escapeHtml(card.deckTitle || "Deck")} • ${quizShowAnswer ? "Answer" : "Question"}</div>
      <p class="card-main-text">${escapeHtml(quizShowAnswer ? card.back : card.front)}</p>
    </div>

    <div class="action-row">
      ${
        !quizShowAnswer
          ? `<button type="button" id="quizRevealBtn" class="primary-btn">Show Answer</button>`
          : `
            <button type="button" id="quizCorrectBtn" class="primary-btn">Got It ✓</button>
            <button type="button" id="quizWrongBtn" class="secondary-btn">Missed ✕</button>
          `
      }
      <button type="button" id="quizSkipBtn" class="mini-btn">Skip Card</button>
    </div>
  `;

  const reveal = () => {
    quizShowAnswer = true;
    renderQuickQuiz();
  };

  document.getElementById("quizCardBox")?.addEventListener("click", () => {
    if (!quizShowAnswer) reveal();
  });
  document.getElementById("quizRevealBtn")?.addEventListener("click", reveal);

  document.getElementById("quizCorrectBtn")?.addEventListener("click", () => {
    quizScore += 1;
    quizAttempted += 1;
    quizStreak += 1;
    pickNextQuizCard();
    renderQuickQuiz();
  });

  document.getElementById("quizWrongBtn")?.addEventListener("click", () => {
    quizAttempted += 1;
    quizStreak = 0;
    pickNextQuizCard();
    renderQuickQuiz();
  });

  document.getElementById("quizSkipBtn")?.addEventListener("click", () => {
    pickNextQuizCard();
    renderQuickQuiz();
  });
}

// Notes View (Per-note body + checklist, stays on Notes view when saving/editing)
function syncNotesState() {
  saveLocalState();
  renderHubNotesPreview();
  enqueueEvent("NOTES_UPDATE", { notes: state.notes });
}

function renderHubNotesPreview() {
  const container = document.getElementById("hubNotesPreview");
  if (!container) return;

  if (!Array.isArray(state.notes) || state.notes.length === 0) {
    container.innerHTML = `<p class="muted-text">No notes created yet. Open Notes to add a subject note or checklist.</p>`;
    return;
  }

  container.innerHTML = `
    <ul class="checklist-list">
      ${state.notes
        .slice(0, 4)
        .map((note) => {
          const doneCount = (note.checklist || []).filter((i) => i.done).length;
          const totalCount = (note.checklist || []).length;
          const checkMeta = totalCount > 0 ? ` • ${doneCount}/${totalCount} checked` : "";
          return `
            <li class="event-item">
              <div>
                <strong>${escapeHtml(note.title)}</strong>
                <div class="muted-text">${escapeHtml((note.body || "").slice(0, 90) || "No text yet")}${escapeHtml(checkMeta)}</div>
              </div>
              <button type="button" class="mini-btn" data-open-note="${escapeHtml(note.id)}">Edit</button>
            </li>
          `;
        })
        .join("")}
    </ul>
  `;

  container.querySelectorAll("[data-open-note]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeNoteId = btn.dataset.openNote;
      switchView("notes");
      renderNotesView();
    });
  });
}

function renderNotesView() {
  const listEl = document.getElementById("notesListContainer");
  const editorEl = document.getElementById("noteEditorStage");
  if (!listEl || !editorEl) return;

  if (!state.notes.length) {
    activeNoteId = null;
    listEl.innerHTML = `<p class="muted-text">No notes yet. Create one above.</p>`;
    editorEl.innerHTML = `<p class="muted-text">Add a note title above to start writing and making checklists.</p>`;
    return;
  }

  if (!activeNoteId || !state.notes.some((n) => n.id === activeNoteId)) {
    activeNoteId = state.notes[0].id;
  }

  listEl.innerHTML = state.notes
    .map((note) => {
      const isActive = note.id === activeNoteId ? "active" : "";
      const doneCount = (note.checklist || []).filter((i) => i.done).length;
      const totalCount = (note.checklist || []).length;
      const badge = totalCount > 0 ? `${doneCount}/${totalCount}` : "Note";
      return `
        <button type="button" class="deck-select-btn ${isActive}" data-select-note="${escapeHtml(note.id)}">
          <span>${escapeHtml(note.title)}</span>
          <span class="pill-tag">${escapeHtml(badge)}</span>
        </button>
      `;
    })
    .join("");

  listEl.querySelectorAll("[data-select-note]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeNoteId = btn.dataset.selectNote;
      renderNotesView();
    });
  });

  const note = state.notes.find((n) => n.id === activeNoteId) || state.notes[0];
  const checklistItems = Array.isArray(note.checklist) ? note.checklist : [];

  editorEl.innerHTML = `
    <div class="row-between">
      <h2 style="margin:0;">${escapeHtml(note.title)}</h2>
      <button type="button" id="deleteActiveNoteBtn" class="mini-btn">Delete Note</button>
    </div>

    <form id="saveNoteBodyForm" class="stack-form" style="margin-bottom: 18px;">
      <label class="field">
        <span>Note Content</span>
        <textarea id="activeNoteBodyInput" rows="5" placeholder="Write your reviewer notes, formulas, or reminders...">${escapeHtml(note.body || "")}</textarea>
      </label>
      <div class="action-row">
        <button type="submit" id="saveNoteBodyBtn" class="primary-btn">Save Note</button>
        <span id="noteSavedStatus" class="muted-text" style="margin:0; align-self:center;"></span>
      </div>
    </form>

    <div class="cheat-group">
      <h3>Note Checklist</h3>
      <form id="addNoteChecklistForm" class="inline-form">
        <input type="text" id="newNoteChecklistInput" placeholder="Add checklist item for this note..." required />
        <button type="submit" class="secondary-btn">Add Item</button>
      </form>
      <ul id="noteChecklistItems" class="checklist">
        ${
          checklistItems.length
            ? checklistItems
                .map(
                  (item) => `
                  <li class="checklist-item">
                    <label class="checklist-label">
                      <input type="checkbox" data-note-chk="${escapeHtml(item.id)}" ${item.done ? "checked" : ""} />
                      <span class="${item.done ? "done-text" : ""}">${escapeHtml(item.text)}</span>
                    </label>
                    <button type="button" class="mini-btn" data-del-note-chk="${escapeHtml(item.id)}">✕</button>
                  </li>
                `
                )
                .join("")
            : `<li class="muted-text">No checklist items in this note yet.</li>`
        }
      </ul>
    </div>
  `;

  document.getElementById("saveNoteBodyForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const textarea = document.getElementById("activeNoteBodyInput");
    note.body = textarea ? textarea.value : "";
    note.updatedAt = new Date().toISOString();
    syncNotesState();
    const statusEl = document.getElementById("noteSavedStatus");
    if (statusEl) statusEl.textContent = "Saved!";
  });

  document.getElementById("deleteActiveNoteBtn")?.addEventListener("click", () => {
    if (!confirm(`Delete note "${note.title}"?`)) return;
    state.notes = state.notes.filter((n) => n.id !== note.id);
    activeNoteId = state.notes[0]?.id || null;
    syncNotesState();
    renderNotesView();
  });

  document.getElementById("addNoteChecklistForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = document.getElementById("newNoteChecklistInput");
    const text = input?.value.trim() || "";
    if (!text) return;
    note.checklist = Array.isArray(note.checklist) ? note.checklist : [];
    note.checklist.push({
      id: `chk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      text,
      done: false
    });
    note.updatedAt = new Date().toISOString();
    syncNotesState();
    renderNotesView();
  });

  editorEl.querySelectorAll("[data-note-chk]").forEach((chk) => {
    chk.addEventListener("change", () => {
      const target = (note.checklist || []).find((i) => i.id === chk.dataset.noteChk);
      if (!target) return;
      target.done = chk.checked;
      note.updatedAt = new Date().toISOString();
      syncNotesState();
      renderNotesView();
    });
  });

  editorEl.querySelectorAll("[data-del-note-chk]").forEach((btn) => {
    btn.addEventListener("click", () => {
      note.checklist = (note.checklist || []).filter((i) => i.id !== btn.dataset.delNoteChk);
      note.updatedAt = new Date().toISOString();
      syncNotesState();
      renderNotesView();
    });
  });
}

function setupNotesFeature() {
  document.getElementById("createNoteForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = document.getElementById("newNoteTitleInput");
    const title = input?.value.trim() || "";
    if (!title) return;

    const newNote = {
      id: `note-${Date.now()}`,
      title,
      body: "",
      checklist: [],
      updatedAt: new Date().toISOString()
    };
    state.notes.unshift(newNote);
    activeNoteId = newNote.id;
    input.value = "";
    syncNotesState();
    renderNotesView();
  });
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

  if (!Array.isArray(state.dutyTasks) || state.dutyTasks.length === 0) {
    state.dutyTasks = DEFAULT_RLE_TASKS.map((t) => ({ ...t }));
    saveLocalState();
  }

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
    renderHubRlePreview();
    enqueueEvent("RLE_UPDATE", { dutyTasks: state.dutyTasks });
  });
}

function renderHubRlePreview() {
  const container = document.getElementById("hubRlePreview");
  if (!container) return;

  if (!Array.isArray(state.dutyTasks) || state.dutyTasks.length === 0) {
    state.dutyTasks = DEFAULT_RLE_TASKS.map((t) => ({ ...t }));
    saveLocalState();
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

// File Extractors (.pdf, .docx, .txt, .md, .csv)
async function extractPdfText(file) {
  if (!window.pdfjsLib) {
    throw new Error("PDF reader is not loaded yet.");
  }
  if (window.pdfjsLib.GlobalWorkerOptions) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc =
      "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
  }
  const arrayBuffer = await file.arrayBuffer();
  const pdf = await window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const pages = [];

  for (let i = 1; i <= pdf.numPages; i += 1) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    let lastY = null;
    let pageText = "";

    for (const item of content.items) {
      const y = item.transform ? item.transform[5] : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 5) {
        pageText += "\n";
      } else if (pageText && !pageText.endsWith(" ") && !pageText.endsWith("\n")) {
        pageText += " ";
      }
      pageText += item.str;
      lastY = y;
    }
    pages.push(pageText);
  }
  return pages.join("\n\n");
}

async function extractDocxText(file) {
  if (!window.mammoth) {
    throw new Error("DOCX reader is not loaded yet.");
  }
  const arrayBuffer = await file.arrayBuffer();
  const result = await window.mammoth.extractRawText({ arrayBuffer });
  return result.value || "";
}

async function extractFileText(file) {
  const name = String(file.name || "").toLowerCase();
  if (name.endsWith(".pdf")) {
    return extractPdfText(file);
  }
  if (name.endsWith(".docx")) {
    return extractDocxText(file);
  }
  return file.text();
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
      recordUploadedItem(file.name, "Reviewer file");
      if (textInput) {
        textInput.value = textInput.value.trim() ? `${textInput.value}\n\n${text}` : text;
      }
      const nameInput = document.getElementById("deckNameInput");
      if (nameInput && !nameInput.value.trim()) {
        nameInput.value = file.name.replace(/\.(docx|pdf|txt|md|csv)$/i, "");
      }
    } catch (err) {
      alert(err.message || "Could not read file");
    }
  });

  document.getElementById("createDeckForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const formEl = e.currentTarget;
    const submitBtn = formEl.querySelector('button[type="submit"]');
    const title = document.getElementById("deckNameInput")?.value.trim() || "";
    const examDate = document.getElementById("deckDateInput")?.value || "";
    const rawNotes = textInput?.value || "";

    if (!title || !rawNotes.trim()) {
      alert("Please enter a deck name and upload or paste reviewer notes.");
      return;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Generating Cards...";
    }

    let cards = [];
    try {
      cards = await buildFlashcardsSmart(rawNotes, maxFlashcardsLimit);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Save Study Deck";
      }
    }

    if (!cards.length) {
      alert("Could not generate flashcards from those notes. Try adding clearer terms, definitions, or sentences.");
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

    recordUploadedItem(title, "Flashcard deck");
    saveLocalState();
    renderAll();
    enqueueEvent("DECK_CREATED", { deck: newDeck, examDate: state.examDate });

    formEl.reset();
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

// Events Display (Sidebar Next Event + Events Tab)
function getSortedUpcomingEvents() {
  return getEventsData()
    .slice()
    .sort((a, b) => {
      const da = getDaysUntilEvent(a.date);
      const db = getDaysUntilEvent(b.date);
      const aPast = da < 0 ? 1 : 0;
      const bPast = db < 0 ? 1 : 0;
      if (aPast !== bPast) return aPast - bPast;
      return (a.date || "").localeCompare(b.date || "");
    });
}

function renderHubEvents() {
  const nextEventSub = document.getElementById("nextEventLabel") || document.getElementById("sidebarNextEvent");
  const events = getSortedUpcomingEvents();

  if (nextEventSub) {
    if (!events.length) {
      nextEventSub.textContent = "Study Hub";
    } else {
      const nextItem = events.find((ev) => getDaysUntilEvent(ev.date) >= 0) || events[0];
      const days = getDaysUntilEvent(nextItem.date);
      const when =
        days === 0 ? "Today" : days === 1 ? "Tomorrow" : days > 1 ? `in ${days}d` : nextItem.date || "";
      nextEventSub.textContent = `${nextItem.title}${when ? ` (${when})` : ""}`;
    }
  }
}

function renderEventsTab() {
  const list = document.getElementById("manageEventsList") || document.getElementById("eventsList");
  if (!list) return;

  const events = getSortedUpcomingEvents();

  if (!events.length) {
    list.innerHTML = `<p class="empty-events-cute">${escapeHtml(CUTE_EMPTY_EVENTS_MSG)}</p>`;
    return;
  }

  list.innerHTML = events
    .map((ev) => {
      const days = getDaysUntilEvent(ev.date);
      const badge =
        days === 0
          ? "Today"
          : days === 1
          ? "Tomorrow"
          : days > 1
          ? `In ${days} days`
          : "Completed / Past";
      return `
        <li class="event-item">
          <div>
            <strong>${escapeHtml(ev.title)}</strong>
            <div class="muted-text">
              ${escapeHtml(ev.date || "No date")}${ev.time ? ` at ${escapeHtml(ev.time)}` : ""}
              ${ev.notes ? ` • ${escapeHtml(ev.notes)}` : ""}
            </div>
          </div>
          <div class="action-row">
            <span class="pill-tag">${escapeHtml(badge)}</span>
            <button type="button" class="mini-btn" data-delete-event="${escapeHtml(ev.id)}">✕</button>
          </div>
        </li>
      `;
    })
    .join("");

  list.querySelectorAll("[data-delete-event]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.deleteEvent;
      setEventsData(getEventsData().filter((item) => item.id !== id));
      saveAndSyncEvents();
      renderEventsTab();
      renderHubEvents();
      renderAssistiveBellContent();
    });
  });
}

function setupEventsForm() {
  const form = document.getElementById("sidebarAddEventForm") || document.getElementById("eventForm");
  form?.addEventListener("submit", (e) => {
    e.preventDefault();
    const titleEl = document.getElementById("sidebarEventTitle") || document.getElementById("eventTitleInput");
    const dateEl = document.getElementById("sidebarEventDate") || document.getElementById("eventDateInput");
    const leadEl = document.getElementById("sidebarEventLead");
    const timeEl = document.getElementById("eventTimeInput");
    const notesEl = document.getElementById("eventNotesInput");

    const title = titleEl?.value.trim() || "";
    const date = dateEl?.value || "";
    const leadDays = leadEl ? Number(leadEl.value) : 1;
    const time = timeEl?.value || "";
    const notes =
      notesEl?.value.trim() ||
      (leadEl && !Number.isNaN(leadDays) ? `Remind ${leadDays}d before` : "");

    if (!title || !date) {
      alert("Please enter an event title and date.");
      return;
    }

    const next = getEventsData().slice();
    next.push({
      id: makeEventId(),
      title,
      date,
      leadDays,
      time,
      notes,
      notifiedToday: false
    });
    setEventsData(next);
    saveAndSyncEvents();
    renderEventsTab();
    renderHubEvents();
    renderAssistiveBellContent();
    fireDueEventNotifications();

    e.target.reset();
  });
}

// AssistiveTouch Floating Bell + Recent Uploads + Event Alerts
function renderAssistiveBellContent() {
  const alertsContainer = document.getElementById("bellUpcomingList") || document.getElementById("bellEventAlerts");
  const uploadsContainer = document.getElementById("bellUploadsList") || document.getElementById("bellRecentUploads");
  const dot = document.getElementById("assistiveBellDot");
  const badge = document.getElementById("assistiveBellBadge");

  const dueEvents = getSortedUpcomingEvents().filter((ev) => {
    const days = getDaysUntilEvent(ev.date);
    return days <= 7;
  });

  if (dot) {
    dot.classList.toggle("hidden", dueEvents.length === 0);
  }

  if (badge) {
    if (dueEvents.length > 0) {
      badge.textContent = String(dueEvents.length);
      badge.hidden = false;
    } else {
      badge.textContent = "";
      badge.hidden = true;
    }
  }

  if (alertsContainer) {
    if (!dueEvents.length) {
      alertsContainer.innerHTML = `<p class="muted-text">No urgent event alerts right now.</p>`;
    } else {
      alertsContainer.innerHTML = dueEvents
        .map((ev) => {
          const days = getDaysUntilEvent(ev.date);
          const when = days < 0 ? "Past due" : days === 0 ? "Today" : days === 1 ? "Tomorrow" : `In ${days}d`;
          return `<li><strong>${escapeHtml(ev.title)}</strong> <span>(${escapeHtml(when)})</span></li>`;
        })
        .join("");
    }
  }

  if (uploadsContainer) {
    const uploads = getRecentUploads();
    if (!uploads.length) {
      uploadsContainer.innerHTML = `<p class="muted-text">No recent files or decks yet.</p>`;
    } else {
      uploadsContainer.innerHTML = uploads
        .slice(0, 5)
        .map(
          (item) =>
            `<li><strong>${escapeHtml(item.name)}</strong> <span class="muted-text">(${escapeHtml(item.kind)} • ${escapeHtml(item.at || "")})</span></li>`
        )
        .join("");
    }
  }
}

function fireDueEventNotifications() {
  const todayKey = todayDateKey();
  const events = getEventsData();
  let changed = false;

  for (const ev of events) {
    const days = getDaysUntilEvent(ev.date);
    const lead = typeof ev.leadDays === "number" && !Number.isNaN(ev.leadDays) ? ev.leadDays : 1;
    if ((days === 0 || (days >= 0 && days <= lead)) && ev.lastNotifiedDate !== todayKey) {
      ev.lastNotifiedDate = todayKey;
      changed = true;

      const label = days === 0 ? "Today" : days === 1 ? "Tomorrow" : `In ${days} days`;
      const msg = `Mikay Study Hub Reminder (${label}): ${ev.title}`;

      if ("Notification" in window && Notification.permission === "granted") {
        try {
          new Notification(msg, { body: ev.notes || ev.date });
        } catch {
          // Ignore notification errors in restricted contexts
        }
      }
    }
  }

  if (changed) {
    setEventsData(events);
    saveLocalState();
  }
  renderAssistiveBellContent();
}

function clampBellPosition(left, top, btn) {
  const vw = window.visualViewport ? window.visualViewport.width : document.documentElement.clientWidth || window.innerWidth;
  const vh = window.visualViewport ? window.visualViewport.height : document.documentElement.clientHeight || window.innerHeight;
  const w = btn.offsetWidth || 52;
  const h = btn.offsetHeight || 52;
  const pad = 16;
  const maxLeft = Math.max(pad, vw - w - pad);
  const maxTop = Math.max(pad, vh - h - pad);
  return {
    left: Math.min(Math.max(pad, left), maxLeft),
    top: Math.min(Math.max(pad, top), maxTop)
  };
}

function setupAssistiveBellDragAndClick() {
  const btn = document.getElementById("assistiveBellBtn");
  const popover = document.getElementById("assistiveBellPopover");
  const closeBtn = document.getElementById("bellCloseBtn") || document.getElementById("closeBellPopoverBtn");
  const enablePushBtn = document.getElementById("bellEnablePushBtn");
  const goEventsBtn = document.getElementById("bellOpenEventsBtn");
  if (!btn) return;

  const placeDefaultBell = () => {
    const vw = window.visualViewport ? window.visualViewport.width : document.documentElement.clientWidth || window.innerWidth;
    const vh = window.visualViewport ? window.visualViewport.height : document.documentElement.clientHeight || window.innerHeight;
    const w = btn.offsetWidth || 52;
    const h = btn.offsetHeight || 52;
    const clamped = clampBellPosition(vw - w - 20, vh - h - 24, btn);
    btn.style.left = `${clamped.left}px`;
    btn.style.top = `${clamped.top}px`;
    btn.style.right = "auto";
    btn.style.bottom = "auto";
  };

  const ensureBellInBounds = () => {
    const rect = btn.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      placeDefaultBell();
      return;
    }
    const clamped = clampBellPosition(rect.left, rect.top, btn);
    btn.style.left = `${clamped.left}px`;
    btn.style.top = `${clamped.top}px`;
    btn.style.right = "auto";
    btn.style.bottom = "auto";
  };

  try {
    const savedPos = JSON.parse(localStorage.getItem(BELL_POS_KEY) || "null");
    if (savedPos && typeof savedPos.left === "number" && typeof savedPos.top === "number") {
      const clamped = clampBellPosition(savedPos.left, savedPos.top, btn);
      btn.style.left = `${clamped.left}px`;
      btn.style.top = `${clamped.top}px`;
      btn.style.right = "auto";
      btn.style.bottom = "auto";
    } else {
      placeDefaultBell();
    }
  } catch {
    placeDefaultBell();
  }

  requestAnimationFrame(ensureBellInBounds);

  const positionPopoverNearBell = () => {
    if (!popover) return;
    const vw = window.visualViewport ? window.visualViewport.width : document.documentElement.clientWidth || window.innerWidth;
    const vh = window.visualViewport ? window.visualViewport.height : document.documentElement.clientHeight || window.innerHeight;
    const rect = btn.getBoundingClientRect();
    const popWidth = Math.min(310, vw - 32);
    const popHeight = Math.min(260, vh - 32);
    const left = Math.min(
      Math.max(16, rect.left + rect.width / 2 - popWidth / 2),
      Math.max(16, vw - popWidth - 16)
    );
    const top =
      rect.top > popHeight + 24
        ? Math.max(16, rect.top - popHeight - 12)
        : Math.min(Math.max(16, vh - popHeight - 16), rect.bottom + 12);
    popover.style.width = `${popWidth}px`;
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
    popover.style.right = "auto";
    popover.style.bottom = "auto";
  };

  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;

  const onPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0 && e.pointerType === "mouse") return;
    const rect = btn.getBoundingClientRect();
    dragging = true;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;
    origLeft = rect.left;
    origTop = rect.top;
    try {
      btn.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore if pointer capture isn't supported
    }
  };

  const onPointerMove = (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
      moved = true;
    }
    if (!moved) return;

    const clamped = clampBellPosition(origLeft + dx, origTop + dy, btn);
    btn.style.left = `${clamped.left}px`;
    btn.style.top = `${clamped.top}px`;
    btn.style.right = "auto";
    btn.style.bottom = "auto";
    if (popover && !popover.classList.contains("hidden")) {
      positionPopoverNearBell();
    }
  };

  const onPointerUp = (e) => {
    if (!dragging) return;
    dragging = false;
    try {
      btn.releasePointerCapture?.(e.pointerId);
    } catch {
      // Ignore
    }

    if (moved) {
      const rect = btn.getBoundingClientRect();
      const clamped = clampBellPosition(rect.left, rect.top, btn);
      localStorage.setItem(
        BELL_POS_KEY,
        JSON.stringify({ left: Math.round(clamped.left), top: Math.round(clamped.top) })
      );
      return;
    }

    if (popover) {
      const willOpen = popover.classList.contains("hidden");
      renderAssistiveBellContent();
      popover.classList.toggle("hidden", !willOpen);
      if (willOpen) {
        positionPopoverNearBell();
        if ("Notification" in window && Notification.permission === "default") {
          Notification.requestPermission().catch(() => {});
        }
      }
    }
  };

  btn.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerUp);
  window.addEventListener("resize", ensureBellInBounds);
  window.visualViewport?.addEventListener("resize", ensureBellInBounds);

  enablePushBtn?.addEventListener("click", () => {
    if ("Notification" in window) {
      Notification.requestPermission().then((perm) => {
        if (perm === "granted") fireDueEventNotifications();
      }).catch(() => {});
    }
  });

  closeBtn?.addEventListener("click", () => {
    if (popover) popover.classList.add("hidden");
  });

  goEventsBtn?.addEventListener("click", () => {
    if (popover) popover.classList.add("hidden");
    switchView("events");
  });

  document.addEventListener("click", (e) => {
    if (!popover || popover.classList.contains("hidden")) return;
    if (!popover.contains(e.target) && !btn.contains(e.target)) {
      popover.classList.add("hidden");
    }
  });
}

function initEventsAndBellFeatures() {
  setupEventsForm();
  renderEventsTab();
  renderHubEvents();
  setupAssistiveBellDragAndClick();
  renderAssistiveBellContent();
  fireDueEventNotifications();
  setInterval(fireDueEventNotifications, 60 * 1000);
}

function renderAll() {
  renderRecentDecks();
  renderStudyTab();
  renderQuickQuiz();
  renderHubNotesPreview();
  renderNotesView();
  renderRleTasks();
  renderHubRlePreview();
  renderEventsTab();
  renderHubEvents();
  renderAssistiveBellContent();
  updateTimerDisplay();
  updateSyncUI();
}

function initApp() {
  document.querySelectorAll(".nav-item[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  document.querySelectorAll(".tool-card[data-jump-view]").forEach((cardBtn) => {
    cardBtn.addEventListener("click", () => {
      const targetView = cardBtn.dataset.jumpView;
      const focusTarget = cardBtn.dataset.focus;
      if (!targetView) return;

      switchView(targetView);

      if (targetView === "decks") {
        if (focusTarget === "create") {
          openCreateDeckPanel();
        } else {
          renderStudyTab();
        }
      } else if (targetView === "clinical") {
        const elId = focusTarget === "labs" ? "labsCheatCard" : "ivCalcCard";
        document.getElementById(elId)?.scrollIntoView({ behavior: "smooth" });
      } else if (targetView === "rle") {
        const elId = focusTarget === "timer" ? "pomodoroCard" : "rleChecklistCard";
        document.getElementById(elId)?.scrollIntoView({ behavior: "smooth" });
      }
    });
  });

  document.getElementById("menuToggleBtn")?.addEventListener("click", openSidebar);
  document.getElementById("openSidebarBtn")?.addEventListener("click", openSidebar);
  document.getElementById("closeSidebarBtn")?.addEventListener("click", closeSidebar);
  document.getElementById("sidebarBackdrop")?.addEventListener("click", closeSidebar);

  document.getElementById("heroCreateBtn")?.addEventListener("click", () => {
    switchView("hub");
    openCreateDeckPanel();
  });

  document.getElementById("heroStartReviewBtn")?.addEventListener("click", () => {
    if (!activeDeckId && state.decks[0]) activeDeckId = state.decks[0].id;
    cardIndex = 0;
    isCardFlipped = false;
    switchView("decks");
  });

  document.getElementById("viewAllDecksBtn")?.addEventListener("click", () => {
    if (!activeDeckId && state.decks[0]) activeDeckId = state.decks[0].id;
    cardIndex = 0;
    isCardFlipped = false;
    switchView("decks");
    renderStudyTab();
  });

  document.getElementById("backToCreateBtn")?.addEventListener("click", () => {
    switchView("hub");
    openCreateDeckPanel();
  });

  document.getElementById("hubGoNotesBtn")?.addEventListener("click", () => {
    switchView("notes");
  });

  document.getElementById("hubGoRleBtn")?.addEventListener("click", () => {
    switchView("rle");
    document.getElementById("rleChecklistCard")?.scrollIntoView({ behavior: "smooth" });
  });

  document.getElementById("quizDeckSelect")?.addEventListener("change", (e) => {
    quizSelectedDeckId = e.target.value;
    pickNextQuizCard();
    renderQuickQuiz();
  });

  document.getElementById("quizResetScoreBtn")?.addEventListener("click", () => {
    quizScore = 0;
    quizAttempted = 0;
    quizStreak = 0;
    pickNextQuizCard();
    renderQuickQuiz();
  });

  document.getElementById("syncNowBtn")?.addEventListener("click", () => {
    flushSyncQueue();
  });

  setupNotesFeature();
  setupDeckCreation();
  setupIvCalculator();
  setupRleForm();
  setupPomodoro();
  setupAdmin();
  initEventsAndBellFeatures();
  renderAll();

  window.addEventListener("online", () => {
    updateSyncUI();
    flushSyncQueue();
  });
  window.addEventListener("offline", () => {
    updateSyncUI();
  });

  hydrateFromServer();
}

document.addEventListener("DOMContentLoaded", initApp);