use crate::{
    engine::Result,
    i18n::{self, UiLocale},
};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillInfo {
    pub name: String,
    pub description: String,
    pub body: String,
}

const SYSTEM_PROMPT_TEMPLATE: &str = include_str!("skills/system-prompt.md");

/// 技能目录：程序所在目录下的 `.agents/skills`。安装包把默认技能写在这里，放入新的技能子目录即可扩展。
pub fn skills_root() -> Result<PathBuf> {
    let installed = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join(".agents").join("skills")))
        .ok_or("无法确定程序所在目录")?;
    Ok(pick_skills_root(&installed))
}

fn pick_skills_root(installed: &Path) -> PathBuf {
    if installed.is_dir() {
        return installed.to_path_buf();
    }
    // 调试构建运行的是 target 目录里的程序，那里没有安装包写入的技能，用仓库里的同一目录。
    #[cfg(debug_assertions)]
    {
        let repository = Path::new(env!("CARGO_MANIFEST_DIR")).join("../.agents/skills");
        if repository.is_dir() {
            return repository;
        }
    }
    installed.to_path_buf()
}

/// 解析技能文档：开头是 `name` / `description` 两项 frontmatter，其后是正文。没有名称的文档不算技能。
fn parse_skill(raw: &str) -> Option<SkillInfo> {
    let rest = raw.strip_prefix("---\r\n").or_else(|| raw.strip_prefix("---\n"))?;
    let (front, body) = rest
        .split_once("\r\n---\r\n")
        .or_else(|| rest.split_once("\n---\n"))?;
    let mut name = String::new();
    let mut description = String::new();
    for line in front.lines() {
        if let Some(value) = line.strip_prefix("name:") {
            name = value.trim().trim_matches('"').to_owned();
        } else if let Some(value) = line.strip_prefix("description:") {
            description = value.trim().trim_matches('"').to_owned();
        }
    }
    if name.is_empty() {
        return None;
    }
    Some(SkillInfo {
        name,
        description,
        body: body.trim().to_owned(),
    })
}

/// 读取技能目录下每个一级子目录里的 `SKILL.md`，按技能名称排序；目录不存在时没有技能。
pub fn all_skills(root: &Path) -> Vec<SkillInfo> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut skills: Vec<SkillInfo> = entries
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .filter_map(|entry| {
            let raw = fs::read_to_string(entry.path().join("SKILL.md")).ok()?;
            parse_skill(&raw)
        })
        .collect();
    skills.sort_by(|a, b| a.name.cmp(&b.name));
    skills
}

pub fn read_skill(root: &Path, name: &str) -> Option<SkillInfo> {
    let needle = name.trim();
    all_skills(root).into_iter().find(|skill| skill.name == needle)
}

