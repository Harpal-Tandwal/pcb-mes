-- PCB Movement Control System schema (idempotent)

CREATE TABLE IF NOT EXISTS machines (
  id            SERIAL PRIMARY KEY,
  machine_code  TEXT NOT NULL UNIQUE,          -- the "machine id" a machine sends
  name          TEXT NOT NULL,
  line          TEXT,
  machine_type  TEXT,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS routes (
  id           SERIAL PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE,
  description  TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS route_steps (
  id          SERIAL PRIMARY KEY,
  route_id    INT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  seq         INT NOT NULL,                    -- 1..n, contiguous
  machine_id  INT NOT NULL REFERENCES machines(id),
  step_name   TEXT,
  UNIQUE (route_id, seq)
);

CREATE TABLE IF NOT EXISTS models (
  id              SERIAL PRIMARY KEY,
  name            TEXT NOT NULL UNIQUE,
  description     TEXT,
  pcbs_per_panel  INT,
  route_id        INT REFERENCES routes(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A board = a PCB panel. One union barcode, many PCB barcodes.
-- Progress columns are authoritative only when the board has no PCBs;
-- otherwise they are an aggregate of its PCBs.
CREATE TABLE IF NOT EXISTS boards (
  id               SERIAL PRIMARY KEY,
  board_id         TEXT NOT NULL UNIQUE,
  union_barcode    TEXT UNIQUE,
  model_id         INT NOT NULL REFERENCES models(id),
  route_id         INT REFERENCES routes(id),   -- route snapshot at mapping time
  last_passed_seq  INT NOT NULL DEFAULT 0,
  status           TEXT NOT NULL DEFAULT 'NEW', -- NEW | IN_PROCESS | BLOCKED | COMPLETED
  hold_type        TEXT,                         -- FAIL | NOT_TESTED | WRONG_MACHINE
  hold_reason      TEXT,
  hold_seq         INT,
  hold_since       TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pcbs (
  id               SERIAL PRIMARY KEY,
  board_pk         INT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  barcode          TEXT NOT NULL UNIQUE,
  position         INT,
  last_passed_seq  INT NOT NULL DEFAULT 0,
  status           TEXT NOT NULL DEFAULT 'NEW',
  hold_type        TEXT,
  hold_reason      TEXT,
  hold_seq         INT,
  hold_since       TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pcbs_board_idx ON pcbs(board_pk);
CREATE INDEX IF NOT EXISTS pcbs_status_idx ON pcbs(status);
CREATE INDEX IF NOT EXISTS boards_status_idx ON boards(status);

-- Raw data received from machines
CREATE TABLE IF NOT EXISTS machine_events (
  id            BIGSERIAL PRIMARY KEY,
  received_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  event_time    TIMESTAMPTZ,
  machine_code  TEXT,
  machine_id    INT REFERENCES machines(id),
  line          TEXT,
  board_id      TEXT,
  barcode       TEXT,
  barcodes      JSONB,
  result        TEXT,
  board_pk      INT REFERENCES boards(id) ON DELETE SET NULL,
  accepted      BOOLEAN NOT NULL DEFAULT FALSE,
  message       TEXT,
  payload       JSONB
);
CREATE INDEX IF NOT EXISTS events_board_idx ON machine_events(board_pk);
CREATE INDEX IF NOT EXISTS events_received_idx ON machine_events(received_at DESC);

-- Per-unit movement history (one row per PCB, or per board when it has no PCBs)
CREATE TABLE IF NOT EXISTS unit_history (
  id          BIGSERIAL PRIMARY KEY,
  event_id    BIGINT REFERENCES machine_events(id) ON DELETE SET NULL,
  board_pk    INT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  pcb_id      INT REFERENCES pcbs(id) ON DELETE CASCADE,
  step_seq    INT,
  machine_id  INT REFERENCES machines(id),
  action      TEXT NOT NULL,   -- PASS | FAIL | REJECT | MANUAL_APPROVE | RELEASE | MAPPED
  message     TEXT,
  user_name   TEXT,
  event_time  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hist_board_idx ON unit_history(board_pk);
CREATE INDEX IF NOT EXISTS hist_pcb_idx ON unit_history(pcb_id);

-- ===== v2: mapping at a mid stage, machine reference types, line running model =====
ALTER TABLE machines ADD COLUMN IF NOT EXISTS ref_type TEXT NOT NULL DEFAULT 'BOARD_ID'; -- BOARD_ID | UNION_BARCODE | BOTH | PCB_BARCODE
ALTER TABLE route_steps ADD COLUMN IF NOT EXISTS is_mapping BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE boards ALTER COLUMN board_id DROP NOT NULL;            -- unmapped records may be known by union barcode / PCBs only

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='boards' AND column_name='passed_steps') THEN
    ALTER TABLE boards ADD COLUMN passed_steps INT[] NOT NULL DEFAULT '{}';
    ALTER TABLE boards ADD COLUMN mapped BOOLEAN NOT NULL DEFAULT FALSE;
    UPDATE boards SET passed_steps = ARRAY(SELECT generate_series(1, last_passed_seq)), mapped = TRUE;  -- v1 boards were all mapped
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='pcbs' AND column_name='passed_steps') THEN
    ALTER TABLE pcbs ADD COLUMN passed_steps INT[] NOT NULL DEFAULT '{}';
    UPDATE pcbs SET passed_steps = ARRAY(SELECT generate_series(1, last_passed_seq));
  END IF;
END $$;

ALTER TABLE machine_events ADD COLUMN IF NOT EXISTS model TEXT;   -- model number sent by the machine

-- model currently running on each line (used for products seen before mapping)
CREATE TABLE IF NOT EXISTS lines (
  name              TEXT PRIMARY KEY,
  running_model_id  INT REFERENCES models(id),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ===== v3: retest override, admin users & result modification =====
ALTER TABLE unit_history ADD COLUMN IF NOT EXISTS superseded BOOLEAN NOT NULL DEFAULT FALSE; -- replaced by a newer result for the same stage
ALTER TABLE unit_history ADD COLUMN IF NOT EXISTS result TEXT;                                -- PASS / FAIL for RESULT_MODIFIED rows

CREATE TABLE IF NOT EXISTS users (
  id                  SERIAL PRIMARY KEY,
  username            TEXT NOT NULL UNIQUE,
  full_name           TEXT,
  password_hash       TEXT NOT NULL,
  role                TEXT NOT NULL DEFAULT 'USER',      -- ADMIN | USER
  can_modify_results  BOOLEAN NOT NULL DEFAULT FALSE,
  active              BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  user_id     INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  TIMESTAMPTZ NOT NULL
);
