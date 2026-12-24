//! 地图碑牌工具保存的常用条件：安装目录 `data\saved-conditions.json`，每条记录一行。

use crate::{common::write_file, engine::Result, i18n};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{fs, io::ErrorKind, path::PathBuf};
use uuid::Uuid;

const ITEMS: [&str; 2] = ["waystone", "tablet"];
const NAME_MAX: usize = 80;

/// 一条常用条件：换界石或碑牌的一组条件。`conditions` 是前端 `RegexConditions` 的原样。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedConditions {
    pub id: String,
    pub name: String,
    pub item: String,
    pub conditions: Value,
}

/// 保存时前端送来的内容；没有 `id` 的是新条目。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub item: String,
    pub conditions: Value,
}

pub struct File {
    path: PathBuf,
}

impl File {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    /// 读整张表。文件还不存在时是空表；读不懂时报错，不动文件。
    pub fn load(&self) -> Result<Vec<SavedConditions>> {
        match fs::read(&self.path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("常用条件无法读取: {e}")),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(e.to_string()),
        }
    }

    /// 新增一条，或者按 `id` 原位更新；写盘后返回整张表。名字在同一件物品内唯一。
    pub fn put(&self, input: SavedInput) -> Result<Vec<SavedConditions>> {
        let locale = i18n::current_locale();
        let name = checked_name(&input.name)?;
        if !ITEMS.contains(&input.item.as_str()) {
            return Err(i18n::err_saved_cond_unknown_item(locale).into());
        }
        if !input.conditions.is_object() {
            return Err(i18n::err_saved_cond_bad_format(locale).into());
        }
        let mut list = self.load()?;
        let entry = SavedConditions {
            id: input.id.filter(|id| !id.is_empty()).unwrap_or_else(|| Uuid::new_v4().to_string()),
            name,
            item: input.item,
            conditions: input.conditions,
        };
        if list.iter().any(|other| other.id != entry.id && other.item == entry.item && other.name == entry.name) {
            return Err(i18n::err_saved_cond_duplicate(locale).into());
        }
        match list.iter_mut().find(|other| other.id == entry.id) {
            Some(existing) => *existing = entry,
            None => list.push(entry),
        }
        self.write(&list)?;
        Ok(list)
    }

    /// 删除一条。没有这一条时什么都不写。
    pub fn remove(&self, id: &str) -> Result<Vec<SavedConditions>> {
        let mut list = self.load()?;
        let before = list.len();
        list.retain(|entry| entry.id != id);
        if list.len() != before {
            self.write(&list)?;
        }
        Ok(list)
    }

    /// 每条记录一行，增删条目时只有那一行在变；空表写成 `[]`。
    fn write(&self, list: &[SavedConditions]) -> Result<()> {
        let mut text = String::from("[");
        for (index, entry) in list.iter().enumerate() {
            text.push_str(if index == 0 { "\n" } else { ",\n" });
            text.push_str(&serde_json::to_string(entry).map_err(|e| e.to_string())?);
        }
        if !list.is_empty() {
            text.push('\n');
        }
        text.push(']');
        write_file(&self.path, text.as_bytes(), true)
    }
}

