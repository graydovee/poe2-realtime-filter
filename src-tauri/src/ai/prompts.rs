use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillInfo {
    pub name: &'static str,
    pub description: &'static str,
    pub body: &'static str,
}

const SYSTEM_PROMPT_TEMPLATE: &str = include_str!("skills/system-prompt.md");

/// 唯一技能源：直接内嵌仓库 `.agents/skills/*/SKILL.md`，内置助手与外部 Agent 共用同一套流程文档。
const RAW_SKILLS: [&str; 5] = [
    include_str!("../../../.agents/skills/poe2-filter-scheme/SKILL.md"),
    include_str!("../../../.agents/skills/poe2-base-overlay/SKILL.md"),
    include_str!("../../../.agents/skills/poe2-stash-regex/SKILL.md"),
    include_str!("../../../.agents/skills/poe2-market-pricing/SKILL.md"),
    include_str!("../../../.agents/skills/poe2-wiki-search/SKILL.md"),
];

/// 解析带 YAML frontmatter（`name` / `description`）的内嵌技能文档。
fn parse_skill(raw: &'static str) -> SkillInfo {
    let trimmed = raw.strip_prefix("---\r\n").or_else(|| raw.strip_prefix("---\n"));
    let Some(rest) = trimmed else {
        return SkillInfo {
            name: "unknown",
            description: "",
            body: raw.trim(),
        };
    };
    let (front, body) = rest
        .split_once("\r\n---\r\n")
        .or_else(|| rest.split_once("\n---\n"))
        .unwrap_or(("", rest));
    let mut name = "unknown";
    let mut description = "";
    for line in front.lines() {
        if let Some(value) = line.strip_prefix("name:") {
            name = value.trim().trim_matches('"');
        } else if let Some(value) = line.strip_prefix("description:") {
            description = value.trim().trim_matches('"');
        }
    }
    SkillInfo {
        name,
        description,
        body: body.trim(),
    }
}

pub fn all_skills() -> Vec<SkillInfo> {
    RAW_SKILLS.iter().map(|raw| parse_skill(raw)).collect()
}

pub fn read_skill(name: &str) -> Option<SkillInfo> {
    let needle = name.trim();
    all_skills().into_iter().find(|skill| skill.name == needle)
}

/// 组合核心系统提示词、Skill 索引、联网搜索状态和当前界面的实时上下文。
pub fn build_instructions_with_web(ui_context_summary: Option<&str>, web_search_note: Option<&str>) -> String {
    let index = all_skills()
        .into_iter()
        .map(|skill| format!("- `{}`：{}", skill.name, skill.description))
        .collect::<Vec<_>>()
        .join("\n");
    let mut prompt = SYSTEM_PROMPT_TEMPLATE.replace("{{SKILLS_INDEX}}", &index);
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

pub fn build_instructions(ui_context_summary: Option<&str>) -> String {
    build_instructions_with_web(ui_context_summary, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_all_embedded_skills_with_frontmatter() {
        let skills = all_skills();
        assert_eq!(skills.len(), 5);
        assert!(skills.iter().all(|s| !s.name.is_empty() && s.name != "unknown"));
        assert!(skills.iter().all(|s| !s.description.is_empty() && !s.body.is_empty()));
        assert!(read_skill("poe2-filter-scheme").is_some());
        assert!(read_skill("poe2-base-overlay").is_some());
        assert!(read_skill("poe2-stash-regex").is_some());
        assert!(read_skill("poe2-market-pricing").is_some());
        assert!(read_skill("poe2-wiki-search").is_some());
        assert!(read_skill("nonexistent").is_none());
    }

    #[test]
    fn builds_instructions_with_index_and_context() {
        let prompt = build_instructions(Some("视图：地图碑牌工具（换界石）"));
        assert!(prompt.contains("poe2-filter-scheme"));
        assert!(prompt.contains("poe2-stash-regex"));
        assert!(prompt.contains("poe2-wiki-search"));
        assert!(prompt.contains("视图：地图碑牌工具（换界石）"));
    }
}
