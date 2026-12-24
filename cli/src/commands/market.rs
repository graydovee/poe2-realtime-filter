use crate::io::{
    parse_locale, parse_server, parse_string_list, read_json_path, resolve_cache_dir, server_name,
    write_json_file, CliError, CliResult,
};
use clap::{Args, Subcommand};
use poe2_filter_core::{engine, market::Market};
use serde_json::{json, Value};
use std::path::PathBuf;

#[derive(Args)]
pub struct MarketArgs {
    #[command(subcommand)]
    pub command: MarketCommand,
}

#[derive(Subcommand)]
pub enum MarketCommand {
    /// 查询国际服（poe.ninja）或腾讯服（poecurrency.top）可用赛季列表
    Leagues {
        /// 目标服务器：international 或 tencent
        #[arg(long, default_value = "international")]
        server: String,
        /// 本地行情缓存目录
        #[arg(long)]
        cache_dir: Option<PathBuf>,
        /// 读取官方集市赛季表而非行情源赛季表
        #[arg(long)]
        trade: bool,
        /// 仅读取本地缓存，不发起网络请求
        #[arg(long)]
        cached: bool,
    },
    /// 拉取最新公开行情并写入本地快照缓存
    Refresh {
        /// 目标服务器：international 或 tencent
        #[arg(long, default_value = "international")]
        server: String,
        /// 目标赛季 ID；省略时使用当前默认赛季
        #[arg(long)]
        league: Option<String>,
        /// 快照有效时长基准（分钟，默认 60）
        #[arg(long, default_value_t = 60)]
        minutes: u32,
        /// 本地行情缓存目录
        #[arg(long)]
        cache_dir: Option<PathBuf>,
        /// 将行情快照写入指定 JSON 文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// 查询快照中的通货汇率与物品单件价格
    Query {
        /// 行情快照 JSON 文件路径（可用 - 从标准输入读取）
        #[arg(long)]
        snapshot: Option<String>,
        /// 未提供 --snapshot 时，从缓存目录读取的目标服务器
        #[arg(long, default_value = "international")]
        server: String,
        /// 未提供 --snapshot 时，从缓存目录读取的目标赛季
        #[arg(long)]
        league: Option<String>,
        /// 本地行情缓存目录
        #[arg(long)]
        cache_dir: Option<PathBuf>,
        /// 按物品名关键字检索
        #[arg(long)]
        query: Option<String>,
        /// 指定物品 ID 列表（逗号分隔、JSON 数组、@file 或 -）
        #[arg(long)]
        item_ids: Option<String>,
        /// 最多返回条数（1–100）
        #[arg(long, default_value_t = 25)]
        limit: u32,
        /// 返回名称语言：cn、tw 或 us
        #[arg(long, default_value = "cn")]
        locale: String,
    },
}

pub fn run(args: MarketArgs, pretty: bool) -> CliResult<Value> {
    match args.command {
        MarketCommand::Leagues {
            server,
            cache_dir,
            trade,
            cached,
        } => {
            let server = parse_server(&server)?;
            let (root, _guard) = resolve_cache_dir(cache_dir.as_deref())?;
            let market = Market::new(root, server).map_err(CliError::network)?;
            if trade {
                let leagues = market.trade_leagues().map_err(CliError::network)?;
                return Ok(json!({
                    "server": server_name(server),
                    "source": "trade",
                    "leagues": leagues,
                }));
            }
            let catalog = market.catalog(!cached).map_err(CliError::network)?;
            let mut result = serde_json::Map::new();
            result.insert("server".into(), json!(server_name(server)));
            result.insert("source".into(), json!("economy"));
            if let Value::Object(fields) = catalog {
                for (key, value) in fields {
                    result.insert(key, value);
                }
            } else {
                result.insert("catalog".into(), catalog);
            }
            Ok(Value::Object(result))
        }
        MarketCommand::Refresh {
            server,
            league,
            minutes,
            cache_dir,
            out,
        } => {
            let server = parse_server(&server)?;
            let (root, _guard) = resolve_cache_dir(cache_dir.as_deref())?;
            let market = Market::new(root, server).map_err(CliError::network)?;
            let catalog = market.catalog(true);
            let target_league = match league.map(|l| l.trim().to_owned()).filter(|l| !l.is_empty())
            {
                Some(l) => l,
                None => {
                    let catalog_value = catalog.as_ref().map_err(Clone::clone).map_err(CliError::network)?;
                    catalog_value["defaultLeague"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                        .ok_or_else(|| CliError::network("无法确定默认赛季，请显式传入 --league"))?
                }
            };
            let snapshot = market
                .refresh(&target_league, minutes, &catalog)
                .map_err(CliError::network)?;
            let price_count = snapshot["prices"].as_object().map_or(0, |m| m.len());
            let mut result = json!({
                "server": server_name(server),
                "league": snapshot["league"],
                "capturedAt": snapshot["capturedAt"],
                "expiresAt": snapshot["expiresAt"],
                "source": snapshot["source"],
                "rates": snapshot["rates"],
                "priceCount": price_count,
            });
            if let Some(out_path) = out {
                write_json_file(&out_path, &snapshot, pretty)?;
                result["out"] = json!(out_path.display().to_string());
            } else {
                result["snapshot"] = snapshot;
            }
            Ok(result)
        }
        MarketCommand::Query {
            snapshot,
            server,
            league,
            cache_dir,
            query,
            item_ids,
            limit,
            locale,
        } => {
            let locale = parse_locale(&locale)?;
            let snapshot_value = if let Some(spec) = snapshot {
                Some(read_json_path(&spec)?)
            } else if let (Some(dir), Some(league_id)) = (cache_dir.as_deref(), league.as_deref()) {
                let server = parse_server(&server)?;
                let market = Market::new(dir.to_path_buf(), server).map_err(CliError::io)?;
                market.snapshot(league_id)
            } else {
                return Err(CliError::usage(
                    "请提供 --snapshot <file.json>，或同时提供 --cache-dir 与 --league",
                ));
            };
            let mut payload = json!({
                "snapshot": snapshot_value,
                "limit": limit,
                "locale": locale,
            });
            if let Some(q) = query {
                payload["query"] = Value::String(q);
            }
            if let Some(ids_spec) = item_ids {
                payload["itemIds"] = json!(parse_string_list(&ids_spec)?);
            }
            engine::call("marketQuery", payload).map_err(CliError::engine)
        }
    }
}
