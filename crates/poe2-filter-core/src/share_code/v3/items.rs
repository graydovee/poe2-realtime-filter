//! Tree-DP category cover + symmetric delta-exception item-set codec for `POE2F3` and `POE2R1`.
//!
//! Preserves 100% of `(group_id, slot)` and `shareTree` minor-patch address stability while:
//! - Encoding the default 5 priced root categories (`currency`, `uniques`, `gameplay`, `runes`,
//!   `essences`, ~954 items) in 1 single byte (`0x01`).
//! - Solving exact minimum byte cost over `catalog.tree` so unchecking 1–20 items from broad
//!   categories encodes only the category mask/paths plus subtracted `(group, slot)` deltas.

use crate::{
    engine::Result,
    share_code::v2::positional::{
        items::{Address, Catalog, Node},
        wire::{invalid, put_uint, Reader},
    },
};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    ops::Range,
};

const MODE_EMPTY: u8 = 0x00;
const MODE_PRICED5_EXACT: u8 = 0x01;
const FLAG_DIFF: u8 = 0x02;
const FLAG_PRICED5_BASE: u8 = 0x04;
const FLAG_ROOT_MASK: u8 = 0x08;
const FLAG_SUB_PATHS: u8 = 0x10;
const FLAG_PLUS_ITEMS: u8 = 0x20;
const FLAG_MINUS_ITEMS: u8 = 0x40;

const PATH_MORE: u8 = 0x80;
const PATH_WIDE: u8 = 0x7e;

const GROUP_ALL: usize = 0;
const GROUP_EXCEPT: usize = 1;
const GROUP_RANGES: usize = 2;
const GROUP_SPARSE: usize = 3;

const PRICED_ROOTS: [usize; 5] = [6, 7, 8, 9, 10];

#[derive(Clone, PartialEq, Eq, Hash)]
pub(crate) enum EncodedSelection {
    Flat(Vec<Address>),
    Structured {
        categories: Vec<Vec<usize>>,
        plus: Vec<Address>,
        minus: Vec<Address>,
    },
}

pub(crate) struct DecodedItemSet<'a> {
    pub(crate) flat: Vec<&'a str>,
    pub(crate) category_paths: Vec<Vec<String>>,
    pub(crate) extra_items: Vec<&'a str>,
    pub(crate) excluded_items: Vec<&'a str>,
}

pub(crate) fn encode_selection(selection: &EncodedSelection, catalog: &Catalog) -> Result<Vec<u8>> {
    match selection {
        EncodedSelection::Flat(slots) => encode_item_set(slots, catalog),
        EncodedSelection::Structured {
            categories,
            plus,
            minus,
        } => {
            if categories.is_empty() && plus.is_empty() {
                return Ok(vec![MODE_EMPTY]);
            }
            let mut root_toggles = Vec::new();
            let mut sub_toggles = Vec::new();
            for path in categories {
                if path.len() == 1 && path[0] < 16 {
                    root_toggles.push(path[0]);
                } else {
                    sub_toggles.push(path.clone());
                }
            }
            root_toggles.sort_unstable();
            root_toggles.dedup();
            sub_toggles.sort();
            sub_toggles.dedup();

            let is_priced5_base = catalog.tree.children.len() >= 11
                && root_toggles.as_slice() == PRICED_ROOTS.as_slice();
            if is_priced5_base && sub_toggles.is_empty() && plus.is_empty() && minus.is_empty() {
                return Ok(vec![MODE_PRICED5_EXACT]);
            }

            let mut flags = FLAG_DIFF;
            if is_priced5_base {
                flags |= FLAG_PRICED5_BASE;
            } else if !root_toggles.is_empty() {
                flags |= FLAG_ROOT_MASK;
            }
            if !sub_toggles.is_empty() {
                flags |= FLAG_SUB_PATHS;
            }
            if !plus.is_empty() {
                flags |= FLAG_PLUS_ITEMS;
            }
            if !minus.is_empty() {
                flags |= FLAG_MINUS_ITEMS;
            }

            let mut out = vec![flags];
            if !is_priced5_base && !root_toggles.is_empty() {
                let mut mask = 0u16;
                for root in root_toggles {
                    mask |= 1u16 << root;
                }
                out.extend_from_slice(&mask.to_le_bytes());
            }
            if !sub_toggles.is_empty() {
                put_uint(&mut out, sub_toggles.len());
                for path in &sub_toggles {
                    write_sub_path(&mut out, path);
                }
            }
            if !plus.is_empty() {
                out.extend_from_slice(&encode_pairs(plus));
            }
            if !minus.is_empty() {
                out.extend_from_slice(&encode_pairs(minus));
            }
            Ok(out)
        }
    }
}

