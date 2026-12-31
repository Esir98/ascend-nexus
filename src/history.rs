//! Process-local archive. Keep only compressed frames and a small seek index.
//! Never reconstruct a frame from the current inventory or from cached readings.
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    ptr::{null, null_mut},
    sync::{LazyLock, Mutex},
};
use windows_sys::Win32::Storage::Compression::*;

const WINDOW: u64 = 30 * 60 * 1000;
const BUDGET: usize = 16 * 1024 * 1024;
#[derive(Default)]
struct Archive {
    roster: String,
    bytes: usize,
    frames: VecDeque<Frame>,
    previous: BTreeMap<u64, Observation>,
}
struct Frame {
    at: u64,
    size: usize,
    index: String,
    body: Vec<u8>,
}
struct Observation {
    status: String,
    roles: Option<BTreeSet<(String, String)>>,
}
static STORE: LazyLock<Mutex<Archive>> = LazyLock::new(|| Mutex::new(Archive::default()));

fn pack(src: &[u8]) -> Option<Vec<u8>> {
    if src.len() > 4 * 1024 * 1024 {
        return None;
    }
    let mut buf = vec![0u8; src.len() + 65536];
    let (mut handle, mut used) = (null_mut(), 0usize);
    // Buffers stay alive for the synchronous call. No handles cross thread boundaries.
    unsafe {
        if CreateCompressor(COMPRESS_ALGORITHM_XPRESS_HUFF, null(), &mut handle) == 0 {
            return None;
        }
        let ok = Compress(
            handle,
            src.as_ptr().cast(),
            src.len(),
            buf.as_mut_ptr().cast(),
            buf.len(),
            &mut used,
        );
        CloseCompressor(handle);
        if ok == 0 {
            return None;
        }
    }
    buf.truncate(used);
    buf.shrink_to_fit();
    Some(buf)
}
impl Frame {
    fn unpack(&self) -> Option<String> {
        let mut buf = vec![0u8; self.size];
        let (mut handle, mut used) = (null_mut(), 0usize);
        unsafe {
            if CreateDecompressor(COMPRESS_ALGORITHM_XPRESS_HUFF, null(), &mut handle) == 0 {
                return None;
            }
            let ok = Decompress(
                handle,
                self.body.as_ptr().cast(),
                self.body.len(),
                buf.as_mut_ptr().cast(),
                buf.len(),
                &mut used,
            );
            CloseDecompressor(handle);
            if ok == 0 || used != self.size {
                return None;
            }
        }
        String::from_utf8(buf).ok()
    }
}
fn items(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn total(v: &Value) -> Option<f64> {
    Some(v["rx"].as_f64()? + v["tx"].as_f64()?)
}
fn recent(v: &Value, t: u64) -> bool {
    v["at"].as_u64().is_some_and(|n| t >= n && t - n < 5500)
}
impl Archive {
    fn trim(&mut self, now: u64) {
        while self
            .frames
            .front()
            .is_some_and(|f| self.bytes > BUDGET || now.saturating_sub(f.at) > WINDOW)
        {
            let f = self.frames.pop_front().unwrap();
            self.bytes -= f.body.len() + f.index.len()
        }
    }
    fn record(&mut self, roster: &str, raw: &str) {
        let Ok(sample) = serde_json::from_str::<Value>(raw) else {
            return;
        };
        let Some(at) = sample["time"].as_u64() else {
            return;
        };
        if self.roster != roster || self.frames.back().is_some_and(|f| at < f.at) {
            *self = Self {
                roster: roster.into(),
                ..Self::default()
            };
        }
        if self.frames.back().is_some_and(|f| at - f.at < 1500) {
            return;
        }
        let Some(body) = pack(raw.as_bytes()) else {
            return;
        };
        let mut rates = json!({});
        let mut events = vec![];
        let mut mean = 0.;
        let mut count = 0;
        for h in items(&sample["hosts"]) {
            let Some(id) = h["id"].as_u64() else { continue };
            let d = &h["data"];
            let b = &d["bandwidth"];
            let status = h["status"].as_str().unwrap_or("new").to_owned();
            let mut roles = BTreeSet::new();
            for p in items(&d["tasks"]["processes"]) {
                let role = match p["role"].as_str() {
                    Some("service") => "推理服务",
                    Some("bench") => "压测",
                    Some("proxy") => "代理",
                    _ => continue,
                };
                roles.insert((
                    format!("{role} · {}", p["model"].as_str().unwrap_or("")),
                    p["port"].as_str().unwrap_or("").to_owned(),
                ));
            }
            let roles = d["tasks"].is_object().then_some(roles);
            if let Some(old) = self.previous.get(&id) {
                let down = |s: &str| matches!(s, "ssh" | "timeout" | "banner");
                if old.status == "ok" && down(&status) {
                    events.push(format!(".{id} 离线"))
                }
                if down(&old.status) && status == "ok" {
                    events.push(format!(".{id} 恢复连接"))
                }
                if let (Some(prev), Some(next)) = (&old.roles, &roles) {
                    for (label, diff) in [
                        ("新发现", next.difference(prev)),
                        ("不再可见", prev.difference(next)),
                    ] {
                        let mut groups = BTreeMap::<_, Vec<_>>::new();
                        for (name, port) in diff {
                            groups.entry(name).or_default().push(port.as_str());
                        }
                        for (name, ports) in groups {
                            events.push(format!(".{id} {label} {name} {}", ports.join("、")))
                        }
                    }
                }
            }
            self.previous.insert(id, Observation { status, roles });
            if !recent(h, at) {
                continue;
            }
            for c in items(&d["cards"]) {
                if let Some(v) = c["util"].as_f64() {
                    mean += v;
                    count += 1
                }
            }
            let mut row = json!({});
            if recent(b, at) {
                row["card"] = b["id"].clone();
                row["measuredAt"] = b["at"].clone();
                if let Some(port) = b["ub"]["port"].as_str() {
                    row["ubPort"] = json!(port);
                }
                if let Some(v) = total(&b["ub"]) {
                    row["ub"] = json!(v)
                }
                for port in items(&b["eth"]) {
                    let link = items(&d["fabric"]["links"])
                        .iter()
                        .find(|l| l["id"] == b["id"]);
                    if let Some(l) = link {
                        if let Some(n) = items(&l["neighbors"])
                            .iter()
                            .find(|n| n["dev"] == port["dev"])
                        {
                            if let (Some(mac), Some(v)) = (n["chassis"].as_str(), total(port)) {
                                let prev = row[mac].as_f64().unwrap_or_default();
                                row[mac] = json!(prev + v);
                            }
                        }
                    }
                }
            }
            for n in items(&d["nfs"]) {
                if let (Some(src), Some(v)) = (n["source"].as_str(), total(n)) {
                    if let Some(ip) = src.split_once(":/").map(|(ip, _)| ip) {
                        let ip = items(&d["storage"]["mounts"])
                            .iter()
                            .find(|m| m["source"] == src && m["mount"] == n["mount"])
                            .and_then(|m| m["server"].as_str())
                            .unwrap_or(ip);
                        let prev = row[ip].as_f64().unwrap_or_default();
                        row[ip] = json!(prev + v)
                    }
                }
            }
            rates[id.to_string()] = row;
        }
        let util = (count > 0).then(|| (mean / count as f64 * 10.).round() / 10.);
        let index = json!({"at":at,"util":util,"events":events,"rates":rates}).to_string();
        self.bytes += index.len() + body.len();
        self.frames.push_back(Frame {
            at,
            index,
            body,
            size: raw.len(),
        });
        self.trim(at)
    }
}
pub fn clear() {
    *STORE.lock().unwrap() = Archive::default()
}
pub fn record(roster: &str, raw: &str) {
    STORE.lock().unwrap().record(roster, raw)
}
// An open inspector already has most of this window. A missing cursor means
// eviction, a restart or a different inventory: replace the cached index.
pub fn recent_index(after: u64) -> String {
    recent_since(after, 0)
}
pub fn recent_since(after: u64, from: u64) -> String {
    let mut a = STORE.lock().unwrap();
    a.trim(crate::traffic::timestamp() as u64);
    index_since(&a, after, from)
}
fn index_since(a: &Archive, after: u64, from: u64) -> String {
    let start = a.frames.partition_point(|f| f.at <= from);
    let first = a.frames.get(start).map_or(0, |f| f.at);
    let offset = a
        .frames
        .iter()
        .rposition(|f| f.at == after && f.at > from)
        .map_or(start, |i| i + 1);
    let mut body = format!(r#"{{"first":{first},"reset":{},"rows":["#, offset == start);
    for (i, f) in a.frames.iter().skip(offset).enumerate() {
        if i != 0 {
            body.push(',');
        }
        body.push_str(&f.index);
    }
    body.push_str("]}");
    body
}
pub fn get(t: u64) -> Option<String> {
    let mut a = STORE.lock().unwrap();
    a.trim(crate::traffic::timestamp() as u64);
    if t == 0 {
        return Some(format!(
            "[{}]",
            a.frames
                .iter()
                .map(|f| f.index.as_str())
                .collect::<Vec<_>>()
                .join(",")
        ));
    }
    a.frames.iter().find(|f| f.at == t)?.unpack()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_index_starts_after_the_link_was_created() {
        let mut a = Archive::default();
        for t in [2000, 4000, 6000, 8000] {
            a.record("test", &json!({"time":t,"hosts":[]}).to_string())
        }
        let read = |after| serde_json::from_str::<Value>(&index_since(&a, after, 4000)).unwrap();
        assert_eq!(read(0)["first"], 6000);
        assert_eq!(read(2000)["rows"].as_array().unwrap().len(), 2);
        assert_eq!(read(6000)["rows"][0]["at"], 8000);
        assert_eq!(read(8000)["rows"], json!([]));
    }
    #[test]
    fn history_identifies_source_card_and_time() {
        let mut a = Archive::default();
        let value = json!({"time":7000,"hosts":[{"id":2,"at":6700,"status":"ok","data":{"bandwidth":{"at":6100,"id":0,"ub":{"port":"0/3","tx":3.0,"rx":4.0}}}}]});
        a.record("one", &value.to_string());
        let ix: Value = serde_json::from_str(&a.frames[0].index).unwrap();
        let row = &ix["rates"]["2"];
        assert_eq!(row["card"], 0);
        assert_eq!(row["measuredAt"], 6100);
        assert_eq!(row["ubPort"], "0/3");
        assert_eq!(row["ub"], 7.0);
    }
    #[test]
    fn multiple_endpoints_in_one_event() {
        let mut a = Archive::default();
        let endpoints: Vec<_> = (7100..7108)
            .map(|port| json!({"role":"service","port":port.to_string(),"model":"test"}))
            .collect();
        for (t, ps) in [(2000, endpoints), (4000, vec![])] {
            let sample = json!({"time":t,"hosts":[{"id":32,"status":"ok",
                "data":{"tasks":{"processes":ps}}}]});
            a.record("a", &sample.to_string());
        }
        let index: Value = serde_json::from_str(&a.frames[1].index).unwrap();
        assert_eq!(
            index["events"],
            json!([".32 不再可见 推理服务 · test 7100、7101、7102、7103、7104、7105、7106、7107"])
        );
    }
    #[test]
    fn roundtrip_eviction_inventory_and_outage() {
        let mut a = Archive::default();
        let s = r#"{"time":1000,"hosts":[{"id":31,"status":"ok","at":1000}]}"#;
        a.record("a", s);
        assert_eq!(a.frames[0].unpack().as_deref(), Some(s));
        a.record(
            "a",
            r#"{"time":3000,"hosts":[{"id":31,"status":"timeout"}]}"#,
        );
        assert!(a.frames[1].index.contains("离线"));
        a.trim(WINDOW + 2000);
        assert_eq!(a.frames.len(), 1);
        a.record("b", r#"{"time":4000,"hosts":[]}"#);
        assert_eq!(a.frames.len(), 1);
    }
}
