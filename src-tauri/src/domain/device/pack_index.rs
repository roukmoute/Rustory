//! Read the index files of a device pack IN THE CLEAR back into the pack's
//! graph — the exact inverse of
//! [`transcode_pack`](super::pack_transcode::transcode_pack).
//!
//! A device pack is four index files and two asset trees: `ni` (the stages,
//! always in the clear), `li` (the option lists), `ri` / `si` (the names of
//! the pictures and of the sounds) and the media under `rf/` and `sf/`. A
//! tool that exports a pack "in the clear" writes those files unciphered;
//! this module turns them back into the community graph the rest of the
//! application reads (`story.json`: stage nodes, action nodes), so such an
//! archive is created as a story like any other pack archive.
//!
//! PURE: bytes in, a graph out. THE READER USES NO KEY: a pack whose tables
//! are ciphered — the copy of a pack as a device stores it — is reported as
//! [`DevicePackIndexIssue::Ciphered`] and read no further by this module.
//! The decipher of a pack held under the key every Lunii V1/V2 shares
//! happens above this reader, which is then called again on the deciphered
//! tables — see the pack archive reader.
//!
//! Everything `transcode_pack` writes is read back: the stage records (their
//! picture, their sound, their two transitions, their five control flags),
//! the option lists each transition enters and the entry it is entered on,
//! the pack version. Laid out again, the graph gives the same `ni` and the
//! same `li` whenever the option lists tile `li` without a gap — which is
//! how every writer of the format lays them.

use std::collections::BTreeMap;

use super::pack_transcode::{
    StudioActionNode, StudioControlSettings, StudioStageNode, StudioStoryPack, StudioTransition,
};

/// Offset of the fields this reader needs in the `ni` header.
const NI_MIN_HEADER_LEN: usize = 25;
/// Size of the stage record fields this reader needs.
const NI_STAGE_RECORD_FIELDS_LEN: usize = 44;
/// Size of one `ri` / `si` entry: `NNN\XXXXXXXX`.
const ASSET_ENTRY_LEN: usize = 12;
/// Ceiling on the stages of a pack this reader walks (anti-runaway: a
/// declared count is never trusted further than this).
pub const MAX_DEVICE_PACK_STAGES: usize = 65_536;

/// Why the index files of a device pack could not be read as a graph.
/// Closed set.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DevicePackIndexIssue {
    /// `ni` is not a node index: too short, a layout this reader does not
    /// know, or counts that do not fit the file.
    NodeIndex,
    /// An asset table is CIPHERED: the pack is the copy of a pack as a
    /// device stores it, not a pack in the clear. This reader decipher
    /// nothing: the caller may hold the key and call it again on the
    /// deciphered tables.
    Ciphered,
    /// The tables are in the clear but do not agree with the node index: a
    /// table shorter than its count, a malformed entry, a stage that uses
    /// an entry its table does not hold.
    Inconsistent,
}

/// Where one asset of a device pack lives: its numbered folder and its file
/// name, exactly as its `ri` / `si` entry spells them.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct DeviceAssetLocation {
    /// The numbered folder — three ASCII digits (`000`, `001`…).
    pub folder: String,
    /// The file name — eight ASCII letters or digits.
    pub name: String,
}

impl DeviceAssetLocation {
    /// The asset's path inside the pack, under the asset tree `tree`
    /// (`rf` for a picture, `sf` for a sound): `rf/000/005FEB36`.
    pub fn pack_path(&self, tree: &str) -> String {
        format!("{tree}/{}/{}", self.folder, self.name)
    }
}

/// One transition of a stage as the node index records it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct IndexTransition {
    /// First entry of the option list, in `li` entries.
    first: usize,
    /// Number of entries of the list.
    count: usize,
    /// The entry the list is entered on (`-1`: left to the device).
    selected: i32,
}

/// One stage as the node index records it.
#[derive(Debug, Clone, Copy)]
struct IndexStage {
    image: Option<usize>,
    audio: Option<usize>,
    ok: Option<IndexTransition>,
    home: Option<IndexTransition>,
    controls: StudioControlSettings,
}

