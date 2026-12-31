//! Short-lived requests from visible tabs. They cannot start new connections or
//! change the fleet's polling interval. Only existing devices can pick them up.
use serde::Deserialize;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    tab: u64,
    rev: u64,
    extended: bool,
    target: Option<(u8, u8)>,
}

#[derive(Default, Clone, Copy)]
pub struct Mode {
    pub extended: bool,
    pub focus: Option<u8>,
}

#[derive(Default)]
struct Leases(Vec<(Instant, Request)>);
static WATCH: Mutex<Leases> = Mutex::new(Leases(Vec::new()));
const TTL: Duration = Duration::from_secs(10);

impl Leases {
    fn reap(&mut self, now: Instant) {
        self.0
            .retain(|(t, _)| now.saturating_duration_since(*t) < TTL);
    }
    fn apply(&mut self, now: Instant, r: Request) {
        self.reap(now);
        self.0.retain(|(_, item)| item.tab != r.tab);
        if r.extended || r.target.is_some() {
            if self.0.len() >= 32 {
                self.0.remove(0);
            }
            self.0.push((now, r));
        }
    }
    fn mode(&mut self, now: Instant, id: u8) -> Mode {
        self.reap(now);
        Mode {
            extended: self.0.iter().any(|(_, r)| r.extended),
            focus: self
                .0
                .iter()
                .rev()
                .find_map(|(_, r)| r.target.filter(|p| p.0 == id).map(|p| p.1)),
        }
    }
}

pub fn mode(id: u8) -> Mode {
    WATCH.lock().unwrap().mode(Instant::now(), id)
}
pub fn clear() {
    WATCH.lock().unwrap().0.clear();
}
pub fn observe(input: &str, roster: &str) -> Result<String, &'static str> {
    let r: Request = serde_json::from_str(input).map_err(|_| "invalid_profile")?;
    let data: serde_json::Value = serde_json::from_str(roster).map_err(|_| "busy")?;
    if data["rev"].as_u64() != Some(r.rev) {
        return Err("busy");
    }
    if let Some((host, _)) = r.target {
        if r.extended
            || !data["rows"].as_array().is_some_and(|rows| {
                rows.iter()
                    .any(|row| row["known"] == true && row["id"] == host)
            })
        {
            return Err("invalid_profile");
        }
    }
    WATCH.lock().unwrap().apply(Instant::now(), r);
    Ok("{}".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn observer_is_transient_and_scoped() {
        let mut l = Leases::default();
        let at = Instant::now();
        let a = |tab, extended, target| Request {
            tab,
            rev: 1,
            extended,
            target,
        };
        l.apply(at, a(1, true, None));
        l.apply(at, a(2, false, Some((2, 0))));
        assert!(l.mode(at, 1).extended);
        assert_eq!(l.mode(at, 2).focus, Some(0));
        assert_eq!(l.mode(at, 1).focus, None);
        l.apply(at, a(1, false, None));
        assert!(!l.mode(at, 2).extended);
        assert_eq!(l.mode(at + TTL, 2).focus, None);
        assert!(observe(
            r#"{"tab":7,"extended":false,"target":[2,0],"rev":1}"#,
            r#"{"rows":[],"rev":1}"#
        )
        .is_err());
    }
}