fn checked_name(raw: &str) -> Result<String> {
    let name = raw.trim();
    if name.is_empty() || name.chars().count() > NAME_MAX {
        return Err(i18n::err_saved_cond_name_len(i18n::current_locale(), NAME_MAX));
    }
    Ok(name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct Fixture {
        _dir: tempfile::TempDir,
        file: File,
        path: PathBuf,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("saved-conditions.json");
        Fixture { _dir: dir, file: File::new(path.clone()), path }
    }

    fn input(id: Option<&str>, name: &str, item: &str) -> SavedInput {
        SavedInput { id: id.map(str::to_owned), name: name.into(), item: item.into(), conditions: json!({"mode": "simple", "tier": [15, null]}) }
    }

    #[test]
    fn missing_file_is_an_empty_list() {
        let fixture = fixture();
        assert_eq!(fixture.file.load().unwrap(), Vec::new());
    }

    #[test]
    fn put_assigns_ids_and_writes_one_record_per_line() {
        let fixture = fixture();
        let first = fixture.file.put(input(None, "  T16 稀有  ", "waystone")).unwrap();
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].name, "T16 稀有");
        assert_eq!(first[0].conditions, json!({"mode": "simple", "tier": [15, null]}));
        let list = fixture.file.put(input(None, "辐照", "tablet")).unwrap();
        assert_eq!(list.len(), 2);
        assert_ne!(list[0].id, list[1].id);
        let text = fs::read_to_string(&fixture.path).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 4);
        assert_eq!(lines[0], "[");
        assert_eq!(lines[3], "]");
        assert!(lines[1].contains(r#""name":"T16 稀有""#));
        assert!(lines[2].contains(r#""item":"tablet""#));
        assert_eq!(fixture.file.load().unwrap(), list);
    }

    #[test]
    fn put_updates_in_place_and_keeps_the_order() {
        let store = fixture();
        let first = store.file.put(input(None, "甲", "waystone")).unwrap();
        store.file.put(input(None, "乙", "tablet")).unwrap();
        let list = store.file.put(input(Some(&first[0].id), "丙", "waystone")).unwrap();
        assert_eq!(list.iter().map(|entry| entry.name.as_str()).collect::<Vec<_>>(), ["丙", "乙"]);
        assert_eq!(list[0].id, first[0].id);
    }

    #[test]
    fn names_are_unique_within_an_item() {
        let store = fixture();
        let first = store.file.put(input(None, "甲", "waystone")).unwrap();
        // 另一件物品可以用同一个名字。
        let list = store.file.put(input(None, "甲", "tablet")).unwrap();
        assert_eq!(list.iter().map(|entry| entry.name.as_str()).collect::<Vec<_>>(), ["甲", "甲"]);
        assert_eq!(store.file.put(input(None, " 甲 ", "waystone")).unwrap_err(), "已经有同名的常用条件");
        // 同一条改回自己的名字不算重名。
        assert_eq!(store.file.put(input(Some(&first[0].id), " 甲 ", "waystone")).unwrap(), list);
        assert_eq!(store.file.load().unwrap(), list);
    }

    #[test]
    fn remove_writes_the_rest_and_leaves_a_missing_entry_alone() {
        let store = fixture();
        let list = store.file.put(input(None, "甲", "waystone")).unwrap();
        let id = list[0].id.clone();
        assert_eq!(store.file.remove("missing").unwrap(), list);
        let rest = store.file.remove(&id).unwrap();
        assert!(rest.is_empty());
        assert_eq!(fs::read_to_string(&store.path).unwrap(), "[]");
        let fresh = fixture();
        assert_eq!(fresh.file.remove("missing").unwrap(), Vec::new());
        assert!(!fresh.path.exists());
    }

    #[test]
    fn put_rejects_bad_input_without_writing() {
        let fixture = fixture();
        let base = fixture.file.put(input(None, "甲", "waystone")).unwrap();
        assert!(fixture.file.put(input(None, "   ", "waystone")).unwrap_err().contains("1–80"));
        let long = "长".repeat(81);
        assert!(fixture.file.put(input(None, &long, "waystone")).is_err());
        assert_eq!(fixture.file.put(input(None, "甲", "waystone")).unwrap_err(), "已经有同名的常用条件");
        assert_eq!(fixture.file.put(input(None, "乙", "relic")).unwrap_err(), "未知的物品");
        let mut broken = input(None, "乙", "waystone");
        broken.conditions = json!([]);
        assert_eq!(fixture.file.put(broken).unwrap_err(), "条件格式不对");
        assert_eq!(fixture.file.load().unwrap(), base);
    }

    #[test]
    fn corrupt_file_is_an_error_and_stays_untouched() {
        let fixture = fixture();
        fs::write(&fixture.path, "[{\"id\": \"1\"").unwrap();
        assert!(fixture.file.load().unwrap_err().starts_with("常用条件无法读取"));
        assert!(fixture.file.put(input(None, "甲", "waystone")).is_err());
        assert!(fixture.file.remove("1").is_err());
        assert_eq!(fs::read_to_string(&fixture.path).unwrap(), "[{\"id\": \"1\"");
    }
}
