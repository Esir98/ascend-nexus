//! Directional samples, kept separate from link state and card utilization.
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    time::{Instant, SystemTime, UNIX_EPOCH},
};

pub const FAST: &str = r#"if command -v npu-smi >/dev/null; then timeout 8 npu-smi info; fi
printf '\n::NFS\n'
awk '$1=="device" {src=""; if ($7=="fstype" && ($8=="nfs4" || $8=="nfs") && !index($2,"@")) {src=$2; mnt=$5}}
     src!="" && $1=="bytes:" && n++ < 128 {printf "%s\t%s\t%s\t%s\n",src,mnt,$6,$7; src=""}' /proc/self/mountstats 2>/dev/null
exit 0
"#;

#[derive(Default)]
pub struct Nfs {
    last: BTreeMap<(String, String), (u64, u64)>,
    time: Option<Instant>,
}
impl Nfs {
    pub fn update(&mut self, input: &str, now: Instant) -> Vec<Value> {
        let dt = self
            .time
            .replace(now)
            .map_or(0., |t| now.duration_since(t).as_secs_f64());
        let mut latest = BTreeMap::new();
        let mut rates = vec![];
        for row in input.lines().take(128) {
            let fields: Vec<_> = row.split('\t').collect();
            let [source, mount, read, written] = fields.as_slice() else {
                continue;
            };
            let (Ok(rx), Ok(tx)) = (read.parse::<u64>(), written.parse::<u64>()) else {
                continue;
            };
            let key = (crate::metrics::path(source), crate::metrics::path(mount));
            if (0.25..=5.0).contains(&dt) {
                if let Some(&(r, w)) = self.last.get(&key) {
                    if rx >= r && tx >= w {
                        rates.push(json!({"source":key.0,"mount":key.1,"rx":(rx-r) as f64/dt/1e6,"tx":(tx-w) as f64/dt/1e6}));
                    }
                }
            }
            latest.insert(key, (rx, tx));
        }
        self.last = latest;
        rates
    }
}

// One card per sweep, rotating across its configured cross-server ports.
// Only numeric identifiers from the observed hardware inventory reach bash.
pub struct Plan {
    id: u64,
    ub: Option<u8>,
    bond: Option<u8>,
}
impl Plan {
    pub fn next(topology: &Value, step: usize) -> Option<Self> {
        let links = topology["links"].as_array()?;
        if links.is_empty() {
            return None;
        }
        let card = &links[step % links.len()];
        let id = card["id"].as_u64().filter(|n| *n < 256)?;
        let ports = card["cross"].as_array()?;
        let ub = if !ports.is_empty() && card["crossUp"].as_u64() == Some(ports.len() as u64) {
            ports[(step / links.len()) % ports.len()]
                .as_str()?
                .strip_prefix("0/")?
                .parse::<u8>()
                .ok()
                .filter(|p| (1..=8).contains(p))
        } else {
            None
        };
        let bond = if card["ethUp"].as_u64().unwrap_or(0) > 0
            && card["neighbors"].as_array().is_some_and(|v| !v.is_empty())
        {
            card["bond"]
                .as_str()?
                .strip_prefix("bond")?
                .parse::<u8>()
                .ok()
        } else {
            None
        };
        (ub.is_some() || bond.is_some()).then_some(Self { id, ub, bond })
    }
    pub fn script(&self) -> String {
        let mut body = String::from("exec 2>/dev/null\n");
        let cmd = format!("timeout 2 hccn_tool -g -bandwidth -i {}", self.id);
        if let Some(p) = self.ub {
            body += &format!(
                "if r=$({cmd} -u 0 -p {p} -time 200); then printf '::UB\\n%s\\n' \"$r\"; fi\n"
            );
        }
        if let Some(b) = self.bond {
            body += &format!(
                "if r=$({cmd} -d bond{b} -time 200); then printf '::ETH\\n%s\\n' \"$r\"; fi\n"
            );
        }
        body + "exit 0\n"
    }
    pub fn parse(&self, raw: &str, at: u128) -> Value {
        let mut ub = Value::Null;
        let mut eth = vec![];
        let (left, right) = raw.split_once("::ETH\n").unwrap_or((raw, ""));
        if let (Some(p), Some(text)) = (self.ub, left.strip_prefix("::UB\n")) {
            if let Some((tx, rx)) = rates(text) {
                ub = json!({"port":format!("0/{p}"),"tx":tx,"rx":rx});
            }
        }
        if self.bond.is_some() {
            for block in right.split("[dev_name:").skip(1).take(8) {
                let Some((name, text)) = block.split_once(']') else {
                    continue;
                };
                if let Some((tx, rx)) = rates(text) {
                    eth.push(json!({"dev":name.trim(),"tx":tx,"rx":rx}));
                }
            }
        }
        json!({"id":self.id,"at":at,"ub":ub,"eth":eth})
    }
}
pub fn timestamp() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}
fn rates(s: &str) -> Option<(f64, f64)> {
    let rate = |k: &str| {
        let line = s.lines().find_map(|l| l.trim().strip_prefix(k))?;
        let n = line.strip_suffix("MB/sec")?.trim().parse::<f64>().ok()?;
        (n.is_finite() && (0.0..=1e6).contains(&n)).then_some(n)
    };
    Some((rate("Bandwidth TX:")?, rate("Bandwidth RX:")?))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mount_io_needs_two_recent_non_decreasing_samples() {
        let mut n = Nfs::default();
        let now = Instant::now();
        let mut read = |t, r, w| {
            n.update(
                &format!("ip:/share\t/mnt\t{r}\t{w}"),
                now + std::time::Duration::from_secs(t),
            )
        };
        assert!(read(0, 0, 0).is_empty());
        assert_eq!(read(2, 4000000, 2000000)[0]["rx"], 2.);
        assert!(read(4, 1, 1).is_empty());
        assert!(read(16, 8000000, 0).is_empty());
    }
    #[test]
    fn actual_port_and_matched_units_only() {
        let f = json!({"links":[{"id":3,"cross":["0/1","0/4"],"crossUp":2,"ethUp":1,"neighbors":[{}],"bond":"bond0"}]});
        let p = Plan::next(&f, 1).unwrap();
        let s=p.parse("::UB\nBandwidth TX: 1.21 MB/sec\nBandwidth RX: 0.00 MB/sec\n::ETH\n[dev_name: ethc0d1e3] get bandwidth result:\nBandwidth TX: 0.00 MB/sec\nBandwidth RX: 2.01 MB/sec",77);
        assert_eq!(s["ub"]["port"], "0/4");
        assert_eq!(s["eth"][0]["rx"], 2.01);
        assert_eq!(s["eth"][0]["dev"], "ethc0d1e3");
        assert!(p.parse("::UB\nBandwidth TX: 9 MB/sec", 1)["ub"].is_null());
        assert!(rates("Bandwidth TX: 1 MB/sec\nBandwidth RX: NaN MB/sec").is_none());
    }
}
