-- Migration number: 0005 	 2026-12-13
CREATE TABLE tailscale_service_overrides (
  service_id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
