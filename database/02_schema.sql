-- =====================================================================
--  PCB Movement Control System (MES) - complete database schema
--  PostgreSQL 13+   (developed on PostgreSQL 18)
--
--  Run while connected to the pcb_mes database:
--      psql -U postgres -d pcb_mes -f database/02_schema.sql
--
--  Safe to run more than once (IF NOT EXISTS everywhere).
--  The application also applies src/schema.sql at start-up; both are compatible.
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- Machines: every station that sends data. machine_code = "machine_id" in the API.
-- ref_type = which identifier the machine reads:
--   BOARD_ID | UNION_BARCODE | BOTH (board id + union) | ALL (board id + union + PCBs) | PCB_BARCODE
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS machines (
  id            SERIAL PRIMARY KEY,
  machine_code  TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  line          TEXT,
  machine_type  TEXT,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  ref_type      TEXT NOT NULL DEFAULT 'BOARD_ID'
);

-- ---------------------------------------------------------------------
-- Routes: ordered sequence of machines. One step may be the mapping stage.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS routes (
  id           SERIAL PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE,
  description  TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS route_steps (
  id          SERIAL PRIMARY KEY,
  route_id    INT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  seq         INT NOT NULL,                        -- 1..n, contiguous
  machine_id  INT NOT NULL REFERENCES machines(id),
  step_name   TEXT,
  is_mapping  BOOLEAN NOT NULL DEFAULT FALSE,      -- board id + union + PCB barcodes are linked here
  UNIQUE (route_id, seq)
);

-- ---------------------------------------------------------------------
-- Models (PCB panel types) and the route their products follow
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS models (
  id              SERIAL PRIMARY KEY,
  name            TEXT NOT NULL UNIQUE,            -- the "model_number" machines send
  description     TEXT,
  pcbs_per_panel  INT,
  route_id        INT REFERENCES routes(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Model currently running on each line (used for products seen before mapping)
CREATE TABLE IF NOT EXISTS lines (
  name              TEXT PRIMARY KEY,
  running_model_id  INT REFERENCES models(id),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- Boards = PCB panels. One union barcode, many PCB barcodes.
-- Before mapping a record may be known only by board id, union barcode or PCBs.
-- Progress: passed_steps (route seqs passed). For a board with PCBs these
-- columns are an aggregate of its PCBs.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS boards (
  id               SERIAL PRIMARY KEY,
  board_id         TEXT UNIQUE,
  union_barcode    TEXT UNIQUE,
  model_id         INT NOT NULL REFERENCES models(id),
  route_id         INT REFERENCES routes(id),       -- route snapshot when first registered
  last_passed_seq  INT NOT NULL DEFAULT 0,          -- number of stages passed (display)
  status           TEXT NOT NULL DEFAULT 'NEW',     -- NEW | IN_PROCESS | BLOCKED | COMPLETED
  hold_type        TEXT,                            -- FAIL | NOT_TESTED | WRONG_MACHINE
  hold_reason      TEXT,
  hold_seq         INT,
  hold_since       TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  passed_steps     INT[] NOT NULL DEFAULT '{}',
  mapped           BOOLEAN NOT NULL DEFAULT FALSE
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
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  passed_steps     INT[] NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS pcbs_board_idx   ON pcbs(board_pk);
CREATE INDEX IF NOT EXISTS pcbs_status_idx  ON pcbs(status);
CREATE INDEX IF NOT EXISTS boards_status_idx ON boards(status);

-- ---------------------------------------------------------------------
-- Raw data received from machines (every call, accepted or rejected)
-- ---------------------------------------------------------------------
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
  payload       JSONB,
  model         TEXT                               -- model_number sent by the machine
);
CREATE INDEX IF NOT EXISTS events_board_idx    ON machine_events(board_pk);
CREATE INDEX IF NOT EXISTS events_received_idx ON machine_events(received_at DESC);

-- ---------------------------------------------------------------------
-- Movement history per unit (PCB, or whole board when it has no PCBs)
-- action: PASS | FAIL | REJECT | MANUAL_APPROVE | RELEASE | RESULT_MODIFIED | MAPPED | MERGED | REGISTERED
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS unit_history (
  id          BIGSERIAL PRIMARY KEY,
  event_id    BIGINT REFERENCES machine_events(id) ON DELETE SET NULL,
  board_pk    INT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  pcb_id      INT REFERENCES pcbs(id) ON DELETE CASCADE,
  step_seq    INT,
  machine_id  INT REFERENCES machines(id),
  action      TEXT NOT NULL,
  message     TEXT,
  user_name   TEXT,
  event_time  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  superseded  BOOLEAN NOT NULL DEFAULT FALSE,     -- replaced by a newer result for the same stage
  result      TEXT                                -- PASS / FAIL for RESULT_MODIFIED rows
);
CREATE INDEX IF NOT EXISTS hist_board_idx ON unit_history(board_pk);
CREATE INDEX IF NOT EXISTS hist_pcb_idx   ON unit_history(pcb_id);

-- ---------------------------------------------------------------------
-- Users & login sessions. The first admin user is created by the application
-- on start-up (username "admin", password from ADMIN_PASSWORD in .env, else "admin").
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id                  SERIAL PRIMARY KEY,
  username            TEXT NOT NULL UNIQUE,
  full_name           TEXT,
  password_hash       TEXT NOT NULL,                -- scrypt "salt:hash"
  role                TEXT NOT NULL DEFAULT 'USER', -- ADMIN | USER
  can_modify_results  BOOLEAN NOT NULL DEFAULT FALSE,
  active              BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  user_id     INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  TIMESTAMPTZ NOT NULL
);

COMMIT;
