use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
pub type Active = BTreeMap<u32, Vec<u32>>;

fn fields(line: &str) -> Vec<&str> {
    line.trim()
        .trim_matches('|')
        .split('|')
        .map(str::trim)
        .collect()
}
pub fn cards(text: &str) -> (Vec<Value>, Active) {
    let mut active = Active::new();
    let mut cards = vec![];
    let mut lines = text.lines().filter(|l| l.starts_with('|'));
    while let Some(line) = lines.next() {
        let r = fields(line);
        let mut lead = r[0].split_whitespace();
        let Some(id) = lead.next().and_then(|n| n.parse::<u32>().ok()) else {
            continue;
        };
        if r.len() >= 4 {
            if let Ok(pid) = r[1].parse::<u32>() {
                if pid > 0 {
                    active.entry(pid).or_default().push(id)
                }
            }
        }
        let (model, health, readout) = match r.as_slice() {
            [_, name, health, top] if lead.clone().next().is_none() => {
                (*name, *health, top.to_string())
            }
            [_, health, rest @ ..] if !rest.is_empty() => {
                (lead.next().unwrap_or(""), *health, rest.join(" "))
            }
            _ => continue,
        };
        if !["Ascend", "910", "950", "310"]
            .iter()
            .any(|prefix| model.starts_with(prefix))
        {
            continue;
        }
        let Some(bottom) = lines.next() else { break };
        let b = fields(bottom);
        if b.len() < 3 {
            continue;
        }
        let mut top = readout.split_whitespace();
        let lower_text = if r.len() == 4 && r[1] == model {
            b.last().unwrap().to_string()
        } else {
            b[2..].join(" ")
        };
        let lower: Vec<_> = lower_text.split_whitespace().collect();
        if lower.len() < 4 || lower[lower.len() - 2] != "/" {
            continue;
        }
        let (Some(watts), Some(temp), Ok(util), Ok(used), Ok(total)) = (
            top.next().and_then(|s| s.parse::<f64>().ok()),
            top.next().and_then(|s| s.parse::<u32>().ok()),
            lower[0].trim_end_matches('%').parse::<u32>(),
            lower[lower.len() - 3].parse::<u32>(),
            lower[lower.len() - 1].parse::<u32>(),
        ) else {
            continue;
        };
        if util > 100
            || !watts.is_finite()
            || used > total
            || total == 0
            || cards.iter().any(|c: &Value| c["id"] == id)
        {
            continue;
        }
        cards.push(json!({"id":id,"name":model,"health":health,"watts":watts,"temp":temp,"util":util,"used":used,"total":total}));
    }
    (cards, active)
}

pub(crate) fn path(s: &str) -> String {
    s.replace("\\040", " ")
        .replace("\\011", "\t")
        .replace("\\012", "\n")
        .replace("\\134", "\\")
}