/// The index files of a device pack, read: its stages, its option lists and
/// the location of every picture and sound.
#[derive(Debug, Clone)]
pub struct DevicePackIndex {
    /// The pack version the node index declares.
    pub pack_version: u16,
    /// The pictures, in index order (entry `i` of `ri`).
    pub images: Vec<DeviceAssetLocation>,
    /// The sounds, in index order (entry `i` of `si`).
    pub audios: Vec<DeviceAssetLocation>,
    stages: Vec<IndexStage>,
    /// `li`, as stage indices.
    option_lists: Vec<usize>,
}

/// Read the four index files of a device pack in the clear.
pub fn read_device_pack_index(
    ni: &[u8],
    li: &[u8],
    ri: &[u8],
    si: &[u8],
) -> Result<DevicePackIndex, DevicePackIndexIssue> {
    if ni.len() < NI_MIN_HEADER_LEN {
        return Err(DevicePackIndexIssue::NodeIndex);
    }
    let u16_at = |at: usize| u16::from_le_bytes([ni[at], ni[at + 1]]);
    let u32_at = |at: usize| u32::from_le_bytes([ni[at], ni[at + 1], ni[at + 2], ni[at + 3]]);
    let format_version = u16_at(0);
    let pack_version = u16_at(2);
    let list_offset = u32_at(4) as usize;
    let record_len = u32_at(8) as usize;
    let stage_count = u32_at(12) as usize;
    let image_count = u32_at(16) as usize;
    let audio_count = u32_at(20) as usize;
    // The one node index layout there is: format 1, records of at least the
    // 44 bytes read here, behind the header.
    if format_version != 1
        || record_len < NI_STAGE_RECORD_FIELDS_LEN
        || list_offset < NI_MIN_HEADER_LEN
        || stage_count == 0
        || stage_count > MAX_DEVICE_PACK_STAGES
    {
        return Err(DevicePackIndexIssue::NodeIndex);
    }
    let records_end = stage_count
        .checked_mul(record_len)
        .and_then(|records| records.checked_add(list_offset))
        .ok_or(DevicePackIndexIssue::NodeIndex)?;
    if records_end > ni.len() {
        return Err(DevicePackIndexIssue::NodeIndex);
    }

    // The asset tables first: a ciphered pack is told from them, before any
    // other of its files is weighed. A table is read for what it HOLDS: the
    // counts the node index declares are a floor, never the truth (see
    // `read_asset_table`).
    let images = read_asset_table(ri, image_count)?;
    let audios = read_asset_table(si, audio_count)?;

    let option_lists: Vec<usize> = li
        .chunks_exact(4)
        .map(|entry| i32::from_le_bytes([entry[0], entry[1], entry[2], entry[3]]))
        // An entry no transition enters may be padding: only the entries a
        // transition names are held to a stage index, below.
        .map(|entry| usize::try_from(entry).unwrap_or(usize::MAX))
        .collect();

    let mut stages = Vec::with_capacity(stage_count);
    for index in 0..stage_count {
        let at = list_offset + index * record_len;
        let field = |n: usize| {
            let start = at + n * 4;
            i32::from_le_bytes([ni[start], ni[start + 1], ni[start + 2], ni[start + 3]])
        };
        let flag = |n: usize| {
            let start = at + 32 + n * 2;
            i16::from_le_bytes([ni[start], ni[start + 1]]) != 0
        };
        let asset = |raw: i32, count: usize| -> Result<Option<usize>, DevicePackIndexIssue> {
            match usize::try_from(raw) {
                Err(_) if raw == -1 => Ok(None),
                Ok(index) if index < count => Ok(Some(index)),
                _ => Err(DevicePackIndexIssue::Inconsistent),
            }
        };
        let transition = |first: i32,
                          count: i32,
                          selected: i32|
         -> Result<Option<IndexTransition>, DevicePackIndexIssue> {
            if first == -1 {
                return Ok(None);
            }
            let (Ok(first), Ok(count)) = (usize::try_from(first), usize::try_from(count)) else {
                return Err(DevicePackIndexIssue::Inconsistent);
            };
            let end = first
                .checked_add(count)
                .ok_or(DevicePackIndexIssue::Inconsistent)?;
            // The list must be in `li`, every one of its entries a stage,
            // and the entry it is entered on one of its own (`-1` leaves
            // the choice to the device).
            if end > option_lists.len()
                || option_lists[first..end]
                    .iter()
                    .any(|&stage| stage >= stage_count)
                || selected < -1
                || (selected >= 0 && selected as usize >= count.max(1))
            {
                return Err(DevicePackIndexIssue::Inconsistent);
            }
            Ok(Some(IndexTransition {
                first,
                count,
                selected,
            }))
        };
        stages.push(IndexStage {
            // An asset is found by its rank in its table, as a device finds
            // it — against what the table holds, not the declared count.
            image: asset(field(0), images.len())?,
            audio: asset(field(1), audios.len())?,
            ok: transition(field(2), field(3), field(4))?,
            home: transition(field(5), field(6), field(7))?,
            controls: StudioControlSettings {
                wheel: flag(0),
                ok: flag(1),
                home: flag(2),
                pause: flag(3),
                autoplay: flag(4),
            },
        });
    }

    Ok(DevicePackIndex {
        pack_version,
        images,
        audios,
        stages,
        option_lists,
    })
}

