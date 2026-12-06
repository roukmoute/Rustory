//! What a device ALREADY holds of the pack a send is about to write — looked
//! at before a single byte is written, so a story the device holds as it is
//! is never written again.
//!
//! The library skips a send at once when it remembers it (see
//! [`send_record`](super::send_record)). It does not always: the story went
//! to the device before sends were remembered, from another computer, or the
//! record was lost. The pack then has to be prepared — and what the device
//! holds is compared with it, cheapest proof first, so the device is read
//! back only when everything else already says "the same pack":
//!
//! 1. [`DeviceCopy::look`], before any media is read: the device lists the
//!    pack on its wheel, the files that need no media (`ni`, `bt`, `li`,
//!    `ri`, `si`, the night-mode marker) are BYTE FOR BYTE the ones about to
//!    be written, and a file is there for every media. Those files say
//!    everything of a pack but the bytes of its media: its graph, the device
//!    it is ciphered for, the name of each media.
//! 2. [`DeviceCopy::note_media`], for each media as soon as it is in device
//!    format: the device's file of that name has the same SIZE. Nothing is
//!    read from the device — its listing already told the sizes.
//! 3. [`DeviceCopy::compare_media`], once every media is ready and none
//!    differed so far: each media is read back from the device and compared
//!    BYTE FOR BYTE. This is the only step that costs a read of the pack,
//!    and it only runs for a pack that already passed the two others.
//!
//! The first difference settles it — the pack is written, as it always was —
//! and nothing more is read from the device. Without one, nothing is written:
//! the device holds the very bytes the send was about to write.
//!
//! Sizes and names alone would not do: a media edited in its middle keeps
//! its name and may keep its size, and the device would be called up to
//! date for good while it plays the old one.
//!
//! A file the pack does not name is ignored, as the device ignores it: it
//! never makes a pack "another pack", and rewriting everything to drop it
//! would be the very waste this avoids. The one exception is the night-mode
//! marker, which the device does read: a pack that has none must find none.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use crate::infrastructure::device::{
    pack_manifest, AssembledFile, DeviceV3PackWriter, NIGHT_MODE_MARKER,
};

/// What the device held of a pack that had to be written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CopyDifference {
    /// Nothing: the device does not list the pack, or has no readable
    /// folder for it.
    Absent,
    /// Another pack under the same identifier: another graph, the ciphering
    /// of another device, other media names, a marker in the way.
    Index,
    /// The same pack by its index files, with a media that is missing or is
    /// not the one about to be written.
    Media,
}

impl CopyDifference {
    /// Stable tag for the diagnostic stream.
    pub const fn diagnostic_tag(self) -> &'static str {
        match self {
            Self::Absent => "absent",
            Self::Index => "other_index",
            Self::Media => "other_media",
        }
    }
}

/// The comparison of a device's pack folder with the pack a send prepares.
/// See the module doc.
pub(crate) struct DeviceCopy<'a> {
    writer: &'a dyn DeviceV3PackWriter,
    mount_path: &'a Path,
    pack_uuid: &'a str,
    /// The files of the pack folder by their path without ASCII case (a FAT
    /// volume may spell a name in another case than it was written in): the
    /// spelling the volume gives, and the size.
    files: HashMap<String, (String, u64)>,
    /// The folder as listed, summed up ([`pack_manifest`]).
    manifest: String,
    /// Every media of the pack, by the key of its file.
    media: HashSet<String>,
    /// The media whose size was not looked at yet.
    unsized_media: HashSet<String>,
    /// Whether the bytes of every media were read back and found equal.
    compared: bool,
    /// `None` while every file compared so far is the one about to be
    /// written.
    difference: Option<CopyDifference>,
}

