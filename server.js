const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PIN = process.env.ADMIN_PIN || "1121";

const DATA_DIR = path.join(__dirname, "data");
const DB_FILE = path.join(DATA_DIR, "hub-data.json");

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const defaultState = {
  loveNote: "Proud of you for every duty shift and late-night reviewer, Mikay. One step at a time!",
  examDate: "",
  decks: [],
  dutyTasks: [],
  progress: {
    streakDays: [],
    totalReviews: 0,
    cards: {},
    recentLogs: []
  },
  processedEventIds: [],
  lastSyncedAt: null
};

function readDb() {
  try {
    if (!fs.existsSync(DB_FILE)) {
      fs.writeFileSync(DB_FILE, JSON.stringify(defaultState, null, 2));
      return JSON.parse(JSON.stringify(defaultState));
    }
    return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  } catch (err) {
    console.error("Failed to read DB:", err);
    return JSON.parse(JSON.stringify(defaultState));
  }
}

function writeDb(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
}

app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/state", (req, res) => {
  const db = readDb();
  res.json({
    loveNote: db.loveNote,
    examDate: db.examDate,
    decks: db.decks,
    dutyTasks: db.dutyTasks,
    progress: db.progress,
    lastSyncedAt: db.lastSyncedAt
  });
});

app.post("/api/sync", (req, res) => {
  const { events = [], snapshot } = req.body || {};
  const db = readDb();
  const processedSet = new Set(db.processedEventIds || []);
  let appliedCount = 0;

  for (const ev of events) {
    if (!ev || !ev.eventId || processedSet.has(ev.eventId)) continue;

    if (ev.type === "CARD_REVIEW") {
      const { cardId, deckTitle, cardFront, isCorrect, dateKey, timestamp } = ev.payload;

      if (dateKey && !db.progress.streakDays.includes(dateKey)) {
        db.progress.streakDays.push(dateKey);
      }

      db.progress.totalReviews += 1;

      if (!db.progress.cards[cardId]) {
        db.progress.cards[cardId] = { correct: 0, missed: 0, front: cardFront || "", deckTitle: deckTitle || "" };
      }

      if (isCorrect) {
        db.progress.cards[cardId].correct += 1;
      } else {
        db.progress.cards[cardId].missed += 1;
      }

      db.progress.recentLogs.unshift({
        deckTitle: deckTitle || "Study Deck",
        cardFront: cardFront || "Flashcard",
        result: isCorrect ? "Got It" : "Needs Review",
        timestamp: timestamp || new Date().toISOString()
      });
      db.progress.recentLogs = db.progress.recentLogs.slice(0, 30);
    }

    processedSet.add(ev.eventId);
    appliedCount += 1;
  }

  if (snapshot) {
    if (Array.isArray(snapshot.decks)) db.decks = snapshot.decks;
    if (Array.isArray(snapshot.dutyTasks)) db.dutyTasks = snapshot.dutyTasks;
    if (typeof snapshot.examDate === "string") db.examDate = snapshot.examDate;
  }

  db.processedEventIds = Array.from(processedSet).slice(-1000);
  db.lastSyncedAt = new Date().toISOString();
  writeDb(db);

  res.json({
    ok: true,
    appliedCount,
    lastSyncedAt: db.lastSyncedAt,
    loveNote: db.loveNote
  });
});

app.post("/api/admin/dashboard", (req, res) => {
  const { pin } = req.body || {};
  if (pin !== ADMIN_PIN) {
    return res.status(401).json({ ok: false, message: "Invalid Admin PIN" });
  }

  const db = readDb();
  res.json({
    ok: true,
    data: {
      loveNote: db.loveNote,
      examDate: db.examDate,
      decks: db.decks,
      dutyTasks: db.dutyTasks,
      progress: db.progress,
      lastSyncedAt: db.lastSyncedAt
    }
  });
});

app.post("/api/admin/note", (req, res) => {
  const { pin, loveNote } = req.body || {};
  if (pin !== ADMIN_PIN) {
    return res.status(401).json({ ok: false, message: "Invalid Admin PIN" });
  }
  if (!loveNote || !loveNote.trim()) {
    return res.status(400).json({ ok: false, message: "Note cannot be empty" });
  }

  const db = readDb();
  db.loveNote = loveNote.trim();
  writeDb(db);

  res.json({ ok: true, loveNote: db.loveNote });
});

app.listen(PORT, () => {
  console.log(`MIKAY STUDY HUB server running on http://localhost:${PORT}`);
});