/// Read the entries an asset table (`ri` or `si`) HOLDS: 12 bytes each,
/// `NNN\XXXXXXXX`.
///
/// The `declared` count of the node index is a floor: the table must hold
/// that many entries, every one of them well formed. It is not the truth —
/// a pack may declare fewer assets than its table lists and its stages
/// play (seen on a pack of the official catalog: 49 sounds declared, 50
/// listed, the last stage playing the fiftieth). A device finds an asset by
/// its rank in the table and never looks at that count; so every further
/// WHOLE entry in the clear is read too, up to the first bytes that are not
/// one — the padding (a short table is padded to a whole cipher block on a
/// device, and a tool that deciphers it keeps the padding).
fn read_asset_table(
    table: &[u8],
    declared: usize,
) -> Result<Vec<DeviceAssetLocation>, DevicePackIndexIssue> {
    let needed = declared
        .checked_mul(ASSET_ENTRY_LEN)
        .ok_or(DevicePackIndexIssue::Inconsistent)?;
    if table.len() < needed {
        return Err(DevicePackIndexIssue::Inconsistent);
    }
    let is_entry = |entry: &[u8]| {
        entry[..3].iter().all(u8::is_ascii_digit)
            && entry[3] == b'\\'
            && entry[4..].iter().all(u8::is_ascii_alphanumeric)
    };
    let mut assets = Vec::with_capacity(declared);
    for (index, entry) in table.chunks_exact(ASSET_ENTRY_LEN).enumerate() {
        if !is_entry(entry) {
            if index >= declared {
                // Past what the node index declares: the padding.
                break;
            }
            // A device ciphers the HEAD of a table: a table that does not
            // open on an entry in the clear is a ciphered one. A declared
            // entry further down that is not one is a table in the clear
            // that does not hold.
            return Err(if index == 0 {
                DevicePackIndexIssue::Ciphered
            } else {
                DevicePackIndexIssue::Inconsistent
            });
        }
        assets.push(DeviceAssetLocation {
            folder: String::from_utf8_lossy(&entry[..3]).into_owned(),
            name: String::from_utf8_lossy(&entry[4..]).into_owned(),
        });
    }
    Ok(assets)
}

impl DevicePackIndex {
    /// Number of stages of the pack.
    pub fn stage_count(&self) -> usize {
        self.stages.len()
    }