pub(crate) fn canonical_addresses(item_ids: &[String], catalog: &Catalog) -> Result<Vec<Address>> {
    let mut slots = Vec::with_capacity(item_ids.len());
    for id in item_ids {
        slots.push(catalog.address(id)?);
    }
    slots.sort_unstable();
    slots.dedup();
    Ok(slots)
}

pub(crate) fn encode_item_set(slots: &[Address], catalog: &Catalog) -> Result<Vec<u8>> {
    if slots.is_empty() {
        return Ok(vec![MODE_EMPTY]);
    }
    if is_exact_priced5(slots, catalog) {
        return Ok(vec![MODE_PRICED5_EXACT]);
    }

    let mut sel_by_group: BTreeMap<usize, BTreeSet<usize>> = BTreeMap::new();
    for &(group, slot) in slots {
        catalog.group(group)?;
        sel_by_group.entry(group).or_default().insert(slot);
    }

    let mut path_buf = Vec::new();
    let plan = solve_tree_dp(&catalog.tree, catalog, &sel_by_group, &mut path_buf, false)?;
    let mut plus = plan.plus;
    let minus = plan.minus;

    // Hidden group items (path == None) are never covered by visible category tree toggles.
    for group in &catalog.groups {
        if group.path.is_none() {
            if let Some(selected) = sel_by_group.get(&group.id) {
                for &slot in selected {
                    plus.push((group.id, slot));
                }
            }
        }
    }

    let mut root_toggles = Vec::new();
    let mut sub_toggles = Vec::new();
    for path in plan.toggles {
        if path.len() == 1 && path[0] < 16 {
            root_toggles.push(path[0]);
        } else {
            sub_toggles.push(path);
        }
    }
    root_toggles.sort_unstable();

    let is_priced5_base =
        catalog.tree.children.len() >= 11 && root_toggles.as_slice() == PRICED_ROOTS.as_slice();

    let mut flags = FLAG_DIFF;
    if is_priced5_base {
        flags |= FLAG_PRICED5_BASE;
    } else if !root_toggles.is_empty() {
        flags |= FLAG_ROOT_MASK;
    }
    if !sub_toggles.is_empty() {
        flags |= FLAG_SUB_PATHS;
    }
    if !plus.is_empty() {
        flags |= FLAG_PLUS_ITEMS;
    }
    if !minus.is_empty() {
        flags |= FLAG_MINUS_ITEMS;
    }

    let mut out = vec![flags];
    if !is_priced5_base && !root_toggles.is_empty() {
        let mut mask = 0u16;
        for root in root_toggles {
            mask |= 1u16 << root;
        }
        out.extend_from_slice(&mask.to_le_bytes());
    }
    if !sub_toggles.is_empty() {
        put_uint(&mut out, sub_toggles.len());
        for path in &sub_toggles {
            write_sub_path(&mut out, path);
        }
    }
    if !plus.is_empty() {
        out.extend_from_slice(&encode_pairs(&plus));
    }
    if !minus.is_empty() {
        out.extend_from_slice(&encode_pairs(&minus));
    }
    Ok(out)
}

