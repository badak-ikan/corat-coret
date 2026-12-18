import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { Server } from 'socket.io';
import { checkDbHealth, query, withTransaction } from './db.js';

dotenv.config();

const PORT = Number.parseInt(process.env.PORT || '3001', 10);
const DEFAULT_TURN_DURATION_SEC = 75;
const TURN_TRANSITION_DELAY_MS = 2500;
const DRAWER_DISCONNECT_GRACE_MS = 10000;

const AVATAR_PALETTES = [
  { bg: '#ffd13b', fg: '#2c2825', accent: '#2f6df6' },
  { bg: '#2f6df6', fg: '#ffffff', accent: '#ffd13b' },
  { bg: '#1fa36b', fg: '#ffffff', accent: '#ffd13b' },
  { bg: '#e5484d', fg: '#ffffff', accent: '#ffd13b' },
  { bg: '#ff9f43', fg: '#2c2825', accent: '#2f6df6' },
  { bg: '#7c5cff', fg: '#ffffff', accent: '#ffd13b' }
];

function parseAllowedOrigins(raw) {
  if (!raw || raw.trim() === '' || raw.trim() === '*') {
    return '*';
  }
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

const allowedOrigins = parseAllowedOrigins(process.env.ALLOWED_ORIGINS);

function corsOriginValidator(origin, callback) {
  if (!origin || allowedOrigins === '*') {
    return callback(null, true);
  }
  if (allowedOrigins.includes(origin)) {
    return callback(null, true);
  }
  return callback(new Error(`Origin tidak diizinkan oleh CORS: ${origin}`));
}

const app = express();
app.use(cors({ origin: corsOriginValidator, credentials: true }));
app.use(express.json());

app.get('/', (_req, res) => {
  res.json({
    name: 'CoratCoret API',
    status: 'running',
    timestamp: new Date().toISOString()
  });
});

app.get('/health', async (req, res) => {
  const checkDb = req.query.db === '1' || req.query.db === 'true';
  try {
    let dbStatus = 'skipped';
    if (checkDb) {
      const ok = await checkDbHealth();
      dbStatus = ok ? 'connected' : 'unavailable';
    }
    res.json({
      ok: true,
      service: 'coratcoret-backend',
      db: dbStatus,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({
      ok: false,
      service: 'coratcoret-backend',
      db: 'error',
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: corsOriginValidator,
    methods: ['GET', 'POST'],
    credentials: true
  },
  pingInterval: 20000,
  pingTimeout: 25000
});

// Runtime state per roomCode untuk timer, goresan aktif, dan penebak benar di giliran aktif
const roomRuntimes = new Map();

function getOrCreateRuntime(roomCode) {
  let runtime = roomRuntimes.get(roomCode);
  if (!runtime) {
    runtime = {
      roomCode,
      strokes: [],
      guessedUserIds: new Set(),
      usedWordIds: new Set(),
      turnTimer: null,
      tickTimer: null,
      transitionTimer: null,
      drawerGraceTimer: null,
      turnEndsAt: null,
      turnDurationSec: DEFAULT_TURN_DURATION_SEC,
      activeRoundId: null,
      activeWord: null,
      isTransitioning: false
    };
    roomRuntimes.set(roomCode, runtime);
  }
  return runtime;
}

function clearRuntimeTimers(runtime) {
  if (runtime.turnTimer) {
    clearTimeout(runtime.turnTimer);
    runtime.turnTimer = null;
  }
  if (runtime.tickTimer) {
    clearInterval(runtime.tickTimer);
    runtime.tickTimer = null;
  }
  if (runtime.transitionTimer) {
    clearTimeout(runtime.transitionTimer);
    runtime.transitionTimer = null;
  }
  if (runtime.drawerGraceTimer) {
    clearTimeout(runtime.drawerGraceTimer);
    runtime.drawerGraceTimer = null;
  }
}

function fisherYatesShuffle(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function buildInitials(username) {
  const parts = username.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'CC';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function pickPalette(seedText) {
  let hash = 0;
  for (let i = 0; i < seedText.length; i += 1) {
    hash = (hash * 31 + seedText.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTES[hash % AVATAR_PALETTES.length];
}

function sanitizeUsername(raw) {
  const cleaned = String(raw || '').trim().replace(/\s+/g, ' ');
  return cleaned.slice(0, 24);
}

function normalizeRoomCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function generateRoomCode(length = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < length; i += 1) {
    code += chars[crypto.randomInt(0, chars.length)];
  }
  return code;
}

function maskWordHint(word, revealPositions = []) {
  if (!word) return '';
  const revealSet = new Set(revealPositions);
  return [...word]
    .map((ch, idx) => {
      if (ch === ' ') return '  ';
      if (ch === '-') return '-';
      if (revealSet.has(idx)) return ch.toUpperCase();
      return '_';
    })
    .join(' ');
}

function isValidUuid(value) {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function ensureUser({ userId, username }) {
  const cleanName = sanitizeUsername(username);
  if (!cleanName || cleanName.length < 2) {
    throw new Error('Nama pemain minimal 2 karakter.');
  }

  const initials = buildInitials(cleanName);
  const palette = pickPalette(cleanName);

  if (isValidUuid(userId)) {
    const existing = await query('SELECT * FROM users WHERE id = $1', [userId]);
    if (existing.rows.length > 0) {
      const updated = await query(
        `UPDATE users
         SET username = $2, initials = $3
         WHERE id = $1
         RETURNING *`,
        [userId, cleanName, initials]
      );
      return updated.rows[0];
    }
  }

  const inserted = await query(
    `INSERT INTO users (username, initials, avatar_bg, avatar_fg, avatar_accent)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [cleanName, initials, palette.bg, palette.fg, palette.accent]
  );
  return inserted.rows[0];
}

async function getRoomByCode(roomCode) {
  const res = await query('SELECT * FROM rooms WHERE room_code = $1', [roomCode]);
  return res.rows[0] || null;
}

async function getRoomPlayers(roomId) {
  const res = await query(
    `SELECT
       rp.id AS room_player_id,
       rp.room_id,
       rp.user_id,
       rp.socket_id,
       rp.score,
       rp.is_host,
       rp.cam_on,
       rp.mic_on,
       rp.is_connected,
       rp.joined_at,
       u.username,
       u.initials,
       u.avatar_bg,
       u.avatar_fg,
       u.avatar_accent
     FROM room_players rp
     JOIN users u ON u.id = rp.user_id
     WHERE rp.room_id = $1
     ORDER BY rp.joined_at ASC`,
    [roomId]
  );
  return res.rows;
}

async function getRoundRecord(roomId, roundNumber) {
  if (!roundNumber || roundNumber <= 0) return null;
  const res = await query(
    `SELECT r.*, w.word, w.category, w.difficulty
     FROM rounds r
     LEFT JOIN words w ON w.id = r.current_word_id
     WHERE r.room_id = $1 AND r.round_number = $2`,
    [roomId, roundNumber]
  );
  return res.rows[0] || null;
}

async function getRecentMessages(roomId, limit = 50) {
  const res = await query(
    `SELECT
       m.id,
       m.room_id,
       m.round_id,
       m.user_id,
       m.channel,
       m.content,
       m.is_correct_guess,
       m.points_awarded,
       m.created_at,
       u.username,
       u.initials,
       u.avatar_bg
     FROM messages m
     LEFT JOIN users u ON u.id = m.user_id
     WHERE m.room_id = $1
     ORDER BY m.created_at DESC
     LIMIT $2`,
    [roomId, limit]
  );
  return res.rows.reverse();
}

async function saveMessage({
  roomId,
  roundId = null,
  userId = null,
  channel = 'CHAT',
  content,
  isCorrectGuess = false,
  pointsAwarded = 0
}) {
  const res = await query(
    `INSERT INTO messages (room_id, round_id, user_id, channel, content, is_correct_guess, points_awarded)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [roomId, roundId, userId, channel, content, isCorrectGuess, pointsAwarded]
  );
  const row = res.rows[0];
  let user = null;
  if (userId) {
    const uRes = await query('SELECT username, initials, avatar_bg FROM users WHERE id = $1', [userId]);
    user = uRes.rows[0] || null;
  }
  return {
    id: row.id,
    roomId: row.room_id,
    roundId: row.round_id,
    userId: row.user_id,
    channel: row.channel,
    content: row.content,
    isCorrectGuess: row.is_correct_guess,
    pointsAwarded: row.points_awarded,
    createdAt: row.created_at,
    username: user?.username || 'Sistem',
    initials: user?.initials || 'SY',
    avatarBg: user?.avatar_bg || '#ffd13b'
  };
}

async function pickRandomWord(runtime) {
  const allRes = await query('SELECT id, word, category, difficulty FROM words');
  const words = allRes.rows;
  if (words.length === 0) {
    throw new Error('Tabel words kosong. Jalankan db/seed.sql terlebih dahulu.');
  }

  let available = words.filter((w) => !runtime.usedWordIds.has(w.id));
  if (available.length === 0) {
    runtime.usedWordIds.clear();
    available = words;
  }

  const chosen = available[crypto.randomInt(0, available.length)];
  runtime.usedWordIds.add(chosen.id);
  return chosen;
}

function formatPlayerForClient(player, turnOrder, activeDrawerId, guessedSet) {
  const turnPos = Array.isArray(turnOrder) ? turnOrder.indexOf(player.user_id) : -1;
  return {
    userId: player.user_id,
    username: player.username,
    initials: player.initials,
    avatarBg: player.avatar_bg,
    avatarFg: player.avatar_fg,
    avatarAccent: player.avatar_accent,
    score: player.score,
    isHost: player.is_host,
    camOn: player.cam_on,
    micOn: player.mic_on,
    isConnected: player.is_connected,
    turnOrderNumber: turnPos >= 0 ? turnPos + 1 : null,
    isDrawing: activeDrawerId === player.user_id,
    hasGuessed: guessedSet ? guessedSet.has(player.user_id) : false
  };
}

async function buildRoomPayload(room, runtime, viewerUserId = null) {
  const players = await getRoomPlayers(room.id);
  const round = await getRoundRecord(room.id, room.current_round);
  const turnOrder = Array.isArray(round?.turn_order_json) ? round.turn_order_json : [];
  const currentTurnIndex = round?.current_turn_index ?? 0;
  const activeDrawerId =
    room.status === 'DRAWING' && turnOrder[currentTurnIndex]
      ? turnOrder[currentTurnIndex]
      : null;

  if (room.status === 'DRAWING' && round?.word && !runtime.activeWord) {
    runtime.activeRoundId = round.id;
    runtime.activeWord = {
      id: round.current_word_id,
      word: round.word,
      category: round.category,
      difficulty: round.difficulty
    };
    if (!runtime.turnEndsAt && round.started_at) {
      const endMs = new Date(round.started_at).getTime() + room.turn_duration_sec * 1000;
      runtime.turnEndsAt = endMs;
    }
  }

  const remainingMs =
    room.status === 'DRAWING' && runtime.turnEndsAt
      ? Math.max(0, runtime.turnEndsAt - Date.now())
      : 0;
  const remainingSec = Math.ceil(remainingMs / 1000);

  const isDrawer = viewerUserId && activeDrawerId === viewerUserId;
  const activeWordText = runtime.activeWord?.word || round?.word || '';

  return {
    room: {
      id: room.id,
      roomCode: room.room_code,
      hostUserId: room.host_user_id,
      status: room.status,
      audioLocked: room.audio_locked,
      currentRound: room.current_round,
      turnDurationSec: room.turn_duration_sec,
      maxPlayers: room.max_players
    },
    round: round
      ? {
          id: round.id,
          roundNumber: round.round_number,
          turnOrder,
          currentTurnIndex,
          activeDrawerId,
          category: runtime.activeWord?.category || round.category || null,
          difficulty: runtime.activeWord?.difficulty || round.difficulty || null,
          wordHint:
            room.status === 'DRAWING' && activeWordText
              ? maskWordHint(activeWordText)
              : null,
          wordLength: activeWordText ? activeWordText.replace(/\s+/g, '').length : 0,
          // Kata rahasia HANYA dikirim ke penggambar aktif, tidak pernah ke penebak
          secretWord: room.status === 'DRAWING' && isDrawer ? activeWordText : null,
          remainingSec,
          remainingMs
        }
      : null,
    players: players.map((p) =>
      formatPlayerForClient(p, turnOrder, activeDrawerId, runtime.guessedUserIds)
    )
  };
}

async function broadcastRoomState(roomCode) {
  const room = await getRoomByCode(roomCode);
  if (!room) return;
  const runtime = getOrCreateRuntime(roomCode);
  const players = await getRoomPlayers(room.id);

  for (const player of players) {
    if (!player.is_connected || !player.socket_id) continue;
    const payload = await buildRoomPayload(room, runtime, player.user_id);
    io.to(player.socket_id).emit('room:state', payload);
  }
}

async function emitSystemMessage(roomId, roomCode, roundId, content) {
  const msg = await saveMessage({
    roomId,
    roundId,
    userId: null,
    channel: 'SYSTEM',
    content
  });
  io.to(`room:${roomCode}`).emit('message:new', msg);
  return msg;
}

async function startTurnTimers(roomCode) {
  const room = await getRoomByCode(roomCode);
  if (!room) return;
  const runtime = getOrCreateRuntime(roomCode);
  clearRuntimeTimers(runtime);

  const durationSec = room.turn_duration_sec || DEFAULT_TURN_DURATION_SEC;
  runtime.turnDurationSec = durationSec;
  runtime.turnEndsAt = Date.now() + durationSec * 1000;

  runtime.tickTimer = setInterval(() => {
    const remainingMs = Math.max(0, (runtime.turnEndsAt || 0) - Date.now());
    const remainingSec = Math.ceil(remainingMs / 1000);
    io.to(`room:${roomCode}`).emit('timer:tick', {
      remainingSec,
      totalSec: durationSec
    });
  }, 1000);

  runtime.turnTimer = setTimeout(() => {
    finishCurrentTurn(roomCode, 'time_up').catch((err) => {
      console.error('[Game] Error finishing turn on timeout:', err);
    });
  }, durationSec * 1000);
}

async function startTurnAtIndex(roomCode, turnIndex) {
  const room = await getRoomByCode(roomCode);
  if (!room) return;
  const runtime = getOrCreateRuntime(roomCode);
  const round = await getRoundRecord(room.id, room.current_round);
  if (!round) return;

  const turnOrder = Array.isArray(round.turn_order_json) ? round.turn_order_json : [];
  const players = await getRoomPlayers(room.id);
  const connectedIds = new Set(players.filter((p) => p.is_connected).map((p) => p.user_id));

  // Cari pemain berikutnya yang masih terhubung dari turnIndex
  let resolvedIndex = turnIndex;
  while (resolvedIndex < turnOrder.length && !connectedIds.has(turnOrder[resolvedIndex])) {
    resolvedIndex += 1;
  }

  if (resolvedIndex >= turnOrder.length) {
    await enterChatSession(roomCode);
    return;
  }

  const chosenWord = await pickRandomWord(runtime);
  const activeDrawerId = turnOrder[resolvedIndex];

  await withTransaction(async (client) => {
    await client.query(
      `UPDATE rooms
       SET status = 'DRAWING', audio_locked = TRUE, updated_at = NOW()
       WHERE id = $1`,
      [room.id]
    );
    await client.query(
      `UPDATE room_players
       SET mic_on = FALSE
       WHERE room_id = $1`,
      [room.id]
    );
    await client.query(
      `UPDATE rounds
       SET current_turn_index = $2,
           current_word_id = $3,
           started_at = NOW()
       WHERE id = $1`,
      [round.id, resolvedIndex, chosenWord.id]
    );
  });

  runtime.strokes = [];
  runtime.guessedUserIds = new Set();
  runtime.activeRoundId = round.id;
  runtime.activeWord = chosenWord;
  runtime.isTransitioning = false;

  io.to(`room:${roomCode}`).emit('draw:clear', { reason: 'new_turn' });
  io.to(`room:${roomCode}`).emit('audio:state', {
    audioLocked: true,
    reason: 'DRAWING'
  });

  const drawerPlayer = players.find((p) => p.user_id === activeDrawerId);
  await emitSystemMessage(
    room.id,
    roomCode,
    round.id,
    `Giliran menggambar: ${drawerPlayer?.username || 'Pemain'}! Audio dikunci selama menggambar.`
  );

  await startTurnTimers(roomCode);
  await broadcastRoomState(roomCode);
}

async function enterChatSession(roomCode) {
  const room = await getRoomByCode(roomCode);
  if (!room) return;
  const runtime = getOrCreateRuntime(roomCode);
  clearRuntimeTimers(runtime);

  const round = await getRoundRecord(room.id, room.current_round);

  await withTransaction(async (client) => {
    await client.query(
      `UPDATE rooms
       SET status = 'CHAT_SESSION', audio_locked = FALSE, updated_at = NOW()
       WHERE id = $1`,
      [room.id]
    );
    if (round) {
      await client.query(
        `UPDATE rounds
         SET ended_at = NOW()
         WHERE id = $1`,
        [round.id]
      );
    }
  });

  runtime.strokes = [];
  runtime.guessedUserIds = new Set();
  runtime.turnEndsAt = null;
  runtime.activeWord = null;
  runtime.isTransitioning = false;

  // Pembukaan audio otomatis saat seluruh giliran ronde selesai
  io.to(`room:${roomCode}`).emit('audio:state', {
    audioLocked: false,
    reason: 'CHAT_SESSION'
  });

  await emitSystemMessage(
    room.id,
    roomCode,
    round?.id || null,
    'Ronde selesai! Sesi Obrolan dibuka — mikrofon & suara aktif. Menunggu Host melanjutkan.'
  );

  await broadcastRoomState(roomCode);
}

async function finishCurrentTurn(roomCode, reason = 'time_up') {
  const room = await getRoomByCode(roomCode);
  if (!room || room.status !== 'DRAWING') return;

  const runtime = getOrCreateRuntime(roomCode);
  if (runtime.isTransitioning) return;
  runtime.isTransitioning = true;
  clearRuntimeTimers(runtime);

  const round = await getRoundRecord(room.id, room.current_round);
  const revealedWord = runtime.activeWord?.word || round?.word || '';

  const reasonLabel =
    reason === 'all_guessed'
      ? 'Semua pemain menebak benar!'
      : reason === 'drawer_left'
        ? 'Penggambar keluar dari giliran.'
        : 'Waktu habis!';

  io.to(`room:${roomCode}`).emit('turn:ended', {
    word: revealedWord,
    reason
  });

  if (revealedWord) {
    await emitSystemMessage(
      room.id,
      roomCode,
      round?.id || null,
      `${reasonLabel} Jawabannya adalah: ${revealedWord.toUpperCase()}`
    );
  }

  const turnOrder = Array.isArray(round?.turn_order_json) ? round.turn_order_json : [];
  const nextIndex = (round?.current_turn_index ?? 0) + 1;
  const players = await getRoomPlayers(room.id);
  const connectedIds = new Set(players.filter((p) => p.is_connected).map((p) => p.user_id));

  let hasRemainingDrawer = false;
  for (let idx = nextIndex; idx < turnOrder.length; idx += 1) {
    if (connectedIds.has(turnOrder[idx])) {
      hasRemainingDrawer = true;
      break;
    }
  }

  if (!hasRemainingDrawer) {
    await enterChatSession(roomCode);
    return;
  }

  runtime.transitionTimer = setTimeout(() => {
    startTurnAtIndex(roomCode, nextIndex).catch((err) => {
      console.error('[Game] Error starting next turn:', err);
    });
  }, TURN_TRANSITION_DELAY_MS);
}

async function startNewRound(roomCode, initiatorUserId) {
  const room = await getRoomByCode(roomCode);
  if (!room) {
    throw new Error('Room tidak ditemukan.');
  }

  const players = await getRoomPlayers(room.id);
  const initiator = players.find((p) => p.user_id === initiatorUserId);
  if (!initiator || !initiator.is_host || room.host_user_id !== initiatorUserId) {
    throw new Error('Hanya Host yang dapat memulai atau melanjutkan permainan.');
  }

  const connectedPlayers = players.filter((p) => p.is_connected);
  if (connectedPlayers.length < 2) {
    throw new Error('Minimal 2 pemain terhubung diperlukan untuk mulai menggambar.');
  }

  const runtime = getOrCreateRuntime(roomCode);
  clearRuntimeTimers(runtime);

  // Fisher-Yates Shuffle untuk mengacak ulang urutan giliran pemain dari awal hingga akhir
  const shuffledOrder = fisherYatesShuffle(connectedPlayers.map((p) => p.user_id));
  const nextRoundNumber = room.current_round + 1;

  const createdRound = await withTransaction(async (client) => {
    await client.query(
      `UPDATE rooms
       SET current_round = $2, status = 'DRAWING', audio_locked = TRUE, updated_at = NOW()
       WHERE id = $1`,
      [room.id, nextRoundNumber]
    );

    const roundRes = await client.query(
      `INSERT INTO rounds (room_id, round_number, turn_order_json, current_turn_index)
       VALUES ($1, $2, $3::jsonb, 0)
       RETURNING *`,
      [room.id, nextRoundNumber, JSON.stringify(shuffledOrder)]
    );
    return roundRes.rows[0];
  });

  const orderNames = shuffledOrder
    .map((uid, idx) => {
      const found = connectedPlayers.find((p) => p.user_id === uid);
      return `${idx + 1}. ${found?.username || 'Pemain'}`;
    })
    .join(' • ');

  await emitSystemMessage(
    room.id,
    roomCode,
    createdRound.id,
    `Ronde ${nextRoundNumber} dimulai! Urutan giliran acak: ${orderNames}`
  );

  io.to(`room:${roomCode}`).emit('round:shuffled', {
    roundNumber: nextRoundNumber,
    turnOrder: shuffledOrder
  });

  await startTurnAtIndex(roomCode, 0);
}

async function handlePlayerLeaveOrDisconnect(socket, { explicitLeave = false } = {}) {
  const { roomCode, userId } = socket.data || {};
  if (!roomCode || !userId) return;

  const room = await getRoomByCode(roomCode);
  if (!room) return;

  const runtime = getOrCreateRuntime(roomCode);

  if (explicitLeave) {
    await query(
      `UPDATE room_players
       SET is_connected = FALSE, mic_on = FALSE, cam_on = FALSE, socket_id = NULL
       WHERE room_id = $1 AND user_id = $2`,
      [room.id, userId]
    );
  } else {
    // Hanya tandai terputus jika socket_id saat ini memang milik koneksi yang terputus
    await query(
      `UPDATE room_players
       SET is_connected = FALSE, mic_on = FALSE, cam_on = FALSE
       WHERE room_id = $1 AND user_id = $2 AND socket_id = $3`,
      [room.id, userId, socket.id]
    );
  }

  const players = await getRoomPlayers(room.id);
  const leavingPlayer = players.find((p) => p.user_id === userId);
  const stillConnected = players.filter((p) => p.is_connected);

  if (explicitLeave && room.host_user_id === userId && stillConnected.length > 0) {
    const nextHost = stillConnected[0];
    await withTransaction(async (client) => {
      await client.query('UPDATE room_players SET is_host = FALSE WHERE room_id = $1', [room.id]);
      await client.query(
        'UPDATE room_players SET is_host = TRUE WHERE room_id = $1 AND user_id = $2',
        [room.id, nextHost.user_id]
      );
      await client.query(
        'UPDATE rooms SET host_user_id = $2, updated_at = NOW() WHERE id = $1',
        [room.id, nextHost.user_id]
      );
    });
    await emitSystemMessage(
      room.id,
      roomCode,
      runtime.activeRoundId,
      `${leavingPlayer?.username || 'Host'} keluar. ${nextHost.username} sekarang menjadi Host.`
    );
  }

  if (stillConnected.length === 0 && room.status === 'DRAWING') {
    clearRuntimeTimers(runtime);
  } else if (room.status === 'DRAWING') {
    const round = await getRoundRecord(room.id, room.current_round);
    const turnOrder = Array.isArray(round?.turn_order_json) ? round.turn_order_json : [];
    const activeDrawerId = turnOrder[round?.current_turn_index ?? 0];

    if (activeDrawerId === userId) {
      if (explicitLeave) {
        await finishCurrentTurn(roomCode, 'drawer_left');
      } else {
        if (runtime.drawerGraceTimer) clearTimeout(runtime.drawerGraceTimer);
        runtime.drawerGraceTimer = setTimeout(async () => {
          const freshPlayers = await getRoomPlayers(room.id);
          const drawer = freshPlayers.find((p) => p.user_id === userId);
          if (!drawer || !drawer.is_connected) {
            await finishCurrentTurn(roomCode, 'drawer_left');
          }
        }, DRAWER_DISCONNECT_GRACE_MS);
      }
    }
  }

  socket.leave(`room:${roomCode}`);
  io.to(`room:${roomCode}`).emit('webrtc:peer-left', { userId });
  await broadcastRoomState(roomCode);
}

io.on('connection', (socket) => {
  socket.on('room:create', async (payload = {}, ack) => {
    try {
      const user = await ensureUser({
        userId: payload.userId,
        username: payload.username
      });

      let roomCode = '';
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const candidate = generateRoomCode(6);
        const existing = await getRoomByCode(candidate);
        if (!existing) {
          roomCode = candidate;
          break;
        }
      }
      if (!roomCode) {
        throw new Error('Gagal membuat kode room unik. Coba lagi.');
      }

      const turnDurationSec = Math.min(
        120,
        Math.max(30, Number.parseInt(payload.turnDurationSec || DEFAULT_TURN_DURATION_SEC, 10))
      );

      const createdRoom = await withTransaction(async (client) => {
        const rRes = await client.query(
          `INSERT INTO rooms (room_code, host_user_id, status, audio_locked, current_round, turn_duration_sec)
           VALUES ($1, $2, 'LOBBY', FALSE, 0, $3)
           RETURNING *`,
          [roomCode, user.id, turnDurationSec]
        );
        const room = rRes.rows[0];
        await client.query(
          `INSERT INTO room_players (room_id, user_id, socket_id, is_host, is_connected)
           VALUES ($1, $2, $3, TRUE, TRUE)`,
          [room.id, user.id, socket.id]
        );
        return room;
      });

      socket.data.userId = user.id;
      socket.data.roomCode = createdRoom.room_code;
      socket.join(`room:${createdRoom.room_code}`);

      const runtime = getOrCreateRuntime(createdRoom.room_code);
      await emitSystemMessage(
        createdRoom.id,
        createdRoom.room_code,
        null,
        `${user.username} membuat room ${createdRoom.room_code}.`
      );

      const state = await buildRoomPayload(createdRoom, runtime, user.id);
      const messages = await getRecentMessages(createdRoom.id);

      const response = {
        ok: true,
        user: {
          userId: user.id,
          username: user.username,
          initials: user.initials,
          avatarBg: user.avatar_bg
        },
        state,
        messages,
        strokes: runtime.strokes
      };

      if (typeof ack === 'function') ack(response);
      socket.emit('room:joined', response);
    } catch (error) {
      if (typeof ack === 'function') ack({ ok: false, error: error.message });
      socket.emit('room:error', { message: error.message });
    }
  });

  socket.on('room:join', async (payload = {}, ack) => {
    try {
      const roomCode = normalizeRoomCode(payload.roomCode);
      if (!roomCode || roomCode.length < 4) {
        throw new Error('Kode room tidak valid.');
      }

      const room = await getRoomByCode(roomCode);
      if (!room) {
        throw new Error(`Room ${roomCode} tidak ditemukan.`);
      }

      const user = await ensureUser({
        userId: payload.userId,
        username: payload.username
      });

      const currentPlayers = await getRoomPlayers(room.id);
      const alreadyInRoom = currentPlayers.find((p) => p.user_id === user.id);

      if (!alreadyInRoom && currentPlayers.length >= room.max_players) {
        throw new Error(`Room sudah penuh (maksimal ${room.max_players} pemain).`);
      }

      const isHost = room.host_user_id === user.id;
      await query(
        `INSERT INTO room_players (room_id, user_id, socket_id, is_host, is_connected, mic_on)
         VALUES ($1, $2, $3, $4, TRUE, FALSE)
         ON CONFLICT (room_id, user_id)
         DO UPDATE SET
           socket_id = EXCLUDED.socket_id,
           is_connected = TRUE,
           mic_on = CASE WHEN $5 THEN FALSE ELSE room_players.mic_on END`,
        [room.id, user.id, socket.id, isHost, room.audio_locked]
      );

      socket.data.userId = user.id;
      socket.data.roomCode = room.room_code;
      socket.join(`room:${room.room_code}`);

      const runtime = getOrCreateRuntime(room.room_code);
      if (runtime.drawerGraceTimer) {
        const round = await getRoundRecord(room.id, room.current_round);
        const turnOrder = Array.isArray(round?.turn_order_json) ? round.turn_order_json : [];
        if (turnOrder[round?.current_turn_index ?? 0] === user.id) {
          clearTimeout(runtime.drawerGraceTimer);
          runtime.drawerGraceTimer = null;
        }
      }

      if (!alreadyInRoom) {
        await emitSystemMessage(
          room.id,
          room.room_code,
          runtime.activeRoundId,
          `${user.username} bergabung ke room.`
        );
      }

      const state = await buildRoomPayload(room, runtime, user.id);
      const messages = await getRecentMessages(room.id);

      const response = {
        ok: true,
        user: {
          userId: user.id,
          username: user.username,
          initials: user.initials,
          avatarBg: user.avatar_bg
        },
        state,
        messages,
        strokes: runtime.strokes
      };

      if (typeof ack === 'function') ack(response);
      socket.emit('room:joined', response);
      socket.to(`room:${room.room_code}`).emit('webrtc:peer-ready', { userId: user.id });
      await broadcastRoomState(room.room_code);
    } catch (error) {
      if (typeof ack === 'function') ack({ ok: false, error: error.message });
      socket.emit('room:error', { message: error.message });
    }
  });

  socket.on('room:sync', async (payload = {}, ack) => {
    try {
      const roomCode = normalizeRoomCode(payload.roomCode);
      const { userId } = payload;
      if (!roomCode || !isValidUuid(userId)) {
        throw new Error('Data sinkronisasi room tidak lengkap.');
      }

      const room = await getRoomByCode(roomCode);
      if (!room) {
        throw new Error('Room sudah tidak tersedia.');
      }

      const players = await getRoomPlayers(room.id);
      const member = players.find((p) => p.user_id === userId);
      if (!member) {
        throw new Error('Pemain belum terdaftar di room ini.');
      }

      await query(
        `UPDATE room_players
         SET socket_id = $3, is_connected = TRUE,
             mic_on = CASE WHEN $4 THEN FALSE ELSE mic_on END
         WHERE room_id = $1 AND user_id = $2`,
        [room.id, userId, socket.id, room.audio_locked]
      );

      socket.data.userId = userId;
      socket.data.roomCode = room.room_code;
      socket.join(`room:${room.room_code}`);

      const runtime = getOrCreateRuntime(room.room_code);

      // Pulihkan timer runtime jika server baru restart saat fase DRAWING aktif
      if (room.status === 'DRAWING' && !runtime.turnTimer) {
        const round = await getRoundRecord(room.id, room.current_round);
        if (round) {
          runtime.activeRoundId = round.id;
          runtime.activeWord = round.word
            ? {
                id: round.current_word_id,
                word: round.word,
                category: round.category,
                difficulty: round.difficulty
              }
            : null;
          const elapsedMs = Date.now() - new Date(round.started_at).getTime();
          const remainingMs = Math.max(0, room.turn_duration_sec * 1000 - elapsedMs);
          if (remainingMs <= 1000) {
            await finishCurrentTurn(room.room_code, 'time_up');
          } else {
            runtime.turnEndsAt = Date.now() + remainingMs;
            runtime.turnDurationSec = room.turn_duration_sec;
            runtime.tickTimer = setInterval(() => {
              const leftMs = Math.max(0, (runtime.turnEndsAt || 0) - Date.now());
              io.to(`room:${room.room_code}`).emit('timer:tick', {
                remainingSec: Math.ceil(leftMs / 1000),
                totalSec: room.turn_duration_sec
              });
            }, 1000);
            runtime.turnTimer = setTimeout(() => {
              finishCurrentTurn(room.room_code, 'time_up').catch(() => {});
            }, remainingMs);
          }
        }
      }

      if (runtime.drawerGraceTimer) {
        clearTimeout(runtime.drawerGraceTimer);
        runtime.drawerGraceTimer = null;
      }

      const freshRoom = await getRoomByCode(room.room_code);
      const state = await buildRoomPayload(freshRoom, runtime, userId);
      const messages = await getRecentMessages(freshRoom.id);

      const response = {
        ok: true,
        state,
        messages,
        strokes: runtime.strokes
      };

      if (typeof ack === 'function') ack(response);
      socket.emit('room:synced', response);
      socket.to(`room:${freshRoom.room_code}`).emit('webrtc:peer-ready', { userId });
      await broadcastRoomState(freshRoom.room_code);
    } catch (error) {
      if (typeof ack === 'function') ack({ ok: false, error: error.message });
      socket.emit('room:error', { message: error.message, code: 'SYNC_FAILED' });
    }
  });

  socket.on('room:leave', async () => {
    await handlePlayerLeaveOrDisconnect(socket, { explicitLeave: true });
    socket.data.roomCode = null;
  });

  socket.on('game:start', async (payload = {}, ack) => {
    try {
      const roomCode = normalizeRoomCode(payload.roomCode || socket.data.roomCode);
      const userId = payload.userId || socket.data.userId;
      await startNewRound(roomCode, userId);
      if (typeof ack === 'function') ack({ ok: true });
    } catch (error) {
      if (typeof ack === 'function') ack({ ok: false, error: error.message });
      socket.emit('room:error', { message: error.message });
    }
  });

  socket.on('host:next_game', async (payload = {}, ack) => {
    try {
      const roomCode = normalizeRoomCode(payload.roomCode || socket.data.roomCode);
      const userId = payload.userId || socket.data.userId;
      const room = await getRoomByCode(roomCode);
      if (!room) throw new Error('Room tidak ditemukan.');
      if (room.status === 'DRAWING') {
        throw new Error('Permainan masih berlangsung.');
      }
      await startNewRound(roomCode, userId);
      if (typeof ack === 'function') ack({ ok: true });
    } catch (error) {
      if (typeof ack === 'function') ack({ ok: false, error: error.message });
      socket.emit('room:error', { message: error.message });
    }
  });

  socket.on('draw:stroke', async (payload = {}) => {
    const roomCode = normalizeRoomCode(payload.roomCode || socket.data.roomCode);
    const userId = payload.userId || socket.data.userId;
    if (!roomCode || !userId || !payload.stroke) return;

    const room = await getRoomByCode(roomCode);
    if (!room || room.status !== 'DRAWING') return;

    const round = await getRoundRecord(room.id, room.current_round);
    const turnOrder = Array.isArray(round?.turn_order_json) ? round.turn_order_json : [];
    const activeDrawerId = turnOrder[round?.current_turn_index ?? 0];

    // Validasi ketat server: hanya penggambar aktif yang boleh mengirim goresan
    if (activeDrawerId !== userId) return;

    const s = payload.stroke;
    const clamp01 = (n) => Math.max(0, Math.min(1, Number(n) || 0));

    const cleanStroke = {
      groupId: String(s.groupId || crypto.randomUUID()),
      x0: clamp01(s.x0),
      y0: clamp01(s.y0),
      x1: clamp01(s.x1),
      y1: clamp01(s.y1),
      color: typeof s.color === 'string' ? s.color.slice(0, 24) : '#2c2825',
      size: Math.max(1, Math.min(48, Number(s.size) || 4)),
      tool: s.tool === 'eraser' ? 'eraser' : 'brush'
    };

    const runtime = getOrCreateRuntime(roomCode);
    if (runtime.strokes.length < 15000) {
      runtime.strokes.push(cleanStroke);
    }

    socket.to(`room:${roomCode}`).emit('draw:stroke', { stroke: cleanStroke });
  });

  socket.on('draw:undo', async (payload = {}) => {
    const roomCode = normalizeRoomCode(payload.roomCode || socket.data.roomCode);
    const userId = payload.userId || socket.data.userId;
    if (!roomCode || !userId) return;

    const room = await getRoomByCode(roomCode);
    if (!room || room.status !== 'DRAWING') return;

    const round = await getRoundRecord(room.id, room.current_round);
    const turnOrder = Array.isArray(round?.turn_order_json) ? round.turn_order_json : [];
    const activeDrawerId = turnOrder[round?.current_turn_index ?? 0];
    if (activeDrawerId !== userId) return;

    const runtime = getOrCreateRuntime(roomCode);
    if (runtime.strokes.length === 0) return;

    const lastGroupId = runtime.strokes[runtime.strokes.length - 1].groupId;
    runtime.strokes = runtime.strokes.filter((item) => item.groupId !== lastGroupId);

    io.to(`room:${roomCode}`).emit('draw:undo', {
      groupId: lastGroupId,
      strokes: runtime.strokes
    });
  });

  socket.on('draw:clear', async (payload = {}) => {
    const roomCode = normalizeRoomCode(payload.roomCode || socket.data.roomCode);
    const userId = payload.userId || socket.data.userId;
    if (!roomCode || !userId) return;

    const room = await getRoomByCode(roomCode);
    if (!room || room.status !== 'DRAWING') return;

    const round = await getRoundRecord(room.id, room.current_round);
    const turnOrder = Array.isArray(round?.turn_order_json) ? round.turn_order_json : [];
    const activeDrawerId = turnOrder[round?.current_turn_index ?? 0];
    if (activeDrawerId !== userId) return;

    const runtime = getOrCreateRuntime(roomCode);
    runtime.strokes = [];
    io.to(`room:${roomCode}`).emit('draw:clear', { reason: 'drawer_clear' });
  });

  socket.on('message:send', async (payload = {}) => {
    try {
      const roomCode = normalizeRoomCode(payload.roomCode || socket.data.roomCode);
      const userId = payload.userId || socket.data.userId;
      const channel = payload.channel === 'GUESS' ? 'GUESS' : 'CHAT';
      const rawContent = String(payload.content || '').trim().slice(0, 200);

      if (!roomCode || !userId || !rawContent) return;

      const room = await getRoomByCode(roomCode);
      if (!room) return;

      const runtime = getOrCreateRuntime(roomCode);
      const round = await getRoundRecord(room.id, room.current_round);
      const turnOrder = Array.isArray(round?.turn_order_json) ? round.turn_order_json : [];
      const activeDrawerId =
        room.status === 'DRAWING' ? turnOrder[round?.current_turn_index ?? 0] : null;
      const secretWord = runtime.activeWord?.word || round?.word || '';

      if (channel === 'GUESS') {
        if (room.status !== 'DRAWING') {
          socket.emit('room:error', { message: 'Tebakan hanya aktif saat fase menggambar.' });
          return;
        }
        if (activeDrawerId === userId) {
          socket.emit('room:error', { message: 'Penggambar tidak boleh menebak katanya sendiri.' });
          return;
        }
        if (runtime.guessedUserIds.has(userId)) {
          socket.emit('room:error', { message: 'Kamu sudah menebak benar di giliran ini!' });
          return;
        }

        const isCorrect =
          secretWord.length > 0 &&
          rawContent.toLowerCase() === secretWord.trim().toLowerCase();

        if (isCorrect) {
          runtime.guessedUserIds.add(userId);

          const remainingMs = Math.max(0, (runtime.turnEndsAt || Date.now()) - Date.now());
          const remainingSec = Math.ceil(remainingMs / 1000);
          const totalSec = room.turn_duration_sec || DEFAULT_TURN_DURATION_SEC;
          const timeRatio = Math.min(1, remainingSec / totalSec);
          const guesserPoints = 100 + Math.round(timeRatio * 150);
          const drawerBonus = 35;

          await withTransaction(async (client) => {
            await client.query(
              'UPDATE room_players SET score = score + $3 WHERE room_id = $1 AND user_id = $2',
              [room.id, userId, guesserPoints]
            );
            if (activeDrawerId) {
              await client.query(
                'UPDATE room_players SET score = score + $3 WHERE room_id = $1 AND user_id = $2',
                [room.id, activeDrawerId, drawerBonus]
              );
            }
          });

          const players = await getRoomPlayers(room.id);
          const guesser = players.find((p) => p.user_id === userId);

          const msg = await saveMessage({
            roomId: room.id,
            roundId: round?.id || null,
            userId,
            channel: 'GUESS',
            content: `${guesser?.username || 'Pemain'} menebak benar! (+${guesserPoints} poin)`,
            isCorrectGuess: true,
            pointsAwarded: guesserPoints
          });

          io.to(`room:${roomCode}`).emit('message:new', msg);
          io.to(`room:${roomCode}`).emit('guess:correct', {
            userId,
            username: guesser?.username,
            pointsAwarded: guesserPoints,
            drawerBonus
          });

          await broadcastRoomState(roomCode);

          const eligibleGuessers = players.filter(
            (p) => p.is_connected && p.user_id !== activeDrawerId
          );
          const allGuessed =
            eligibleGuessers.length > 0 &&
            eligibleGuessers.every((p) => runtime.guessedUserIds.has(p.user_id));

          if (allGuessed) {
            await finishCurrentTurn(roomCode, 'all_guessed');
          }
          return;
        }

        // Tebakan salah
        const msg = await saveMessage({
          roomId: room.id,
          roundId: round?.id || null,
          userId,
          channel: 'GUESS',
          content: rawContent,
          isCorrectGuess: false,
          pointsAwarded: 0
        });
        io.to(`room:${roomCode}`).emit('message:new', msg);
        return;
      }

      // Channel CHAT: cegah pembocoran kata rahasia secara tidak sengaja saat fase DRAWING
      if (
        room.status === 'DRAWING' &&
        secretWord &&
        rawContent.toLowerCase().includes(secretWord.trim().toLowerCase())
      ) {
        socket.emit('room:error', {
          message: 'Ups! Pesan ditahan karena mengandung kata rahasia yang sedang digambar.'
        });
        return;
      }

      const chatMsg = await saveMessage({
        roomId: room.id,
        roundId: round?.id || null,
        userId,
        channel: 'CHAT',
        content: rawContent
      });
      io.to(`room:${roomCode}`).emit('message:new', chatMsg);
    } catch (error) {
      socket.emit('room:error', { message: error.message });
    }
  });

  socket.on('media:toggle', async (payload = {}) => {
    try {
      const roomCode = normalizeRoomCode(payload.roomCode || socket.data.roomCode);
      const userId = payload.userId || socket.data.userId;
      const type = payload.type === 'cam' ? 'cam' : 'mic';
      const enabled = Boolean(payload.enabled);
      if (!roomCode || !userId) return;

      const room = await getRoomByCode(roomCode);
      if (!room) return;

      // Tolak aktivasi mic secara paksa apabila audio sedang terkunci (fase DRAWING)
      if (type === 'mic' && room.audio_locked) {
        await query(
          'UPDATE room_players SET mic_on = FALSE WHERE room_id = $1 AND user_id = $2',
          [room.id, userId]
        );
        socket.emit('audio:state', { audioLocked: true, reason: room.status });
        if (enabled) {
          socket.emit('room:error', {
            message: 'Audio terkunci selama fase menggambar.'
          });
        }
        await broadcastRoomState(roomCode);
        return;
      }

      const column = type === 'cam' ? 'cam_on' : 'mic_on';
      await query(
        `UPDATE room_players SET ${column} = $3 WHERE room_id = $1 AND user_id = $2`,
        [room.id, userId, enabled]
      );

      await broadcastRoomState(roomCode);
    } catch (error) {
      socket.emit('room:error', { message: error.message });
    }
  });

  // WebRTC Signaling: Offer, Answer, ICE Candidate
  socket.on('webrtc:offer', async (payload = {}) => {
    const roomCode = normalizeRoomCode(payload.roomCode || socket.data.roomCode);
    const fromUserId = payload.fromUserId || socket.data.userId;
    const { toUserId, sdp } = payload;
    if (!roomCode || !fromUserId || !toUserId || !sdp) return;

    const room = await getRoomByCode(roomCode);
    if (!room) return;
    const res = await query(
      `SELECT socket_id FROM room_players
       WHERE room_id = $1 AND user_id = $2 AND is_connected = TRUE`,
      [room.id, toUserId]
    );
    const targetSocketId = res.rows[0]?.socket_id;
    if (targetSocketId) {
      io.to(targetSocketId).emit('webrtc:offer', { fromUserId, sdp });
    }
  });

  socket.on('webrtc:answer', async (payload = {}) => {
    const roomCode = normalizeRoomCode(payload.roomCode || socket.data.roomCode);
    const fromUserId = payload.fromUserId || socket.data.userId;
    const { toUserId, sdp } = payload;
    if (!roomCode || !fromUserId || !toUserId || !sdp) return;

    const room = await getRoomByCode(roomCode);
    if (!room) return;
    const res = await query(
      `SELECT socket_id FROM room_players
       WHERE room_id = $1 AND user_id = $2 AND is_connected = TRUE`,
      [room.id, toUserId]
    );
    const targetSocketId = res.rows[0]?.socket_id;
    if (targetSocketId) {
      io.to(targetSocketId).emit('webrtc:answer', { fromUserId, sdp });
    }
  });

  socket.on('webrtc:ice-candidate', async (payload = {}) => {
    const roomCode = normalizeRoomCode(payload.roomCode || socket.data.roomCode);
    const fromUserId = payload.fromUserId || socket.data.userId;
    const { toUserId, candidate } = payload;
    if (!roomCode || !fromUserId || !toUserId || !candidate) return;

    const room = await getRoomByCode(roomCode);
    if (!room) return;
    const res = await query(
      `SELECT socket_id FROM room_players
       WHERE room_id = $1 AND user_id = $2 AND is_connected = TRUE`,
      [room.id, toUserId]
    );
    const targetSocketId = res.rows[0]?.socket_id;
    if (targetSocketId) {
      io.to(targetSocketId).emit('webrtc:ice-candidate', { fromUserId, candidate });
    }
  });

  socket.on('disconnect', () => {
    handlePlayerLeaveOrDisconnect(socket, { explicitLeave: false }).catch((err) => {
      console.error('[Socket] Disconnect cleanup error:', err);
    });
  });
});

server.listen(PORT, () => {
  console.log(`[CoratCoret] Server Socket.IO berjalan di port ${PORT}`);
});
