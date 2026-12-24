use crate::io::{
    parse_regex_item, parse_server, parse_trade_status, read_json_input, CliError, CliResult,
};
use clap::{ArgGroup, Args, Subcommand};
use poe2_filter_core::{
    engine,
    saved_conditions::{self, SavedInput},
};
use serde_json::{json, Value};
use std::path::PathBuf;

#[derive(Args)]
pub struct RegexArgs {
    #[command(subcommand)]
    pub command: RegexCommand,
}

#[derive(Subcommand)]
pub enum RegexCommand {
    /// 查询换界石或碑牌的固定属性与可用词缀
    Mods {
        /// 物品类型：waystone 或 tablet
        #[arg(long)]
        item: String,
        /// 按词缀 ID、简繁体文本或片段筛选
        #[arg(long)]
        query: Option<String>,
        /// 按词缀分组筛选
        #[arg(long)]
        domain: Option<String>,
        /// 按词缀类型筛选：prefix 或 suffix
        #[arg(long)]
        affix: Option<String>,
        /// 仅列出负面词缀
        #[arg(long)]
        negative: bool,
        /// 目标服务器：international（繁体）或 tencent（简体）
        #[arg(long, default_value = "international")]
        server: String,
        /// 覆盖显示语言：cn 或 tw
        #[arg(long)]
        locale: Option<String>,
        /// 最多返回条数（1–120）
        #[arg(long, default_value_t = 40)]
        limit: u32,
    },
    /// 根据固定条件与词缀条件生成仓库搜索正则（上限 250 字符）
    Build {
        /// 物品类型：waystone 或 tablet
        #[arg(long)]
        item: String,
        /// 条件 JSON（内联字符串、@file 或 -）
        #[arg(long)]
        conditions: String,
        /// 目标服务器：international 或 tencent
        #[arg(long, default_value = "international")]
        server: String,
        /// 可选赛季名，传入时同步生成集市搜索 URL
        #[arg(long)]
        league: Option<String>,
        /// 集市交易方式：securable、available、onlineleague、online 或 any
        #[arg(long, default_value = "securable")]
        status: String,
    },
    /// 管理已保存的常用条件
    Saved(SavedArgs),
}

#[derive(Args)]
pub struct SavedArgs {
    #[command(subcommand)]
    pub command: SavedCommand,
}

#[derive(Args)]
#[command(group(
    ArgGroup::new("location")
        .required(true)
        .args(["file", "store"])
))]
pub struct SavedLocation {
    /// 常用条件 JSON 文件路径
    #[arg(long)]
    pub file: Option<PathBuf>,
    /// 数据目录（读写该目录下的 saved-conditions.json）
    #[arg(long)]
    pub store: Option<PathBuf>,
}

impl SavedLocation {
    fn path(&self) -> PathBuf {
        match (&self.file, &self.store) {
            (Some(file), _) => file.clone(),
            (None, Some(store)) => store.join("saved-conditions.json"),
            (None, None) => unreachable!("clap ArgGroup enforces --file or --store"),
        }
    }
}

#[derive(Subcommand)]
pub enum SavedCommand {
    /// 列出已保存的常用条件
    List {
        #[command(flatten)]
        location: SavedLocation,
        /// 按物品类型过滤：waystone 或 tablet
        #[arg(long)]
        item: Option<String>,
    },
    /// 新增或按 ID 更新一条常用条件
    Save {
        #[command(flatten)]
        location: SavedLocation,
        /// 已有条目 ID（传入时原位更新）
        #[arg(long)]
        id: Option<String>,
        /// 常用条件名称（1–80 字符，同物品内唯一）
        #[arg(long)]
        name: String,
        /// 物品类型：waystone 或 tablet
        #[arg(long)]
        item: String,
        /// 条件 JSON（内联字符串、@file 或 -）
        #[arg(long)]
        conditions: String,
    },
    /// 按 ID 删除一条常用条件
    Remove {
        #[command(flatten)]
        location: SavedLocation,
        /// 要删除的常用条件 ID
        #[arg(long)]
        id: String,
    },
}