pub(crate) fn decode_item_set_structured<'a>(
    reader: &mut Reader<'_>,
    catalog: &'a Catalog,
    cap: usize,
) -> Result<DecodedItemSet<'a>> {
    let flags = reader.take(1)?[0];
    if flags == MODE_EMPTY {
        return Ok(DecodedItemSet {
            flat: Vec::new(),
            category_paths: Vec::new(),
            extra_items: Vec::new(),
            excluded_items: Vec::new(),
        });
    }
    if flags == MODE_PRICED5_EXACT {
        if catalog.tree.children.len() < 11 {
            return Err(invalid());
        }
        let mut addresses = BTreeSet::new();
        let mut category_paths = Vec::with_capacity(PRICED_ROOTS.len());
        for root in PRICED_ROOTS {
            collect_active_addresses(&catalog.tree.children[root], catalog, &mut addresses)?;
            if let Ok(keys) = catalog.ordinal_path_to_keys(&[root]) {
                category_paths.push(keys);
            }
        }
        let flat = resolve_addresses(addresses, catalog, cap)?;
        return Ok(DecodedItemSet {
            flat,
            category_paths,
            extra_items: Vec::new(),
            excluded_items: Vec::new(),
        });
    }
    if flags & FLAG_DIFF == 0 || flags & 0x81 != 0 {
        return Err(invalid());
    }
    if (flags & FLAG_PRICED5_BASE != 0) && (flags & FLAG_ROOT_MASK != 0) {
        return Err(invalid());
    }

    let mut toggled_paths: HashSet<Vec<usize>> = HashSet::new();
    if flags & FLAG_PRICED5_BASE != 0 {
        if catalog.tree.children.len() < 11 {
            return Err(invalid());
        }
        for root in PRICED_ROOTS {
            toggled_paths.insert(vec![root]);
        }
    } else if flags & FLAG_ROOT_MASK != 0 {
        let mask_bytes = reader.take(2)?;
        let mask = u16::from_le_bytes([mask_bytes[0], mask_bytes[1]]);
        if mask == 0 {
            return Err(invalid());
        }
        for root in 0..16usize {
            if mask & (1u16 << root) != 0 {
                if root >= catalog.tree.children.len() {
                    return Err(format!(
                        "分享码包含未知的分类路径编号 {root}，请升级客户端"
                    ));
                }
                toggled_paths.insert(vec![root]);
            }
        }
    }

    if flags & FLAG_SUB_PATHS != 0 {
        let count = reader.uint()?;
        if count == 0 || count > 512 {
            return Err(invalid());
        }
        for _ in 0..count {
            let path = read_sub_path(reader, &catalog.tree)?;
            if !toggled_paths.insert(path) {
                return Err(invalid());
            }
        }
    }

    let plus = if flags & FLAG_PLUS_ITEMS != 0 {
        read_pairs(reader, catalog)?
    } else {
        BTreeSet::new()
    };
    let minus = if flags & FLAG_MINUS_ITEMS != 0 {
        read_pairs(reader, catalog)?
    } else {
        BTreeSet::new()
    };

    let mut selected = BTreeSet::new();
    let mut path_buf = Vec::new();
    apply_toggled_tree(
        &catalog.tree,
        catalog,
        &toggled_paths,
        &mut path_buf,
        false,
        &mut selected,
    )?;

    for &addr in &plus {
        selected.insert(addr);
    }
    for addr in &minus {
        selected.remove(addr);
    }

    let flat = resolve_addresses(selected, catalog, cap)?;
    let mut category_paths = Vec::new();
    if !toggled_paths.is_empty() {
        let mut ord_paths = Vec::new();
        let mut walk_buf = Vec::new();
        collect_effective_categories(
            &catalog.tree,
            &toggled_paths,
            &mut walk_buf,
            false,
            &mut ord_paths,
        );
        for ord_path in ord_paths {
            if let Ok(keys) = catalog.ordinal_path_to_keys(&ord_path) {
                category_paths.push(keys);
            }
        }
    }
    let extra_items = if category_paths.is_empty() {
        Vec::new()
    } else {
        resolve_addresses(plus, catalog, cap)?
    };
    let excluded_items = if category_paths.is_empty() {
        Vec::new()
    } else {
        resolve_addresses(minus, catalog, cap)?
    };

    Ok(DecodedItemSet {
        flat,
        category_paths,
        extra_items,
        excluded_items,
    })
}

fn collect_effective_categories(
    node: &Node,
    toggled: &HashSet<Vec<usize>>,
    path: &mut Vec<usize>,
    mut covered: bool,
    out: &mut Vec<Vec<usize>>,
) {
    if !path.is_empty() && toggled.contains(path.as_slice()) {
        covered = !covered;
    }
    if !path.is_empty() && covered && !has_toggled_descendant(path, toggled) {
        out.push(path.clone());
        return;
    }
    for (ordinal, child) in node.children.iter().enumerate() {
        path.push(ordinal);
        collect_effective_categories(child, toggled, path, covered, out);
        path.pop();
    }
}

