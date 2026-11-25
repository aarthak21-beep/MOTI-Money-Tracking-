-- Shared latest FYERS option-chain snapshot for MOTI Tradex across devices.
CREATE TABLE IF NOT EXISTS moti_fyers_option_chain_cache (
  index_key TEXT PRIMARY KEY NOT NULL,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
