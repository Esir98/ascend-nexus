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

// The default poll still uses one npu-smi invocation. A foreground diagnostic
// tab may ask for one additional bounded, all-card sample on supported drivers.
pub fn command(extended: bool) -> std::borrow::Cow<'static, str> {
    if !extended {
        return std::borrow::Cow::Borrowed(FAST);
    }
    let prefix = FAST.trim_end().strip_suffix("exit 0").unwrap_or(FAST);
    std::borrow::Cow::Owned(format!(
        "{prefix}{}",
        r#"
printf '\n::ENGINES\n'
if command -v stdbuf >/dev/null; then
  timeout -k 0.25s 0.40s stdbuf -oL npu-smi info watch -s anu -d 1 2>/dev/null | head -n 66
fi
exit 0
"#
    ))
}
fn percent(value: &str) -> Option<u32> {
    value
        .trim_end_matches('%')
        .parse::<u32>()
        .ok()
        .filter(|v| *v <= 100)
}
pub fn merge_engines(cards: &mut [Value], text: &str) {
    let mut lines = text.lines().filter(|l| !l.trim().is_empty());
    let Some(header) = lines.next() else { return };
    let columns = header
        .split_whitespace()
        .collect::<String>()
        .to_ascii_lowercase();
    let chip = match columns.as_str() {
        "npuid(idx)aicore(%)npuutil(%)aicube(%)" => false,
        "npuid(idx)chipid(idx)aicore(%)npuutil(%)aicube(%)" => true,
        _ => return,
    };
    let mut seen = BTreeMap::new();
    for line in lines.take(64) {
        let f: Vec<_> = line.split_whitespace().collect();
        let offset = 1 + usize::from(chip);
        if f.len() != offset + 3 {
            continue;
        }
        let Ok(id) = f[0].parse::<u32>() else {
            continue;
        };
        let values = (percent(f[offset]), percent(f[offset + 2]));
        if seen.insert(id, values).is_some() {
            seen.insert(id, (None, None));
        }
    }
    for c in cards {
        let Some(id) = c["id"].as_u64() else { continue };
        if let Some((core, cube)) = seen.get(&(id as u32)) {
            if let Some(n) = core {
                c["aiCore"] = json!(n)
            }
            if let Some(n) = cube {
                c["aiCube"] = json!(n)
            }
        }
    }
}

#[derive(Default)]
pub struct Rotation {
    cursor: usize,
    priority: Option<u8>,
    turn: bool,
    repeats: usize,
}
impl Rotation {
    pub fn choose(&mut self, fabric: &Value, target: Option<u8>) -> Option<Plan> {
        let links = fabric["links"].as_array()?;
        if links.is_empty() {
            return None;
        }
        let focus = target.and_then(|c| links.iter().position(|l| l["id"] == c));
        if self.priority != target {
            self.priority = target;
            self.turn = true;
            self.repeats = 0;
        }
        if let Some(i) = focus {
            if self.turn || links.len() == 1 {
                self.turn = false;
                let step = self.repeats.wrapping_mul(links.len()).wrapping_add(i);
                self.repeats = self.repeats.wrapping_add(1);
                return Plan::next(fabric, step);
            }
            self.turn = true;
            if self.cursor % links.len() == i {
                self.cursor = self.cursor.wrapping_add(1);
            }
        }
        let step = self.cursor;
        self.cursor = self.cursor.wrapping_add(1);
        Plan::next(fabric, step)
    }
}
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
    fn focus_never_starves_other_cards() {
        let links: Vec<_> = (0..8)
            .map(|i| json!({"id":i,"cross":["0/1","0/2"],"crossUp":2}))
            .collect();
        let f = json!({"links":links});
        let mut r = Rotation::default();
        let ids: Vec<_> = (0..14).map(|_| r.choose(&f, Some(2)).unwrap().id).collect();
        assert_eq!(ids, [2, 0, 2, 1, 2, 3, 2, 4, 2, 5, 2, 6, 2, 7]);
        assert_eq!(r.choose(&f, Some(0)).unwrap().id, 0);
        let set: std::collections::BTreeSet<_> =
            (0..8).map(|_| r.choose(&f, None).unwrap().id).collect();
        assert_eq!(set.len(), 8);
        assert!(r.choose(&f, Some(255)).unwrap().id < 8);
    }
    #[test]
    fn engine_columns_are_checked_and_missing_is_not_zero() {
        let mut c = vec![json!({"id":2,"util":8}), json!({"id":0,"util":90})];
        let h = "NpuID(Idx)    AI Core(%)    NPU Util(%)  AI Cube(%)";
        merge_engines(&mut c, "unknown command\n2 0 2 90");
        assert!(c[0]["aiCore"].is_null());
        merge_engines(&mut c, &format!("{h}\n0 0 60 N/A\n2 43 74 69"));
        assert_eq!(c[0]["aiCore"], 43);
        assert_eq!(c[0]["aiCube"], 69);
        assert_eq!(c[0]["util"], 8);
        assert_eq!(c[1]["aiCore"], 0);
        assert!(c[1]["aiCube"].is_null());
        let mut twin = vec![json!({"id":3})];
        merge_engines(
            &mut twin,
            "NpuID(Idx) ChipId(Idx) AI Core(%) NPU Util(%) AI Cube(%)\n3 0 10 20 30\n3 1 50 70 90",
        );
        assert!(twin[0]["aiCore"].is_null());
        assert!(!command(false).contains("info watch"));
        assert!(command(true).contains("info watch"));
    }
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