impl<'a> DeviceCopy<'a> {
    /// Look at what the device holds of the pack `pack_uuid` before any of
    /// its media is read: `index_files` are the files of the pack that need
    /// none, `media_paths` the path of each media in the pack folder.
    pub(crate) fn look(
        writer: &'a dyn DeviceV3PackWriter,
        mount_path: &'a Path,
        pack_uuid: &'a str,
        index_files: &[AssembledFile],
        media_paths: &[String],
    ) -> Self {
        let mut copy = Self {
            writer,
            mount_path,
            pack_uuid,
            files: HashMap::new(),
            manifest: String::new(),
            media: media_paths.iter().map(|path| key(path)).collect(),
            unsized_media: HashSet::new(),
            compared: false,
            difference: None,
        };
        let Some(listed) = writer.pack_files(mount_path, pack_uuid) else {
            copy.difference = Some(CopyDifference::Absent);
            return copy;
        };
        copy.manifest = pack_manifest(listed.iter().map(|(path, len)| (path.as_str(), *len)));
        let count = listed.len();
        copy.files = listed
            .into_iter()
            .map(|(path, len)| (key(&path), (path, len)))
            .collect();
        // Two files one name apart by its case: no volume a device mounts
        // holds that, and no file could then be told from the other.
        if copy.files.len() != count {
            copy.difference = Some(CopyDifference::Index);
            return copy;
        }

        // A night-mode marker the pack does not have — a file, or anything
        // under that name.
        let has_night_mode = index_files
            .iter()
            .any(|file| file.rel_path == NIGHT_MODE_MARKER);
        let marker_folder = format!("{NIGHT_MODE_MARKER}/");
        if !has_night_mode
            && copy
                .files
                .keys()
                .any(|path| path == NIGHT_MODE_MARKER || path.starts_with(&marker_folder))
        {
            copy.difference = Some(CopyDifference::Index);
            return copy;
        }
        if !index_files.iter().all(|file| copy.holds(file)) {
            copy.difference = Some(CopyDifference::Index);
            return copy;
        }
        // The index files name every media; the files must be there too.
        if !copy.media.iter().all(|path| copy.files.contains_key(path)) {
            copy.difference = Some(CopyDifference::Media);
            return copy;
        }
        copy.unsized_media = copy.media.clone();
        copy
    }

    /// Take note of one media, in the form it is about to be written: the
    /// device's file of that name must have its size. The size comes from
    /// the listing — nothing is read from the device.
    pub(crate) fn note_media(&mut self, file: &AssembledFile) {
        if self.difference.is_some() {
            return;
        }
        let path = key(&file.rel_path);
        let same_size = self
            .files
            .get(&path)
            .is_some_and(|(_, len)| *len == file.bytes.len() as u64);
        if same_size {
            self.unsized_media.remove(&path);
        } else {
            self.difference = Some(CopyDifference::Media);
        }
    }

    /// Whether no difference was found SO FAR: the pack may still turn out
    /// to be the one the device holds, and then needs no room there.
    pub(crate) fn may_be_same(&self) -> bool {
        self.difference.is_none()
    }

    /// Read every media back from the device and compare it, byte for byte,
    /// with the form it is about to be written in. `media` is every media
    /// of the pack; `on_compared` is told the bytes compared so far, after
    /// each media. Reads nothing once a difference is known — nor when a
    /// media of the pack never went through [`note_media`](Self::note_media).
    pub(crate) fn compare_media(&mut self, media: &[AssembledFile], on_compared: &dyn Fn(u64)) {
        if self.difference.is_some() {
            return;
        }
        if !self.unsized_media.is_empty() {
            self.difference = Some(CopyDifference::Media);
            return;
        }
        let mut uncompared = self.media.clone();
        let mut bytes_compared = 0u64;
        for file in media {
            if !self.holds(file) {
                self.difference = Some(CopyDifference::Media);
                return;
            }
            uncompared.remove(&key(&file.rel_path));
            bytes_compared += file.bytes.len() as u64;
            on_compared(bytes_compared);
        }
        // A media that was not handed over is not known to be the same.
        if uncompared.is_empty() {
            self.compared = true;
        } else {
            self.difference = Some(CopyDifference::Media);
        }
    }

