const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PIN = process.env.ADMIN_PIN || '1121';
const DATABASE_URL = process.env.DATABASE_URL || '';
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'hub-data.json');

const defaultState = {
  loveNote: 'Proud of you for every duty shift and late-night reviewer, Mikay. One step at a time!',
  examDate: '',
  decks: [],
  notes: [],
  events: [],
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

function buildContentFromLegacy(note) {
  const parts = [];
  if (typeof note.body === 'string' && note.body.trim()) {
    parts.push(note.body.trim());
  }
  if (Array.isArray(note.checklist)) {
    for (const item of note.checklist) {
      if (item && String(item.text || '').trim()) {
        parts.push(`${item.done ? '[x]' : '[ ]'} ${String(item.text).trim()}`);
      }
    }
  }
  return parts.join('\n');
}

function normalizeNotes(rawNotes) {
  if (!Array.isArray(rawNotes)) return [];
  return rawNotes
    .filter((n) => n && typeof n === 'object')
    .map((n, idx) => {
      const content =
        typeof n.content === 'string' ? n.content : buildContentFromLegacy(n);
      const checklist = Array.isArray(n.checklist)
        ? n.checklist
            .filter((item) => item && typeof item === 'object')
            .map((item, cIdx) => ({
              id: String(item.id || `chk-${Date.now()}-${idx}-${cIdx}`),
              text: String(item.text || ''),
              done: Boolean(item.done)
            }))
            .filter((item) => item.text.trim().length > 0)
        : [];

      return {
        id: String(n.id || `note-${Date.now()}-${idx}`),
        title: String(n.title || 'Untitled Note'),
        content,
        body: typeof n.body === 'string' ? n.body : content,
        checklist,
        updatedAt: n.updatedAt || new Date().toISOString()
      };
    });
}

function normalizeState(raw) {
  const parsed = raw && typeof raw === 'object' ? raw : {};
  const prog = parsed.progress && typeof parsed.progress === 'object' ? parsed.progress : {};
  return {
    loveNote: typeof parsed.loveNote === 'string' && parsed.loveNote.trim() ? parsed.loveNote : defaultState.loveNote,
    examDate: typeof parsed.examDate === 'string' ? parsed.examDate : '',
    decks: Array.isArray(parsed.decks) ? parsed.decks : [],
    notes: normalizeNotes(parsed.notes),
    dutyTasks: Array.isArray(parsed.dutyTasks) ? parsed.dutyTasks : [],
    events: Array.isArray(parsed.events) ? parsed.events : [],
    progress: {
      streakDays: Array.isArray(prog.streakDays) ? prog.streakDays : [],
      totalReviews: Number(prog.totalReviews) || 0,
      cards: prog.cards && typeof prog.cards === 'object' ? prog.cards : {},
      recentLogs: Array.isArray(prog.recentLogs) ? prog.recentLogs : []
    },
    processedEventIds: Array.isArray(parsed.processedEventIds) ? parsed.processedEventIds : [],
    lastSyncedAt: parsed.lastSyncedAt || null
  };
}

let pool = null;
if (DATABASE_URL) {
  pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: false }
  });
}

async function initStorage() {
  if (pool) {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS mikay_hub_state (
        id TEXT PRIMARY KEY,
        payload JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    const existing = await pool.query(`SELECT payload FROM mikay_hub_state WHERE id = 'main'`);
    if (existing.rowCount === 0) {
      await pool.query(
        `INSERT INTO mikay_hub_state (id, payload) VALUES ('main', $1::jsonb)`,
        [JSON.stringify(defaultState)]
      );
    }
  } else {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(DB_FILE)) {
      fs.writeFileSync(DB_FILE, JSON.stringify(defaultState, null, 2));
    }
  }
}

async function readState() {
  if (pool) {
    const res = await pool.query(`SELECT payload FROM mikay_hub_state WHERE id = 'main'`);
    return normalizeState(res.rows[0]?.payload);
  }
  try {
    return normalizeState(JSON.parse(fs.readFileSync(DB_FILE, 'utf8')));
  } catch {
    return normalizeState(defaultState);
  }
}