pub fn workloads(text: &str, active: &Active) -> Value {
    let mut containers = BTreeSet::new();
    let mut processes = vec![];
    let mut mounts = vec![];
    let mut exports = BTreeSet::new();
    let mut files = Vec::new();
    let mut complete = false;
    let mut unknown = false;
    for line in text.lines() {
        let parts: Vec<_> = line.split('\t').collect();
        match parts.as_slice() {
            ["OK"] => complete = true,
            ["C", name] => {
                containers.insert(*name);
            }
            ["E", p] => {
                exports.insert(path(p));
            }
            ["M", source, location, ip, version, mode] => {
                let Some((host, p)) = source.rsplit_once(":/") else {
                    continue;
                };
                let server = if ip.is_empty() { host } else { ip };
                let m = json!({"server":server,"source":source,"path":path(&format!("/{p}")),"mount":path(location),"version":version,"mode":mode});
                if !mounts.contains(&m) && mounts.len() < 128 {
                    mounts.push(m)
                }
            }
            ["F", pid, scope, name, source, file, fd, pos] if files.len() < 24 => {
                if let (Ok(pid), Ok(fd), Ok(pos)) =
                    (pid.parse::<u32>(), fd.parse::<u32>(), pos.parse::<u64>())
                {
                    files.push(json!({"pid":pid,"fd":fd,"pos":pos,"scope":scope,"container":name,"source":source,"file":file}));
                }
            }
            ["H", pid, phase]
                if matches!(*phase, "loading" | "warmup" | "starting" | "listening") =>
            {
                if let (Some(p), Ok(n)) = (processes.last_mut(), pid.parse::<u32>()) {
                    let p: &mut Value = p;
                    if p["pid"] == n && p["role"] == "service" {
                        p["phase"] = json!(phase);
                    }
                }
            }
            ["V", pid, key, value] => {
                if let (Some(p), Ok(n), Ok(v)) = (
                    processes.last_mut(),
                    pid.parse::<u32>(),
                    value.parse::<f64>(),
                ) {
                    let p: &mut Value = p;
                    if p["pid"] == n && v.is_finite() && v >= 0.0 && key.len() < 64 {
                        p["metrics"][*key] = json!(v);
                    }
                }
            }
            ["A", pid, parent] => {
                if let (Some(p), Ok(n), Ok(ppid)) = (
                    processes.last_mut(),
                    pid.parse::<u32>(),
                    parent.parse::<u32>(),
                ) {
                    if p["pid"] == n && ppid > 1 {
                        p["parent"] = json!(ppid);
                    }
                }
            }
            ["K", pid, stage, connector, target] => {
                if let (Some(p), Ok(n)) = (processes.last_mut(), pid.parse::<u32>()) {
                    if p["pid"] == n {
                        p["stage"] = json!(stage);
                        p["connector"] = json!(connector);
                        p["target"] = json!(target);
                    }
                }
            }
            ["P", pid, scope, name, role, tool, model, port, priority] => {
                let Ok(n) = pid.parse::<u32>() else { continue };
                if processes.len() >= 96 {
                    unknown = true;
                    continue;
                }
                unknown |= *scope == "unknown";
                let cards = active.get(&n).map(Vec::as_slice).unwrap_or_default();
                processes.push(json!({"pid":n,"scope":scope,"container":name,"role":role,"tool":tool,"model":model,"port":port,"priority":priority,"cards":cards}));
            }
            _ => {}
        }
    }
    // A listener alone does not establish readiness. A counter's absolute
    // value only records past activity; its delta is checked in compare_work.
    for p in processes.iter_mut().filter(|p| p["role"] == "service") {
        if let Some(n) = p["metrics"]["num_requests_running"].as_f64() {
            p["phase"] = json!(if n > 0.0 { "running" } else { "ready" });
        } else if p["phase"].is_null() {
            p["phase"] = json!("unknown");
        }
    }
    let coverage = if complete && !unknown {
        "ok"
    } else {
        "partial"
    };
    json!({"tasks":{"coverage":coverage,"containers":containers,"processes":processes},"storage":{"mounts":mounts,"exports":exports,"files":files}})
}

// Match counters only within a continuous observation of the same instance.
pub fn compare_work(previous: &Value, work: &mut Value, now: u128) {
    if !work.is_object() {
        return;
    }
    work["at"] = json!(now);
    let dt = (now as u64).saturating_sub(previous["at"].as_u64().unwrap_or(0)) as f64 / 1000.;
    if !(0.25..=25.).contains(&dt) {
        return;
    }
    if let Some(files) = work["storage"]["files"].as_array_mut() {
        for f in files {
            if let Some(old) = array(&previous["storage"]["files"]).iter().find(|o| {
                ["source", "file", "pid", "fd", "container"]
                    .iter()
                    .all(|k| o[*k] == f[*k])
            }) {
                f["moved"] = json!(f["pos"] != old["pos"]);
            }
        }
    }
    if let Some(tasks) = work["tasks"]["processes"].as_array_mut() {
        for t in tasks.iter_mut().filter(|t| t["metrics"].is_object()) {
            let Some(old) = array(&previous["tasks"]["processes"]).iter().find(|o| {
                ["pid", "model", "port", "container", "stage"]
                    .iter()
                    .all(|k| o[*k] == t[*k])
            }) else {
                continue;
            };
            let delta = |k: &str| -> Option<f64> {
                let n = t["metrics"][k].as_f64()? - old["metrics"][k].as_f64()?;
                (n >= 0.).then_some(n)
            };
            let latency = |k: &str| -> Option<f64> {
                let count = delta(&format!("{k}_count"))?;
                if count <= 0. {
                    return None;
                }
                Some(delta(&format!("{k}_sum"))? * 1000. / count)
            };
            t["window"] = json!({"secs":dt,"input":delta("prompt_tokens_total").map(|n|n/dt),
                "output":delta("generation_tokens_total").map(|n|n/dt),
                "kv":delta("mooncake_bytes_transferred_sum").map(|n|n/dt/1e6),
                "failures":delta("mooncake_num_failed_transfers_total"),
                "ttft":latency("time_to_first_token_seconds"),"tpot":latency("request_time_per_output_token_seconds")});
            if t["role"] == "service"
                && ["input", "output"]
                    .iter()
                    .any(|k| t["window"][*k].as_f64().is_some_and(|n| n > 0.0))
            {
                t["phase"] = json!("running");
            }
        }
    }
}

