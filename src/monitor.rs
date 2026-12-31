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

// Each slot points into the latest snapshot. A client that skips several
// revisions needs only the most recent row for each host that changed.
#[derive(Default)]
struct DeltaIndex {
    base: u128,
    time: u128,
    slots: Vec<(u128, std::ops::Range<usize>)>,
}
impl DeltaIndex {
    fn update<'a>(
        &mut self,
        revision: u128,
        old: &str,
        rows: impl Iterator<Item = &'a str>,
    ) -> String {
        self.time = now();
        if self.slots.is_empty() {
            self.base = revision;
        }
        let mut data = format!(r#"{{"time":{},"hosts":["#, self.time);
        data.reserve(old.len());
        let mut size = 0;
        for (i, row) in rows.enumerate() {
            if i > 0 {
                data.push(',')
            }
            let start = data.len();
            data.push_str(row);
            let changed = self
                .slots
                .get(i)
                .filter(|(_, p)| old.get(p.clone()) == Some(row))
                .map_or(revision, |p| p.0);
            let item = (changed, start..data.len());
            if i < self.slots.len() {
                self.slots[i] = item
            } else {
                self.slots.push(item)
            }
            size += 1;
        }
        self.slots.truncate(size);
        data.push_str("]}");
        data
    }
    fn write(&self, since: u128, latest: &str, body: &mut String) {
        body.push_str(&format!(r#","delta":{{"time":{},"hosts":["#, self.time));
        let mut first = true;
        for (changed, range) in &self.slots {
            if *changed <= since {
                continue;
            }
            if !first {
                body.push(',')
            }
            body.push_str(&latest[range.clone()]);
            first = false;
        }
        body.push_str("]}");
    }
}

struct Monitor {
    index: DeltaIndex,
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
        index: Default::default(),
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

pub fn observe(body: &str) -> Result<String, &'static str> {
    let s = STATE.lock().unwrap();
    if s.reload || !s.fresh {
        return Err("busy");
    }
    crate::observe::observe(body, &s.rows)
}

pub fn with_current_cluster<T>(
    rev: Option<u64>,
    start: impl FnOnce(&serde_json::Value) -> Result<T, &'static str>,
) -> Result<T, &'static str> {
    let s = STATE.lock().unwrap();
    if !s.fresh || s.failed || s.reload {
        return Err("busy");
    }
    let info: serde_json::Value = serde_json::from_str(&s.rows).map_err(|_| "busy")?;
    if rev.is_some() && info["rev"].as_u64() != rev {
        return Err("stale");
    }
    start(&info)
}
pub fn view_state(version: u128, rows: &str) -> String {
    render(version, true, Some(rows))
}
pub fn state(version: u128, incremental: bool) -> String {
    render(version, incremental, None)
}
fn render(version: u128, incremental: bool, viewer: Option<&str>) -> String {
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
    if viewer.is_none() {
        crate::share::append_status(&mut body);
    }
    if incremental
        && version > 0
        && s.fresh
        && version < s.revision
        && !s.index.slots.is_empty()
        && version >= s.index.base
    {
        s.index.write(version, &s.latest, &mut body);
    } else if version != s.revision {
        body.push_str(r#","rows":"#);
        body.push_str(viewer.unwrap_or(&s.rows));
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
    s.index = Default::default();
    crate::share::revoke();
    crate::observe::clear();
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

fn publish(list: &Inventory, devices: &[Device]) {
    let mut s = STATE.lock().unwrap();
    if !s.reload && s.rows == list.json {
        s.revision += 1;
        let Monitor {
            revision,
            index,
            latest,
            ..
        } = &mut *s;
        *latest = index.update(*revision, latest, devices.iter().map(|d| d.row.as_str()));
        s.fresh = true;
        s.failed = false;
        s.busy = s.force;
    }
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
        s.index = Default::default();
        crate::share::suspend();
        s.fresh = false;
        crate::observe::clear();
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
    let mut pending_save = false;
    let mut check_at = Instant::now();
    let mut first_frame = true;
    let mut offset = 0usize;
    loop {
        if Instant::now() >= check_at {
            check_at = Instant::now() + Duration::from_secs(1);
            if roster_stamp() != stamp {
                return Ok(());
            }
            if !first_frame {
                crate::share::resume()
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
            publish(&list, &devices);
            if first_frame {
                first_frame = false;
                crate::share::resume()
            }
            pending_save = true;
            dirty = false;
        }
        if Instant::now() >= save_at {
            if std::mem::take(&mut pending_save) {
                let state = STATE.lock().unwrap();
                if state.reload || state.rows != list.json {
                    return Ok(());
                }
                let data = state.latest.clone();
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
    fn delta_keeps_last_change_across_skipped_polls() {
        let mut d = DeltaIndex::default();
        let row1 = r#"{"id":1,"status":"ok"}"#;
        let row2 = r#"{"id":2,"status":"ok"}"#;
        let row3 = r#"{"id":3,"status":"ok"}"#;
        let changed = r#"{"id":2,"status":"timeout"}"#;
        let offline = r#"{"id":1,"status":"ssh"}"#;
        let a = d.update(4, "", [row1, row2, row3].into_iter());
        let b = d.update(5, &a, [row1, changed, row3].into_iter());
        let c = d.update(6, &b, [offline, changed, row3].into_iter());
        assert_eq!(d.base, 4);
        for (since, count) in [(4, 2), (5, 1), (6, 0)] {
            let mut msg = String::from(r#"{"revision":6"#);
            d.write(since, &c, &mut msg);
            msg.push('}');
            let obj: serde_json::Value = serde_json::from_str(&msg).unwrap();
            assert_eq!(obj["delta"]["hosts"].as_array().unwrap().len(), count);
            if count > 0 {
                assert_eq!(obj["delta"]["hosts"][0]["status"], "ssh");
            }
        }
    }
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
        assert!(state(0, false).contains("\"snapshot\""));
        let rev = STATE.lock().unwrap().revision;
        assert!(!state(rev, false).contains("\"snapshot\""));
    }
}