    /// The verdict, once [`compare_media`](Self::compare_media) ran: the
    /// device holds the pack byte for byte as it is about to be written —
    /// `Ok`, with the manifest of its folder as it stands — or what it held
    /// instead. A pack whose media were never read back is not known to be
    /// the same.
    pub(crate) fn settle(self) -> Result<String, CopyDifference> {
        match self.difference {
            Some(difference) => Err(difference),
            None if !self.compared => Err(CopyDifference::Media),
            None => Ok(self.manifest),
        }
    }

    /// Whether the device's file of that name holds the bytes of `file`.
    fn holds(&self, file: &AssembledFile) -> bool {
        self.files
            .get(&key(&file.rel_path))
            .is_some_and(|(path, len)| {
                *len == file.bytes.len() as u64
                    && self.writer.pack_file_holds(
                        self.mount_path,
                        self.pack_uuid,
                        path,
                        &file.bytes,
                    )
            })
    }
}

/// The key a pack file is looked up by: its path without ASCII case.
fn key(rel_path: &str) -> String {
    rel_path.to_ascii_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::device::{LUNII_CONTENT_DIR, LUNII_DEVICE_ID_MARKER};
    use crate::domain::transfer::pack_uuid_bytes;
    use crate::infrastructure::device::SystemDeviceV3PackWriter;

    const UUID: &str = "93ff05bf-2c00-4bca-bef0-2b779838693b";
    const SHORT: &str = "9838693B";

    fn file(rel_path: &str, bytes: Vec<u8>) -> AssembledFile {
        AssembledFile {
            rel_path: rel_path.to_string(),
            bytes,
        }
    }

    /// Bytes that depend on `seed` and on their position.
    fn bytes(seed: u8, len: usize) -> Vec<u8> {
        (0..len)
            .map(|i| (i as u8).wrapping_mul(31).wrapping_add(seed))
            .collect()
    }

    fn index_files() -> Vec<AssembledFile> {
        vec![
            file("ni", bytes(1, 556)),
            file("bt", bytes(2, 32)),
            file("li", bytes(3, 16)),
            file("ri", bytes(4, 16)),
            file("si", bytes(5, 32)),
        ]
    }

    fn media_files() -> Vec<AssembledFile> {
        vec![
            file("rf/000/AAAA1234", bytes(6, 700)),
            file("sf/000/BBBB5678", bytes(7, 40_000)),
            file("sf/000/CCCC9ABC", bytes(8, 300)),
        ]
    }

    fn media_paths() -> Vec<String> {
        media_files()
            .into_iter()
            .map(|file| file.rel_path)
            .collect()
    }

    /// A volume that lists the pack and holds `files` in its folder.
    fn volume_holding(files: &[AssembledFile]) -> tempfile::TempDir {
        let volume = tempfile::tempdir().expect("volume");
        std::fs::write(
            volume.path().join(LUNII_DEVICE_ID_MARKER),
            pack_uuid_bytes(UUID).expect("uuid"),
        )
        .expect(".pi");
        let folder = volume.path().join(LUNII_CONTENT_DIR).join(SHORT);
        for file in files {
            let path = folder.join(&file.rel_path);
            std::fs::create_dir_all(path.parent().expect("parent")).expect("folders");
            std::fs::write(path, &file.bytes).expect("file");
        }
        volume
    }

    fn whole_pack() -> Vec<AssembledFile> {
        index_files().into_iter().chain(media_files()).collect()
    }

    /// The three steps a send takes, on `writer`.
    fn compared<'a>(
        writer: &'a dyn DeviceV3PackWriter,
        volume: &'a Path,
        index: &[AssembledFile],
        media: &[AssembledFile],
    ) -> DeviceCopy<'a> {
        let paths: Vec<String> = media.iter().map(|file| file.rel_path.clone()).collect();
        let mut copy = DeviceCopy::look(writer, volume, UUID, index, &paths);
        for file in media {
            copy.note_media(file);
        }
        if copy.may_be_same() {
            copy.compare_media(media, &|_| {});
        }
        copy
    }

    /// The verdict of a full comparison of the volume with the pack.
    fn verdict(
        volume: &Path,
        index: &[AssembledFile],
        media: &[AssembledFile],
    ) -> Result<String, CopyDifference> {
        compared(&SystemDeviceV3PackWriter, volume, index, media).settle()
    }

    fn pack_file(volume: &Path, rel_path: &str) -> std::path::PathBuf {
        volume.join(LUNII_CONTENT_DIR).join(SHORT).join(rel_path)
    }

    /// The real writer, remembering the files it was asked to read back.
    #[derive(Default)]
    struct Reading(std::sync::Mutex<Vec<String>>);
    impl Reading {
        fn read_back(&self) -> Vec<String> {
            self.0.lock().unwrap().clone()
        }
    }
    impl DeviceV3PackWriter for Reading {
        fn write_pack(
            &self,
            _: &Path,
            _: &str,
            _: &[AssembledFile],
            _: &dyn Fn(crate::infrastructure::device::WriteProgress),
        ) -> Result<(), crate::domain::transfer::TransferFailureCause> {
            unreachable!("a comparison never writes")
        }
        fn pack_files(&self, mount: &Path, uuid: &str) -> Option<Vec<(String, u64)>> {
            SystemDeviceV3PackWriter.pack_files(mount, uuid)
        }
        fn pack_file_holds(
            &self,
            mount: &Path,
            uuid: &str,
            rel_path: &str,
            expected: &[u8],
        ) -> bool {
            self.0.lock().unwrap().push(rel_path.to_string());
            SystemDeviceV3PackWriter.pack_file_holds(mount, uuid, rel_path, expected)
        }
    }

    #[test]
    fn a_device_that_holds_the_pack_byte_for_byte_is_found_to() {
        let volume = volume_holding(&whole_pack());
        let manifest = verdict(volume.path(), &index_files(), &media_files()).expect("the same");
        // The manifest is the one of the folder as it stands: what a later
        // look at the device compares it with.
        assert!(SystemDeviceV3PackWriter.holds_pack(volume.path(), UUID, &manifest));
    }

    #[test]
    fn every_file_of_the_pack_is_read_back_before_it_is_called_the_same() {
        let volume = volume_holding(&whole_pack());
        let writer = Reading::default();
        let copy = compared(&writer, volume.path(), &index_files(), &media_files());
        assert!(copy.settle().is_ok());
        // The five index files, then the three media.
        let mut read_back = writer.read_back();
        read_back.sort();
        let mut every_file: Vec<String> =
            whole_pack().into_iter().map(|file| file.rel_path).collect();
        every_file.sort();
        assert_eq!(read_back, every_file);
    }

    #[test]
    fn a_device_that_does_not_list_the_pack_holds_nothing_of_it() {
        let volume = volume_holding(&whole_pack());
        std::fs::write(volume.path().join(LUNII_DEVICE_ID_MARKER), b"").expect("delist");
        let copy = DeviceCopy::look(
            &SystemDeviceV3PackWriter,
            volume.path(),
            UUID,
            &index_files(),
            &media_paths(),
        );
        assert!(!copy.may_be_same());
        assert_eq!(copy.settle(), Err(CopyDifference::Absent));

        // Listed, but without a folder.
        let empty = tempfile::tempdir().expect("volume");
        std::fs::write(
            empty.path().join(LUNII_DEVICE_ID_MARKER),
            pack_uuid_bytes(UUID).expect("uuid"),
        )
        .expect(".pi");
        assert_eq!(
            verdict(empty.path(), &index_files(), &media_files()),
            Err(CopyDifference::Absent)
        );
    }

    #[test]
    fn an_index_file_that_is_not_the_one_about_to_be_written_is_another_pack() {
        // One byte of an index file, anywhere in it.
        for (name, at) in [("ni", 300), ("bt", 31), ("li", 0), ("ri", 15), ("si", 16)] {
            let volume = volume_holding(&whole_pack());
            let path = pack_file(volume.path(), name);
            let mut on_device = std::fs::read(&path).expect("read");
            on_device[at] ^= 0x01;
            std::fs::write(&path, on_device).expect("write");
            let copy = DeviceCopy::look(
                &SystemDeviceV3PackWriter,
                volume.path(),
                UUID,
                &index_files(),
                &media_paths(),
            );
            assert!(!copy.may_be_same(), "{name}");
            assert_eq!(copy.settle(), Err(CopyDifference::Index), "{name}");
        }
        // One that is missing, or of another size.
        let volume = volume_holding(&whole_pack());
        std::fs::remove_file(pack_file(volume.path(), "si")).expect("remove");
        assert_eq!(
            verdict(volume.path(), &index_files(), &media_files()),
            Err(CopyDifference::Index)
        );
        let volume = volume_holding(&whole_pack());
        std::fs::write(pack_file(volume.path(), "li"), bytes(3, 32)).expect("grow");
        assert_eq!(
            verdict(volume.path(), &index_files(), &media_files()),
            Err(CopyDifference::Index)
        );
    }

    #[test]
    fn the_night_mode_marker_must_be_there_exactly_when_the_pack_has_one() {
        // A marker the pack does not have: the device would offer a night
        // mode the story has none of.
        let volume = volume_holding(&whole_pack());
        std::fs::write(pack_file(volume.path(), NIGHT_MODE_MARKER), b"").expect("marker");
        assert_eq!(
            verdict(volume.path(), &index_files(), &media_files()),
            Err(CopyDifference::Index)
        );

        // A pack that has one finds it, or is another pack.
        let mut with_marker = index_files();
        with_marker.push(file(NIGHT_MODE_MARKER, Vec::new()));
        assert!(verdict(volume.path(), &with_marker, &media_files()).is_ok());
        std::fs::remove_file(pack_file(volume.path(), NIGHT_MODE_MARKER)).expect("remove");
        assert_eq!(
            verdict(volume.path(), &with_marker, &media_files()),
            Err(CopyDifference::Index)
        );

        // A FOLDER under the marker's name is in the way just as well —
        // for a pack without a night mode, and for one that needs the
        // marker to be a file.
        std::fs::create_dir(pack_file(volume.path(), NIGHT_MODE_MARKER)).expect("folder");
        std::fs::write(pack_file(volume.path(), "nm/x"), b"x").expect("a file in it");
        assert_eq!(
            verdict(volume.path(), &index_files(), &media_files()),
            Err(CopyDifference::Index)
        );
        assert_eq!(
            verdict(volume.path(), &with_marker, &media_files()),
            Err(CopyDifference::Index)
        );
    }

    #[test]
    fn a_media_that_is_missing_is_known_before_any_media_is_read() {
        let volume = volume_holding(&whole_pack());
        std::fs::remove_file(pack_file(volume.path(), "sf/000/CCCC9ABC")).expect("remove");
        let copy = DeviceCopy::look(
            &SystemDeviceV3PackWriter,
            volume.path(),
            UUID,
            &index_files(),
            &media_paths(),
        );
        assert!(!copy.may_be_same());
        assert_eq!(copy.settle(), Err(CopyDifference::Media));
    }

    #[test]
    fn a_media_of_another_size_is_known_without_reading_the_device() {
        let media = media_files();
        let volume = volume_holding(&whole_pack());
        let mut shorter = media[1].bytes.clone();
        shorter.pop();
        std::fs::write(pack_file(volume.path(), &media[1].rel_path), shorter).expect("write");

        let writer = Reading::default();
        let mut copy =
            DeviceCopy::look(&writer, volume.path(), UUID, &index_files(), &media_paths());
        // The index files and the names are the pack's.
        assert!(copy.may_be_same());
        let after_the_look = writer.read_back().len();
        copy.note_media(&media[0]);
        assert!(copy.may_be_same());
        copy.note_media(&media[1]);
        assert!(!copy.may_be_same(), "the size alone tells");
        copy.note_media(&media[2]);
        copy.compare_media(&media, &|_| {});
        assert_eq!(copy.settle(), Err(CopyDifference::Media));
        assert_eq!(
            writer.read_back().len(),
            after_the_look,
            "not a media was read back"
        );
    }

    #[test]
    fn a_media_one_byte_apart_is_another_media_wherever_the_byte_is() {
        let media = media_files();
        let big = &media[1];
        // The first byte, one in the middle, the last: a media edited in
        // its middle keeps its name, its size, its first and last bytes.
        for at in [0, big.bytes.len() / 2, big.bytes.len() - 1] {
            let volume = volume_holding(&whole_pack());
            let mut on_device = big.bytes.clone();
            on_device[at] ^= 0x01;
            std::fs::write(pack_file(volume.path(), &big.rel_path), on_device).expect("write");

            let mut copy = DeviceCopy::look(
                &SystemDeviceV3PackWriter,
                volume.path(),
                UUID,
                &index_files(),
                &media_paths(),
            );
            for file in &media {
                copy.note_media(file);
            }
            // Index files, names and sizes are the pack's: only the bytes
            // of the media tell.
            assert!(copy.may_be_same(), "byte {at}");
            copy.compare_media(&media, &|_| {});
            assert!(!copy.may_be_same(), "byte {at}");
            assert_eq!(copy.settle(), Err(CopyDifference::Media), "byte {at}");
        }
    }

    #[test]
    fn nothing_is_read_from_the_device_once_a_difference_is_known() {
        let media = media_files();
        let volume = volume_holding(&whole_pack());
        let path = pack_file(volume.path(), &media[0].rel_path);
        let mut on_device = std::fs::read(&path).expect("read");
        on_device[0] ^= 0x01;
        std::fs::write(&path, on_device).expect("write");

        let writer = Reading::default();
        let copy = compared(&writer, volume.path(), &index_files(), &media);
        assert_eq!(copy.settle(), Err(CopyDifference::Media));
        // The five index files, then the first media — and no other.
        let read_back = writer.read_back();
        assert_eq!(read_back.len(), 6, "{read_back:?}");
        assert_eq!(
            read_back.last().map(String::as_str),
            Some("rf/000/AAAA1234")
        );
    }

    #[test]
    fn the_bytes_compared_are_told_after_each_media() {
        let media = media_files();
        let volume = volume_holding(&whole_pack());
        let mut copy = DeviceCopy::look(
            &SystemDeviceV3PackWriter,
            volume.path(),
            UUID,
            &index_files(),
            &media_paths(),
        );
        for file in &media {
            copy.note_media(file);
        }
        let told = std::sync::Mutex::new(Vec::new());
        copy.compare_media(&media, &|bytes| told.lock().unwrap().push(bytes));
        assert_eq!(told.into_inner().unwrap(), vec![700, 40_700, 41_000]);
    }

    #[test]
    fn a_media_that_was_never_looked_at_is_not_known_to_be_the_same() {
        let volume = volume_holding(&whole_pack());
        let media = media_files();

        // Its size was never noted: nothing is read back, and nothing is
        // called the same.
        let writer = Reading::default();
        let mut copy =
            DeviceCopy::look(&writer, volume.path(), UUID, &index_files(), &media_paths());
        let after_the_look = writer.read_back().len();
        copy.note_media(&media[0]);
        copy.note_media(&media[1]);
        copy.compare_media(&media, &|_| {});
        assert_eq!(writer.read_back().len(), after_the_look);
        assert_eq!(copy.settle(), Err(CopyDifference::Media));

        // Its bytes were never handed over to be compared.
        let mut copy = DeviceCopy::look(
            &SystemDeviceV3PackWriter,
            volume.path(),
            UUID,
            &index_files(),
            &media_paths(),
        );
        for file in &media {
            copy.note_media(file);
        }
        copy.compare_media(&media[..2], &|_| {});
        assert_eq!(copy.settle(), Err(CopyDifference::Media));

        // The media were noted, never read back.
        let mut copy = DeviceCopy::look(
            &SystemDeviceV3PackWriter,
            volume.path(),
            UUID,
            &index_files(),
            &media_paths(),
        );
        for file in &media {
            copy.note_media(file);
        }
        assert!(copy.may_be_same());
        assert_eq!(copy.settle(), Err(CopyDifference::Media));
    }

    #[test]
    fn a_file_the_pack_does_not_name_is_ignored() {
        let volume = volume_holding(&whole_pack());
        std::fs::write(pack_file(volume.path(), "stray"), b"x").expect("stray");
        std::fs::write(pack_file(volume.path(), "rf/000/OLD00000"), b"old").expect("stray");
        std::fs::write(pack_file(volume.path(), "._ni"), b"companion").expect("companion");
        let manifest = verdict(volume.path(), &index_files(), &media_files()).expect("the same");
        // The manifest sums up the folder as it stands, strays included: it
        // is the one a later look at the device finds again.
        assert!(SystemDeviceV3PackWriter.holds_pack(volume.path(), UUID, &manifest));
    }

    #[test]
    fn a_name_the_volume_spells_in_another_case_is_the_same_file() {
        // What a FAT volume may do to a name: the pack's `ni` handed back
        // as `NI`, an asset in lowercase.
        let on_device: Vec<AssembledFile> = whole_pack()
            .into_iter()
            .map(|file| match file.rel_path.as_str() {
                "ni" => AssembledFile {
                    rel_path: "NI".into(),
                    ..file
                },
                "sf/000/BBBB5678" => AssembledFile {
                    rel_path: "SF/000/bbbb5678".into(),
                    ..file
                },
                _ => file,
            })
            .collect();
        let volume = volume_holding(&on_device);
        assert!(verdict(volume.path(), &index_files(), &media_files()).is_ok());
    }

    /// Only a volume that tells names apart by their case can hold both.
    #[cfg(target_os = "linux")]
    #[test]
    fn two_files_one_name_apart_by_its_case_are_no_pack_to_compare_with() {
        let volume = volume_holding(&whole_pack());
        std::fs::write(pack_file(volume.path(), "NI"), bytes(9, 556)).expect("a second ni");
        let copy = DeviceCopy::look(
            &SystemDeviceV3PackWriter,
            volume.path(),
            UUID,
            &index_files(),
            &media_paths(),
        );
        assert_eq!(copy.settle(), Err(CopyDifference::Index));
    }

    #[test]
    fn a_pack_without_media_is_settled_by_its_index_files() {
        let volume = volume_holding(&index_files());
        assert!(verdict(volume.path(), &index_files(), &[]).is_ok());
        let path = pack_file(volume.path(), "ni");
        let mut on_device = std::fs::read(&path).expect("read");
        on_device[0] ^= 0x01;
        std::fs::write(&path, on_device).expect("write");
        assert_eq!(
            verdict(volume.path(), &index_files(), &[]),
            Err(CopyDifference::Index)
        );
    }

    #[test]
    fn a_writer_that_cannot_look_never_finds_a_pack_there() {
        struct Blind;
        impl DeviceV3PackWriter for Blind {
            fn write_pack(
                &self,
                _: &Path,
                _: &str,
                _: &[AssembledFile],
                _: &dyn Fn(crate::infrastructure::device::WriteProgress),
            ) -> Result<(), crate::domain::transfer::TransferFailureCause> {
                Ok(())
            }
        }
        let volume = volume_holding(&whole_pack());
        let copy = compared(&Blind, volume.path(), &index_files(), &media_files());
        assert_eq!(copy.settle(), Err(CopyDifference::Absent));
    }
}