    /// The pack as a community graph whose entry stage is `pack_uuid`.
    ///
    /// Every stage keeps its place (a stage's index IS its identity on a
    /// device); the stages after the entry are named after the pack and
    /// their rank, the action nodes after the option list they stand for —
    /// one per distinct list, in `li` order, so the graph laid out again
    /// gives the same `li`. A picture or a sound is referenced by its path
    /// inside the pack (`rf/000/005FEB36`), which is where its bytes are.
    pub fn to_studio_pack(&self, pack_uuid: &str, night_mode_available: bool) -> StudioStoryPack {
        let stage_id = |index: usize| {
            if index == 0 {
                pack_uuid.to_string()
            } else {
                format!("{pack_uuid}-stage-{}", index + 1)
            }
        };
        let list_id = |first: usize, count: usize| format!("{pack_uuid}-options-{first}-{count}");

        // One action node per distinct option list, ordered as `li` is.
        let mut lists: BTreeMap<(usize, usize), ()> = BTreeMap::new();
        for stage in &self.stages {
            for transition in [stage.ok, stage.home].into_iter().flatten() {
                lists.insert((transition.first, transition.count), ());
            }
        }
        let action_nodes = lists
            .keys()
            .map(|&(first, count)| StudioActionNode {
                id: list_id(first, count),
                options: self.option_lists[first..first + count]
                    .iter()
                    .map(|&stage| stage_id(stage))
                    .collect(),
            })
            .collect();

        let transition = |transition: Option<IndexTransition>| {
            transition.map(|t| StudioTransition {
                action_node: list_id(t.first, t.count),
                option_index: t.selected,
            })
        };
        let stage_nodes = self
            .stages
            .iter()
            .enumerate()
            .map(|(index, stage)| StudioStageNode {
                uuid: stage_id(index),
                square_one: index == 0,
                image: stage.image.map(|i| self.images[i].pack_path("rf")),
                audio: stage.audio.map(|i| self.audios[i].pack_path("sf")),
                ok_transition: transition(stage.ok),
                home_transition: transition(stage.home),
                control_settings: stage.controls,
            })
            .collect();

        StudioStoryPack {
            version: self.pack_version,
            title: None,
            author: None,
            night_mode_available,
            stage_nodes,
            action_nodes,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::pack_transcode::transcode_pack;
    use super::*;

    const PACK: &str = "01a06ed9-2040-77c1-9e03-b8f429f4e954";

    fn controls(wheel: bool, ok: bool, home: bool, pause: bool, autoplay: bool) -> String {
        format!(
            r#"{{"wheel":{wheel},"ok":{ok},"home":{home},"pause":{pause},"autoplay":{autoplay}}}"#
        )
    }

    /// A menu-shaped pack: a cover, a question, two wheel entries and their
    /// two stories, every asset named the way a device names it.
    fn menu_pack() -> StudioStoryPack {
        let cover = controls(true, true, false, false, false);
        let question = controls(false, false, false, false, true);
        let entry = controls(true, true, true, false, false);
        let story = controls(false, false, true, true, true);
        let json = format!(
            r#"{{
            "version":3,"nightModeAvailable":false,
            "stageNodes":[
              {{"uuid":"{PACK}","squareOne":true,"image":"rf/000/AAAA0001","audio":"sf/000/BBBB0001",
                "okTransition":{{"actionNode":"q","optionIndex":0}},"homeTransition":null,"controlSettings":{cover}}},
              {{"uuid":"question","image":null,"audio":"sf/000/BBBB0002",
                "okTransition":{{"actionNode":"wheel","optionIndex":0}},"homeTransition":null,"controlSettings":{question}}},
              {{"uuid":"e1","image":"rf/000/AAAA0002","audio":"sf/000/BBBB0003",
                "okTransition":{{"actionNode":"s1","optionIndex":0}},"homeTransition":null,"controlSettings":{entry}}},
              {{"uuid":"e2","image":"rf/000/AAAA0003","audio":"sf/000/BBBB0004",
                "okTransition":{{"actionNode":"s2","optionIndex":0}},"homeTransition":null,"controlSettings":{entry}}},
              {{"uuid":"t1","image":null,"audio":"sf/000/BBBB0005",
                "okTransition":{{"actionNode":"wheel","optionIndex":0}},
                "homeTransition":{{"actionNode":"wheel","optionIndex":0}},"controlSettings":{story}}},
              {{"uuid":"t2","image":null,"audio":"sf/000/BBBB0006",
                "okTransition":{{"actionNode":"wheel","optionIndex":1}},
                "homeTransition":{{"actionNode":"wheel","optionIndex":1}},"controlSettings":{story}}}
            ],
            "actionNodes":[
              {{"id":"q","options":["question"]}},
              {{"id":"wheel","options":["e1","e2"]}},
              {{"id":"s1","options":["t1"]}},
              {{"id":"s2","options":["t2"]}}
            ]
        }}"#
        );
        serde_json::from_str(&json).expect("pack")
    }

