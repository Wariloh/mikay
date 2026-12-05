const express = require("express");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PIN = process.env.ADMIN_PIN || "1121";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";

const PUBLIC_DIR = path.join(__dirname, "public");
const INDEX_FILE = path.join(PUBLIC_DIR, "index.html");
const DATA_DIR = path.join(__dirname, "data");
const STATE_FILE = path.join(DATA_DIR, "state.json");

const DEFAULT_NOTE =
  "Proud of you for every duty shift and late-night reviewer, Mikay. One step at a time!";

const DEFAULT_RLE_TASKS = [
  { id: "rle-1", text: "Check duty uniform, ID, and closed shoes", done: false },
  { id: "rle-2", text: "Bring stethoscope, penlight, watch with second hand, and black/blue pens", done: false },
  { id: "rle-3", text: "Review assigned patients' diagnoses and medications", done: false }
];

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

function sanitizeEvents(rawEvents) {
  if (!Array.isArray(rawEvents)) return [];
  return rawEvents.filter((ev) => {
    if (!ev || typeof ev !== "object") return false;
    const title = String(ev.title || "").trim().toLowerCase();
    return title && !title.includes("thesis proposal");
  });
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

function normalizeNotes(rawNotes) {
  if (!Array.isArray(rawNotes)) return [];
  return rawNotes
    .filter((n) => n && typeof n === "object")
    .map((n, idx) => ({
      id: String(n.id || `note-${Date.now()}-${idx}`),
      title: String(n.title || "Untitled Note").trim() || "Untitled Note",
      content: typeof n.content === "string" ? n.content : buildContentFromLegacy(n),
      updatedAt: n.updatedAt || new Date().toISOString()
    }));
}

function normalizeDutyTasks(rawTasks) {
  if (!Array.isArray(rawTasks)) return DEFAULT_RLE_TASKS.map((t) => ({ ...t }));
  const cleaned = rawTasks
    .filter((t) => t && typeof t === "object" && String(t.text || "").trim())
    .map((t, idx) => ({
      id: String(t.id || `rle-${Date.now()}-${idx}`),
      text: String(t.text).trim(),
      done: Boolean(t.done)
    }));
  return cleaned.length ? cleaned : DEFAULT_RLE_TASKS.map((t) => ({ ...t }));
}

function createInitialServerState() {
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

function ensureDataStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STATE_FILE)) {
    fs.writeFileSync(STATE_FILE, JSON.stringify(createInitialServerState(), null, 2), "utf8");
  }
}

function readServerState() {
  ensureDataStore();
  try {
    const raw = fs.readFileSync(STATE_FILE, "utf8");
    const parsed = JSON.parse(raw);
    const base = createInitialServerState();
    return {
      loveNote: typeof parsed.loveNote === "string" && parsed.loveNote.trim() ? parsed.loveNote.trim() : base.loveNote,
      examDate: typeof parsed.examDate === "string" ? parsed.examDate : "",
      decks: Array.isArray(parsed.decks) && parsed.decks.length ? parsed.decks : base.decks,
      notes: normalizeNotes(parsed.notes),
      dutyTasks: normalizeDutyTasks(parsed.dutyTasks),
      events: sanitizeEvents(parsed.events),
      progress: {
        streakDays: Array.isArray(parsed.progress?.streakDays) ? parsed.progress.streakDays : [],
        totalReviews: Number(parsed.progress?.totalReviews) || 0,
        cards: parsed.progress?.cards && typeof parsed.progress.cards === "object" ? parsed.progress.cards : {},
        recentLogs: Array.isArray(parsed.progress?.recentLogs) ? parsed.progress.recentLogs : []
      },
      lastSyncedAt: parsed.lastSyncedAt || null
    };
  } catch {
    return createInitialServerState();
  }
}

function writeServerState(nextState) {
  ensureDataStore();
  fs.writeFileSync(STATE_FILE, JSON.stringify(nextState, null, 2), "utf8");
}