fn has_toggled_descendant(prefix: &[usize], toggled: &HashSet<Vec<usize>>) -> bool {
    toggled
        .iter()
        .any(|p| p.len() > prefix.len() && p.starts_with(prefix))
}

fn resolve_addresses<'a>(
    addresses: BTreeSet<Address>,
    catalog: &'a Catalog,
    cap: usize,
) -> Result<Vec<&'a str>> {
    let mut seen = HashSet::with_capacity(addresses.len());
    let mut ids = Vec::with_capacity(addresses.len().min(cap));
    for (group_id, slot) in addresses {
        let group = catalog.group(group_id)?;
        let id = group.id_at(slot)?;
        if seen.insert(id) {
            if ids.len() >= cap {
                return Err(invalid());
            }
            ids.push(id);
        }
    }
    Ok(ids)
}

fn is_exact_priced5(slots: &[Address], catalog: &Catalog) -> bool {
    if catalog.tree.children.len() < 11 {
        return false;
    }
    let mut expected = BTreeSet::new();
    for root in PRICED_ROOTS {
        if collect_active_addresses(&catalog.tree.children[root], catalog, &mut expected).is_err() {
            return false;
        }
    }
    expected.len() == slots.len() && slots.iter().copied().eq(expected)
}

fn collect_active_addresses(
    node: &Node,
    catalog: &Catalog,
    out: &mut BTreeSet<Address>,
) -> Result<()> {
    if let Some(group_id) = node.group {
        let group = catalog.group(group_id)?;
        for &slot in &group.active_slots {
            out.insert((group.id, slot));
        }
    }
    for child in &node.children {
        collect_active_addresses(child, catalog, out)?;
    }
    Ok(())
}

fn apply_toggled_tree(
    node: &Node,
    catalog: &Catalog,
    toggled: &HashSet<Vec<usize>>,
    path: &mut Vec<usize>,
    mut covered: bool,
    selected: &mut BTreeSet<Address>,
) -> Result<()> {
    if !path.is_empty() && toggled.contains(path.as_slice()) {
        covered = !covered;
    }
    if covered {
        if let Some(group_id) = node.group {
            let group = catalog.group(group_id)?;
            for &slot in &group.active_slots {
                selected.insert((group.id, slot));
            }
        }
    }
    for (ordinal, child) in node.children.iter().enumerate() {
        path.push(ordinal);
        apply_toggled_tree(child, catalog, toggled, path, covered, selected)?;
        path.pop();
    }
    Ok(())
}

struct SubtreePlan {
    toggles: Vec<Vec<usize>>,
    plus: Vec<Address>,
    minus: Vec<Address>,
}

fn solve_tree_dp(
    node: &Node,
    catalog: &Catalog,
    sel_by_group: &BTreeMap<usize, BTreeSet<usize>>,
    path: &mut Vec<usize>,
    covered: bool,
) -> Result<SubtreePlan> {
    let opt_keep = build_subtree_state(node, catalog, sel_by_group, path, covered, false)?;
    if path.is_empty() || !node_has_active_items(node, catalog)? {
        return Ok(opt_keep);
    }
    let opt_toggle = build_subtree_state(node, catalog, sel_by_group, path, !covered, true)?;
    if estimate_plan_cost(&opt_toggle) < estimate_plan_cost(&opt_keep) {
        Ok(opt_toggle)
    } else {
        Ok(opt_keep)
    }
}

fn build_subtree_state(
    node: &Node,
    catalog: &Catalog,
    sel_by_group: &BTreeMap<usize, BTreeSet<usize>>,
    path: &mut Vec<usize>,
    effective_covered: bool,
    toggled_here: bool,
) -> Result<SubtreePlan> {
    let mut toggles = Vec::new();
    if toggled_here {
        toggles.push(path.clone());
    }
    let mut plus = Vec::new();
    let mut minus = Vec::new();

    if let Some(group_id) = node.group {
        let group = catalog.group(group_id)?;
        let active: BTreeSet<usize> = group.active_slots.iter().copied().collect();
        let empty = BTreeSet::new();
        let selected = sel_by_group.get(&group_id).unwrap_or(&empty);
        if !effective_covered {
            for &slot in selected {
                plus.push((group_id, slot));
            }
        } else {
            for &slot in active.difference(selected) {
                minus.push((group_id, slot));
            }
            for &slot in selected.difference(&active) {
                plus.push((group_id, slot));
            }
        }
    }

    for (ordinal, child) in node.children.iter().enumerate() {
        path.push(ordinal);
        let sub = solve_tree_dp(child, catalog, sel_by_group, path, effective_covered)?;
        path.pop();
        toggles.extend(sub.toggles);
        plus.extend(sub.plus);
        minus.extend(sub.minus);
    }

    Ok(SubtreePlan {
        toggles,
        plus,
        minus,
    })
}

