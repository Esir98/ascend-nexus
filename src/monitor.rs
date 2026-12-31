use super::{inventory, native::Pool, Inventory, OPERATION};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const INTERVAL: Duration = Duration::from_secs(2);
const RETRY: Duration = Duration::from_secs(10);
const EMPTY: &str = r#"{"time":0,"hosts":[]}"#;
fn now() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

struct Monitor {
    revision: u128,
    rows: String,
    latest: String,
    busy: bool,
    fresh: bool,
    failed: bool,
    saved: bool,
    reload: bool,
    force: bool,
}

static STATE: LazyLock<Mutex<Monitor>> = LazyLock::new(|| {
    Mutex::new(Monitor {
        revision: now(),
        rows: "[]".into(),
        latest: EMPTY.into(),
        busy: true,
        fresh: false,
        failed: false,
        saved: true,
        reload: false,
        force: false,
    })
});

fn cache_path() -> Option<PathBuf> {
    Some(
        PathBuf::from(std::env::var_os("USERPROFILE")?)
            .join("AppData/Local/AscendNexus/latest.json"),
    )
}

fn save(path: &Path, rows: &str, sample: &str) -> io::Result<()> {
    fs::create_dir_all(path.parent().unwrap())?;
    let temp = path.with_extension("tmp");
    let mut file = fs::File::create(&temp)?;
    write!(file, r#"{{"inventory":{rows},"snapshot":{sample}}}"#)?;
    file.sync_all()?;
    drop(file);
    fs::rename(temp, path)
}

// Never restore readings from a different roster, group or trust state.
fn restore(path: &Path, rows: &str) -> Option<String> {
    if path.metadata().ok()?.len() > 134_217_728 {
        return None;
    }
    let raw = fs::read_to_string(path).ok()?;
    let prefix = format!(r#"{{"inventory":{rows},"snapshot":"#);
    let sample = raw.strip_prefix(&prefix)?.strip_suffix('}')?;
    let data: serde_json::Value = serde_json::from_str(sample).ok()?;
    (data["time"].is_u64() && data["hosts"].is_array()).then(|| sample.to_owned())
}

pub fn state(version: u128) -> String {
    let s = STATE.lock().unwrap();
    let mut body = format!(
        r#"{{"revision":{},"busy":{},"fresh":{},"failed":{},"saved":{},"interval":{}"#,
        s.revision,
        s.busy,
        s.fresh,
        s.failed,
        s.saved,
        INTERVAL.as_secs()
    );
    if version != s.revision {
        body.push_str(r#","rows":"#);
        body.push_str(&s.rows);
        body.push_str(r#","snapshot":"#);
        body.push_str(&s.latest);
    }
    body.push('}');
    body
}

pub fn changed(rows: &str) {
    let mut s = STATE.lock().unwrap();
    s.rows = rows.into();
    s.latest = EMPTY.into();
    s.fresh = false;
    s.reload = true;
    crate::history::clear();
    s.busy = true;
    s.revision += 1;
}

pub fn refresh() -> Result<String, &'static str> {
    let mut s = STATE.lock().unwrap();
    s.force = true;
    s.busy = true;
    Ok(r#"{"accepted":true}"#.into())
}

fn held(sample: &str, id: u8) -> bool {
    sample.contains(&format!(r#"{{"id":{id},"status":"auth"}}"#))
}

struct Device {
    id: u8,
    known: bool,
    paused: bool,
    due: Instant,
    sent: Option<Instant>,
    force: bool,
    row: String,
}

fn missing(id: u8, status: &str) -> String {
    format!(r#"{{"id":{id},"status":"{status}"}}"#)
}

impl Device {
    fn update(&mut self, result: crate::devices::Result<String>) {
        let Some(start) = self.sent.take() else {
            return;
        };
        let id = self.id;
        if let Ok(json) = result {
            self.row = format!(
                r#"{{"id":{id},"status":"ok","at":{},"data":{json}}}"#,
                now()
            );
            self.due = (start + INTERVAL).max(Instant::now() + Duration::from_millis(100));
        } else {
            let status = match result.unwrap_err() {
                key @ ("auth" | "hostkey" | "timeout" | "ssh" | "local") => key,
                _ => "probe",
            };
            self.paused = matches!(status, "auth" | "hostkey" | "local");
            self.row = missing(id, status);
            self.due = Instant::now() + if status == "probe" { INTERVAL } else { RETRY };
        }
    }
}

fn roster_stamp() -> [Option<SystemTime>; 3] {
    let home = PathBuf::from(std::env::var_os("USERPROFILE").unwrap_or_default());
    let legacy = crate::profiles::legacy_file().unwrap_or_default();
    [
        legacy,
        home.join(".ssh/known_hosts"),
        crate::profiles::path().unwrap_or_default(),
    ]
    .map(|f| fs::metadata(f).and_then(|m| m.modified()).ok())
}

fn publish(list: &Inventory, devices: &[Device]) -> String {
    let rows = devices
        .iter()
        .map(|d| d.row.as_str())
        .collect::<Vec<_>>()
        .join(",");
    let data = format!(r#"{{"time":{},"hosts":[{rows}]}}"#, now());
    let mut s = STATE.lock().unwrap();
    if !s.reload && s.rows == list.json {
        s.latest.clone_from(&data);
        s.revision += 1;
        s.fresh = true;
        s.failed = false;
        s.busy = s.force;
    }
    data
}

fn run(list: Inventory, stamp: [Option<SystemTime>; 3]) -> io::Result<()> {
    let path = cache_path();
    let cached = path.as_ref().and_then(|p| restore(p, &list.json));
    let mut devices = {
        let mut s = STATE.lock().unwrap();
        if s.reload {
            return Ok(());
        }
        if s.rows != list.json {
            s.latest = EMPTY.into();
            s.fresh = false;
            crate::history::clear();
        }
        if s.latest == EMPTY {
            if let Some(data) = cached {
                s.latest = data;
            }
        }
        s.rows.clone_from(&list.json);
        s.busy = true;
        s.failed = false;
        s.revision += 1;
        list.hosts
            .iter()
            .map(|h| {
                let id = h.id;
                let paused = h.known && held(&s.latest, id);
                let status = if !h.known {
                    "pending"
                } else if paused {
                    "auth"
                } else {
                    "new"
                };
                Device {
                    id,
                    known: h.known,
                    paused,
                    due: Instant::now(),
                    sent: None,
                    force: false,
                    row: missing(id, status),
                }
            })
            .collect::<Vec<_>>()
    };
    let mut pool: Option<Pool> = None;
    let mut dirty = devices.iter().all(|d| !d.known || d.paused);
    let mut save_at = Instant::now();
    let mut pending_save = None;
    let mut check_at = Instant::now();
    let mut offset = 0usize;
    loop {
        if Instant::now() >= check_at {
            check_at = Instant::now() + Duration::from_secs(1);
            if roster_stamp() != stamp {
                return Ok(());
            }
        }
        {
            let mut s = STATE.lock().unwrap();
            if s.reload {
                return Ok(());
            }
            if std::mem::take(&mut s.force) {
                for d in devices.iter_mut().filter(|d| d.known) {
                    d.force = true;
                    d.paused = false;
                    d.due = Instant::now();
                }
                dirty |= devices.iter().all(|d| !d.known);
            }
        }
        if let Some(b) = &mut pool {
            loop {
                match b.replies.try_recv() {
                    Ok((id, result)) => {
                        if let Some(d) = devices.iter_mut().find(|d| d.id == id) {
                            d.update(result);
                            dirty = true;
                        }
                    }
                    Err(mpsc::TryRecvError::Empty) => break,
                    Err(_) => return Err(io::Error::other("pool stopped")),
                }
            }
        }
        let mut available =
            16usize.saturating_sub(devices.iter().filter(|d| d.sent.is_some()).count());
        let size = devices.len();
        let first = offset;
        for index in 0..size {
            let slot = (first + index) % size;
            let d = &mut devices[slot];
            if d.sent
                .is_some_and(|t| t.elapsed() > Duration::from_secs(48))
            {
                return Err(io::Error::other("pool timeout"));
            }
            if available == 0
                || !d.known
                || d.paused
                || d.sent.is_some()
                || (!d.force && Instant::now() < d.due)
            {
                continue;
            }
            let Ok(_guard) = OPERATION.try_lock() else {
                break;
            };
            if STATE.lock().unwrap().reload {
                return Ok(());
            }
            if pool.is_none() {
                pool = Some(Pool::start()?);
            }
            pool.as_mut().unwrap().request(d.id, d.force)?;
            d.sent = Some(Instant::now());
            d.force = false;
            offset = slot + 1;
            available -= 1;
        }
        if dirty {
            pending_save = Some(publish(&list, &devices));
            dirty = false;
        }
        if Instant::now() >= save_at {
            if let Some(data) = pending_save.take() {
                let state = STATE.lock().unwrap();
                if state.reload || state.rows != list.json {
                    return Ok(());
                }
                crate::history::record(&list.json, &data);
                drop(state);
                let saved = path
                    .as_ref()
                    .is_some_and(|p| save(p, &list.json, &data).is_ok());
                STATE.lock().unwrap().saved = saved;
                save_at = Instant::now() + INTERVAL;
            }
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

pub fn schedule() {
    loop {
        let lock = OPERATION.lock().unwrap();
        STATE.lock().unwrap().reload = false;
        let stamp = roster_stamp();
        let current = inventory().map(|list| (list, stamp));
        drop(lock);
        if let Ok((list, stamp)) = current {
            if run(list, stamp).is_ok() {
                continue;
            }
        }
        {
            let mut s = STATE.lock().unwrap();
            s.failed = true;
            s.busy = false;
            s.fresh = false;
        }
        for _ in 0..100 {
            std::thread::sleep(Duration::from_millis(100));
            let s = STATE.lock().unwrap();
            if s.force || s.reload {
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offline_clears_data_and_auth_pauses() {
        let mut device = Device {
            id: 93,
            known: true,
            paused: false,
            due: Instant::now(),
            sent: Some(Instant::now()),
            force: false,
            row: String::new(),
        };
        device.update(Ok("{}".into()));
        assert!(device.row.contains("data"));
        for status in ["timeout", "probe", "auth"] {
            device.sent = Some(Instant::now());
            device.update(Err(status));
            assert_eq!(device.row, missing(93, status));
            assert_eq!(device.paused, status == "auth");
        }
    }
    #[test]
    fn cache_is_replaced_and_bound_to_inventory() {
        let path = std::env::temp_dir().join(format!("nexus-test-{}.json", std::process::id()));
        let rows = r#"[{"id":33,"group":"A","known":true}]"#;
        let before = r#"{"time":1,"hosts":[{"id":33,"status":"auth"}]}"#;
        let after = r#"{"time":2,"hosts":[{"id":33,"status":"timeout"}]}"#;
        save(&path, rows, before).unwrap();
        assert!(held(&restore(&path, rows).unwrap(), 33));
        assert!(!held(before, 3));
        assert!(restore(&path, "[]").is_none());
        save(&path, rows, after).unwrap();
        assert_eq!(restore(&path, rows).unwrap(), after);
        fs::write(&path, b"truncated").unwrap();
        assert!(restore(&path, rows).is_none());
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn status_needs_header_and_unchanged_revision_omits_sample() {
        use super::super::{route, Route, BIND};
        let req = format!("GET /api/state/0 HTTP/1.1\r\nHost: {BIND}");
        assert_eq!(route(&req), Route::Denied);
        assert_eq!(route(&format!("{req}\r\nX-Nexus-Scan: 1")), Route::State(0));
        assert!(state(0).contains("\"snapshot\""));
        let rev = STATE.lock().unwrap().revision;
        assert!(!state(rev).contains("\"snapshot\""));
    }
}
