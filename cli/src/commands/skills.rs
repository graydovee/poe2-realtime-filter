use crate::io::{write_atomic, CliError, CliResult};
use clap::{Args, Subcommand};
use serde_json::{json, Value};
use std::path::PathBuf;

const POERF_SKILL_NAME: &str = "poe2rf";
const POERF_SKILL_MD: &str = include_str!("../../../.agents/skills/poe2rf/SKILL.md");

const POERF_REFERENCES: &[(&str, &str)] = &[
    (
        "commands.md",
        include_str!("../../../.agents/skills/poe2rf/references/commands.md"),
    ),
    (
        "scheme-schema.md",
        include_str!("../../../.agents/skills/poe2rf/references/scheme-schema.md"),
    ),
    (
        "regex-trade-schema.md",
        include_str!("../../../.agents/skills/poe2rf/references/regex-trade-schema.md"),
    ),
];

#[derive(Args)]
pub struct SkillsArgs {
    #[command(subcommand)]
    pub command: SkillsCommand,
}

#[derive(Subcommand)]
pub enum SkillsCommand {
    /// 列出内嵌可用技能
    List,
    /// 输出指定技能的 SKILL.md 或参考文档全文
    Show {
        /// 技能名称（当前提供 poe2rf）
        name: String,
        /// 可选参考文档名（如 commands.md、scheme-schema.md、regex-trade-schema.md）
        #[arg(long = "ref")]
        reference: Option<String>,
    },
    /// 将内嵌技能及参考文档安装到目标 Agent 技能目录
    Install {
        /// 目标技能根目录（将在其下创建 <name>/SKILL.md 与 references/）
        #[arg(long)]
        target: PathBuf,
        /// 技能名称（默认 poe2rf）
        #[arg(long, default_value = POERF_SKILL_NAME)]
        name: String,
        /// 覆盖已存在的文件
        #[arg(long)]
        force: bool,
    },
}

fn find_skill(name: &str) -> CliResult<(&'static str, &'static str)> {
    if name == POERF_SKILL_NAME {
        Ok((POERF_SKILL_NAME, POERF_SKILL_MD))
    } else {
        Err(CliError::not_found(format!(
            "未知技能「{name}」，可用技能：{POERF_SKILL_NAME}"
        )))
    }
}

fn parse_description(markdown: &str) -> String {
    let mut in_frontmatter = false;
    let mut collecting_folded = false;
    let mut folded = Vec::new();
    for (idx, line) in markdown.lines().enumerate() {
        let trimmed = line.trim();
        if idx == 0 && trimmed == "---" {
            in_frontmatter = true;
            continue;
        }
        if !in_frontmatter {
            continue;
        }
        if trimmed == "---" {
            break;
        }
        if collecting_folded {
            if line.starts_with(' ') || line.starts_with('\t') {
                if !trimmed.is_empty() {
                    folded.push(trimmed);
                }
                continue;
            }
            break;
        }
        if let Some(rest) = trimmed.strip_prefix("description:") {
            let value = rest.trim();
            if matches!(value, ">-" | ">" | "|-" | "|") {
                collecting_folded = true;
            } else {
                return value.trim_matches('"').to_owned();
            }
        }
    }
    folded.join(" ")
}

pub fn run(args: SkillsArgs) -> CliResult<Value> {
    match args.command {
        SkillsCommand::List => Ok(json!({
            "skills": [
                {
                    "name": POERF_SKILL_NAME,
                    "description": parse_description(POERF_SKILL_MD),
                    "bytes": POERF_SKILL_MD.len(),
                    "references": POERF_REFERENCES.iter().map(|(name, _)| *name).collect::<Vec<_>>(),
                }
            ]
        })),
        SkillsCommand::Show { name, reference } => {
            let (skill_name, content) = find_skill(&name)?;
            if let Some(ref_name) = reference {
                let normalized = ref_name.strip_prefix("references/").unwrap_or(&ref_name);
                let (_, ref_content) = POERF_REFERENCES
                    .iter()
                    .find(|(file, _)| *file == normalized)
                    .ok_or_else(|| {
                        CliError::not_found(format!(
                            "未知参考文档「{ref_name}」，可用：{}",
                            POERF_REFERENCES
                                .iter()
                                .map(|(f, _)| *f)
                                .collect::<Vec<_>>()
                                .join("、")
                        ))
                    })?;
                return Ok(json!({
                    "name": skill_name,
                    "reference": normalized,
                    "content": ref_content,
                }));
            }
            Ok(json!({
                "name": skill_name,
                "content": content,
            }))
        }
        SkillsCommand::Install {
            target,
            name,
            force,
        } => {
            let (skill_name, content) = find_skill(&name)?;
            let skill_dir = target.join(skill_name);
            let mut plan: Vec<(PathBuf, &[u8])> = Vec::with_capacity(1 + POERF_REFERENCES.len());
            plan.push((skill_dir.join("SKILL.md"), content.as_bytes()));
            for (ref_name, ref_content) in POERF_REFERENCES {
                plan.push((
                    skill_dir.join("references").join(ref_name),
                    ref_content.as_bytes(),
                ));
            }
            let mut existed = false;
            for (dest, _) in &plan {
                if dest.exists() {
                    existed = true;
                    if !force {
                        return Err(CliError::validation(format!(
                            "目标文件「{}」已存在，如需覆盖请加 --force",
                            dest.display()
                        )));
                    }
                }
            }
            let mut installed_files = Vec::with_capacity(plan.len());
            for (dest, bytes) in &plan {
                write_atomic(dest, bytes, force)?;
                installed_files.push(dest.display().to_string());
            }
            Ok(json!({
                "name": skill_name,
                "path": skill_dir.join("SKILL.md").display().to_string(),
                "bytes": content.len(),
                "files": installed_files,
                "overwritten": existed,
            }))
        }
    }
}
