use crate::{
    common::Server,
    engine::{self, Result},
    i18n,
};
use rayon::prelude::*;
use reqwest::{blocking::Client, header, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime},
};

const INDEX: &str = "https://poe.ninja/poe2/api/data/index-state";
const EXCHANGE: &str = "https://poe.ninja/poe2/api/economy/exchange/current/overview";
const STASH: &str = "https://poe.ninja/poe2/api/economy/stash/current/item/overview";
const TENCENT_INDEX: &str = "https://poecurrency.top/api/season_list";
const TENCENT_SUMMARY: &str = "https://poecurrency.top/api/summary";
/// 集市的赛季表，两个服的接口都不用登录。
const TRADE_LEAGUES: &str = "https://www.pathofexile.com/api/trade2/data/leagues";
const TENCENT_TRADE_LEAGUES: &str = "https://poe.game.qq.com/api/trade2/data/leagues";
const TRADE_LEAGUES_TTL: Duration = Duration::from_secs(3600);
const MAX_RESPONSE: u64 = 8 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
struct QuoteResponse {
    etag: Option<String>,
    modified: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    quote_time: Option<String>,
    body: Value,
}

impl QuoteResponse {
    fn quote_time(&self) -> Option<&str> {
        self.quote_time.as_deref().or(self.modified.as_deref())
    }
}

#[derive(Serialize, Deserialize)]
struct SnapshotCache {
    responses: HashMap<String, QuoteResponse>,
    snapshot: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    quotes: Option<Value>,
}

#[derive(Deserialize)]
struct MarketUpdate {
    snapshot: Value,
    quotes: Value,
}

pub struct Market {
    root: PathBuf,
    server: Server,
    client: Client,
    network: Mutex<()>,
    workers: rayon::ThreadPool,
}

impl Market {
    pub fn new(root: PathBuf, server: Server) -> Result<Self> {
        let client = Client::builder()
            .user_agent(concat!("poe2-realtime-filter/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(12))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| e.to_string())?;
        let workers = rayon::ThreadPoolBuilder::new()
            .num_threads(3)
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            root,
            server,
            client,
            network: Mutex::new(()),
            workers,
        })
    }

    fn request(
        &self,
        url: &str,
        query: &[(&str, &str)],
        previous: Option<&QuoteResponse>,
        track_quote_time: bool,
    ) -> Result<QuoteResponse> {
        let mut request = self
            .client
            .get(url)
            .query(query)
            .header(header::ACCEPT, "application/json");
        // A cached exchange response without a usable source time has its body requested again.
        if let Some(previous) =
            previous.filter(|old| !track_quote_time || old.quote_time().is_some())
        {
            if let Some(tag) = &previous.etag {
                request = request.header(header::IF_NONE_MATCH, tag);
            }
            if let Some(modified) = &previous.modified {
                request = request.header(header::IF_MODIFIED_SINCE, modified);
            }
        }
        let locale = i18n::current_locale();
        let source = if url.starts_with("https://poe.ninja/") {
            "poe.ninja"
        } else if url.starts_with("https://poe.game.qq.com/") || url.starts_with("https://www.pathofexile.com/") {
            i18n::market_trade_source(locale)
        } else {
            "poecurrency.top"
        };
        let response = request
            .send()
            .map_err(|e| i18n::err_market_request_failed(locale, source, &e.to_string()))?;
        if response.status() == StatusCode::NOT_MODIFIED {
            return previous
                .cloned()
                .ok_or_else(|| i18n::err_market_no_cache(locale).into());
        }
        if response.status() != StatusCode::OK {
            return Err(format!("{source} HTTP {}", response.status()));
        }
        let get_header = |key| {
            response
                .headers()
                .get(key)
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned)
        };
        let etag = get_header(header::ETAG);
        let modified = get_header(header::LAST_MODIFIED);
        let date = get_header(header::DATE);
        let mut bytes = Vec::new();
        response
            .take(MAX_RESPONSE + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > MAX_RESPONSE {
            return Err(i18n::err_market_too_large(locale).into());
        }
        let body = serde_json::from_slice(&bytes)
            .map_err(|e| i18n::err_market_bad_format(locale, &e.to_string()))?;
        let quote_time = if track_quote_time {
            // Keep the original source time when HTTP 200 carries the same representation.
            previous
                .filter(|old| old.body == body)
                .and_then(QuoteResponse::quote_time)
                .map(str::to_owned)
                .or_else(|| modified.clone())
                .or(date)
        } else {
            None
        };
        Ok(QuoteResponse {
            etag,
            modified,
            quote_time,
            body,
        })
    }