fn array(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn num(v: &Value) -> Option<u32> {
    v.as_str()
        .and_then(|s| s.parse().ok())
        .or_else(|| v.as_u64().and_then(|n| n.try_into().ok()))
}
fn after<'a>(s: &'a str, label: &str) -> &'a str {
    s.split_once(label)
        .map(|(_, v)| v.trim_start().lines().next().unwrap_or("").trim())
        .unwrap_or("")
}

pub fn fabric(text: &str) -> Value {
    let Some((pod, rest)) = text.split_once("::CONFIG\n") else {
        return Value::Null;
    };
    let mut blocks = rest.split("::CARD ");
    let root: Value = serde_json::from_str(blocks.next().unwrap_or("")).unwrap_or_default();
    let mut links = vec![];
    let mut ids = vec![];
    for block in blocks.take(32) {
        let Some((number, body)) = block.split_once('\n') else {
            continue;
        };
        let Ok(id) = number.trim().parse::<u32>() else {
            continue;
        };
        ids.push(id);
        let mut cross = BTreeSet::new();
        let mut clos = BTreeSet::new();
        let mut local = None;
        if let Some(rank) = array(&root["rank_list"])
            .iter()
            .find(|r| num(&r["device_id"]) == Some(id))
        {
            local = num(&rank["local_id"]);
            for level in array(&rank["level_list"]) {
                for addr in array(&level["rank_addr_list"]) {
                    if addr["addr_type"] == "EID" {
                        for p in array(&addr["ports"]).iter().filter_map(Value::as_str) {
                            if matches!(p.as_bytes(), [b'0', b'/', b'1'..=b'8']) {
                                cross.insert(p);
                            }
                        }
                    }
                    if level["net_type"] == "CLOS" && addr["plane_id"] == "plane_uboe" {
                        if let Some(a) = addr["addr"].as_str() {
                            clos.insert(a);
                        }
                    }
                }
            }
        }
        let (mut ub, mut eth, mut ub_up, mut eth_up, mut cross_up) = (0, 0, 0, 0, 0);
        let (mut bond, mut ip) = ("", "");
        let mut down = vec![];
        for line in body.lines().filter(|l| l.starts_with('|')) {
            let row = fields(line);
            if row.len() >= 2 && row[0].starts_with("bond") {
                bond = row[0];
                if row[1].parse::<std::net::IpAddr>().is_ok() {
                    ip = row[1]
                }
            }
            if row.len() < 5 || !matches!(row[3], "ETH" | "UB") || !matches!(row[4], "UP" | "DOWN")
            {
                continue;
            }
            let port = format!("{}/{}", row[0], row[1]);
            let up = i32::from(row[4] == "UP");
            if up == 0 {
                down.push(format!("{} {}", row[3], port))
            }
            if row[3] == "UB" {
                ub += 1;
                ub_up += up;
                if cross.contains(port.as_str()) {
                    cross_up += up
                }
            } else {
                eth += 1;
                eth_up += up
            }
        }
        let mut neighbors = vec![];
        for (offset, _) in body.match_indices("LLDP neighbor info:") {
            let dev = body[..offset]
                .lines()
                .next_back()
                .unwrap_or("")
                .trim()
                .strip_prefix("[dev_name:")
                .and_then(|s| s.strip_suffix(']'))
                .unwrap_or("")
                .trim();
            let part = body[offset..].split("[dev_name:").next().unwrap_or("");
            let chassis = after(part, "Chassis ID TLV")
                .strip_prefix("MAC:")
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            let port = after(part, "Port ID TLV")
                .strip_prefix("Ifname:")
                .unwrap_or("")
                .trim();
            let name = after(part, "System Name TLV");
            if chassis.len() == 17 && !port.is_empty() {
                neighbors.push(json!({"chassis":chassis,"name":name,"port":port,"dev":dev}))
            }
        }
        let roce = body
            .lines()
            .filter_map(|s| s.strip_prefix("::ROCE "))
            .find(|s| matches!(*s, "UP" | "DOWN"));
        links.push(json!({"roce":roce,"id":id,"ub":ub,"eth":eth,"ubUp":ub_up,"ethUp":eth_up,"crossUp":cross_up,
            "down":down,"ip":ip,"bond":bond,"neighbors":neighbors,"local":local,"cross":cross,"clos":clos}));
    }
    if ids.is_empty() {
        return Value::Null;
    }
    let mut matrix = BTreeMap::new();
    for line in pod.lines() {
        let mut row = line.split_whitespace();
        if let Some(i) = row
            .next()
            .and_then(|x| x.strip_prefix("NPU"))
            .and_then(|x| x.parse::<u32>().ok())
        {
            let cells: Vec<_> = row.take(ids.len()).collect();
            if cells.len() == ids.len() && cells.contains(&"X") {
                matrix.insert(i, cells);
            }
        }
    }
    let pairs = if ids.iter().all(|id| matrix.contains_key(id)) {
        let mut count = 0;
        for (i, a) in ids.iter().enumerate() {
            for (j, b) in ids.iter().enumerate() {
                if i < j && matrix[a][j] == "UB" && matrix[b][i] == "UB" {
                    count += 1
                }
            }
        }
        Some(count)
    } else {
        None
    };
    let number = |key: &str| {
        after(pod, key)
            .trim_start_matches(':')
            .trim()
            .parse::<u32>()
            .map(|i| i.to_string())
            .unwrap_or_default()
    };
    let mut paths = BTreeMap::new();
    for (i, row) in &matrix {
        for (j, cell) in row.iter().enumerate() {
            if *i < ids[j] && cell.starts_with("HCC") {
                *paths.entry("HCCS").or_insert(0u32) += 1
            }
        }
    }
    json!({"paths":paths,"pod":number("Super Pod ID"),"size":number("Super Pod Size"),"index":number("Server Index"),"pairs":pairs,"links":links})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn observed_transports() {
        let v =
            fabric("NPU0 X HCCS_SW\nNPU1 HCCS_SW X\n::CONFIG\n{}\n::CARD 0\n::ROCE UP\n::CARD 1\n");
        assert_eq!(v["paths"]["HCCS"], 1);
        assert_eq!(v["links"][0]["roce"], "UP");
        assert!(v["links"][1]["roce"].is_null());
    }
    #[test]
    fn mixed_card_formats() {
        let info="| 1 910B3 | OK | 170.5 56 0 / 0 |\n| 0 1 | 0000:03:00.0 | 53 0 / 0 20480 / 65536 |\n| 2 910_9391 | OK | 88 45 | 0 / 0 |\n| 0 2 | bus | 8% 0 / 0 | 4096 / 65536 |\n";
        let (cards, _) = super::cards(info);
        assert_eq!(cards.len(), 2);
        assert_eq!(cards[0]["util"], 53);
        assert_eq!(cards[1]["used"], 4096);
        assert!(super::cards("| 2 910B | OK | unknown |").0.is_empty());
    }
    #[test]
    fn cards_and_container_mapping() {
        let (devices,active)=cards("| 0 | Ascend950DT | OK | 180.5 40 0 / 0 |\n| | | NA | 12 0 / 0 5092 / 98304 |\n| 0 | 123 | worker | 4096 | NA |");
        assert_eq!(devices[0]["util"], 12);
        assert_eq!(devices[0]["used"], 5092);
        let nfs = "M\t192.0.2.17:/exports/example\t/mnt/example\t192.0.2.17\t4.2\trw\n";
        let result=workloads(&format!("{nfs}{nfs}C\tservice-one\nP\t123\tdocker\tservice-one\tservice\tvLLM\tModel\t8080\tPEER2PEER\nA\t123\t111\nOK\n"),&active);
        assert_eq!(result["storage"]["mounts"].as_array().unwrap().len(), 1);
        let p = &result["tasks"]["processes"][0];
        assert_eq!(p["cards"], json!([0]));
        assert_eq!(p["priority"], "PEER2PEER");
        assert_eq!(p["parent"], 111);
        assert_eq!(p["container"], "service-one");
    }
    #[test]
    fn service_phases_need_evidence_from_the_same_process() {
        let sample = |extra: &str| {
            workloads(
                &format!("P\t5\tdocker\tlab\tservice\tvLLM\ttest\t8000\tunset\n{extra}"),
                &Active::new(),
            )
        };
        for phase in ["starting", "loading", "warmup", "listening"] {
            let v = sample(&format!("H\t5\t{phase}\n"));
            assert_eq!(v["tasks"]["processes"][0]["phase"], phase);
        }
        for extra in [
            "",
            "H\t5\trunning",
            "H\t6\tloading",
            "V\t5\tgeneration_tokens_total\t20",
        ] {
            assert_eq!(sample(extra)["tasks"]["processes"][0]["phase"], "unknown");
        }
        let gauge = |n, tokens| {
            let counts = format!(
                "V\t5\tnum_requests_running\t{n}\nV\t5\tgeneration_tokens_total\t{tokens}\n"
            );
            sample(&format!("H\t5\tlistening\n{counts}"))
        };
        let mut prior = gauge(0, 50);
        compare_work(&Value::Null, &mut prior, 1000);
        assert_eq!(prior["tasks"]["processes"][0]["phase"], "ready");
        assert_eq!(gauge(1, 50)["tasks"]["processes"][0]["phase"], "running");
        for (tokens, now, expected) in [
            (60, 11000, "running"),
            (50, 11000, "ready"),
            (20, 11000, "ready"),
            (60, 35000, "ready"),
        ] {
            let mut next = gauge(0, tokens);
            compare_work(&prior, &mut next, now);
            assert_eq!(next["tasks"]["processes"][0]["phase"], expected);
        }
    }
    #[test]
    fn service_windows_and_files() {
        let raw="P\t5\tdocker\tapp\tservice\tvLLM\ttest\t7100\tPEER2PEER\nK\t5\tkv_consumer\tMooncakeConnectorV2\t\nV\t5\tgeneration_tokens_total\t20\nV\t5\tmooncake_bytes_transferred_sum\t2000000\nV\t5\ttime_to_first_token_seconds_sum\t2\nV\t5\ttime_to_first_token_seconds_count\t4\nF\t5\tdocker\tapp\t192.0.2.17:/share\tw.safetensors\t18\t1\nOK\n";
        let mut first = workloads(raw, &Active::new());
        compare_work(&Value::Null, &mut first, 1000);
        let mut next = workloads(
            &raw.replace("\t20\n", "\t40\n")
                .replace("\t2\n", "\t3\n")
                .replace("\t4\n", "\t6\n")
                .replace("\t1\n", "\t10\n"),
            &Active::new(),
        );
        compare_work(&first, &mut next, 11000);
        let p = &next["tasks"]["processes"][0];
        assert_eq!(p["stage"], "kv_consumer");
        assert_eq!(p["window"]["ttft"], 500.);
        assert_eq!(p["window"]["kv"], 0.);
        assert_eq!(p["window"]["output"], 2.);
        assert_eq!(next["storage"]["files"][0]["moved"], true);
        compare_work(&next, &mut first, 21000);
        assert!(first["tasks"]["processes"][0]["window"]["output"].is_null());
    }
    #[test]
    fn lldp_keeps_local_port_identity() {
        let d=fabric("::CONFIG\n{}\n::CARD 2\n[dev_name:ethA] LLDP neighbor info:\nChassis ID TLV\n MAC: aa:bb:cc:dd:ee:01\nPort ID TLV\n Ifname: 400GE1/0/1\n[dev_name:ethB] LLDP neighbor info:\nChassis ID TLV\n MAC: aa:bb:cc:dd:ee:02\nPort ID TLV\n Ifname: 400GE1/0/2\n");
        let neighbors = &d["links"][0]["neighbors"];
        assert_eq!(neighbors[0]["dev"], "ethA");
        assert_eq!(neighbors[1]["dev"], "ethB");
        assert_eq!(neighbors[1]["port"], "400GE1/0/2");
    }
    #[test]
    fn topology_and_down_ports() {
        let result=fabric("Super Pod ID : 2\nNPU0 X UB\nNPU1 UB X\n::CONFIG\n{}\n::CARD 0\n| 0 | 1 | 400 | UB | UP |\n| 1 | 9 | 200 | ETH | DOWN |\n::CARD 1\n");
        assert_eq!(result["pairs"], 1);
        assert_eq!(result["links"][0]["down"][0], "ETH 1/9");
    }
}