function applySyncEvent(db, ev) {
  if (!ev || typeof ev !== "object") return;
  const type = ev.type;
  const payload = ev.payload && typeof ev.payload === "object" ? ev.payload : {};

  if (type === "DECK_CREATED" && payload.deck && typeof payload.deck === "object") {
    const exists = db.decks.some((d) => d.id === payload.deck.id);
    if (!exists) {
      db.decks.unshift(payload.deck);
    } else {
      db.decks = db.decks.map((d) => (d.id === payload.deck.id ? payload.deck : d));
    }
    if (typeof payload.examDate === "string" && payload.examDate) {
      db.examDate = payload.examDate;
    }
  } else if (type === "DECK_DELETED" && payload.deckId) {
    db.decks = Array.isArray(payload.decks)
      ? payload.decks
      : db.decks.filter((d) => d.id !== payload.deckId);
  } else if (type === "CARD_DELETED" && payload.deckId && payload.cardId) {
    if (Array.isArray(payload.decks)) {
      db.decks = payload.decks;
    } else {
      db.decks = db.decks.map((d) =>
        d.id === payload.deckId
          ? { ...d, cards: (d.cards || []).filter((c) => c.id !== payload.cardId) }
          : d
      );
    }
  } else if (type === "CARD_REVIEW") {
    const cardId = String(payload.cardId || "");
    const isCorrect = Boolean(payload.isCorrect);
    const dateKey = String(payload.dateKey || new Date().toISOString().slice(0, 10));
    const timestamp = payload.timestamp || new Date().toISOString();

    if (!db.progress.streakDays.includes(dateKey)) {
      db.progress.streakDays.push(dateKey);
    }
    db.progress.totalReviews = (Number(db.progress.totalReviews) || 0) + 1;

    if (cardId) {
      if (!db.progress.cards[cardId]) {
        db.progress.cards[cardId] = {
          correct: 0,
          missed: 0,
          front: String(payload.cardFront || ""),
          deckTitle: String(payload.deckTitle || "")
        };
      }
      if (isCorrect) db.progress.cards[cardId].correct += 1;
      else db.progress.cards[cardId].missed += 1;
    }

    db.progress.recentLogs.unshift({
      deckTitle: String(payload.deckTitle || "Deck"),
      cardFront: String(payload.cardFront || "Flashcard"),
      result: isCorrect ? "Got It" : "Needs Review",
      timestamp
    });
    db.progress.recentLogs = db.progress.recentLogs.slice(0, 30);
  } else if (type === "NOTES_UPDATE" && Array.isArray(payload.notes)) {
    db.notes = normalizeNotes(payload.notes);
  } else if (type === "RLE_UPDATE" && Array.isArray(payload.dutyTasks)) {
    db.dutyTasks = normalizeDutyTasks(payload.dutyTasks);
  } else if (type === "EVENTS_UPDATE" && Array.isArray(payload.events)) {
    db.events = sanitizeEvents(payload.events);
  }
}

function parseJsonArrayFromText(rawText) {
  const cleaned = String(rawText || "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.cards)) return parsed.cards;
  } catch {
    const match = cleaned.match(/\[[\s\S]*\]/);
    if (match) {
      try {
        const parsed = JSON.parse(match[0]);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        // Ignore malformed JSON substring
      }
    }
  }
  return [];
}

app.use(express.json({ limit: "2mb" }));
app.use(express.static(PUBLIC_DIR));

app.get("/", (req, res) => {
  if (!fs.existsSync(INDEX_FILE)) {
    return res.status(404).send(`index.html not found in ${PUBLIC_DIR}`);
  }
  return res.sendFile(INDEX_FILE);
});

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    aiConfigured: Boolean(GEMINI_API_KEY),
    publicDir: PUBLIC_DIR,
    hasIndexHtml: fs.existsSync(INDEX_FILE)
  });
});

app.get("/api/state", (req, res) => {
  const db = readServerState();
  res.json(db);
});

