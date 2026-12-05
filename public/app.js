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

function buildContentFromLegacy(note) {
  const parts = [];
  if (typeof note.body === "string" && note.body.trim()) {
    parts.push(note.body.trim());
  }
  if (Array.isArray(note.blocks)) {
    for (const b of note.blocks) {
      if (!b || typeof b !== "object") continue;
      if (b.type === "checklist") {
        parts.push(`${b.done ? "[x]" : "[ ]"} ${String(b.text || "").trim()}`);
      } else if (String(b.text || "").trim()) {
        parts.push(String(b.text).trim());
      }
    }
  }
  if (Array.isArray(note.checklist)) {
    for (const item of note.checklist) {
      if (item && String(item.text || "").trim()) {
        parts.push(`${item.done ? "[x]" : "[ ]"} ${String(item.text).trim()}`);
      }
    }
  }
  return parts.join("\n");
}

function normalizeNotes(rawNotes, localNotes = []) {
  if (!Array.isArray(rawNotes)) return [];
  const localById = new Map(
    (Array.isArray(localNotes) ? localNotes : []).map((n) => [String(n.id), n])
  );

  return rawNotes
    .filter((n) => n && typeof n === "object")
    .map((n, idx) => {
      const id = String(n.id || `note-${Date.now()}-${idx}`);
      const localMatch = localById.get(id);
      let content =
        typeof n.content === "string" ? n.content : buildContentFromLegacy(n);

      if (
        localMatch &&
        typeof localMatch.content === "string" &&
        localMatch.content.trim().length > 0 &&
        (!content || content.trim().length === 0 || id === editingNoteId)
      ) {
        content = localMatch.content;
      }

      const title =
        id === editingNoteId && localMatch?.title
          ? localMatch.title
          : String(n.title || localMatch?.title || "Untitled Note");

      return {
        id,
        title,
        content,
        updatedAt: n.updatedAt || localMatch?.updatedAt || new Date().toISOString()
      };
    });
}

function mergeNotesPreservingLocal(remoteNotes, localNotes) {
  const normalizedRemote = normalizeNotes(remoteNotes, localNotes);
  const remoteIds = new Set(normalizedRemote.map((n) => n.id));
  const localOnly = (Array.isArray(localNotes) ? localNotes : []).filter(
    (n) => n && n.id && !remoteIds.has(String(n.id))
  );
  return [...localOnly, ...normalizedRemote];
}

function mergeDecksPreservingLocal(remoteDecks, localDecks, queue) {
  const remoteList = Array.isArray(remoteDecks) ? remoteDecks : [];
  const localList = Array.isArray(localDecks) ? localDecks : [];

  const pendingDeckIds = new Set(
    (Array.isArray(queue) ? queue : [])
      .map((item) => item?.payload?.deck?.id || item?.payload?.deckId)
      .filter(Boolean)
  );
  const hasDeckSyncEvent = (Array.isArray(queue) ? queue : []).some((item) =>
    ["DECK_CREATED", "DECK_DELETED", "CARD_DELETED", "CARD_REVIEW"].includes(item?.type)
  );

  const localById = new Map(localList.map((d) => [String(d.id), d]));
  const remoteById = new Map(remoteList.map((d) => [String(d.id), d]));

  const merged = remoteList.map((rDeck) => {
    const localMatch = localById.get(String(rDeck.id));
    if (localMatch && (pendingDeckIds.has(String(rDeck.id)) || hasDeckSyncEvent)) {
      return localMatch;
    }
    return rDeck;
  });

  for (const lDeck of localList) {
    if (lDeck?.id && !remoteById.has(String(lDeck.id))) {
      merged.unshift(lDeck);
    }
  }

  return merged;
}