    #[test]
    fn a_pack_laid_out_then_read_back_is_laid_out_as_the_same_files() {
        let written = transcode_pack(&menu_pack()).expect("transcode");
        let index = read_device_pack_index(&written.ni, &written.li, &written.ri, &written.si)
            .expect("read back");
        assert_eq!(index.pack_version, 3);
        assert_eq!(index.stage_count(), 6);
        assert_eq!(index.images.len(), 3);
        assert_eq!(index.audios.len(), 6);
        assert_eq!(index.images[0].pack_path("rf"), "rf/000/AAAA0001");

        // The graph read back, laid out again: the four index files, byte
        // for byte — the stages, their transitions, their controls, the
        // option lists and the name of every asset.
        let again = transcode_pack(&index.to_studio_pack(PACK, false)).expect("transcode again");
        assert_eq!(again.ni, written.ni);
        assert_eq!(again.li, written.li);
        assert_eq!(again.ri, written.ri);
        assert_eq!(again.si, written.si);
    }

    #[test]
    fn the_graph_read_back_names_its_entry_after_the_pack_and_keeps_every_choice() {
        let written = transcode_pack(&menu_pack()).expect("transcode");
        let index = read_device_pack_index(&written.ni, &written.li, &written.ri, &written.si)
            .expect("read back");
        let pack = index.to_studio_pack(PACK, true);
        assert!(pack.night_mode_available);
        assert_eq!(pack.stage_nodes[0].uuid, PACK);
        assert!(pack.stage_nodes[0].square_one);
        assert!(pack
            .stage_nodes
            .iter()
            .skip(1)
            .all(|stage| !stage.square_one));
        // One action node per distinct option list.
        assert_eq!(pack.action_nodes.len(), 4);
        let wheel = &pack.action_nodes[1];
        assert_eq!(
            wheel.options,
            vec![format!("{PACK}-stage-3"), format!("{PACK}-stage-4")]
        );
        // The second story returns to the wheel on ITS entry, home included.
        let second_story = &pack.stage_nodes[5];
        let ok = second_story.ok_transition.as_ref().expect("ok");
        let home = second_story.home_transition.as_ref().expect("home");
        assert_eq!(
            (ok.action_node.as_str(), ok.option_index),
            (wheel.id.as_str(), 1)
        );
        assert_eq!(
            (home.action_node.as_str(), home.option_index),
            (wheel.id.as_str(), 1)
        );
        // The question plays with every control off but the autoplay.
        let question = pack.stage_nodes[1].control_settings;
        assert!(question.autoplay && !question.pause && !question.home && !question.wheel);
        assert_eq!(pack.stage_nodes[1].image, None);
    }

    #[test]
    fn a_ciphered_table_is_named_for_what_it_is_and_read_no_further() {
        let written = transcode_pack(&menu_pack()).expect("transcode");
        // What a device holds: the head of each table ciphered. Any bytes
        // that are not an entry in the clear stand for it here — no cipher
        // is needed to tell a table is not in the clear.
        let scramble = |table: &[u8]| -> Vec<u8> {
            table
                .iter()
                .enumerate()
                .map(|(i, byte)| byte ^ (0xA5u8).wrapping_add(i as u8))
                .collect()
        };
        assert_eq!(
            read_device_pack_index(
                &written.ni,
                &written.li,
                &scramble(&written.ri),
                &written.si
            )
            .unwrap_err(),
            DevicePackIndexIssue::Ciphered
        );
        assert_eq!(
            read_device_pack_index(
                &written.ni,
                &written.li,
                &written.ri,
                &scramble(&written.si)
            )
            .unwrap_err(),
            DevicePackIndexIssue::Ciphered
        );
    }

    #[test]
    fn a_table_in_the_clear_that_does_not_hold_is_inconsistent() {
        let written = transcode_pack(&menu_pack()).expect("transcode");
        // A table shorter than the node index counts.
        assert_eq!(
            read_device_pack_index(&written.ni, &written.li, &written.ri[..24], &written.si)
                .unwrap_err(),
            DevicePackIndexIssue::Inconsistent
        );
        // An entry further down that is not one.
        let mut broken = written.si.clone();
        broken[12 + 3] = b'/';
        assert_eq!(
            read_device_pack_index(&written.ni, &written.li, &written.ri, &broken).unwrap_err(),
            DevicePackIndexIssue::Inconsistent
        );
        // An option list that names a stage the pack does not have.
        let mut wild = written.li.clone();
        wild[..4].copy_from_slice(&99i32.to_le_bytes());
        assert_eq!(
            read_device_pack_index(&written.ni, &wild, &written.ri, &written.si).unwrap_err(),
            DevicePackIndexIssue::Inconsistent
        );
        // A transition that runs past the end of `li`.
        assert_eq!(
            read_device_pack_index(&written.ni, &written.li[..8], &written.ri, &written.si)
                .unwrap_err(),
            DevicePackIndexIssue::Inconsistent
        );
    }