    fn snapshot_path(&self, league: &str) -> PathBuf {
        self.root
            .join(format!("{}.json", crate::common::digest(league.as_bytes())))
    }

    pub fn snapshot(&self, league: &str) -> Option<Value> {
        read_json::<SnapshotCache>(&self.snapshot_path(league)).map(|cache| cache.snapshot)
    }

    pub fn catalog(&self, refresh: bool) -> Result<Value> {
        let path = self.root.join("leagues.json");
        if refresh {
            let _network = self.network.lock().map_err(|e| e.to_string())?;
            let cached = read_json::<(QuoteResponse, Value)>(&path);
            let (endpoint, query, parser) = match self.server {
                Server::International => (INDEX, &[][..], "catalog"),
                Server::Tencent => (TENCENT_INDEX, &[("version", "poe2")][..], "tencentCatalog"),
            };
            let response = self.request(endpoint, query, cached.as_ref().map(|it| &it.0), false)?;
            let catalog = engine::call(parser, &response.body)?;
            write_json(&path, &(&response, &catalog))?;
            return Ok(catalog);
        }
        let cached = read_json::<(QuoteResponse, Value)>(&path).map(|it| it.1);
        if self.server == Server::Tencent {
            return Ok(cached.unwrap_or_else(|| json!({ "leagues": [], "defaultLeague": "", "capturedAt":"1970-01-01T00:00:00Z", "expiresAt":"1970-01-01T00:00:00Z" })));
        }
        Ok(cached.unwrap_or_else(|| json!({
            "leagues": [{"id":"Standard","label":"Standard","hardcore":false,"permanent":true}, {"id":"Hardcore","label":"Hardcore","hardcore":true,"permanent":true}],
            "defaultLeague": "Standard", "capturedAt":"1970-01-01T00:00:00Z", "expiresAt":"1970-01-01T00:00:00Z"
        })))
    }

    /// 集市的赛季表，按集市的顺序：当前赛季、上一个赛季、永久服，硬核跟在各自后面。缓存一小时，
    /// 重新读取失败时用过期的那一份。
    pub fn trade_leagues(&self) -> Result<Vec<String>> {
        let path = self.root.join("trade-leagues.json");
        let _network = self.network.lock().map_err(|e| e.to_string())?;
        let cached = read_json::<(QuoteResponse, SystemTime)>(&path);
        let fresh = cached
            .as_ref()
            .filter(|(_, fetched)| fetched.elapsed().map(|age| age < TRADE_LEAGUES_TTL).unwrap_or(false))
            .and_then(|(response, _)| trade_league_ids(&response.body));
        if let Some(leagues) = fresh {
            return Ok(leagues);
        }
        let endpoint = match self.server {
            Server::International => TRADE_LEAGUES,
            Server::Tencent => TENCENT_TRADE_LEAGUES,
        };
        let fetched = self.request(endpoint, &[], cached.as_ref().map(|(response, _)| response), false).and_then(|response| {
            let leagues = trade_league_ids(&response.body)
                .ok_or_else(|| i18n::err_trade_no_leagues(i18n::current_locale()).to_string())?;
            Ok((leagues, response))
        });
        match fetched {
            Ok((leagues, response)) => {
                write_json(&path, &(response, SystemTime::now()))?;
                Ok(leagues)
            }
            Err(error) => cached
                .and_then(|(response, _)| trade_league_ids(&response.body))
                .ok_or(error),
        }
    }

    /// poe.ninja 的赛季列表。国服的赛季目录来自 poecurrency.top，传奇的参考价要按国际服的赛季去取。
    fn ninja_leagues(&self) -> Result<Value> {
        let path = self.root.join("ninja-leagues.json");
        let _network = self.network.lock().map_err(|e| e.to_string())?;
        let cached = read_json::<QuoteResponse>(&path);
        let response = self.request(INDEX, &[], cached.as_ref(), false)?;
        let catalog = engine::call("catalog", &response.body)?;
        write_json(&path, &response)?;
        Ok(catalog)
    }