function parseInlineChecklistLines(content) {
  const lines = String(content || "").split("\n");
  const items = [];
  lines.forEach((rawLine, lineIndex) => {
    const match = rawLine.match(/^\s*\[(x|X| )?\]\s*(.*)$/);
    if (match) {
      const done = String(match[1] || "").toLowerCase() === "x";
      const label = match[2] || "";
      items.push({
        lineIndex,
        done,
        label
      });
    }
  });
  return items;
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
      notes: normalizeNotes(parsed.notes, parsed.notes),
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
let editingNoteId = null;
let cardIndex = 0;
let isCardFlipped = false;
let maxFlashcardsLimit = 20;
let adminPinCache = "";
let noteSyncTimer = null;
let isSyncingNow = false;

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

function recordRecentUpload(name, kind) {
  try {
    const current = getRecentUploads();
    const nowLabel = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const next = [
      { name: String(name || "Reviewer"), kind: String(kind || "Deck"), at: nowLabel },
      ...current
    ].slice(0, 10);
    localStorage.setItem(RECENT_UPLOADS_KEY, JSON.stringify(next));
    renderAssistiveBellContent();
  } catch {
    // Ignore storage errors
  }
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
  if (type === "NOTES_UPDATE") {
    syncQueue = syncQueue.filter((item) => item.type !== "NOTES_UPDATE");
  }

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
  if (isSyncingNow) return;
  if (!syncQueue.length) {
    updateSyncUI();
    return;
  }

  isSyncingNow = true;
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
    isSyncingNow = false;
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
    if (typeof remote.examDate === "string") state.examDate = remote.examDate;

    if (Array.isArray(remote.decks) && remote.decks.length > 0) {
      state.decks = mergeDecksPreservingLocal(remote.decks, state.decks, syncQueue);
      if (!activeDeckId || !state.decks.some((d) => d.id === activeDeckId)) {
        activeDeckId = state.decks[0]?.id || null;
      }
    }

    if (Array.isArray(remote.notes)) {
      state.notes = remote.lastSyncedAt
        ? normalizeNotes(remote.notes, state.notes)
        : mergeNotesPreservingLocal(remote.notes, state.notes);
    }

    const hasPendingRle = syncQueue.some((item) => item.type === "RLE_UPDATE");
    if (!hasPendingRle && Array.isArray(remote.dutyTasks) && remote.dutyTasks.length > 0) {
      state.dutyTasks = normalizeDutyTasks(remote.dutyTasks);
    }

    if (Array.isArray(remote.events)) {
      state.events = sanitizeEventsList(remote.events);
    }

    if (remote.progress && typeof remote.progress === "object") {
      state.progress = {
        streakDays: Array.isArray(remote.progress.streakDays)
          ? remote.progress.streakDays
          : state.progress.streakDays,
        totalReviews: Number(remote.progress.totalReviews) || 0,
        cards:
          remote.progress.cards && typeof remote.progress.cards === "object"
            ? remote.progress.cards
            : state.progress.cards,
        recentLogs: Array.isArray(remote.progress.recentLogs)
          ? remote.progress.recentLogs
          : state.progress.recentLogs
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

function setNoteFocusMode(enabled) {
  document.body.classList.toggle("note-focus-mode", Boolean(enabled));
}

// Navigation & Sidebar Drawer
function switchView(viewName) {
  if (editingNoteId) {
    flushPendingNoteSync();
  }
  if (viewName !== "notes") {
    editingNoteId = null;
    setNoteFocusMode(false);
  }
  document.querySelectorAll(".view-section").forEach((el) => {
    const isMatch = el.id === `view-${viewName}`;
    el.classList.toggle("active", isMatch);
    el.classList.toggle("hidden", !isMatch);
  });
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
  });
  if (viewName === "decks") {
    renderStudyTab();
  } else if (viewName === "quiz") {
    renderQuickQuiz();
  } else if (viewName === "notes") {
    editingNoteId = null;
    setNoteFocusMode(false);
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

  const tiles = state.decks.slice(0, 6).map((deck) => {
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

// PDF, Word (.docx), and TXT Extraction + AI Flashcard Creator (Inside Flashcards & Decks)
async function extractPdfText(file) {
  const pdfjsLib = window.pdfjsLib;
  if (!pdfjsLib) {
    throw new Error("PDF reader failed to load. Try refreshing or pasting your text.");
  }
  if (pdfjsLib.GlobalWorkerOptions && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
    pdfjsLib.GlobalWorkerOptions.workerSrc =
      "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
  }

  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const pages = [];

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const strings = content.items
      .map((item) => ("str" in item ? item.str : ""))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (strings) pages.push(strings);
  }

  return pages.join("\n\n");
}

async function extractDocxText(file) {
  const mammothLib = window.mammoth;
  if (!mammothLib || typeof mammothLib.extractRawText !== "function") {
    throw new Error("Word reader failed to load. Try refreshing or pasting your text.");
  }
  const arrayBuffer = await file.arrayBuffer();
  const result = await mammothLib.extractRawText({ arrayBuffer });
  return String(result?.value || "").trim();
}

async function extractTxtText(file) {
  return String(await file.text()).trim();
}

async function extractReviewerFileText(file) {
  const lowerName = String(file.name || "").toLowerCase();
  const mime = String(file.type || "").toLowerCase();

  if (lowerName.endsWith(".pdf") || mime === "application/pdf") {
    return extractPdfText(file);
  }
  if (
    lowerName.endsWith(".docx") ||
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return extractDocxText(file);
  }
  if (lowerName.endsWith(".txt") || mime.startsWith("text/")) {
    return extractTxtText(file);
  }
  throw new Error("Unsupported file type. Please choose a .pdf, .docx, or .txt file.");
}

function buildFallbackFlashcards(rawText, limit) {
  const cleaned = String(rawText || "")
    .replace(/\r\n/g, "\n")
    .split(/\n+/)
    .map((line) => line.replace(/^\s*[-•*]\s*/, "").trim())
    .filter((line) => line.length >= 12);

  const pairs = [];
  for (const line of cleaned) {
    if (pairs.length >= limit) break;
    const colonIdx = line.indexOf(":");
    if (colonIdx > 2 && colonIdx < 80) {
      const front = line.slice(0, colonIdx).trim();
      const back = line.slice(colonIdx + 1).trim();
      if (front && back) {
        pairs.push({
          id: `fc-${Date.now()}-${pairs.length}-${Math.random().toString(36).slice(2, 6)}`,
          front,
          back
        });
        continue;
      }
    }

    const dashMatch = line.match(/^(.{3,70}?)\s+[–—-]\s+(.{6,})$/);
    if (dashMatch) {
      pairs.push({
        id: `fc-${Date.now()}-${pairs.length}-${Math.random().toString(36).slice(2, 6)}`,
        front: dashMatch[1].trim(),
        back: dashMatch[2].trim()
      });
      continue;
    }

    const sentences = line
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 15);

    for (const s of sentences) {
      if (pairs.length >= limit) break;
      const words = s.split(/\s+/);
      const topic = words.slice(0, Math.min(6, words.length)).join(" ").replace(/[.,;:!?]+$/, "");
      pairs.push({
        id: `fc-${Date.now()}-${pairs.length}-${Math.random().toString(36).slice(2, 6)}`,
        front: `Key concept: ${topic}?`,
        back: s
      });
    }
  }

  return pairs.slice(0, limit);
}

async function generateFlashcardsFromText(text, limit) {
  const trimmedText = String(text || "").slice(0, 20000).trim();
  const safeLimit = Math.min(50, Math.max(5, Number(limit) || 20));
  let aiError = "";

  try {
    const res = await fetch("/api/generate-cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: trimmedText, limit: safeLimit })
    });

    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }

    if (res.ok && data && data.ok && Array.isArray(data.cards) && data.cards.length > 0) {
      return {
        cards: data.cards.slice(0, safeLimit),
        source: "AI",
        aiError: ""
      };
    }

    aiError = data?.message || data?.error || `AI request failed (${res.status})`;
  } catch (err) {
    aiError = err?.message || "Could not reach /api/generate-cards";
  }

  return {
    cards: buildFallbackFlashcards(trimmedText, safeLimit),
    source: "Local Study Generator",
    aiError
  };
}

function setupDeckCreatorInDecksView() {
  const form = document.getElementById("createAiDeckForm");
  const fileInput = document.getElementById("reviewerFileInput");
  const fileStatus = document.getElementById("reviewerFileStatus");
  const textInput = document.getElementById("reviewerTextInput");
  const titleInput = document.getElementById("newDeckTitleInput");
  const limitInput = document.getElementById("newDeckLimitInput");
  const generateBtn = document.getElementById("generateDeckBtn");
  const clearBtn = document.getElementById("clearDeckCreatorBtn");
  const feedbackEl = document.getElementById("deckCreatorFeedback");

  if (!form) return;

  let uploadedFileName = "";

  fileInput?.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;

    uploadedFileName = file.name;
    if (fileStatus) fileStatus.textContent = `Reading "${file.name}"...`;
    if (feedbackEl) feedbackEl.textContent = "";

    try {
      const extracted = await extractReviewerFileText(file);
      if (!extracted) {
        if (fileStatus) fileStatus.textContent = `No text found in "${file.name}". Try pasting text below.`;
        return;
      }
      if (textInput) {
        textInput.value = extracted;
      }
      if (titleInput && !titleInput.value.trim()) {
        titleInput.value = file.name.replace(/\.(pdf|docx|txt)$/i, "");
      }
      if (fileStatus) {
        fileStatus.textContent = `Loaded "${file.name}" (${extracted.length.toLocaleString()} characters).`;
      }
    } catch (err) {
      if (fileStatus) {
        fileStatus.textContent = err?.message || `Could not read "${file.name}".`;
      }
    }
  });

  clearBtn?.addEventListener("click", () => {
    uploadedFileName = "";
    if (fileInput) fileInput.value = "";
    if (titleInput) titleInput.value = "";
    if (textInput) textInput.value = "";
    if (limitInput) limitInput.value = "20";
    if (fileStatus) fileStatus.textContent = "Supports PDF, Word (.docx), and plain text (.txt).";
    if (feedbackEl) feedbackEl.textContent = "";
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const reviewerText = String(textInput?.value || "").trim();
    const limit = Math.min(50, Math.max(5, Number(limitInput?.value) || 20));
    const customTitle = String(titleInput?.value || "").trim();

    if (!reviewerText) {
      if (feedbackEl) {
        feedbackEl.textContent = "Please upload a .pdf, .docx, or .txt file or paste reviewer text first.";
      }
      textInput?.focus();
      return;
    }

    if (generateBtn) {
      generateBtn.disabled = true;
      generateBtn.textContent = "Generating...";
    }
    if (feedbackEl) {
      feedbackEl.textContent = "Generating flashcards...";
    }

    try {
      const { cards, source, aiError } = await generateFlashcardsFromText(reviewerText, limit);
      if (!cards.length) {
        if (feedbackEl) {
          feedbackEl.textContent = aiError
            ? `AI unavailable (${aiError}) and no fallback cards could be extracted.`
            : "Could not extract flashcards from that text. Try adding clearer sentences or bullet points.";
        }
        return;
      }

      const deckTitle =
        customTitle ||
        (uploadedFileName ? uploadedFileName.replace(/\.(pdf|docx|txt)$/i, "") : "") ||
        `Study Deck (${new Date().toLocaleDateString()})`;

      const newDeck = {
        id: `deck-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        title: deckTitle,
        examDate: state.examDate || "",
        cards
      };

      state.decks.unshift(newDeck);
      activeDeckId = newDeck.id;
      cardIndex = 0;
      isCardFlipped = false;
      maxFlashcardsLimit = Math.max(10, Math.min(100, cards.length));

      saveLocalState();
      renderRecentDecks();
      renderStudyTab();
      updateSyncUI();

      recordRecentUpload(
        uploadedFileName ? `${uploadedFileName} → ${deckTitle}` : deckTitle,
        `${source} (${cards.length} cards)`
      );

      enqueueEvent("DECK_CREATED", {
        deck: newDeck,
        examDate: state.examDate || ""
      });

      if (feedbackEl) {
        feedbackEl.textContent = aiError
          ? `Created "${deckTitle}" with ${cards.length} cards via ${source} (AI error: ${aiError}).`
          : `Created "${deckTitle}" with ${cards.length} flashcards (${source}).`;
      }
    } finally {
      if (generateBtn) {
        generateBtn.disabled = false;
        generateBtn.textContent = "Generate Flashcards with AI";
      }
    }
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
    stageEl.innerHTML = `<p class="muted-text">No cards in this deck yet.</p>`;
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
    stageEl.innerHTML = `<p class="muted-text">No flashcards available yet.</p>`;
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

// Notes List + Full-Screen Editor + Inline Checklists
function captureActiveEditorFields() {
  if (!editingNoteId) return;
  const note = state.notes.find((n) => n.id === editingNoteId);
  if (!note) return;
  const titleInput = document.getElementById("noteSheetTitleInput");
  const contentInput = document.getElementById("noteFullContentInput");
  if (titleInput) {
    note.title = titleInput.value.trim() || "Untitled Note";
  }
  if (contentInput) {
    note.content = contentInput.value;
  }
  note.updatedAt = new Date().toISOString();
}

function flushPendingNoteSync() {
  if (noteSyncTimer) {
    clearTimeout(noteSyncTimer);
    noteSyncTimer = null;
  }
  captureActiveEditorFields();
  saveLocalState();
  renderHubNotesPreview();
  enqueueEvent("NOTES_UPDATE", { notes: state.notes });
}

function syncNotesState(immediate = false) {
  saveLocalState();
  renderHubNotesPreview();
  if (immediate) {
    if (noteSyncTimer) {
      clearTimeout(noteSyncTimer);
      noteSyncTimer = null;
    }
    enqueueEvent("NOTES_UPDATE", { notes: state.notes });
    return;
  }
  if (noteSyncTimer) clearTimeout(noteSyncTimer);
  noteSyncTimer = setTimeout(() => {
    noteSyncTimer = null;
    enqueueEvent("NOTES_UPDATE", { notes: state.notes });
  }, 400);
}

function getNoteChecklistSummary(note) {
  const checks = parseInlineChecklistLines(note.content);
  if (!checks.length) return "";
  const done = checks.filter((c) => c.done).length;
  return `${done}/${checks.length} checked`;
}

function getNoteTextPreview(note) {
  const text = String(note.content || "").trim();
  if (!text) return "Tap to write or add a checklist";
  const firstLine = text.split("\n")[0].replace(/^\s*\[(x|X| )?\]\s*/, "☑ ");
  return firstLine.slice(0, 85);
}

function renderHubNotesPreview() {
  const container = document.getElementById("hubNotesPreview");
  if (!container) return;

  if (!Array.isArray(state.notes) || state.notes.length === 0) {
    container.innerHTML = `<p class="muted-text">No notes created yet. Open Notes to add a note title and checklist.</p>`;
    return;
  }

  container.innerHTML = `
    <div class="notes-title-list">
      ${state.notes
        .slice(0, 4)
        .map((note) => {
          const checkMeta = getNoteChecklistSummary(note);
          return `
            <div class="note-row-card">
              <button type="button" class="note-row-open-btn" data-hub-open-note="${escapeHtml(note.id)}">
                <span class="note-row-title">${escapeHtml(note.title)}</span>
                <span class="note-row-sub">${escapeHtml(getNoteTextPreview(note))}${checkMeta ? ` • ${escapeHtml(checkMeta)}` : ""}</span>
              </button>
              <button type="button" class="mini-btn" data-hub-open-note="${escapeHtml(note.id)}">Open</button>
            </div>
          `;
        })
        .join("")}
    </div>
  `;

  container.querySelectorAll("[data-hub-open-note]").forEach((el) => {
    el.addEventListener("click", () => {
      const id = el.dataset.hubOpenNote;
      switchView("notes");
      openNoteSheet(id);
    });
  });
}

function openNoteSheet(noteId) {
  const note = state.notes.find((n) => n.id === noteId);
  if (!note) return;
  editingNoteId = note.id;
  setNoteFocusMode(true);
  renderNotesView();
  document.getElementById("noteFullContentInput")?.focus();
}

function closeNoteSheet() {
  flushPendingNoteSync();
  editingNoteId = null;
  setNoteFocusMode(false);
  renderNotesView();
}

function renderNotesView() {
  const listWrapper = document.getElementById("notesListViewWrapper");
  const listEl = document.getElementById("notesListContainer");
  const countPill = document.getElementById("notesCountPill");
  const sheetEl = document.getElementById("noteSheetModal");
  if (!listEl || !sheetEl) return;

  if (countPill) {
    countPill.textContent = `${state.notes.length} ${state.notes.length === 1 ? "note" : "notes"}`;
  }

  const activeNote = editingNoteId ? state.notes.find((n) => n.id === editingNoteId) : null;

  if (activeNote) {
    setNoteFocusMode(true);
    listWrapper?.classList.add("hidden");
    sheetEl.classList.remove("hidden");
    renderNoteSheetEditor(activeNote);
    return;
  }

  editingNoteId = null;
  setNoteFocusMode(false);
  listWrapper?.classList.remove("hidden");
  sheetEl.classList.add("hidden");

  if (!state.notes.length) {
    listEl.innerHTML = `<p class="muted-text" style="margin-bottom:0;">No notes yet. Type a title above and tap <strong>+ Add Note</strong>.</p>`;
    return;
  }

  listEl.innerHTML = state.notes
    .map((note) => {
      const checkSummary = getNoteChecklistSummary(note);
      const preview = getNoteTextPreview(note);
      return `
        <div class="note-row-card">
          <button type="button" class="note-row-open-btn" data-open-note-sheet="${escapeHtml(note.id)}">
            <span class="note-row-title">${escapeHtml(note.title)}</span>
            <span class="note-row-sub">${escapeHtml(preview)}${checkSummary ? ` • ${escapeHtml(checkSummary)}` : ""}</span>
          </button>
          <button type="button" class="mini-btn" data-delete-note-row="${escapeHtml(note.id)}" aria-label="Delete note">✕</button>
        </div>
      `;
    })
    .join("");

  listEl.querySelectorAll("[data-open-note-sheet]").forEach((btn) => {
    btn.addEventListener("click", () => {
      openNoteSheet(btn.dataset.openNoteSheet);
    });
  });

  listEl.querySelectorAll("[data-delete-note-row]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const targetId = btn.dataset.deleteNoteRow;
      const target = state.notes.find((n) => n.id === targetId);
      if (!target) return;
      if (!confirm(`Delete note "${target.title}"?`)) return;
      state.notes = state.notes.filter((n) => n.id !== targetId);
      syncNotesState(true);
      renderNotesView();
    });
  });
}

function renderInlineChecklistRows(note) {
  const rowsEl = document.getElementById("noteInlineChecklistRows");
  const countEl = document.getElementById("noteInlineChecklistCount");
  const metaEl = document.getElementById("noteSheetMeta");
  if (!rowsEl) return;

  const items = parseInlineChecklistLines(note.content);
  const doneCount = items.filter((i) => i.done).length;

  if (countEl) {
    countEl.textContent = `${doneCount}/${items.length}`;
  }
  if (metaEl) {
    metaEl.textContent = items.length ? `${doneCount}/${items.length} checked` : "Full Note";
  }

  if (!items.length) {
    rowsEl.innerHTML = `<div class="muted-text" style="margin-bottom:0;">No <code>[ ]</code> checklist lines yet. Type <code>[ ] item</code> in your note or tap <strong>Insert Checklist</strong>.</div>`;
    return;
  }

  rowsEl.innerHTML = items
    .map(
      (item) => `
      <label class="inline-check-row">
        <input type="checkbox" data-inline-line="${item.lineIndex}" ${item.done ? "checked" : ""} />
        <span class="inline-check-text ${item.done ? "done" : ""}">${escapeHtml(item.label || "(empty item)")}</span>
      </label>
    `
    )
    .join("");

  rowsEl.querySelectorAll("[data-inline-line]").forEach((chk) => {
    chk.addEventListener("change", () => {
      const lineIdx = Number(chk.dataset.inlineLine);
      const lines = String(note.content || "").split("\n");
      if (lineIdx < 0 || lineIdx >= lines.length) return;
      const match = lines[lineIdx].match(/^(\s*)\[(x|X| )?\](\s*.*)$/);
      if (match) {
        const prefix = match[1] || "";
        const rest = match[3] || "";
        lines[lineIdx] = `${prefix}[${chk.checked ? "x" : " "}]${rest}`;
        note.content = lines.join("\n");
        note.updatedAt = new Date().toISOString();
        const ta = document.getElementById("noteFullContentInput");
        if (ta) ta.value = note.content;
        syncNotesState(true);
        renderInlineChecklistRows(note);
      }
    });
  });
}

function renderNoteSheetEditor(note) {
  const titleInput = document.getElementById("noteSheetTitleInput");
  const contentInput = document.getElementById("noteFullContentInput");
  if (!titleInput || !contentInput) return;

  titleInput.value = note.title || "";
  contentInput.value = note.content || "";
  renderInlineChecklistRows(note);

  titleInput.oninput = () => {
    note.title = titleInput.value.trim() || "Untitled Note";
    note.updatedAt = new Date().toISOString();
    syncNotesState(false);
  };

  contentInput.oninput = () => {
    note.content = contentInput.value;
    note.updatedAt = new Date().toISOString();
    saveLocalState();
    renderInlineChecklistRows(note);
    syncNotesState(false);
  };

  contentInput.onblur = () => {
    flushPendingNoteSync();
  };
}

function insertChecklistAtCursor(note) {
  const textarea = document.getElementById("noteFullContentInput");
  const currentText = textarea ? textarea.value : note.content || "";
  const start = textarea ? textarea.selectionStart ?? currentText.length : currentText.length;
  const before = currentText.slice(0, start);
  const after = currentText.slice(start);
  const needsLeadingNewline = before.length > 0 && !before.endsWith("\n");
  const insertSnippet = `${needsLeadingNewline ? "\n" : ""}[ ] `;
  const updatedText = before + insertSnippet + after;

  note.content = updatedText;
  note.updatedAt = new Date().toISOString();
  syncNotesState(true);
  renderNoteSheetEditor(note);

  if (textarea) {
    const nextPos = start + insertSnippet.length;
    textarea.focus();
    textarea.setSelectionRange(nextPos, nextPos);
  }
}

function setupNotesFeature() {
  document.getElementById("notesBackToHubBtn")?.addEventListener("click", () => {
    switchView("hub");
  });

  document.getElementById("createNoteForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = document.getElementById("newNoteTitleInput");
    const title = input?.value.trim() || "";
    if (!title) return;

    const newNote = {
      id: `note-${Date.now()}`,
      title,
      content: "",
      updatedAt: new Date().toISOString()
    };
    state.notes.unshift(newNote);
    input.value = "";
    syncNotesState(true);
    openNoteSheet(newNote.id);
  });

  document.getElementById("insertChecklistBlockBtn")?.addEventListener("click", () => {
    const note = state.notes.find((n) => n.id === editingNoteId);
    if (!note) return;
    insertChecklistAtCursor(note);
  });

  document.getElementById("noteBackListBtn")?.addEventListener("click", () => {
    closeNoteSheet();
  });

  document.getElementById("noteDoneBtn")?.addEventListener("click", () => {
    closeNoteSheet();
  });

  document.getElementById("deleteCurrentNoteSheetBtn")?.addEventListener("click", () => {
    const note = state.notes.find((n) => n.id === editingNoteId);
    if (!note) return;
    if (!confirm(`Delete note "${note.title}"?`)) return;
    if (noteSyncTimer) {
      clearTimeout(noteSyncTimer);
      noteSyncTimer = null;
    }
    state.notes = state.notes.filter((n) => n.id !== note.id);
    editingNoteId = null;
    setNoteFocusMode(false);
    syncNotesState(true);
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
        <div class="result-main"><strong>--</strong> gtts/min • <strong>--</strong> mL/hr</div>
        <div class="result-sub">Please enter valid positive numbers for volume and time.</div>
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
      const startBtn = document.getElementById("timerStartPauseBtn");
      if (startBtn) startBtn.textContent = "Start";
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
    const startBtn = document.getElementById("timerStartPauseBtn");
    if (startBtn) startBtn.textContent = "Start";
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
    const lockBox = document.getElementById("adminLockBox");
    const dashPanel = document.getElementById("adminDashboardPanel");
    if (lockBox) lockBox.hidden = true;
    if (dashPanel) dashPanel.hidden = false;

    const d = data.data || {};
    const totalEl = document.getElementById("adminTotalReviews");
    const streakEl = document.getElementById("adminStreakDays");
    const deckCountEl = document.getElementById("adminDeckCount");
    const lastSyncEl = document.getElementById("adminLastSync");
    const noteInputEl = document.getElementById("adminNoteInput");

    if (totalEl) totalEl.textContent = String(d.progress?.totalReviews ?? 0);
    if (streakEl) streakEl.textContent = String(d.progress?.streakDays?.length ?? 0);
    if (deckCountEl) deckCountEl.textContent = String(d.decks?.length ?? 0);
    if (lastSyncEl) {
      lastSyncEl.textContent = d.lastSyncedAt
        ? new Date(d.lastSyncedAt).toLocaleString()
        : "Not yet";
    }
    if (noteInputEl) noteInputEl.value = d.loveNote || "";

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
  editingNoteId = null;
  document.body.classList.remove("note-focus-mode");

  document.querySelectorAll(".nav-item[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  document.querySelectorAll(".view-back-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchView("hub"));
  });

  document.querySelectorAll(".tool-card[data-jump-view]").forEach((cardBtn) => {
    cardBtn.addEventListener("click", () => {
      const targetView = cardBtn.dataset.jumpView;
      const focusTarget = cardBtn.dataset.focus;
      if (!targetView) return;

      switchView(targetView);

      if (targetView === "decks") {
        renderStudyTab();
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

  document.getElementById("heroCreateFlashcardsBtn")?.addEventListener("click", () => {
    if (!activeDeckId && state.decks[0]) activeDeckId = state.decks[0].id;
    cardIndex = 0;
    isCardFlipped = false;
    switchView("decks");
    renderStudyTab();
    document.getElementById("deckCreatorCard")?.scrollIntoView({ behavior: "smooth" });
    document.getElementById("newDeckTitleInput")?.focus();
  });

  document.getElementById("heroCreateNotesBtn")?.addEventListener("click", () => {
    switchView("notes");
    document.getElementById("newNoteTitleInput")?.focus();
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
    flushPendingNoteSync();
  });

  setupDeckCreatorInDecksView();
  setupNotesFeature();
  setupIvCalculator();
  setupRleForm();
  setupPomodoro();
  setupAdmin();
  initEventsAndBellFeatures();
  renderAll();

  window.addEventListener("beforeunload", () => {
    if (noteSyncTimer) {
      clearTimeout(noteSyncTimer);
      noteSyncTimer = null;
    }
    captureActiveEditorFields();
    saveLocalState();
    if (navigator.onLine && typeof navigator.sendBeacon === "function") {
      const hasNoteChange = editingNoteId !== null || syncQueue.some((e) => e.type === "NOTES_UPDATE");
      const payload = JSON.stringify({
        events: isSyncingNow ? [] : syncQueue,
        snapshot: {
          decks: state.decks,
          notes: hasNoteChange ? state.notes : undefined,
          dutyTasks: state.dutyTasks,
          examDate: state.examDate,
          events: getEventsData()
        }
      });
      const blob = new Blob([payload], { type: "application/json" });
      navigator.sendBeacon("/api/sync", blob);
    }
  });

  window.addEventListener("online", () => {
    updateSyncUI();
    flushSyncQueue();
  });
  window.addEventListener("offline", () => {
    updateSyncUI();
  });
document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState === "visible" && navigator.onLine) {
      updateSyncUI();
      await flushSyncQueue();
      if (!editingNoteId) {
        await hydrateFromServer();
      }
    }
  });

  hydrateFromServer();
}

document.addEventListener("DOMContentLoaded", initApp);