function sanitizeForPgJson(jsonStr) {
  return jsonStr
    .replace(/\\u0000/g, '')
    .replace(/\\u[dD][89a-fA-F][0-9a-fA-F]{2}/g, '');
}

async function writeState(data) {
  const clean = normalizeState(data);
  if (pool) {
    await pool.query(
      `INSERT INTO mikay_hub_state (id, payload, updated_at)
       VALUES ('main', $1::jsonb, NOW())
       ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
      [sanitizeForPgJson(JSON.stringify(clean))]
    );
    return;
  }
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DB_FILE, JSON.stringify(clean, null, 2));
}

function parseCardJsonLoose(rawText) {
  const trimmed = String(rawText || '').trim();
  const fenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(fenced);
  } catch {
    const start = fenced.indexOf('[');
    const end = fenced.lastIndexOf(']');
    if (start !== -1 && end !== -1 && end > start) {
      return JSON.parse(fenced.slice(start, end + 1));
    }
    throw new Error('Invalid JSON returned by model');
  }
}

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.post('/api/generate-cards', async (req, res) => {
  try {
    if (!GEMINI_API_KEY) {
      return res.status(503).json({ ok: false, message: 'GEMINI_API_KEY is not configured' });
    }

    const text = String(req.body?.text || '').slice(0, 20000).trim();
    const limit = Math.min(50, Math.max(5, Number(req.body?.limit) || 20));
    if (!text) {
      return res.status(400).json({ ok: false, message: 'Reviewer text is required' });
    }

    const model = 'gemini-3.5-flash-lite';
    const prompt = [
      `Create up to ${limit} clean, clear study flashcards from the notes below.`,
      `Each "front" must be a clear question or concept, and each "back" must be a complete, accurate answer.`,
      `Ignore headers, slide numbers, and fragmented sentences. Return ONLY a JSON array of {"front":"...","back":"..."} items.`,
      `Notes:\n${text}`
    ].join('\n\n');

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': GEMINI_API_KEY
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.2
          }
        })
      }
    );

    if (!response.ok) {
      const details = await response.text();
      console.error('Gemini API non-OK response:', response.status, details);
      return res.status(response.status).json({ ok: false, message: 'Gemini API error', details });
    }

    const data = await response.json();
    const rawJson = data?.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
    const parsed = parseCardJsonLoose(rawJson);

    const cards = (Array.isArray(parsed) ? parsed : [])
      .map((item, idx) => ({
        id: `fc-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        front: String(item?.front || '').trim(),
        back: String(item?.back || '').trim()
      }))
      .filter((c) => c.front && c.back)
      .slice(0, limit);

    return res.json({ ok: true, cards });
  } catch (err) {
    console.error('POST /api/generate-cards error:', err);
    return res.status(500).json({ ok: false, message: 'Failed to generate flashcards' });
  }
});

app.get('/api/state', async (req, res) => {
  try {
    const db = await readState();
    res.json({
      loveNote: db.loveNote,
      examDate: db.examDate,
      decks: db.decks,
      notes: db.notes,
      dutyTasks: db.dutyTasks,
      events: db.events,
      progress: db.progress,
      lastSyncedAt: db.lastSyncedAt
    });
  } catch (err) {
    console.error('GET /api/state error:', err);
    res.status(500).json({ ok: false, message: 'Failed to load state' });
  }
});