    /// poe.ninja 交易站的传奇挂牌，每个类型一项。下载后只留下报价要用的字段，缓存里也存精简后的内容。
    /// 调用方持有 `network` 锁；单个类型失败只缺这个类型。
    fn stash(
        &self,
        url: &str,
        league: &str,
        types: &[String],
        previous: Option<&SnapshotCache>,
    ) -> HashMap<String, QuoteResponse> {
        self.workers.install(|| {
            types
                .par_iter()
                .filter_map(|kind| {
                    let old = previous.and_then(|cache| cache.responses.get(&stash_key(kind)));
                    let response =
                        self.request(url, &[("league", league), ("type", kind)], old, true).ok()?;
                    let body = trim_stash(response.body).ok()?;
                    Some((kind.clone(), QuoteResponse { body, ..response }))
                })
                .collect()
        })
    }

    /// 国服传奇的参考价：国际服同名赛季的交易站挂牌，那个赛季没有时用国际服当前赛季的。
    /// 返回报价来自的赛季和各类型的响应。任何一步失败都返回 `None`，快照里只是没有传奇报价。
    fn reference_stash(
        &self,
        league: &str,
        previous: Option<&SnapshotCache>,
    ) -> Option<(String, HashMap<String, QuoteResponse>)> {
        let catalog = self.ninja_leagues().ok()?;
        let current = catalog["defaultLeague"].as_str().unwrap_or_default().to_owned();
        let reference: String =
            engine::call("referenceLeague", json!({ "league": league, "catalog": catalog })).ok()?;
        let types: Vec<String> = engine::call("stashTypes", Value::Null).ok()?;
        let _network = self.network.lock().ok()?;
        let mut responses = self.stash(STASH, &reference, &types, previous);
        let mut league = reference.clone();
        if !has_listings(&responses) && current != reference {
            responses = self.stash(STASH, &current, &types, None);
            league = current;
        }
        Some((league, responses))
    }

    fn refresh_tencent(&self, league: &str, minutes: u32, catalog: &Value) -> Result<Value> {
        if !catalog["leagues"]
            .as_array()
            .is_some_and(|items| items.iter().any(|item| item["id"] == league))
        {
            return Err(i18n::err_tencent_league_not_found(i18n::current_locale()).into());
        }
        let current = catalog["defaultLeague"] == league;
        let mut query = vec![("version", "2")];
        if !current {
            query.push(("season", league));
        }
        let path = self.snapshot_path(league);
        let previous: Option<SnapshotCache> = read_json(&path);
        let previous_response = previous
            .as_ref()
            .and_then(|cache| cache.responses.get("summary"));
        let response = {
            let _network = self.network.lock().map_err(|e| e.to_string())?;
            self.request(TENCENT_SUMMARY, &query, previous_response, false)?
        };
        if current && self.catalog(true)?["defaultLeague"] != league {
            return Err(i18n::err_tencent_league_changed(i18n::current_locale()).into());
        }
        let stash = self.reference_stash(league, previous.as_ref());
        let update: MarketUpdate = engine::call(
            "tencentSnapshot",
            json!({
                "league": league,
                "body": response.body,
                "previousBody": previous_response.map(|old| &old.body),
                "previousQuotes": previous.as_ref().and_then(|cache| cache.quotes.as_ref()),
                "lifetime": u64::from(minutes) * 120_000,
                "stash": stash.as_ref().map(|(_, responses)| Value::Object(stash_payloads(responses))),
                "stashLeague": stash.as_ref().map(|(league, _)| league),
            }),
        )?;
        let mut responses = HashMap::from([("summary".into(), response)]);
        if let Some((_, stash)) = &stash {
            responses.extend(stash.iter().map(|(kind, response)| (stash_key(kind), response.clone())));
        }
        let cache = SnapshotCache {
            responses,
            snapshot: update.snapshot,
            quotes: Some(update.quotes),
        };
        write_json(&path, &cache)?;
        Ok(cache.snapshot)
    }

