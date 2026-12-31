//! Small, per-SSH-session windows. The summary travels with its source frame.
use crate::metrics::Active;
use serde_json::{json, Value};
use std::collections::{BTreeMap, VecDeque};

#[derive(Default)]
pub struct Window {
    pub limits: crate::profiles::Limits,
    samples: VecDeque<Sample>,
    last_work: u64,
    queues: BTreeMap<(u64, String), (u64, u32)>,
}
struct Sample {
    at: u64,
    cards: BTreeMap<u32, Reading>,
}
const EXTRA: [&str; 2] = ["aiCore", "aiCube"];
struct Reading {
    util: u32,
    // Only the NPU Util window and exclusive sibling PIDs drive alarms.
    group: Vec<u32>,
    extra: [Option<f64>; 2],
}

fn mean(sum: f64, samples: u32) -> f64 {
    if sum == 0.0 {
        0.0
    } else {
        ((sum * 10.0 / samples as f64).round() / 10.0).max(0.1)
    }
}

fn workers(work: &Value, live: &Active) -> BTreeMap<u32, Vec<u32>> {
    let mut groups = BTreeMap::new();
    let mut by_card = BTreeMap::new();
    for p in work["tasks"]["processes"].as_array().into_iter().flatten() {
        let (Some(pid), Some(parent)) = (p["pid"].as_u64(), p["parent"].as_u64()) else {
            continue;
        };
        let pid = pid as u32;
        let Some(ids) = live.get(&pid) else { continue };
        if parent <= 1
            || p["scope"] == "unknown"
            || ids.iter().any(|id| {
                live.iter()
                    .any(|(&other, cards)| other != pid && cards.contains(id))
            })
        {
            continue;
        }
        let key = (
            parent,
            p["scope"].as_str(),
            p["container"].as_str(),
            p["tool"].as_str(),
        );
        groups.entry(key).or_insert_with(Vec::new).push(pid);
    }
    for mut pids in groups.into_values() {
        pids.sort_unstable();
        let ids: Vec<_> = pids
            .iter()
            .flat_map(|pid| live[pid].iter().copied())
            .collect();
        if ids.len() >= 3 {
            for id in ids {
                by_card.insert(id, pids.clone());
            }
        }
    }
    by_card
}