pub fn run(args: RegexArgs) -> CliResult<Value> {
    match args.command {
        RegexCommand::Mods {
            item,
            query,
            domain,
            affix,
            negative,
            server,
            locale,
            limit,
        } => {
            let item = parse_regex_item(&item)?;
            let server = parse_server(&server)?;
            let server_str = match server {
                poe2_filter_core::common::Server::International => "international",
                poe2_filter_core::common::Server::Tencent => "tencent",
            };
            let mut payload = json!({
                "item": item,
                "server": server_str,
                "limit": limit,
            });
            if let Some(q) = query {
                payload["query"] = Value::String(q);
            }
            if let Some(d) = domain {
                payload["domain"] = Value::String(d);
            }
            if let Some(a) = affix {
                let normalized = a.trim().to_ascii_lowercase();
                if normalized != "prefix" && normalized != "suffix" {
                    return Err(CliError::usage("affix 仅支持 prefix 或 suffix"));
                }
                payload["affix"] = Value::String(normalized);
            }
            if negative {
                payload["negative"] = Value::Bool(true);
            }
            if let Some(loc) = locale {
                let normalized = loc.trim().to_ascii_lowercase();
                if normalized != "cn" && normalized != "tw" {
                    return Err(CliError::usage("regex mods 的 locale 仅支持 cn 或 tw"));
                }
                payload["locale"] = Value::String(normalized);
            }
            engine::call("regexListMods", payload).map_err(CliError::engine)
        }
        RegexCommand::Build {
            item,
            conditions,
            server,
            league,
            status,
        } => {
            let item = parse_regex_item(&item)?;
            let server = parse_server(&server)?;
            let status = parse_trade_status(&status)?;
            let cond_value = read_json_input(&conditions)?;
            if !cond_value.is_object() {
                return Err(CliError::validation("conditions 必须是 JSON 对象"));
            }
            let server_str = match server {
                poe2_filter_core::common::Server::International => "international",
                poe2_filter_core::common::Server::Tencent => "tencent",
            };
            let mut payload = json!({
                "item": item,
                "server": server_str,
                "conditions": cond_value,
                "status": status,
            });
            if let Some(league) = league {
                payload["league"] = Value::String(league);
            }
            engine::call("regexBuild", payload).map_err(CliError::engine)
        }
        RegexCommand::Saved(saved) => run_saved(saved),
    }
}

fn run_saved(args: SavedArgs) -> CliResult<Value> {
    match args.command {
        SavedCommand::List { location, item } => {
            let path = location.path();
            let filter_item = item.as_deref().map(parse_regex_item).transpose()?;
            let file = saved_conditions::File::new(path.clone());
            let mut items = file.load().map_err(CliError::io)?;
            if let Some(expected) = filter_item {
                items.retain(|entry| entry.item == expected);
            }
            Ok(json!({
                "file": path.display().to_string(),
                "count": items.len(),
                "items": items,
            }))
        }
        SavedCommand::Save {
            location,
            id,
            name,
            item,
            conditions,
        } => {
            let path = location.path();
            let item = parse_regex_item(&item)?.to_owned();
            let cond_value = read_json_input(&conditions)?;
            let file = saved_conditions::File::new(path.clone());
            let existing_name = name.trim().to_owned();
            let items = file
                .put(SavedInput {
                    id: id.clone(),
                    name,
                    item: item.clone(),
                    conditions: cond_value,
                })
                .map_err(CliError::validation)?;
            let saved_entry = items.iter().find(|entry| {
                if let Some(explicit_id) = id.as_deref().filter(|s| !s.is_empty()) {
                    entry.id == explicit_id
                } else {
                    entry.item == item && entry.name == existing_name
                }
            });
            Ok(json!({
                "file": path.display().to_string(),
                "count": items.len(),
                "saved": saved_entry,
                "items": items,
            }))
        }
        SavedCommand::Remove { location, id } => {
            let path = location.path();
            let file = saved_conditions::File::new(path.clone());
            let before = file.load().map_err(CliError::io)?.len();
            let items = file.remove(&id).map_err(CliError::io)?;
            let removed = items.len() < before;
            Ok(json!({
                "file": path.display().to_string(),
                "id": id,
                "removed": removed,
                "count": items.len(),
                "items": items,
            }))
        }
    }
}