app.post("/api/sync", (req, res) => {
  const db = readServerState();
  const events = Array.isArray(req.body?.events) ? req.body.events : [];
  const snapshot = req.body?.snapshot && typeof req.body.snapshot === "object" ? req.body.snapshot : null;

  for (const ev of events) {
    applySyncEvent(db, ev);
  }

  if (snapshot) {
    if (Array.isArray(snapshot.decks) && snapshot.decks.length > 0) {
      db.decks = snapshot.decks;
    }
    if (
      Array.isArray(snapshot.notes) &&
      (snapshot.notes.length > 0 || events.some((e) => e.type === "NOTES_UPDATE"))
    ) {
      db.notes = normalizeNotes(snapshot.notes);
    }
    if (Array.isArray(snapshot.dutyTasks) && snapshot.dutyTasks.length > 0) {
      db.dutyTasks = normalizeDutyTasks(snapshot.dutyTasks);
    }
    if (typeof snapshot.examDate === "string" && snapshot.examDate) {
      db.examDate = snapshot.examDate;
    }
    if (Array.isArray(snapshot.events)) {
      db.events = sanitizeEvents(snapshot.events);
    }
  }

  db.lastSyncedAt = new Date().toISOString();
  writeServerState(db);

  res.json({
    ok: true,
    loveNote: db.loveNote,
    lastSyncedAt: db.lastSyncedAt
  });
});

app.post("/api/generate-cards", async (req, res) => {
  const text = String(req.body?.text || "").trim();
  const limit = Math.min(50, Math.max(5, Number(req.body?.limit) || 20));

  if (!text) {
    return res.status(400).json({ ok: false, message: "Reviewer text is required." });
  }

  if (!GEMINI_API_KEY) {
    return res.status(503).json({
      ok: false,
      message: "GEMINI_API_KEY is not configured on the server."
    });
  }

  const prompt = [
    `Create up to ${limit} concise, high-yield study flashcards from the following reviewer text.`,
    `Return ONLY a valid JSON array of objects with "front" and "back" strings. No markdown, no extra commentary.`,
    ``,
    `Reviewer text:`,
    text.slice(0, 18000)
  ].join("\n");

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.35
        }
      })
    });

    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({
        ok: false,
        message: data?.error?.message || `Gemini API error (${response.status})`
      });
    }

    const modelText =
      data?.candidates?.[0]?.content?.parts
        ?.map((p) => (typeof p?.text === "string" ? p.text : ""))
        .join("\n") || "";

    const rawCards = parseJsonArrayFromText(modelText);
    const cards = rawCards
      .filter((c) => c && String(c.front || "").trim() && String(c.back || "").trim())
      .slice(0, limit)
      .map((c, idx) => ({
        id: `ai-fc-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        front: String(c.front).trim(),
        back: String(c.back).trim()
      }));

    if (!cards.length) {
      return res.status(422).json({
        ok: false,
        message: "Gemini returned no valid flashcards from that text."
      });
    }

    return res.json({ ok: true, cards });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      message: err?.message || "Failed to contact Gemini API."
    });
  }
});

app.post("/api/admin/dashboard", (req, res) => {
  const pin = String(req.body?.pin || "").trim();
  if (pin !== ADMIN_PIN) {
    return res.status(401).json({ ok: false, message: "Invalid Admin PIN" });
  }
  const db = readServerState();
  return res.json({ ok: true, data: db });
});

app.post("/api/admin/note", (req, res) => {
  const pin = String(req.body?.pin || "").trim();
  const loveNote = String(req.body?.loveNote || "").trim();
  if (pin !== ADMIN_PIN) {
    return res.status(401).json({ ok: false, message: "Invalid Admin PIN" });
  }
  if (!loveNote) {
    return res.status(400).json({ ok: false, message: "Note cannot be empty" });
  }

  const db = readServerState();
  db.loveNote = loveNote;
  db.lastSyncedAt = new Date().toISOString();
  writeServerState(db);

  return res.json({
    ok: true,
    loveNote: db.loveNote,
    lastSyncedAt: db.lastSyncedAt
  });
});

app.listen(PORT, () => {
  ensureDataStore();
  console.log(`MIKAY STUDY HUB running at http://localhost:${PORT}`);
  console.log(`Serving public directory: ${PUBLIC_DIR}`);
});