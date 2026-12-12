ALTER TABLE check_results
    DROP COLUMN IF EXISTS jitter_ms,
    DROP COLUMN IF EXISTS packet_loss_pct,
    DROP COLUMN IF EXISTS speed_tested,
    DROP COLUMN IF EXISTS upload_tested;