impl Window {
    pub fn observe(&mut self, now: u64, cards: &[Value], live: &Active, work: &Value) -> Value {
        if self
            .samples
            .back()
            .is_some_and(|s| now < s.at || now - s.at > 5500)
        {
            *self = Self::default();
        }
        let at = work["at"].as_u64().unwrap_or(0);
        let fresh = at > 0 && (at..=at + 22000).contains(&now);
        if !fresh {
            self.queues.clear();
            self.last_work = 0;
        } else if self.last_work != at {
            let old = std::mem::take(&mut self.queues);
            for p in work["tasks"]["processes"].as_array().into_iter().flatten() {
                if p["role"] != "service"
                    || !p["metrics"]["num_requests_waiting"]
                        .as_f64()
                        .is_some_and(|n| n > 0.)
                {
                    continue;
                }
                let key = (
                    p["pid"].as_u64().unwrap_or(0),
                    p["port"].as_str().unwrap_or("").to_string(),
                );
                let (start, n) = old
                    .get(&key)
                    .copied()
                    .filter(|_| at > self.last_work && at - self.last_work <= 22000)
                    .unwrap_or((at, 0));
                self.queues.insert(key, (start, n + 1));
            }
            self.last_work = at;
        }
        let queues: Vec<_> = self
            .queues
            .iter()
            .filter(|(_, (start, n))| *n >= 3 && at - *start >= 18000)
            .map(|((pid, _), (start, n))| json!({"pid":pid,"secs":(at-start)/1000,"n":n}))
            .collect();
        let mut groups = if fresh {
            workers(work, live)
        } else {
            Default::default()
        };
        let rows = cards
            .iter()
            .filter_map(|c| {
                let id = c["id"].as_u64()? as u32;
                let util = c["util"].as_u64()?;
                (util <= 100).then(|| {
                    let extra =
                        EXTRA.map(|key| c[key].as_f64().filter(|v| (0.0..=100.0).contains(v)));
                    let reading = Reading {
                        util: util as u32,
                        group: groups.remove(&id).unwrap_or_default(),
                        extra,
                    };
                    (id, reading)
                })
            })
            .collect();
        if self.samples.back().is_some_and(|s| now - s.at < 1000) {
            self.samples.pop_back();
        }
        self.samples.push_back(Sample {
            at: now,
            cards: rows,
        });
        while self.samples.front().is_some_and(|s| now - s.at > 30000) {
            self.samples.pop_front();
        }
        let latest = self.samples.back().unwrap();
        let oldest = self.samples.front().unwrap().at;
        let mut avg = BTreeMap::new();
        let mut peak = BTreeMap::new();
        let mut spans = BTreeMap::new();
        let mut extras = EXTRA.map(|_| BTreeMap::new());
        let mut slow = vec![];
        let mut busy = vec![];
        let mut compared = 0;
        for (&id, current) in &latest.cards {
            let group = &current.group;
            let (mut total, mut n, mut start, mut max) = (0, 0, now, 0);
            let (mut hits, mut count, mut refs, mut own, mut first) = (0, 0, 0, 0, now);
            for s in self.samples.iter().rev() {
                let Some(reading) = s.cards.get(&id) else {
                    break;
                };
                let v = reading.util;
                n += 1;
                total += v;
                max = max.max(v);
                start = s.at;
                if group.is_empty() || &reading.group != group || n != count + 1 {
                    continue;
                }
                let mut peers: Vec<_> = s
                    .cards
                    .iter()
                    .filter(|(other, r)| **other != id && &r.group == group)
                    .map(|(_, r)| r.util)
                    .collect();
                if peers.len() < 2 {
                    continue;
                }
                peers.sort_unstable();
                let mid = (peers[peers.len() / 2] + peers[(peers.len() - 1) / 2]) / 2;
                count += 1;
                refs += mid;
                own += v;
                first = s.at;
                if mid >= self.limits.peer && v <= mid / 2 {
                    hits += 1;
                }
            }
            avg.insert(id, mean(total as f64, n));
            peak.insert(id, max);
            if start != oldest {
                spans.insert(id, json!({"samples":n,"secs":(now-start)/1000}));
            }
            // A disabled or unavailable counter ends its own window. Never bridge
            // a collection gap or fill it with a zero from another counter.
            for (i, by_card) in extras.iter_mut().enumerate() {
                if current.extra[i].is_none() {
                    continue;
                }
                let (mut sum, mut high, mut size, mut from) = (0.0, 0.0_f64, 0, now);
                for s in self.samples.iter().rev() {
                    let Some(value) = s.cards.get(&id).and_then(|r| r.extra[i]) else {
                        break;
                    };
                    sum += value;
                    high = high.max(value);
                    size += 1;
                    from = s.at;
                }
                by_card.insert(
                    id,
                    json!({"avg":mean(sum,size),"peak":high,
                    "samples":size,"secs":(now-from)/1000}),
                );
            }
            if n >= 10 && now - start >= 20000 && total >= self.limits.busy * n {
                busy.push(id);
            }
            if count >= 10 && now - first >= 20000 {
                compared += 1;
                if hits * 5 >= count * 4 {
                    slow.push(json!({"id":id,"avg":own/count,"peers":refs/count,"hits":hits,"samples":count,"secs":(now-first)/1000}));
                }
            }
        }
        let mut analysis = json!({"avg":avg,"peak":peak,"busy":busy,"slow":slow,
            "compared":compared,"queues":queues,"secs":(now-oldest)/1000,"samples":self.samples.len()});
        if !spans.is_empty() {
            analysis["spans"] = json!(spans);
        }
        for (key, values) in EXTRA.into_iter().zip(extras) {
            if !values.is_empty() {
                analysis[key] = json!(values);
            }
        }
        analysis
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn frame(w: &mut Window, t: u64, work_at: u64, low: u32, ppid: u32, waiting: u32) -> Value {
        let live = (0..4).map(|id| (id + 100, vec![id])).collect();
        let cards: Vec<_> = (0..4)
            .map(|id| json!({"id":id,"util":if id==3{low}else{94}}))
            .collect();
        let mut tasks: Vec<_>=(0..4).map(|id|json!({"pid":id+100,"parent":if id==3{ppid}else{10},"scope":"docker","container":"a","tool":"worker"})).collect();
        tasks.push(json!({"pid":9,"role":"service","port":"8080","metrics":{"num_requests_waiting":waiting}}));
        w.observe(
            t,
            &cards,
            &live,
            &json!({"at":work_at,"tasks":{"processes":tasks}}),
        )
    }
    #[test]
    fn sustained_skew_queue_and_recovery() {
        let mut w = Window::default();
        for i in 0..10 {
            let x = frame(&mut w, 1000 + 2000 * i, 1000 + 10000 * (i / 5), 10, 10, 3);
            assert_eq!(x["slow"], json!([]));
            assert_eq!(x["queues"], json!([]));
        }
        let x = frame(&mut w, 21000, 21000, 10, 10, 3);
        assert_eq!(x["slow"][0]["id"], 3);
        assert_eq!(x["busy"], json!([0, 1, 2]));
        assert_eq!(x["queues"][0]["n"], 3);
        for i in 1..=5 {
            let x = frame(&mut w, 21000 + i * 2000, 22000, 94, 10, 0);
            assert_eq!(x["queues"], json!([]));
        }
        assert_eq!(frame(&mut w, 33000, 32000, 94, 10, 0)["slow"], json!([]));
    }
    #[test]
    fn independent_jobs_stale_data_and_gaps_do_not_alert() {
        let mut w = Window::default();
        for i in 0..18 {
            let x = frame(&mut w, 1000 + 2000 * i, 1000, 0, 11, 5);
            assert_eq!(x["slow"], json!([]));
            assert_eq!(x["queues"], json!([]));
        }
        let x = frame(&mut w, 60000, 60000, 10, 10, 5);
        assert_eq!(x["samples"], 1);
        assert_eq!(x["busy"], json!([]));
    }
    #[test]
    fn short_spikes_and_rolling_peaks() {
        let mut w = Window::default();
        let mut x = Value::Null;
        for i in 0..15 {
            let card = json!({"id":5,"util":if i == 0 {29} else {0},"aiCore":100});
            x = w.observe(i * 2000, &[card], &Active::new(), &Value::Null);
        }
        assert_eq!(x["avg"]["5"], 1.9);
        assert_eq!(x["peak"]["5"], 29);
        assert_eq!(x["samples"], 15);
        assert_eq!(x["secs"], 28);
        assert_eq!(x["aiCore"]["5"]["avg"], 100.0);
        assert!(x["aiCube"].is_null());
        assert_eq!(x["busy"], json!([]));
        let card = json!({"id":5,"util":0});
        let edge = w.observe(30000, &[card.clone()], &Active::new(), &Value::Null);
        assert_eq!(edge["peak"]["5"], 29);
        assert!(edge["aiCore"].is_null());
        let later = w.observe(32000, &[card], &Active::new(), &Value::Null);
        assert_eq!(later["peak"]["5"], 0);
        assert_eq!(later["avg"]["5"], 0.0);
    }
    #[test]
    fn counters_keep_independent_windows_by_card() {
        let mut w = Window::default();
        let mut observe = |at, cards: &[Value]| w.observe(at, cards, &Active::new(), &Value::Null);
        observe(1000, &[json!({"id":4,"util":94,"aiCore":63,"aiCube":0})]);
        let x = observe(
            3000,
            &[
                json!({"id":9,"util":4,"aiCore":100,"aiCube":-1}),
                json!({"id":4,"util":92,"aiCube":12.2}),
            ],
        );
        assert_eq!(x["spans"]["9"], json!({"samples":1,"secs":0}));
        assert_eq!(x["peak"]["4"], 94);
        assert_eq!(x["peak"]["9"], 4);
        assert!(x["aiCore"]["4"].is_null());
        assert!(x["aiCube"]["9"].is_null());
        assert_eq!(
            x["aiCube"]["4"],
            json!({"avg":6.1,"peak":12.2,"samples":2,"secs":2})
        );
        let x = observe(5000, &[json!({"id":4,"util":93,"aiCore":0,"aiCube":101})]);
        assert_eq!(
            x["aiCore"]["4"],
            json!({"avg":0.0,"peak":0.0,"samples":1,"secs":0})
        );
        assert!(x["aiCube"].is_null());
        assert_eq!(x["avg"]["4"], 93.0);
        let x = observe(12000, &[json!({"id":4,"util":10,"aiCore":50})]);
        assert_eq!(x["peak"]["4"], 10);
        assert_eq!(x["aiCore"]["4"]["samples"], 1);
    }
}