    /// `ni` with the picture and sound counts of its header set to these.
    fn declaring(ni: &[u8], images: u32, audios: u32) -> Vec<u8> {
        let mut ni = ni.to_vec();
        ni[16..20].copy_from_slice(&images.to_le_bytes());
        ni[20..24].copy_from_slice(&audios.to_le_bytes());
        ni
    }

    #[test]
    fn a_stage_may_use_an_entry_its_table_holds_past_the_declared_count() {
        let written = transcode_pack(&menu_pack()).expect("transcode");
        // The node index declares one sound and one picture fewer than the
        // tables list and the stages use — a count a device never reads.
        let shy = declaring(&written.ni, 2, 5);
        let index =
            read_device_pack_index(&shy, &written.li, &written.ri, &written.si).expect("read");
        assert_eq!(index.images.len(), 3);
        assert_eq!(index.audios.len(), 6);
        // The very same graph: laid out again, it gives the files of the
        // pack with its true counts. The last story still plays the sixth
        // sound, the second wheel entry still shows the third picture.
        let pack = index.to_studio_pack(PACK, false);
        let again = transcode_pack(&pack).expect("transcode again");
        assert_eq!(again.ni, written.ni);
        assert_eq!(again.li, written.li);
        assert_eq!(again.ri, written.ri);
        assert_eq!(again.si, written.si);
        assert_eq!(
            pack.stage_nodes[5].audio.as_deref(),
            Some("sf/000/BBBB0006")
        );
        assert_eq!(
            pack.stage_nodes[3].image.as_deref(),
            Some("rf/000/AAAA0003")
        );
    }

    #[test]
    fn the_entries_past_the_declared_count_end_at_the_padding() {
        let written = transcode_pack(&menu_pack()).expect("transcode");
        let shy = declaring(&written.ni, 3, 5);
        // The sixth sound is listed, then the table is padded.
        let mut si = written.si.clone();
        si.resize(si.len() + 16, 0);
        let index = read_device_pack_index(&shy, &written.li, &written.ri, &si).expect("read");
        assert_eq!(index.audios.len(), 6);
        // Bytes that are no entry are never read as one, even when entries
        // follow them: the table ends there.
        let mut gap = written.si[..5 * 12].to_vec();
        gap.extend_from_slice(&[0u8; 12]);
        gap.extend_from_slice(&written.si[5 * 12..]);
        assert_eq!(
            read_device_pack_index(&shy, &written.li, &written.ri, &gap).unwrap_err(),
            DevicePackIndexIssue::Inconsistent,
            "the stage that plays the sixth sound finds no sixth entry"
        );
    }

    #[test]
    fn a_stage_that_uses_an_entry_its_table_does_not_hold_is_inconsistent() {
        let written = transcode_pack(&menu_pack()).expect("transcode");
        let shy = declaring(&written.ni, 3, 5);
        // Five sounds declared, five listed, a stage that plays a sixth.
        assert_eq!(
            read_device_pack_index(&shy, &written.li, &written.ri, &written.si[..5 * 12])
                .unwrap_err(),
            DevicePackIndexIssue::Inconsistent
        );
        // The same with the table padded where the sixth entry would be.
        let mut padded = written.si[..5 * 12].to_vec();
        padded.resize(6 * 12 + 8, 0);
        assert_eq!(
            read_device_pack_index(&shy, &written.li, &written.ri, &padded).unwrap_err(),
            DevicePackIndexIssue::Inconsistent
        );
        // A picture, likewise.
        let two = declaring(&written.ni, 2, 6);
        assert_eq!(
            read_device_pack_index(&two, &written.li, &written.ri[..2 * 12], &written.si)
                .unwrap_err(),
            DevicePackIndexIssue::Inconsistent
        );
        // A count the table cannot hold is still refused: the declared
        // entries are a floor.
        let greedy = declaring(&written.ni, 3, 7);
        assert_eq!(
            read_device_pack_index(&greedy, &written.li, &written.ri, &written.si).unwrap_err(),
            DevicePackIndexIssue::Inconsistent
        );
    }