    pub fn refresh(&self, league: &str, minutes: u32, catalog: &Result<Value>) -> Result<Value> {
        if self.server == Server::Tencent {
            return self.refresh_tencent(league, minutes, catalog.as_ref().map_err(Clone::clone)?);
        }
        let _network = self.network.lock().map_err(|e| e.to_string())?;
        let path = self.snapshot_path(league);
        let previous: Option<SnapshotCache> = read_json(&path);
        let types: Vec<String> = engine::call("types", Value::Null)?;
        let responses = self.workers.install(|| {
            types
                .par_iter()
                .map(|kind| {
                    let old = previous
                        .as_ref()
                        .and_then(|cache| cache.responses.get(kind));
                    self.request(EXCHANGE, &[("league", league), ("type", kind)], old, true)
                        .map(|response| (kind.clone(), response))
                        .map_err(|e| format!("{kind} {e}"))
                })
                .collect::<Result<HashMap<_, _>>>()
        })?;
        let payloads = exchange_payloads(&responses);
        let previous_quotes = previous.as_ref().and_then(|cache| cache.quotes.as_ref());
        let legacy_payloads = previous
            .as_ref()
            .filter(|_| previous_quotes.is_none())
            .map(|cache| exchange_payloads(&cache.responses));
        let stash_types: Vec<String> = engine::call("stashTypes", Value::Null)?;
        let mut stash_league = league.to_owned();
        let mut stash = self.stash(STASH, league, &stash_types, previous.as_ref());
        // 永久服和赛季初的交易站还没有传奇挂牌，改用当前赛季的报价。
        if !has_listings(&stash) {
            if let Some(current) = catalog
                .as_ref()
                .ok()
                .and_then(|catalog| catalog["defaultLeague"].as_str())
                .filter(|current| *current != league)
            {
                let latest = self.stash(STASH, current, &stash_types, None);
                if has_listings(&latest) {
                    stash = latest;
                    stash_league = current.to_owned();
                }
            }
        }
        let update: MarketUpdate = engine::call(
            "snapshot",
            json!({
                "league": league,
                "payloads": payloads,
                "previous": legacy_payloads,
                "previousQuotes": previous_quotes,
                "stash": Value::Object(stash_payloads(&stash)),
                "stashLeague": stash_league,
                "lifetime": u64::from(minutes) * 120_000,
            }),
        )?;
        let mut cached = responses;
        cached.extend(stash.iter().map(|(kind, response)| (stash_key(kind), response.clone())));
        let cache = SnapshotCache {
            responses: cached,
            snapshot: update.snapshot,
            quotes: Some(update.quotes),
        };
        write_json(&path, &cache)?;
        Ok(cache.snapshot)
    }
}

fn exchange_payloads(responses: &HashMap<String, QuoteResponse>) -> HashMap<&str, Value> {
    responses
        .iter()
        .map(|(kind, response)| {
            (
                kind.as_str(),
                json!({ "body": response.body, "quoteTime": response.quote_time() }),
            )
        })
        .collect()
}

fn stash_key(kind: &str) -> String {
    format!("stash:{kind}")
}

/// 交易站的响应只留下计价通货、汇率和每行的名字、基底、报价、挂牌数、腐化标记。
fn trim_stash(body: Value) -> Result<Value> {
    let lines = body
        .get("lines")
        .and_then(Value::as_array)
        .ok_or("poe.ninja 交易站响应缺少 lines")?;
    let lines = lines
        .iter()
        .map(|line| {
            json!({
                "name": line["name"],
                "baseType": line["baseType"],
                "primaryValue": line["primaryValue"],
                "listingCount": line["listingCount"],
                "corrupted": line["corrupted"],
            })
        })
        .collect::<Vec<_>>();
    Ok(json!({
        "core": { "primary": body["core"]["primary"], "rates": body["core"]["rates"] },
        "lines": lines,
    }))
}

fn stash_payloads(responses: &HashMap<String, QuoteResponse>) -> serde_json::Map<String, Value> {
    responses
        .iter()
        .map(|(kind, response)| {
            (
                kind.clone(),
                json!({ "body": response.body, "quoteTime": response.quote_time() }),
            )
        })
        .collect()
}

/// 这批响应里有没有传奇挂牌。
fn has_listings(responses: &HashMap<String, QuoteResponse>) -> bool {
    responses.values().any(|response| {
        response.body["lines"]
            .as_array()
            .is_some_and(|lines| !lines.is_empty())
    })
}

pub fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

pub fn write_json(path: &Path, value: &impl Serialize) -> Result<()> {
    crate::common::write_file(
        path,
        &serde_json::to_vec(value).map_err(|e| e.to_string())?,
        true,
    )
}

