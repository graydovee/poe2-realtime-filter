use crate::io::{write_atomic, CliError, CliResult};
use clap::{Args, Subcommand};
use serde_json::{json, Value};
use std::path::PathBuf;

const POERF_SKILL_NAME: &str = "poe2rf";
const POERF_SKILL_MD: &str = include_str!("../../../.agents/skills/poe2rf/SKILL.md");

#[derive(Args)]
pub struct SkillsArgs {
    #[command(subcommand)]
    pub command: SkillsCommand,
}

#[derive(Subcommand)]
pub enum SkillsCommand {
    /// 列出内嵌可用技能
    List,
    /// 输出指定技能的 SKILL.md 全文
    Show {
        /// 技能名称（当前提供 poe2rf）
        name: String,
    },
    /// 将内嵌技能安装到目标 Agent 技能目录
    Install {
        /// 目标技能根目录（将在其下创建 <name>/SKILL.md）
        #[arg(long)]
        target: PathBuf,
        /// 技能名称（默认 poe2rf）
        #[arg(long, default_value = POERF_SKILL_NAME)]
        name: String,
        /// 覆盖已存在的 SKILL.md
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
    for (idx, line) in markdown.lines().enumerate() {
        let trimmed = line.trim();
        if idx == 0 && trimmed == "---" {
            in_frontmatter = true;
            continue;
        }
        if in_frontmatter {
            if trimmed == "---" {
                break;
            }
            if let Some(rest) = trimmed.strip_prefix("description:") {
                return rest.trim().trim_matches('"').to_owned();
            }
        }
    }
    String::new()
}

pub fn run(args: SkillsArgs) -> CliResult<Value> {
    match args.command {
        SkillsCommand::List => Ok(json!({
            "skills": [
                {
                    "name": POERF_SKILL_NAME,
                    "description": parse_description(POERF_SKILL_MD),
                    "bytes": POERF_SKILL_MD.len(),
                }
            ]
        })),
        SkillsCommand::Show { name } => {
            let (skill_name, content) = find_skill(&name)?;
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
            let dest = target.join(skill_name).join("SKILL.md");
            let existed = dest.exists();
            if existed && !force {
                return Err(CliError::validation(format!(
                    "目标文件「{}」已存在，如需覆盖请加 --force",
                    dest.display()
                )));
            }
            write_atomic(&dest, content.as_bytes(), force)?;
            Ok(json!({
                "name": skill_name,
                "path": dest.display().to_string(),
                "bytes": content.len(),
                "overwritten": existed,
            }))
        }
    }
}
