// Integration tests root — Cargo only auto-discovers `tests/*.rs`; this file
// wires up `tests/integration/*.rs` modules so they compile and run.
#[path = "integration/storage_init.rs"]
mod storage_init;

#[path = "integration/story_persistence.rs"]
mod story_persistence;

#[path = "integration/story_export.rs"]
mod story_export;

#[path = "integration/story_archive_export.rs"]
mod story_archive_export;

#[path = "integration/story_choice_send.rs"]
mod story_choice_send;

#[path = "integration/pack_asset_names.rs"]
mod pack_asset_names;

#[path = "integration/pack_archive_import.rs"]
mod pack_archive_import;

#[path = "integration/pack_batch_send.rs"]
mod pack_batch_send;

#[path = "integration/device_batch_delete.rs"]
mod device_batch_delete;

#[path = "integration/send_unchanged.rs"]
mod send_unchanged;

#[path = "integration/send_archive_file.rs"]
mod send_archive_file;

#[path = "integration/device_reorder_chain.rs"]
mod device_reorder_chain;

#[path = "integration/story_drafts_migration.rs"]
mod story_drafts_migration;

#[path = "integration/story_imports_migration.rs"]
mod story_imports_migration;

#[path = "integration/story_local_imports_migration.rs"]
mod story_local_imports_migration;

#[path = "integration/node_content_migration.rs"]
mod node_content_migration;

#[path = "integration/multi_node_structure_migration.rs"]
mod multi_node_structure_migration;

#[path = "integration/import_review_resolution_migration.rs"]
mod import_review_resolution_migration;

#[path = "integration/structured_folder_provenance_migration.rs"]
mod structured_folder_provenance_migration;

#[path = "integration/story_imports_source_family_migration.rs"]
mod story_imports_source_family_migration;

#[path = "integration/rss_provenance_migration.rs"]
mod rss_provenance_migration;

#[path = "integration/structured_folder_creation.rs"]
mod structured_folder_creation;

#[path = "integration/rss_creation.rs"]
mod rss_creation;

#[path = "integration/content_source_convergence.rs"]
mod content_source_convergence;

#[path = "integration/story_edit_scope.rs"]
mod story_edit_scope;

#[path = "integration/story_drafts_recovery.rs"]
mod story_drafts_recovery;

#[path = "integration/recovery_log.rs"]
mod recovery_log;

#[path = "integration/device_scan.rs"]
mod device_scan;

#[path = "integration/device_log.rs"]
mod device_log;

#[path = "integration/device_command.rs"]
mod device_command;

#[path = "integration/flam_support.rs"]
mod flam_support;

#[path = "integration/device_library.rs"]
mod device_library;

#[path = "integration/device_import.rs"]
mod device_import;

#[path = "integration/device_titles.rs"]
mod device_titles;

#[path = "integration/transfer_preview.rs"]
mod transfer_preview;

#[path = "integration/story_validation.rs"]
mod story_validation;

#[path = "integration/story_preparation.rs"]
mod story_preparation;

#[path = "integration/story_transfer.rs"]
mod story_transfer;

#[path = "integration/transfer_outcome.rs"]
mod transfer_outcome;

#[path = "integration/update_availability.rs"]
mod update_availability;

#[path = "integration/update_apply.rs"]
mod update_apply;
