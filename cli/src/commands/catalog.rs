use crate::io::{parse_locale, CliError, CliResult};
use clap::{Args, Subcommand};
use poe2_filter_core::engine;
use serde_json::{json, Value};

#[derive(Args)]
pub struct CatalogArgs {
    #[command(subcommand)]
    pub command: CatalogCommand,
}

#[derive(Subcommand)]
pub enum CatalogCommand {
    /// 列出物品分类树路径（用于规则的 categoryPaths）
    Categories {
        /// 返回名称语言：cn、tw 或 us
        #[arg(long, default_value = "cn")]
        locale: String,
    },
    /// 搜索物品目录并获取 itemId 与可计价状态
    Search {
        /// 按名称或英文名关键字搜索
        #[arg(long)]
        query: Option<String>,
        /// 按分类路径前缀过滤（如 currency、equipment/body-armour）
        #[arg(long)]
        category: Option<String>,
        /// 仅返回支持行情计价的物品
        #[arg(long)]
        priceable_only: bool,
        /// 最多返回条数（1–100）
        #[arg(long, default_value_t = 25)]
        limit: u32,
        /// 返回名称语言：cn、tw 或 us
        #[arg(long, default_value = "cn")]
        locale: String,
    },
}

pub fn run(args: CatalogArgs) -> CliResult<Value> {
    match args.command {
        CatalogCommand::Categories { locale } => {
            let locale = parse_locale(&locale)?;
            engine::call("catalogCategories", json!({ "locale": locale })).map_err(CliError::engine)
        }
        CatalogCommand::Search {
            query,
            category,
            priceable_only,
            limit,
            locale,
        } => {
            let locale = parse_locale(&locale)?;
            let mut payload = json!({
                "priceableOnly": priceable_only,
                "limit": limit,
                "locale": locale,
            });
            if let Some(q) = query {
                payload["query"] = Value::String(q);
            }
            if let Some(c) = category {
                payload["category"] = Value::String(c);
            }
            engine::call("catalogSearch", payload).map_err(CliError::engine)
        }
    }
}
