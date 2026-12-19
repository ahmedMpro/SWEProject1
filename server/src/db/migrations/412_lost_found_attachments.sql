ALTER TABLE lost_found
  ADD COLUMN IF NOT EXISTS attachment_media_type TEXT,
  ADD COLUMN IF NOT EXISTS attachment_data BYTEA,
  ADD CONSTRAINT lost_found_attachment_pair CHECK (
    (attachment_media_type IS NULL AND attachment_data IS NULL)
    OR (
      attachment_media_type IN ('image/png', 'image/jpeg', 'application/pdf')
      AND attachment_data IS NOT NULL
      AND octet_length(attachment_data) <= 5242880
    )
  );