    #[test]
    fn a_table_whose_declared_count_is_zero_is_still_told_ciphered_or_read() {
        let written = transcode_pack(&menu_pack()).expect("transcode");
        // Nothing declared at all: the tables are read for what they hold.
        let silent = declaring(&written.ni, 0, 0);
        let index =
            read_device_pack_index(&silent, &written.li, &written.ri, &written.si).expect("read");
        assert_eq!((index.images.len(), index.audios.len()), (3, 6));
        // …and tables that hold nothing readable leave the stages without
        // the assets they use: inconsistent, never a made-up pack.
        let scrambled: Vec<u8> = written.si.iter().map(|byte| byte ^ 0x5A).collect();
        assert_eq!(
            read_device_pack_index(&silent, &written.li, &written.ri, &scrambled).unwrap_err(),
            DevicePackIndexIssue::Inconsistent
        );
    }

    #[test]
    fn a_file_that_is_not_a_node_index_is_refused_as_such() {
        let written = transcode_pack(&menu_pack()).expect("transcode");
        for ni in [
            &b"not a node index"[..],
            &written.ni[..600],
            &[0u8; 1024][..],
        ] {
            assert_eq!(
                read_device_pack_index(ni, &written.li, &written.ri, &written.si).unwrap_err(),
                DevicePackIndexIssue::NodeIndex
            );
        }
        // A stage count the file cannot hold.
        let mut lying = written.ni.clone();
        lying[12..16].copy_from_slice(&60_000u32.to_le_bytes());
        assert_eq!(
            read_device_pack_index(&lying, &written.li, &written.ri, &written.si).unwrap_err(),
            DevicePackIndexIssue::NodeIndex
        );
    }

    #[test]
    fn padding_after_the_tables_and_numbered_folders_are_read_as_they_are() {
        let written = transcode_pack(&menu_pack()).expect("transcode");
        // A short table is padded to a whole cipher block on a device, and
        // deciphered with its padding.
        let mut ri = written.ri.clone();
        ri.resize(48, 0);
        let mut li = written.li.clone();
        li.resize(32, 0);
        // A pack with more media than one folder holds numbers its folders.
        let mut si = written.si.clone();
        si[5 * 12..5 * 12 + 3].copy_from_slice(b"001");
        let index = read_device_pack_index(&written.ni, &li, &ri, &si).expect("read");
        assert_eq!(index.images.len(), 3);
        assert_eq!(index.audios[5].pack_path("sf"), "sf/001/BBBB0006");
        assert_eq!(index.audios[0].pack_path("sf"), "sf/000/BBBB0001");
    }

    #[test]
    fn an_entry_left_to_the_device_and_a_stage_without_media_are_kept() {
        let json = format!(
            r#"{{
            "version":1,"nightModeAvailable":false,
            "stageNodes":[
              {{"uuid":"{PACK}","squareOne":true,"image":null,"audio":null,
                "okTransition":{{"actionNode":"a","optionIndex":-1}},"homeTransition":null,
                "controlSettings":{}}},
              {{"uuid":"b","image":null,"audio":"sf/000/BBBB0001","okTransition":null,
                "homeTransition":null,"controlSettings":{}}}
            ],
            "actionNodes":[{{"id":"a","options":["b"]}}]
        }}"#,
            controls(true, true, false, false, false),
            controls(false, false, true, true, true)
        );
        let pack: StudioStoryPack = serde_json::from_str(&json).expect("pack");
        let written = transcode_pack(&pack).expect("transcode");
        let index = read_device_pack_index(&written.ni, &written.li, &written.ri, &written.si)
            .expect("read");
        let read = index.to_studio_pack(PACK, false);
        assert_eq!(read.stage_nodes[0].image, None);
        assert_eq!(read.stage_nodes[0].audio, None);
        assert_eq!(
            read.stage_nodes[0]
                .ok_transition
                .as_ref()
                .map(|t| t.option_index),
            Some(-1)
        );
        assert!(read.stage_nodes[1].ok_transition.is_none());
        assert_eq!(transcode_pack(&read).expect("again").ni, written.ni);
    }
}
