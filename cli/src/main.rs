mod commands;
mod io;

use clap::{error::ErrorKind, Parser, Subcommand};
use commands::{catalog, market, package, regex, rule, scheme, share, skills, sound_pack, trade};
use io::{emit_err, emit_ok, CliError, CliResult};

#[derive(Parser)]
#[command(
    name = "poe2rf",
    version,
    about = "PoE2 Realtime Filter 无界面命令行工具（JSON 输入输出）"
)]
struct Cli {
    /// 输出缩进格式的 JSON
    #[arg(long, global = true)]
    pretty: bool,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// 创建、校验、编辑和预览方案、规则、自定义音效、跳过物品与基础规则修改
    Scheme(scheme::SchemeArgs),
    /// 解码、编码和修补 POE2F1/POE2F2/POE2F3 分享码
    Share(share::ShareArgs),
    /// 编码、解码和导入 POE2R1 规则码
    Rule(rule::RuleArgs),
    /// 检查、解包和打包 ZIP FORMAT=1 方案包
    Package(package::PackageArgs),
    /// 检查、解包、打包和应用 ZIP FORMAT=1 音效包
    SoundPack(sound_pack::SoundPackArgs),
    /// 查询物品分类树与物品目录
    Catalog(catalog::CatalogArgs),
    /// 查询赛季列表、刷新与查询行情快照
    Market(market::MarketArgs),
    /// 查询换界石/碑牌词缀、生成仓库搜索正则与管理常用条件
    Regex(regex::RegexArgs),
    /// 生成官方集市搜索链接与查询体 JSON
    Trade(trade::TradeArgs),
    /// 列出、查看和安装 poe2rf 技能文档
    Skills(skills::SkillsArgs),
}

fn main() {
    let cli = match Cli::try_parse() {
        Ok(cli) => cli,
        Err(err) => {
            if matches!(
                err.kind(),
                ErrorKind::DisplayHelp | ErrorKind::DisplayVersion
            ) {
                let _ = err.print();
                std::process::exit(0);
            }
            let message = err.to_string();
            let cli_err = CliError::usage(message.trim());
            emit_err(&cli_err, false);
            std::process::exit(cli_err.exit_code);
        }
    };

    let pretty = cli.pretty;
    let result: CliResult<serde_json::Value> = match cli.command {
        Commands::Scheme(args) => scheme::run(args, pretty),
        Commands::Share(args) => share::run(args, pretty),
        Commands::Rule(args) => rule::run(args, pretty),
        Commands::Package(args) => package::run(args),
        Commands::SoundPack(args) => sound_pack::run(args, pretty),
        Commands::Catalog(args) => catalog::run(args),
        Commands::Market(args) => market::run(args, pretty),
        Commands::Regex(args) => regex::run(args),
        Commands::Trade(args) => trade::run(args),
        Commands::Skills(args) => skills::run(args),
    };

    match result {
        Ok(value) => emit_ok(value, pretty),
        Err(err) => {
            emit_err(&err, pretty);
            std::process::exit(err.exit_code);
        }
    }
}
