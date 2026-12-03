CREATE TABLE users (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  subscribed  BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE parties (
  id               TEXT PRIMARY KEY,
  host_id          TEXT NOT NULL REFERENCES users(id),
  content_id       TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('LOBBY','LIVE')),
  max_participants INT  NOT NULL CHECK (max_participants BETWEEN 2 AND 50),
  invite_token     TEXT NOT NULL UNIQUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at       TIMESTAMPTZ
);

CREATE TABLE participants (
  party_id   TEXT NOT NULL REFERENCES parties(id),
  user_id    TEXT NOT NULL REFERENCES users(id),
  role       TEXT NOT NULL CHECK (role IN ('HOST','GUEST')),
  joined_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (party_id, user_id)
);

-- One row per party, overwritten on every change; version bumps on each accepted change.
CREATE TABLE playback (
  party_id     TEXT PRIMARY KEY REFERENCES parties(id),
  status       TEXT NOT NULL CHECK (status IN ('PLAYING','PAUSED')),
  position_ms  BIGINT NOT NULL,
  updated_at   BIGINT NOT NULL,
  version      BIGINT NOT NULL
);
