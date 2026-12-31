//! Device infrastructure layer.
//!
//! Owns the Lunii filesystem detection mechanism: enumerate mounted USB
//! Mass Storage volumes, look for the canonical marker set
//! (`.md` + `.pi` required, `.bt`/`.ri`/`.li` informational only —
//! V3 firmware 3.3.2 was observed without `.bt`), read bounded
//! payloads from those markers, and surface the result as a typed
//! [`DeviceScanReport`]. Domain classification (cohort, supported
//! operations) lives in `domain/device/profile.rs` and consumes these
//! reports.

pub mod asset_convert;
pub mod audio_transcode;
pub mod automount;
pub mod catalog_source;
pub mod cipher;
pub mod cipher_v1v2;
pub mod deleter;
pub(crate) mod flam_index;
pub mod library_reader;
pub mod lif;
pub mod pack_assembly;
pub mod pack_reader;
pub mod parser;
pub mod reorderer;
pub mod resample;
pub mod rss_source;
pub mod scanner;
pub mod system;
pub mod v3_pack_writer;
pub mod writer;

#[cfg(test)]
pub mod fixtures;
#[cfg(test)]
pub mod mock;

pub use asset_convert::{
    audio_is_device_ready, to_device_audio, to_device_image, AssetConvertError,
};
pub use automount::{
    looks_like_lunii_candidate, try_automount_lunii_candidates, MountAttempt, MountOutcome,
};
pub use catalog_source::{LuniiHttpCatalogSource, OfficialCatalogSource};
pub use cipher::{
    reverse_bytes_per_u32, v3_cipher_in_place, v3_decipher_in_place, v3_forge_bt, v3_story_key_iv,
    V3_CIPHER_REGION,
};
pub use cipher_v1v2::{
    v1_v2_cipher_in_place, v1_v2_ciphered_prefix_len, v1_v2_decipher_in_place, v1_v2_device_key,
    LUNII_V1_V2_GENERIC_KEY, V1_V2_CIPHER_REGION,
};
pub use deleter::{DeleteFailure, DeleteOutcome, DevicePackDeleter, SystemDevicePackDeleter};
pub use library_reader::{DeviceLibraryReader, SystemDeviceLibraryReader};
pub use pack_assembly::{
    assemble_v1v2_pack, assemble_v3_pack, v3_media_rel_path, AssembleError, AssembledFile,
    FlamPackAssembler, PackIdentity, V1V2PackAssembler, V3MediaKind, V3PackAssembler,
    NIGHT_MODE_MARKER,
};
pub use pack_reader::{AcquiredPack, DevicePackReader, SystemDevicePackReader};
pub use parser::{
    compute_device_identifier, compute_device_key, parse_metadata_version, MetadataParseError,
};
pub use reorderer::{
    DevicePackReorderer, ReorderFailure, ReorderOutcome, SystemDevicePackReorderer,
};
pub use rss_source::{HttpRssFeedSource, RssFeedSource, MAX_RSS_RESPONSE_BYTES};
pub use scanner::{CandidateFacts, DeviceCandidate, DeviceScanReport, DeviceScanner};
pub use system::{SystemDeviceScanner, EXTRA_MOUNT_ROOTS_ENV, SYSTEM_SCANNER_DEFAULT};
pub use v3_pack_writer::{
    pack_manifest, volume_free_space, DeviceV3PackWriter, SystemDeviceV3PackWriter,
};
pub use writer::{
    sweep_device_transfer_staging, DevicePackWriter, SystemDevicePackWriter, WriteFailure,
    WriteProgress,
};

#[cfg(test)]
pub use mock::{
    MockDeviceLibraryReader, MockDevicePackDeleter, MockDevicePackReader, MockDevicePackReorderer,
    MockDevicePackWriter, MockDeviceScanner, MockOfficialCatalogSource, MockRssFeedSource,
};
