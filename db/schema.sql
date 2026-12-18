-- CoratCoret PostgreSQL Schema
-- Kompatibel dengan Neon & Supabase PostgreSQL

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username VARCHAR(32) NOT NULL,
  initials VARCHAR(4) NOT NULL,
  avatar_bg VARCHAR(16) NOT NULL DEFAULT '#ffd13b',
  avatar_fg VARCHAR(16) NOT NULL DEFAULT '#2c2825',
  avatar_accent VARCHAR(16) NOT NULL DEFAULT '#2f6df6',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rooms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code VARCHAR(12) NOT NULL UNIQUE,
  host_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'LOBBY'
    CHECK (status IN ('LOBBY', 'DRAWING', 'CHAT_SESSION')),
  audio_locked BOOLEAN NOT NULL DEFAULT FALSE,
  current_round INTEGER NOT NULL DEFAULT 0,
  turn_duration_sec INTEGER NOT NULL DEFAULT 75,
  max_players INTEGER NOT NULL DEFAULT 10,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS room_players (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  socket_id VARCHAR(128),
  score INTEGER NOT NULL DEFAULT 0,
  is_host BOOLEAN NOT NULL DEFAULT FALSE,
  cam_on BOOLEAN NOT NULL DEFAULT FALSE,
  mic_on BOOLEAN NOT NULL DEFAULT FALSE,
  is_connected BOOLEAN NOT NULL DEFAULT TRUE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (room_id, user_id)
);

CREATE TABLE IF NOT EXISTS words (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  word VARCHAR(64) NOT NULL UNIQUE,
  category VARCHAR(32) NOT NULL,
  difficulty VARCHAR(16) NOT NULL DEFAULT 'mudah'
    CHECK (difficulty IN ('mudah', 'sedang', 'sulit'))
);

CREATE TABLE IF NOT EXISTS rounds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  round_number INTEGER NOT NULL,
  turn_order_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  current_turn_index INTEGER NOT NULL DEFAULT 0,
  current_word_id UUID REFERENCES words(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  UNIQUE (room_id, round_number)
);

CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  round_id UUID REFERENCES rounds(id) ON DELETE SET NULL,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  channel VARCHAR(16) NOT NULL DEFAULT 'CHAT'
    CHECK (channel IN ('GUESS', 'CHAT', 'SYSTEM')),
  content TEXT NOT NULL,
  is_correct_guess BOOLEAN NOT NULL DEFAULT FALSE,
  points_awarded INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rooms_room_code ON rooms(room_code);
CREATE INDEX IF NOT EXISTS idx_room_players_room_id ON room_players(room_id);
CREATE INDEX IF NOT EXISTS idx_room_players_socket_id ON room_players(socket_id);
CREATE INDEX IF NOT EXISTS idx_rounds_room_round ON rounds(room_id, round_number);
CREATE INDEX IF NOT EXISTS idx_messages_room_created ON messages(room_id, created_at DESC);