app.post('/api/sync', async (req, res) => {
  try {
    const { events = [], snapshot } = req.body || {};
    const db = await readState();
    const processedSet = new Set(db.processedEventIds || []);
    let appliedCount = 0;

    for (const ev of events) {
      if (!ev || !ev.eventId || processedSet.has(ev.eventId)) continue;

      if (ev.type === 'CARD_REVIEW' && ev.payload) {
        const { cardId, deckTitle, cardFront, isCorrect, dateKey, timestamp } = ev.payload;
        if (dateKey && !db.progress.streakDays.includes(dateKey)) {
          db.progress.streakDays.push(dateKey);
        }
        db.progress.totalReviews += 1;

        if (cardId) {
          if (!db.progress.cards[cardId]) {
            db.progress.cards[cardId] = {
              correct: 0,
              missed: 0,
              front: cardFront || '',
              deckTitle: deckTitle || ''
            };
          }
          if (isCorrect) db.progress.cards[cardId].correct += 1;
          else db.progress.cards[cardId].missed += 1;
        }

        db.progress.recentLogs.unshift({
          deckTitle: deckTitle || 'Study Deck',
          cardFront: cardFront || 'Flashcard',
          result: isCorrect ? 'Got It' : 'Needs Review',
          timestamp: timestamp || new Date().toISOString()
        });
        db.progress.recentLogs = db.progress.recentLogs.slice(0, 50);
      }

      if (ev.type === 'RLE_UPDATE' && ev.payload && Array.isArray(ev.payload.dutyTasks)) {
        db.dutyTasks = ev.payload.dutyTasks;
      }

      if (ev.type === 'NOTES_UPDATE' && ev.payload && Array.isArray(ev.payload.notes)) {
        db.notes = normalizeNotes(ev.payload.notes);
      }

      if (ev.type === 'DECK_CREATED' && ev.payload && ev.payload.deck) {
        const incoming = ev.payload.deck;
        if (!db.decks.some((d) => d.id === incoming.id)) {
          db.decks.unshift(incoming);
        }
        if (typeof ev.payload.examDate === 'string' && ev.payload.examDate) {
          db.examDate = ev.payload.examDate;
        }
      }

      if ((ev.type === 'DECK_DELETED' || ev.type === 'CARD_DELETED') && ev.payload && Array.isArray(ev.payload.decks)) {
        db.decks = ev.payload.decks;
      }

      processedSet.add(ev.eventId);
      appliedCount += 1;
    }

    if (snapshot && typeof snapshot === 'object') {
      if (Array.isArray(snapshot.events)) db.events = snapshot.events;
      if (Array.isArray(snapshot.decks)) db.decks = snapshot.decks;
      if (Array.isArray(snapshot.notes)) db.notes = normalizeNotes(snapshot.notes);
      if (Array.isArray(snapshot.dutyTasks)) db.dutyTasks = snapshot.dutyTasks;
      if (typeof snapshot.examDate === 'string' && snapshot.examDate) db.examDate = snapshot.examDate;
    }

    db.processedEventIds = Array.from(processedSet).slice(-1000);
    db.lastSyncedAt = new Date().toISOString();

    await writeState(db);

    res.json({
      ok: true,
      appliedCount,
      lastSyncedAt: db.lastSyncedAt,
      loveNote: db.loveNote
    });
  } catch (err) {
    console.error('POST /api/sync error:', err);
    res.status(500).json({ ok: false, message: 'Failed to sync progress' });
  }
});

app.post('/api/admin/dashboard', async (req, res) => {
  try {
    const { pin } = req.body || {};
    if (pin !== ADMIN_PIN) {
      return res.status(401).json({ ok: false, message: 'Invalid Admin PIN' });
    }
    const db = await readState();
    res.json({
      ok: true,
      data: {
        loveNote: db.loveNote,
        examDate: db.examDate,
        decks: db.decks,
        notes: db.notes,
        dutyTasks: db.dutyTasks,
        progress: db.progress,
        lastSyncedAt: db.lastSyncedAt
      }
    });
  } catch (err) {
    console.error('POST /api/admin/dashboard error:', err);
    res.status(500).json({ ok: false, message: 'Failed to load admin dashboard' });
  }
});

app.post('/api/admin/note', async (req, res) => {
  try {
    const { pin, loveNote } = req.body || {};
    if (pin !== ADMIN_PIN) {
      return res.status(401).json({ ok: false, message: 'Invalid Admin PIN' });
    }
    if (!loveNote || !String(loveNote).trim()) {
      return res.status(400).json({ ok: false, message: 'Note cannot be empty' });
    }
    const db = await readState();
    db.loveNote = String(loveNote).trim();
    await writeState(db);
    res.json({ ok: true, loveNote: db.loveNote });
  } catch (err) {
    console.error('POST /api/admin/note error:', err);
    res.status(500).json({ ok: false, message: 'Failed to update note' });
  }
});

initStorage()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`MIKAY STUDY HUB server running on http://localhost:${PORT} (${pool ? 'Neon Postgres' : 'Local JSON'})`);
    });
  })
  .catch((err) => {
    console.error('Database initialization failed:', err);
    process.exit(1);
  });