/// 组合核心系统提示词、技能索引、联网搜索状态和当前界面的实时上下文。
pub fn build_instructions_for_locale(
    skills_root: &Path,
    locale: UiLocale,
    ui_context_summary: Option<&str>,
    web_search_note: Option<&str>,
) -> String {
    let skills = all_skills(skills_root);
    let index = if skills.is_empty() {
        format!("- （技能目录 `{}` 里没有技能）", skills_root.display())
    } else {
        skills
            .into_iter()
            .map(|skill| format!("- `{}`：{}", skill.name, skill.description))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let mut prompt = SYSTEM_PROMPT_TEMPLATE
        .replace("{{LANGUAGE_DIRECTIVE}}", i18n::prompt_language_directive(locale))
        .replace("{{SKILLS_INDEX}}", &index);
    if let Some(note) = web_search_note.filter(|text| !text.trim().is_empty()) {
        prompt.push_str("\n\n## 联网搜索状态\n\n");
        prompt.push_str(note.trim());
    }
    if let Some(context) = ui_context_summary.filter(|text| !text.trim().is_empty()) {
        prompt.push_str("\n\n## 当前界面上下文\n\n");
        prompt.push_str(context.trim());
    }
    prompt
}

pub fn build_instructions_with_web(
    skills_root: &Path,
    ui_context_summary: Option<&str>,
    web_search_note: Option<&str>,
) -> String {
    build_instructions_for_locale(
        skills_root,
        i18n::current_locale(),
        ui_context_summary,
        web_search_note,
    )
}

pub fn build_instructions(ui_context_summary: Option<&str>) -> String {
    let root = skills_root().unwrap_or_default();
    build_instructions_with_web(&root, ui_context_summary, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_skill(root: &Path, name: &str, body: &str) {
        let dir = root.join(name);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("SKILL.md"), format!("---\r\nname: {name}\r\ndescription: {name} 的说明\r\n---\r\n# {name}\r\n\r\n{body}\r\n")).unwrap();
    }

    #[test]
    fn loads_skills_from_subdirectories_in_name_order() {
        let root = tempfile::tempdir().unwrap();
        write_skill(root.path(), "zeta-skill", "后面的技能");
        write_skill(root.path(), "alpha-skill", "前面的技能 **正文**");
        fs::create_dir_all(root.path().join("broken")).unwrap();
        fs::write(root.path().join("broken").join("SKILL.md"), "# 没有 frontmatter 的文档").unwrap();
        fs::write(root.path().join("loose.md"), "---\nname: loose\n---\n散落的文档不是技能").unwrap();

        let skills = all_skills(root.path());
        assert_eq!(skills.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["alpha-skill", "zeta-skill"]);
        assert_eq!(skills[0].description, "alpha-skill 的说明");
        assert!(skills[0].body.starts_with("# alpha-skill") && skills[0].body.ends_with("前面的技能 **正文**"));
        assert!(read_skill(root.path(), " alpha-skill ").is_some());
        assert!(read_skill(root.path(), "broken").is_none());
        assert!(read_skill(root.path(), "loose").is_none());
        assert!(all_skills(&root.path().join("missing")).is_empty());
    }

    #[test]
    fn builds_instructions_with_index_and_context() {
        let root = tempfile::tempdir().unwrap();
        write_skill(root.path(), "poe2-filter-scheme", "方案流程");
        write_skill(root.path(), "poe2-trade-search", "集市流程");

        let prompt = build_instructions_with_web(root.path(), Some("视图：地图碑牌工具（换界石）"), None);
        assert!(prompt.contains("- `poe2-filter-scheme`：poe2-filter-scheme 的说明"));
        assert!(prompt.contains("- `poe2-trade-search`：poe2-trade-search 的说明"));
        assert!(!prompt.contains("{{SKILLS_INDEX}}"));
        assert!(prompt.contains("视图：地图碑牌工具（换界石）"));

        let empty = tempfile::tempdir().unwrap();
        let prompt = build_instructions_with_web(empty.path(), None, None);
        assert!(prompt.contains("里没有技能"));
    }

    #[test]
    fn injects_reply_language_directive_for_each_locale() {
        let root = tempfile::tempdir().unwrap();
        let cn = build_instructions_for_locale(root.path(), UiLocale::ZhCn, None, None);
        let tw = build_instructions_for_locale(root.path(), UiLocale::ZhTw, None, None);
        let en = build_instructions_for_locale(root.path(), UiLocale::EnUs, None, None);
        assert!(!cn.contains("{{LANGUAGE_DIRECTIVE}}"));
        assert!(cn.contains("简体中文"));
        assert!(tw.contains("繁體中文"));
        assert!(en.contains("Always reply in English"));
    }

    #[test]
    fn picks_the_installed_directory_and_the_repository_copy_in_debug_builds() {
        let dir = tempfile::tempdir().unwrap();
        let installed = dir.path().join(".agents").join("skills");
        let repository = Path::new(env!("CARGO_MANIFEST_DIR")).join("../.agents/skills");
        assert_eq!(pick_skills_root(&installed), repository);
        fs::create_dir_all(&installed).unwrap();
        assert_eq!(pick_skills_root(&installed), installed);
    }
}
