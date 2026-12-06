-- What a LIBRARY story was last written as on EACH device it was sent to by
-- the pack engine: the proof that sending it again would write the very same
-- pack, so an unchanged story is not sent twice.
--
-- `story_device_packs` keeps ONE row per story (the last send wins): enough
-- to name a pack's local story, not to say whether THIS device holds the
-- story as it is now — a story sent to a first device, changed, then sent to
-- a second one must still be sent to the first. Hence one row per story AND
-- device.
--
-- - `device_key`: SHA-256 (hex) of the device's metadata marker (`.md`). A
--   device's detection identifier follows its pack index and changes with
--   every pack added or removed; its metadata marker does not.
-- - `source_fingerprint`: SHA-256 (hex) of what the send was built FROM (the
--   pack's graph and the identity of each of its media), computed without
--   converting anything.
-- - `content_manifest`: SHA-256 (hex) of the paths and sizes of the files the
--   send WROTE, to check the device still holds them all.
--
-- Local only: never leaves the machine, cascades with the story.
CREATE TABLE story_device_sends (
  story_id           TEXT NOT NULL,
  device_key         TEXT NOT NULL,
  pack_uuid          TEXT NOT NULL,
  source_fingerprint TEXT NOT NULL,
  content_manifest   TEXT NOT NULL,
  sent_at            TEXT NOT NULL,
  PRIMARY KEY (story_id, device_key),
  FOREIGN KEY (story_id) REFERENCES stories(id) ON DELETE CASCADE,
  CHECK (length(device_key) = 64),
  CHECK (length(pack_uuid) = 36),
  CHECK (length(source_fingerprint) = 64),
  CHECK (length(content_manifest) = 64)
);
