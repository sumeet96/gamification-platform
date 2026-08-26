ALTER TABLE sources ADD COLUMN IF NOT EXISTS processing_message TEXT;
ALTER TABLE sources ADD COLUMN IF NOT EXISTS processing_updated_at TIMESTAMPTZ;
