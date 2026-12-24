use crate::io::{
    parse_regex_item, parse_server, parse_trade_status, read_json_input, server_name, CliError,
    CliResult,
};
use clap::{Args, Subcommand};
use poe2_filter_core::engine;
use serde_json::{json, Value};

#[derive(Args)]
pub struct TradeArgs {
    #[command(subcommand)]
    pub command: TradeCommand,
}

#[derive(Subcommand)]
pub enum TradeCommand {
    /// 生成官方集市搜索 URL、查询体 JSON 与 skipped 跳过报告（不抓取实时挂单）
    Link {
        /// 物品类型：waystone 或 tablet
        #[arg(long)]
        item: String,
        /// 条件 JSON（内联字符串、@file 或 -）
        #[arg(long)]
        conditions: String,
        /// 目标服务器：international 或 tencent
        #[arg(long)]
        server: String,
        /// 目标赛季 ID
        #[arg(long)]
        league: String,
        /// 交易方式：securable、available、onlineleague、online 或 any
        #[arg(long, default_value = "securable")]
        status: String,
    },
}

pub fn run(args: TradeArgs) -> CliResult<Value> {
    match args.command {
        TradeCommand::Link {
            item,
            conditions,
            server,
            league,
            status,
        } => {
            let item = parse_regex_item(&item)?;
            let server = parse_server(&server)?;
            let status = parse_trade_status(&status)?;
            let league = league.trim();
            if league.is_empty() {
                return Err(CliError::usage("league 不能为空"));
            }
            let cond_value = read_json_input(&conditions)?;
            if !cond_value.is_object() {
                return Err(CliError::validation("conditions 必须是 JSON 对象"));
            }
            engine::call(
                "tradeLink",
                json!({
                    "item": item,
                    "server": server_name(server),
                    "league": league,
                    "status": status,
                    "conditions": cond_value,
                }),
            )
            .map_err(CliError::engine)
        }
    }
}