/// 集市赛季表响应里的赛季 id，按响应的顺序；有哪一项没有 id 就当响应无效。
fn trade_league_ids(body: &Value) -> Option<Vec<String>> {
    body["result"]
        .as_array()?
        .iter()
        .map(|league| league["id"].as_str().map(str::to_owned))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Write},
        net::TcpListener,
    };

    #[test]
    fn trade_leagues_keep_the_order_of_the_response() {
        let body = json!({"result": [{"id": "周年庆巅峰挑战", "realm": "poe2", "text": "周年庆巅峰挑战"}, {"id": "永久", "realm": "poe2", "text": "永久"}]});
        assert_eq!(trade_league_ids(&body), Some(vec!["周年庆巅峰挑战".to_string(), "永久".to_string()]));
        assert_eq!(trade_league_ids(&json!({"result": [{"id": "永久"}, {"realm": "poe2"}]})), None);
        assert_eq!(trade_league_ids(&json!({})), None);
    }

    #[test]
    fn conditional_requests_keep_the_original_quote_time() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for (stage, reply) in [
                "200 OK\r\nContent-Length: 2\r\nETag: \"test\"\r\nLast-Modified: Fri, 21 Nov 2025 01:00:00 GMT\r\nDate: Fri, 21 Nov 2025 02:00:00 GMT\r\nConnection: close\r\n\r\n{}",
                "200 OK\r\nContent-Length: 2\r\nETag: \"test\"\r\nDate: Fri, 21 Nov 2025 03:00:00 GMT\r\nConnection: close\r\n\r\n{}",
                "304 Not Modified\r\nDate: Fri, 21 Nov 2025 04:00:00 GMT\r\nConnection: close\r\n\r\n",
                "200 OK\r\nContent-Length: 2\r\nDate: Fri, 21 Nov 2025 05:00:00 GMT\r\nConnection: close\r\n\r\n[]",
            ].into_iter().enumerate() {
                let (mut stream, _) = listener.accept().unwrap();
                let has_tag = BufReader::new(&stream)
                    .lines()
                    .map_while(std::result::Result::ok)
                    .take_while(|line| !line.is_empty())
                    .any(|line| line.to_lowercase() == "if-none-match: \"test\"");
                assert_eq!(has_tag, stage != 0);
                write!(stream, "HTTP/1.1 {reply}").unwrap();
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let market = Market::new(dir.path().to_path_buf(), Server::International).unwrap();
        let mut response = market.request(&url, &[], None, true).unwrap();
        for _ in 0..2 {
            assert_eq!(response.quote_time(), Some("Fri, 21 Nov 2025 01:00:00 GMT"));
            let reused = market.request(&url, &[], Some(&response), true).unwrap();
            assert_eq!(response.etag, reused.etag);
            assert_eq!(response.body, reused.body);
            assert_eq!(response.quote_time(), reused.quote_time());
            response = reused;
        }
        let changed = market.request(&url, &[], Some(&response), true).unwrap();
        assert_eq!(changed.quote_time(), Some("Fri, 21 Nov 2025 05:00:00 GMT"));
        assert_ne!(
            market.snapshot_path("Standard"),
            market.snapshot_path("HC Forbidden Rites")
        );
        server.join().unwrap();
    }

    #[test]
    fn stash_requests_keep_only_the_listing_fields_and_skip_failed_types() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let body = r#"{"core":{"items":[],"rates":{"exalted":531.7,"chaos":7.59},"primary":"divine"},"lines":[{"id":727,"itemId":"Temporalis Silk Robe","name":"Temporalis","baseType":"Silk Robe","primaryValue":6649,"listingCount":10,"corrupted":false,"flavourText":"The body is a vessel for the soul.","explicitModifiers":[{"text":"(40-50)% increased Effect of Buffs on you"}],"sparkLine":{"totalChange":2.31,"data":[0,null,-2.96]}}]}"#;
        let server = std::thread::spawn(move || {
            for reply in [
                format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nETag: \"stash\"\r\nDate: Fri, 21 Nov 2025 01:00:00 GMT\r\nConnection: close\r\n\r\n{}", body.len(), body),
                "HTTP/1.1 304 Not Modified\r\nDate: Fri, 21 Nov 2025 02:00:00 GMT\r\nConnection: close\r\n\r\n".to_owned(),
            ] {
                let (mut stream, _) = listener.accept().unwrap();
                BufReader::new(&stream)
                    .lines()
                    .map_while(std::result::Result::ok)
                    .take_while(|line| !line.is_empty())
                    .for_each(drop);
                stream.write_all(reply.as_bytes()).unwrap();
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let market = Market::new(dir.path().to_path_buf(), Server::International).unwrap();
        let types = vec!["UniqueArmours".to_owned()];
        let first = market.stash(&url, "Runes of Aldur", &types, None);
        let response = &first["UniqueArmours"];
        assert_eq!(
            response.body,
            json!({
                "core": { "primary": "divine", "rates": { "exalted": 531.7, "chaos": 7.59 } },
                "lines": [{ "name": "Temporalis", "baseType": "Silk Robe", "primaryValue": 6649, "listingCount": 10, "corrupted": false }],
            })
        );
        assert_eq!(response.quote_time(), Some("Fri, 21 Nov 2025 01:00:00 GMT"));
        let cached = SnapshotCache {
            responses: HashMap::from([(stash_key("UniqueArmours"), response.clone())]),
            snapshot: Value::Null,
            quotes: None,
        };
        let second = market.stash(&url, "Runes of Aldur", &types, Some(&cached));
        assert_eq!(second["UniqueArmours"].body, response.body);
        assert_eq!(second["UniqueArmours"].quote_time(), response.quote_time());
        server.join().unwrap();
        // 请求失败的类型不出现在结果里，其余类型照常返回。
        let failed = vec!["UniqueArmours".to_owned(), "UniqueWeapons".to_owned()];
        assert!(market.stash(&url, "Runes of Aldur", &failed, Some(&cached)).is_empty());
        assert!(trim_stash(json!({ "lines": [] })).is_ok());
        assert!(trim_stash(json!({ "core": {} })).is_err());
        assert!(!has_listings(&HashMap::new()) && has_listings(&second));
    }

    #[test]
    fn international_quotes_merge_per_item_and_preserve_newer_rates() {
        let types: Vec<String> = engine::call("types", Value::Null).unwrap();
        let make_payload = |kind: &str, time: &str, rate: u32, lines: Value| {
            json!({
                "quoteTime": time,
                "body": {
                    "core": { "primary": "divine", "rates": { "exalted": rate, "chaos": 25 } },
                    "items": if kind == "Currency" { json!([
                        {"id":"d", "name":"Divine Orb"}, {"id":"c", "name":"Chaos Orb"},
                        {"id":"e", "name":"Exalted Orb"}, {"id":"a", "name":"Orb of Annulment"},
                        {"id":"q", "name":"Orb of Alchemy"}
                    ]) } else { json!([]) },
                    "lines": lines,
                },
            })
        };
        let merge = |time, rate, lines: Value, previous: Option<Value>| {
            let payloads: HashMap<_, _> = types
                .iter()
                .map(|kind| {
                    let lines = if kind == "Currency" {
                        lines.clone()
                    } else {
                        json!([])
                    };
                    (kind, make_payload(kind, time, rate, lines))
                })
                .collect();
            engine::call::<MarketUpdate>(
                "snapshot",
                json!({
                    "league": "Standard", "payloads": payloads, "lifetime": 7200000,
                    "previousQuotes": previous,
                }),
            )
            .unwrap()
        };
        let first = merge(
            "Fri, 21 Nov 2025 02:00:00 GMT",
            1000,
            json!([
                {"id":"a", "primaryValue":0.2}, {"id":"q", "primaryValue":0.25},
            ]),
            None,
        );
        let older = merge(
            "Fri, 21 Nov 2025 01:00:00 GMT",
            500,
            json!([
                {"id":"a", "primaryValue":0.9},
            ]),
            Some(first.quotes),
        );
        assert_eq!(older.snapshot["prices"]["orb-of-annulment"]["amount"], 0.2);
        assert_eq!(older.snapshot["rates"]["divineToExalted"], 1000);
        assert_eq!(older.snapshot["capturedAt"], "2025-11-21T02:00:00.000Z");
        let newer = merge(
            "Fri, 21 Nov 2025 03:00:00 GMT",
            1200,
            json!([
                {"id":"a", "maxVolumeCurrency":"exalted", "maxVolumeRate":0.1},
            ]),
            Some(older.quotes),
        );
        assert_eq!(newer.snapshot["prices"]["orb-of-annulment"]["amount"], 10);
        assert_eq!(newer.snapshot["prices"]["orb-of-alchemy"]["amount"], 0.25);
        assert_eq!(
            newer.snapshot["prices"]["orb-of-alchemy"]["capturedAt"],
            "2025-11-21T02:00:00.000Z"
        );
        assert_eq!(newer.snapshot["rates"]["divineToExalted"], 1200);
        assert_eq!(newer.snapshot["capturedAt"], "2025-11-21T03:00:00.000Z");
    }
}