fn node_has_active_items(node: &Node, catalog: &Catalog) -> Result<bool> {
    if let Some(id) = node.group {
        if !catalog.group(id)?.active_slots.is_empty() {
            return Ok(true);
        }
    }
    for child in &node.children {
        if node_has_active_items(child, catalog)? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn estimate_plan_cost(plan: &SubtreePlan) -> usize {
    let mut path_bytes = Vec::new();
    let mut has_root = false;
    let mut has_sub = false;
    for path in &plan.toggles {
        if path.len() == 1 && path[0] < 16 {
            has_root = true;
        } else {
            has_sub = true;
            write_sub_path(&mut path_bytes, path);
        }
    }
    let root_cost = usize::from(has_root) * 2;
    let sub_cost = usize::from(has_sub) + path_bytes.len();
    let plus_cost = if plan.plus.is_empty() {
        0
    } else {
        encode_pairs(&plan.plus).len()
    };
    let minus_cost = if plan.minus.is_empty() {
        0
    } else {
        encode_pairs(&plan.minus).len()
    };
    root_cost + sub_cost + plus_cost + minus_cost
}

fn write_sub_path(out: &mut Vec<u8>, path: &[usize]) {
    for (index, &ordinal) in path.iter().enumerate() {
        let more = if index + 1 < path.len() { PATH_MORE } else { 0 };
        let threshold = usize::from(PATH_WIDE);
        if ordinal < threshold {
            out.push(more | ordinal as u8);
        } else {
            out.push(more | PATH_WIDE);
            put_uint(out, ordinal - threshold);
        }
    }
}

fn read_sub_path(reader: &mut Reader<'_>, root: &Node) -> Result<Vec<usize>> {
    let mut node = root;
    let mut path = Vec::new();
    let mut byte = reader.take(1)?[0];
    loop {
        let low = byte & 0x7f;
        if low == 0x7f {
            return Err(invalid());
        }
        let ordinal = if low == PATH_WIDE {
            usize::from(PATH_WIDE)
                .checked_add(reader.uint()?)
                .ok_or_else(invalid)?
        } else {
            usize::from(low)
        };
        node = node
            .children
            .get(ordinal)
            .ok_or_else(|| format!("分享码包含未知的分类路径编号 {ordinal}，请升级客户端"))?;
        path.push(ordinal);
        if byte & PATH_MORE == 0 {
            return Ok(path);
        }
        if path.len() >= 16 {
            return Err(invalid());
        }
        byte = reader.take(1)?[0];
    }
}

fn encode_pairs(pairs: &[Address]) -> Vec<u8> {
    let mut by_group: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for &(group, slot) in pairs {
        by_group.entry(group).or_default().push(slot);
    }
    let mut out = Vec::new();
    put_uint(&mut out, by_group.len());
    let mut next_group = 0usize;
    for (group, mut slots) in by_group {
        slots.sort_unstable();
        slots.dedup();
        put_uint(&mut out, group - next_group);
        next_group = group + 1;
        encode_group_slots(&mut out, &slots);
    }
    out
}

fn read_pairs(reader: &mut Reader<'_>, catalog: &Catalog) -> Result<BTreeSet<Address>> {
    let group_count = reader.uint()?;
    if group_count == 0 || group_count > catalog.groups.len() {
        return Err(invalid());
    }
    let mut out = BTreeSet::new();
    let mut next_group = 0usize;
    for _ in 0..group_count {
        let group_id = reader.offset(next_group)?;
        let group = catalog.group(group_id)?;
        next_group = group_id + 1;
        for slot in decode_group_slots(reader, group.slots.len())? {
            group.check_upper(slot + 1)?;
            out.insert((group_id, slot));
        }
    }
    Ok(out)
}

fn encode_group_slots(out: &mut Vec<u8>, slots: &[usize]) {
    if slots.len() == 1 {
        put_uint(out, slots[0] << 1);
        return;
    }
    let upper = slots.last().copied().unwrap_or(0) + 1;
    let (mode, body) = if upper == slots.len() {
        let mut all = Vec::new();
        put_uint(&mut all, upper);
        (GROUP_ALL, all)
    } else {
        let ranges: Vec<Range<usize>> = slots
            .chunk_by(|&a, &b| a + 1 == b)
            .map(|run| run[0]..run[run.len() - 1] + 1)
            .collect();
        let mut range_bytes = Vec::new();
        put_uint(&mut range_bytes, ranges.len());
        let mut end = 0usize;
        for range in &ranges {
            put_uint(&mut range_bytes, range.start - end);
            put_uint(&mut range_bytes, range.len());
            end = range.end;
        }
        let mut sparse = Vec::new();
        write_delta_slots(&mut sparse, slots.len(), slots.iter().copied());
        let (mut best_mode, mut best_bytes) = if sparse.len() < range_bytes.len() {
            (GROUP_SPARSE, sparse)
        } else {
            (GROUP_RANGES, range_bytes)
        };
        let missing = upper - slots.len();
        if missing < best_bytes.len() {
            let mut except = Vec::new();
            put_uint(&mut except, upper);
            let mut start = 0usize;
            let omitted = ranges.iter().flat_map(|range| {
                let gap = start..range.start;
                start = range.end;
                gap
            });
            write_delta_slots(&mut except, missing, omitted);
            if except.len() <= best_bytes.len() {
                best_mode = GROUP_EXCEPT;
                best_bytes = except;
            }
        }
        (best_mode, best_bytes)
    };
    put_uint(out, (((body.len() << 2) | mode) << 1) | 1);
    out.extend_from_slice(&body);
}

fn write_delta_slots(out: &mut Vec<u8>, count: usize, slots: impl IntoIterator<Item = usize>) {
    put_uint(out, count);
    let mut next = 0usize;
    for slot in slots {
        put_uint(out, slot - next);
        next = slot + 1;
    }
}

fn decode_group_slots(reader: &mut Reader<'_>, max_slots: usize) -> Result<Vec<usize>> {
    let tag = reader.uint()?;
    if tag & 1 == 0 {
        let slot = tag >> 1;
        if slot >= max_slots {
            return Err(invalid());
        }
        return Ok(vec![slot]);
    }
    let inner_tag = tag >> 1;
    let mode = inner_tag & 3;
    let mut sub = Reader(reader.take(inner_tag >> 2)?);
    let mut slots = Vec::new();
    match mode {
        GROUP_ALL | GROUP_EXCEPT => {
            let upper = sub.uint()?;
            if upper == 0 || upper > max_slots {
                return Err(invalid());
            }
            let removed = if mode == GROUP_EXCEPT { sub.uint()? } else { 0 };
            if removed >= upper || (mode == GROUP_EXCEPT && removed == 0) {
                return Err(invalid());
            }
            let mut start = 0usize;
            for _ in 0..removed {
                let omitted = sub.offset(start)?;
                if omitted >= upper {
                    return Err(invalid());
                }
                slots.extend(start..omitted);
                start = omitted + 1;
            }
            slots.extend(start..upper);
        }
        GROUP_RANGES => {
            let ranges = sub.uint()?;
            if ranges == 0 || ranges > max_slots {
                return Err(invalid());
            }
            let mut end = 0usize;
            for _ in 0..ranges {
                let start = sub.offset(end)?;
                let count = sub.uint()?;
                if count == 0 {
                    return Err(invalid());
                }
                end = start.checked_add(count).ok_or_else(invalid)?;
                if end > max_slots {
                    return Err(invalid());
                }
                slots.extend(start..end);
            }
        }
        GROUP_SPARSE => {
            let count = sub.uint()?;
            if count == 0 || count > max_slots {
                return Err(invalid());
            }
            let mut start = 0usize;
            for _ in 0..count {
                let slot = sub.offset(start)?;
                if slot >= max_slots {
                    return Err(invalid());
                }
                slots.push(slot);
                start = slot + 1;
            }
        }
        _ => unreachable!(),
    }
    sub.finish()?;
    Ok(slots)
}
