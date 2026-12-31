//! A read-only mirror of the active cluster. The LAN listener
//! does not use the desktop router and never sends requests to the SSH pool.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroize;
#[path = "share_credential.rs"]
mod vault;
use serde_json::{json, Value};
use std::{
    io::{self, Read},
    net::{Ipv4Addr, TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;

const VIEWER: &str = include_str!("../target/viewer.html");
const PORT: u16 = 38648;
static ACTIVE: std::sync::LazyLock<Mutex<Sharing>> =
    std::sync::LazyLock::new(|| Mutex::new(Sharing::load()));
static CLIENTS: AtomicUsize = AtomicUsize::new(0);
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Network {
    identity: [u8; 32],
    ip: Ipv4Addr,
    prefix: u8,
}
impl Network {
    fn accepts(self, peer: Ipv4Addr) -> bool {
        // Match only RFC 1918 and RFC 6598 space. The interface prefix may
        // narrow the permitted range, but must never widen its address block.
        let minimum = match self.ip.octets() {
            [10, ..] => 8,
            [172, 16..=31, ..] => 12,
            [192, 168, ..] => 16,
            [100, 64..=127, ..] => 10,
            _ => return false,
        };
        if !(minimum..=31).contains(&self.prefix) {
            return false;
        }
        let mask = u32::MAX << (32 - self.prefix);
        (u32::from(peer) & mask) == (u32::from(self.ip) & mask)
    }
    fn display(self) -> String {
        format!("{}/{}", self.ip, self.prefix)
    }
}

#[cfg(windows)]
fn networks() -> Result<Vec<Network>> {
    use windows_sys::Win32::{
        Foundation::ERROR_BUFFER_OVERFLOW,
        NetworkManagement::{IpHelper::*, Ndis::IfOperStatusUp},
        Networking::WinSock::{IpDadStatePreferred, AF_INET, SOCKADDR_IN},
    };
    // GetAdaptersAddresses owns no pointers after this aligned buffer is dropped.
    let mut bytes = 16_384u32;
    for _ in 0..3 {
        if bytes > 4 * 1024 * 1024 || bytes == 0 {
            break;
        }
        let mut buffer = vec![0u64; (bytes as usize).div_ceil(8)];
        let mut ptr = buffer.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        let flags = GAA_FLAG_SKIP_ANYCAST
            | GAA_FLAG_SKIP_MULTICAST
            | GAA_FLAG_SKIP_DNS_SERVER
            | GAA_FLAG_SKIP_FRIENDLY_NAME;
        let result = unsafe {
            GetAdaptersAddresses(AF_INET as u32, flags, std::ptr::null(), ptr, &mut bytes)
        };
        if result == ERROR_BUFFER_OVERFLOW {
            continue;
        }
        if result != 0 {
            break;
        }
        let mut output = Vec::new();
        // Only walk the OS-produced list while its backing allocation is live.
        unsafe {
            while let Some(adapter) = ptr.as_ref() {
                ptr = adapter.Next;
                if adapter.OperStatus != IfOperStatusUp
                    || !matches!(adapter.IfType, IF_TYPE_ETHERNET_CSMACD | IF_TYPE_IEEE80211)
                {
                    continue;
                }
                if adapter.AdapterName.is_null() {
                    continue;
                }
                let mut identity = Sha256::new();
                identity.update(std::ffi::CStr::from_ptr(adapter.AdapterName.cast()).to_bytes());
                let guid = &adapter.NetworkGuid;
                identity.update(guid.data1.to_le_bytes());
                identity.update(guid.data2.to_le_bytes());
                identity.update(guid.data3.to_le_bytes());
                identity.update(guid.data4);
                let identity: [u8; 32] = identity.finalize().into();
                let mut current = adapter.FirstUnicastAddress;
                while let Some(row) = current.as_ref() {
                    current = row.Next;
                    if row.DadState != IpDadStatePreferred
                        || row.Address.iSockaddrLength < std::mem::size_of::<SOCKADDR_IN>() as i32
                    {
                        continue;
                    }
                    let Some(addr) = row.Address.lpSockaddr.cast::<SOCKADDR_IN>().as_ref() else {
                        continue;
                    };
                    if addr.sin_family != AF_INET {
                        continue;
                    }
                    let ip = Ipv4Addr::from(addr.sin_addr.S_un.S_addr.to_ne_bytes());
                    let net = Network {
                        ip,
                        prefix: row.OnLinkPrefixLength,
                        identity,
                    };
                    if net.accepts(ip) && !output.contains(&net) {
                        output.push(net)
                    }
                }
            }
        }
        return Ok(output);
    }
    Err("adapters")
}
#[cfg(not(windows))]
fn networks() -> Result<Vec<Network>> {
    Ok(vec![])
}

fn fields(input: &Value, keys: &[&str]) -> Value {
    let mut out = json!({});
    for key in keys {
        if let Some(v) = input.get(key) {
            out[*key] = v.clone()
        }
    }
    out
}
// Keep the topology fields required for display. Cluster lists, credential
// groups, SSH ports and trust records belong exclusively to the operator.
fn roster(data: &Value) -> Result<String> {
    let cluster = &data["cluster"];
    let nodes = cluster["nodes"]
        .as_array()
        .filter(|n| !n.is_empty())
        .ok_or("empty")?;
    let mut display = fields(cluster, &["name", "positions", "pairs", "limits"]);
    display["nodes"] = Value::Array(
        nodes
            .iter()
            .map(|n| fields(n, &["id", "host", "name", "color", "rack"]))
            .collect(),
    );
    display["assets"] = Value::Array(
        cluster["assets"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|n| fields(n, &["name", "kind", "members", "host"]))
            .collect(),
    );
    Ok(json!({"rev":1,"cluster":display}).to_string())
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Period {
    Day,
    Week,
    Month,
    Permanent,
}

#[derive(Clone, Copy, Debug)]
struct Expiry {
    at: u64,
    deadline: Instant,
}
impl Period {
    fn expiry(self, from: u64) -> Result<Option<Expiry>> {
        const DAY: u64 = 86_400_000;
        let at = match self {
            Self::Day => from.checked_add(DAY),
            Self::Week => from.checked_add(7 * DAY),
            Self::Month => next_month(from),
            Self::Permanent => return Ok(None),
        }
        .filter(|t| *t > from)
        .ok_or("date")?;
        let deadline = Instant::now()
            .checked_add(Duration::from_millis(at - from))
            .ok_or("date")?;
        Ok(Some(Expiry { at, deadline }))
    }
}

// A calendar month ends on the same local day, clamped to the last day.
fn month_date(year: u16, month: u16, day: u16) -> (u16, u16, u16) {
    let (year, month) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let last = match month {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    (year, month, day.min(last))
}
fn next_month(from: u64) -> Option<u64> {
    use windows_sys::Win32::{
        Foundation::{FILETIME, SYSTEMTIME},
        System::Time::{
            FileTimeToSystemTime, SystemTimeToFileTime, SystemTimeToTzSpecificLocalTime,
            TzSpecificLocalTimeToSystemTime,
        },
    };
    const EPOCH_MS: u64 = 11_644_473_600_000;
    let ticks = from.checked_add(EPOCH_MS)?.checked_mul(10_000)?;
    let mut time = FILETIME {
        dwLowDateTime: ticks as u32,
        dwHighDateTime: (ticks >> 32) as u32,
    };
    let mut utc = SYSTEMTIME::default();
    let mut local = SYSTEMTIME::default();
    // A null time-zone pointer selects the host's configured time zone.
    unsafe {
        if FileTimeToSystemTime(&time, &mut utc) == 0
            || SystemTimeToTzSpecificLocalTime(std::ptr::null(), &utc, &mut local) == 0
        {
            return None;
        }
        (local.wYear, local.wMonth, local.wDay) = month_date(local.wYear, local.wMonth, local.wDay);
        if TzSpecificLocalTimeToSystemTime(std::ptr::null(), &local, &mut utc) == 0
            || SystemTimeToFileTime(&utc, &mut time) == 0
        {
            return None;
        }
    }
    let ticks = (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
    (ticks / 10_000).checked_sub(EPOCH_MS)
}

struct Session {
    network: Network,
    host: String,
    token: String,
    rows: String,
    from: u64,
    expiry: Option<Expiry>,
    closed: AtomicBool,
}
impl Session {
    fn open(&self) -> bool {
        !self.closed.load(Ordering::Acquire)
            && self.expiry.is_none_or(|end| {
                Instant::now() < end.deadline && (crate::traffic::timestamp() as u64) < end.at
            })
    }
    fn local_status(&self) -> String {
        json!({"active":true,"network":self.network.display(),"until":self.expiry.map(|end|end.at),
               "link":format!("http://{}/#{}",self.host,self.token)})
        .to_string()
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    network: Network,
    cluster: [u8; 32],
    token: String,
}
impl Drop for Saved {
    fn drop(&mut self) {
        self.token.zeroize()
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        self.token.zeroize()
    }
}
fn scope(data: &Value) -> [u8; 32] {
    // Bind a permanent link to the selected catalog entry and configuration.
    let identity = fields(data, &["key", "rev", "cluster", "rows"]);
    Sha256::digest(identity.to_string().as_bytes()).into()
}
impl Saved {
    fn valid_for(&self, data: &Value) -> bool {
        self.cluster == scope(data)
            && self.network.accepts(self.network.ip)
            && self.token.len() == 48
            && self.token.bytes().all(|b| b.is_ascii_hexdigit())
    }
}

#[derive(Default)]
struct Sharing {
    live: Option<Arc<Session>>,
    saved: Option<Saved>,
    retry: Option<Instant>,
    vault_error: bool,
}
impl Sharing {
    fn load() -> Self {
        match vault::load() {
            Ok(saved) => Self {
                saved,
                ..Self::default()
            },
            Err(_) => Self {
                vault_error: true,
                ..Self::default()
            },
        }
    }
    fn stop_listener(&mut self) {
        if let Some(s) = self.live.take() {
            s.closed.store(true, Ordering::Release)
        }
        self.retry = None;
    }
    fn revoke(&mut self) -> Result<()> {
        self.stop_listener();
        if self.saved.take().is_some() || self.vault_error {
            self.vault_error = vault::forget().is_err();
            if self.vault_error {
                return Err("vault");
            }
        }
        Ok(())
    }
    fn current(&self) -> Option<&Session> {
        self.live.as_deref().filter(|s| s.open())
    }
    fn pending(&self) -> bool {
        self.saved.is_some() && self.current().is_none()
    }
    fn status(&self) -> Option<String> {
        if let Some(s) = self.current() {
            return Some(s.local_status());
        }
        if self.vault_error {
            return Some(r#"{"active":false,"vaultError":true}"#.into());
        }
        self.saved.as_ref().map(|s| {
            json!({"active":false,"pending":true,"network":s.network.display()}).to_string()
        })
    }
    fn install(
        &mut self,
        network: Network,
        token: String,
        data: &Value,
        period: Period,
        remember: bool,
    ) -> Result<()> {
        let rows = roster(data)?;
        let socket = TcpListener::bind((network.ip, PORT)).map_err(|_| "bind")?;
        socket.set_nonblocking(true).map_err(|_| "bind")?;
        let from = crate::traffic::timestamp() as u64;
        let session = Arc::new(Session {
            network,
            host: format!("{}:{PORT}", network.ip),
            token,
            rows,
            from,
            expiry: period.expiry(from)?,
            closed: AtomicBool::new(false),
        });
        if remember {
            let saved = Saved {
                network,
                cluster: scope(data),
                token: session.token.clone(),
            };
            vault::save(&saved)?;
            self.saved = Some(saved);
        }
        let task = session.clone();
        if thread::Builder::new()
            .name("viewer".into())
            .spawn(move || listen(socket, task))
            .is_err()
        {
            if remember {
                self.revoke()?
            }
            return Err("local");
        }
        self.live = Some(session);
        Ok(())
    }
}

pub fn suspend() {
    ACTIVE.lock().unwrap().stop_listener()
}
pub fn revoke() {
    let _ = ACTIVE.lock().unwrap().revoke();
}

// The saved key is used only after the first fresh sample. Network discovery
// runs outside the snapshot lock and only while a permanent link is waiting.
pub fn resume() {
    {
        let mut manager = ACTIVE.lock().unwrap();
        if !manager.pending() || manager.retry.is_some_and(|t| t > Instant::now()) {
            return;
        }
        manager.retry = Some(Instant::now() + Duration::from_secs(15));
    }
    let adapters = networks().unwrap_or_default();
    let _ = crate::monitor::with_current_cluster(None, |data| {
        let mut manager = ACTIVE.lock().unwrap();
        if !manager.pending() {
            return Ok(());
        }
        let Some(saved) = manager.saved.as_ref() else {
            return Ok(());
        };
        if !saved.valid_for(data) {
            return manager.revoke();
        }
        let network = saved.network;
        if !adapters.contains(&network) {
            return Ok(());
        }
        let token = saved.token.clone();
        manager.install(network, token, data, Period::Permanent, false)
    });
}

pub fn append_status(body: &mut String) {
    let manager = ACTIVE.lock().unwrap();
    if let Some(s) = manager.current() {
        match s.expiry {
            Some(end) => body.push_str(&format!(r#","shareUntil":{}"#, end.at)),
            None => body.push_str(r#","shareUntil":null"#),
        }
    } else if manager.pending() {
        body.push_str(r#","sharePending":true"#)
    } else if manager.vault_error {
        body.push_str(r#","shareVaultError":true"#)
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    Status,
    Stop,
    Start {
        network: String,
        period: Period,
        rev: u64,
        ack: bool,
    },
}

pub fn command(body: &str) -> Result<String> {
    match serde_json::from_str::<Request>(body).map_err(|_| "invalid")? {
        Request::Stop => {
            ACTIVE.lock().unwrap().revoke()?;
            Ok(r#"{"active":false}"#.into())
        }
        Request::Status => {
            if let Some(state) = ACTIVE.lock().unwrap().status() {
                return Ok(state);
            }
            let addresses: Vec<_> = networks()?.into_iter().map(Network::display).collect();
            Ok(json!({"active":false,"networks":addresses}).to_string())
        }
        Request::Start {
            network,
            period,
            rev,
            ack,
        } => {
            if !ack {
                return Err("invalid");
            }
            let network = networks()?
                .into_iter()
                .find(|n| n.display() == network)
                .ok_or("adapters")?;
            crate::monitor::with_current_cluster(Some(rev), |data| {
                let mut manager = ACTIVE.lock().unwrap();
                if manager.vault_error {
                    return Err("vault");
                }
                if manager.current().is_some() || manager.saved.is_some() {
                    return Err("active");
                }
                let mut key = zeroize::Zeroizing::new([0u8; 24]);
                getrandom::fill(&mut *key).map_err(|_| "local")?;
                let token = key.iter().map(|b| format!("{b:02x}")).collect::<String>();
                manager.install(network, token, data, period, period == Period::Permanent)?;
                manager.status().ok_or("local")
            })
        }
    }
}

#[derive(Debug, PartialEq)]
enum View {
    Page,
    Alive,
    State(u128),
    Recent(u64),
    Frame(u64),
}

fn route(headers: &str, s: &Session) -> Option<View> {
    let mut lines = headers.split("\r\n");
    let path = lines
        .next()?
        .strip_prefix("GET ")?
        .strip_suffix(" HTTP/1.1")?;
    let (mut host, mut origin, mut auth) = (false, false, false);
    for line in lines {
        let (k, v) = line.split_once(':')?;
        let v = v.trim();
        match k.to_ascii_lowercase().as_str() {
            "host" if !host && v == s.host => host = true,
            "origin" if !origin && v.strip_prefix("http://") == Some(&s.host) => origin = true,
            "authorization" if !auth => {
                let key = v.strip_prefix("Bearer ")?;
                if !bool::from(key.as_bytes().ct_eq(s.token.as_bytes())) {
                    return None;
                }
                auth = true
            }
            "host" | "origin" | "content-length" | "transfer-encoding" | "upgrade" => return None,
            _ => {}
        }
    }
    if !host || !s.open() {
        return None;
    }
    if path == "/" {
        return Some(View::Page);
    }
    if !auth {
        return None;
    }
    let (kind, number) = path.strip_prefix("/view/")?.split_once('/')?;
    if number.len() > 32 || !number.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    match kind {
        "alive" if number == "0" => Some(View::Alive),
        "state" => Some(View::State(number.parse().ok()?)),
        "recent" => Some(View::Recent(number.parse().ok()?)),
        "frame" => {
            let t = number.parse().ok()?;
            (t > s.from && s.expiry.is_none_or(|end| t < end.at)).then_some(View::Frame(t))
        }
        _ => None,
    }
}

fn read(stream: &mut TcpStream, session: &Session) -> io::Result<Option<View>> {
    let mut buf = [0; 8192];
    let mut n = 0;
    let end = Instant::now() + Duration::from_secs(3);
    while n < buf.len() {
        let left = end.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break;
        }
        stream.set_read_timeout(Some(left))?;
        let received = stream.read(&mut buf[n..])?;
        if received == 0 {
            break;
        }
        n += received;
        if let Some(i) = buf[..n].windows(4).position(|p| p == b"\r\n\r\n") {
            if i + 4 != n {
                return Ok(None);
            }
            return Ok(std::str::from_utf8(&buf[..i])
                .ok()
                .and_then(|h| route(h, session)));
        }
    }
    Ok(None)
}

fn serve(mut stream: TcpStream, s: &Session) -> io::Result<()> {
    stream.set_nonblocking(false)?;
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    let json = "application/json";
    let body = match read(&mut stream, s)? {
        Some(View::Page) => return crate::reply(&mut stream, "200 OK", "text/html", VIEWER),
        Some(View::Alive) => "{}".into(),
        Some(View::State(rev)) => crate::monitor::view_state(rev, &s.rows),
        Some(View::Recent(after)) => crate::history::recent_since(after, s.from),
        Some(View::Frame(t)) => match crate::history::get(t) {
            Some(data) => data,
            None => return crate::reply(&mut stream, "404 Not Found", json, "{}"),
        },
        None => return crate::reply(&mut stream, "403 Forbidden", json, "{}"),
    };
    // A cluster change or revocation may have occurred during the read.
    if !s.open() {
        return crate::reply(&mut stream, "403 Forbidden", json, "{}");
    }
    crate::reply(&mut stream, "200 OK", json, &body)
}
fn listen(socket: TcpListener, s: Arc<Session>) {
    let mut checked = Instant::now();
    while s.open() {
        if checked.elapsed() > Duration::from_secs(15) {
            if !networks().is_ok_and(|nets| nets.contains(&s.network)) {
                break;
            }
            checked = Instant::now();
        }
        match socket.accept() {
            Ok((stream, peer)) => {
                let std::net::IpAddr::V4(ip) = peer.ip() else {
                    continue;
                };
                if !s.network.accepts(ip) {
                    continue;
                }
                if CLIENTS.fetch_add(1, Ordering::Relaxed) >= 16 {
                    CLIENTS.fetch_sub(1, Ordering::Relaxed);
                    continue;
                }
                let task = s.clone();
                if thread::Builder::new()
                    .spawn(move || {
                        let _ = serve(stream, &task);
                        CLIENTS.fetch_sub(1, Ordering::Relaxed);
                    })
                    .is_err()
                {
                    CLIENTS.fetch_sub(1, Ordering::Relaxed);
                }
            }
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(45))
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    s.closed.store(true, Ordering::Release);
    let mut slot = ACTIVE.lock().unwrap();
    if slot
        .live
        .as_ref()
        .is_some_and(|current| Arc::ptr_eq(current, &s))
    {
        slot.live = None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    fn example() -> Session {
        Session {
            network: Network {
                identity: [0; 32],
                ip: Ipv4Addr::new(10, 20, 30, 21),
                prefix: 25,
            },
            host: "127.0.0.1:38648".into(),
            token: "a".repeat(48),
            rows: r#"{"rev":1,"cluster":{"nodes":[]}}"#.into(),
            from: 1234,
            expiry: Some(Expiry {
                at: u64::MAX,
                deadline: Instant::now() + Duration::from_secs(10),
            }),
            closed: AtomicBool::new(false),
        }
    }
    #[test]
    fn permanent_links_only_resume_in_the_saved_context() {
        let mut cluster = json!({"key":7,"rev":2,"cluster":{"nodes":[{"host":"192.0.2.19","id":19}]}, "rows":[{"id":19,"known":true}]});
        let original = example().network;
        let saved = Saved {
            network: original,
            cluster: scope(&cluster),
            token: "b".repeat(48),
        };
        assert!(saved.valid_for(&cluster));
        let mut changed = cluster.clone();
        changed["key"] = json!(8);
        assert!(!saved.valid_for(&changed));
        changed = cluster.clone();
        changed["cluster"]["nodes"][0]["host"] = json!("192.0.2.20");
        assert!(!saved.valid_for(&changed));
        cluster["rev"] = json!(3);
        assert!(!saved.valid_for(&cluster));
        assert_ne!(
            Network {
                identity: [8; 32],
                ..original
            },
            original
        );
        assert_ne!(
            Network {
                prefix: 24,
                ..original
            },
            original
        );
        let state = Sharing {
            saved: Some(saved),
            ..Sharing::default()
        };
        let pending: Value = serde_json::from_str(&state.status().unwrap()).unwrap();
        assert_eq!(pending["pending"], true);
        assert_eq!(pending["active"], false);
        assert!(pending.get("link").is_none() && pending.get("token").is_none());
    }
    #[test]
    fn durations_and_month_boundaries() {
        const DAY: u64 = 86_400_000;
        let start = crate::traffic::timestamp() as u64;
        assert_eq!(Period::Day.expiry(start).unwrap().unwrap().at, start + DAY);
        assert_eq!(
            Period::Week.expiry(start).unwrap().unwrap().at,
            start + 7 * DAY
        );
        let span = Period::Month.expiry(start).unwrap().unwrap().at - start;
        assert!((27 * DAY..=32 * DAY).contains(&span));
        assert_eq!(month_date(2026, 12, 31), (2027, 1, 31));
        assert_eq!(month_date(2027, 1, 31), (2027, 2, 28));
        assert_eq!(month_date(2028, 1, 30), (2028, 2, 29));
        assert_eq!(month_date(2100, 1, 31), (2100, 2, 28));
        assert_eq!(month_date(2000, 1, 31), (2000, 2, 29));
        assert_eq!(month_date(2027, 3, 31), (2027, 4, 30));
        assert_eq!(month_date(2027, 2, 28), (2027, 3, 28));
    }

    #[test]
    fn no_deadline_still_requires_a_live_session() {
        let mut s = example();
        s.expiry = Period::Permanent.expiry(1234).unwrap();
        assert!(s.open());
        let info: Value = serde_json::from_str(&s.local_status()).unwrap();
        assert_eq!(info["active"], true);
        assert!(info.get("until").is_some_and(Value::is_null));
        let read = |n| {
            format!(
                "GET /view/frame/{n} HTTP/1.1\r\nHost: 127.0.0.1:38648\r\nAuthorization: Bearer {}",
                "a".repeat(48)
            )
        };
        assert_eq!(route(&read(1234), &s), None);
        assert_eq!(route(&read(1235), &s), Some(View::Frame(1235)));
        s.closed.store(true, Ordering::Release);
        assert!(!s.open());
        assert_eq!(route(&read(1235), &s), None);
    }
    #[test]
    fn only_explicit_periods_are_accepted() {
        for (name, period) in [
            ("day", Period::Day),
            ("week", Period::Week),
            ("month", Period::Month),
            ("permanent", Period::Permanent),
        ] {
            assert_eq!(
                serde_json::from_value::<Period>(json!(name)).unwrap(),
                period
            );
        }
        for invalid in [json!(0), json!(null), json!(""), json!("never"), json!(120)] {
            assert!(serde_json::from_value::<Period>(invalid).is_err());
        }
        assert!(command(
            r#"{"op":"start","network":"demo","period":"permanent","rev":1,"ack":false}"#
        )
        .is_err());
        assert!(
            command(r#"{"op":"start","network":"demo","minutes":0,"rev":1,"ack":true}"#).is_err()
        );
    }
    #[test]
    fn network_scope_matches_the_selected_prefix() {
        let n = example().network;
        assert!(n.accepts(Ipv4Addr::new(10, 20, 30, 110)));
        assert!(!n.accepts(Ipv4Addr::new(10, 20, 30, 131)));
        assert!(!n.accepts(Ipv4Addr::new(10, 20, 31, 25)));
        assert!(!n.accepts(Ipv4Addr::LOCALHOST));
        for prefix in [0, 7, 32, 255] {
            assert!(!(Network { prefix, ..n }).accepts(n.ip))
        }
        let external = Ipv4Addr::new(192, 0, 2, 1);
        assert!(!(Network {
            identity: [0; 32],
            ip: external,
            prefix: 24
        })
        .accepts(external));
    }
    #[test]
    fn shared_address_space_still_follows_the_interface_prefix() {
        let address = |b, c| Ipv4Addr::new(100, b, c, 8);
        for b in [64, 99, 127] {
            let n = Network {
                identity: [0; 32],
                ip: address(b, 7),
                prefix: 24,
            };
            assert!(n.accepts(Ipv4Addr::new(100, b, 7, 18)));
            assert!(!n.accepts(address(b, 8)));
            assert!(!(Network { prefix: 9, ..n }).accepts(n.ip));
            assert!(!(Network { prefix: 32, ..n }).accepts(n.ip));
        }
        for b in [63, 128] {
            let ip = address(b, 1);
            assert!(!(Network {
                identity: [0; 32],
                ip,
                prefix: 24
            })
            .accepts(ip));
        }
    }
    #[test]
    fn roster_has_only_the_selected_cluster_and_display_fields() {
        let data = json!({"key":4,"list":[{"key":2,"name":"other"}],"rows":[{"id":1,"known":true,"group":"A"}],
            "cluster":{"name":"demo","nodes":[{"id":1,"name":"Server 1","host":"192.0.2.12","group":"A","port":22}],"assets":[],"pairs":[],"positions":{}}});
        let result: Value = serde_json::from_str(&roster(&data).unwrap()).unwrap();
        assert_eq!(
            result,
            json!({"rev":1,"cluster":{"name":"demo","nodes":[{"id":1,"name":"Server 1","host":"192.0.2.12"}],"assets":[],"pairs":[],"positions":{}}})
        );
        assert!(roster(&json!({"cluster":{"nodes":[]}})).is_err());
    }
    #[test]
    fn read_only_routes_require_an_active_session() {
        let mut s = example();
        let req = |path: &str| {
            format!(
                "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:38648\r\nAuthorization: Bearer {}",
                "a".repeat(48)
            )
        };
        assert_eq!(route(&req("/view/state/12"), &s), Some(View::State(12)));
        assert_eq!(route(&req("/view/recent/0"), &s), Some(View::Recent(0)));
        assert_eq!(route(&req("/view/frame/1235"), &s), Some(View::Frame(1235)));
        for path in [
            "/view/frame/0",
            "/view/frame/1234",
            "/api/inventory",
            "/api/detect",
            "/api/share",
            "/api/profile",
            "/api/observe",
            "/api/state/0",
            "/api/history/0",
        ] {
            assert_eq!(route(&req(path), &s), None);
        }
        let q = req("/view/state/0");
        assert_eq!(route(&q.replace("GET ", "POST "), &s), None);
        assert_eq!(route(&q.replace("38648", "38647"), &s), None);
        assert_eq!(route(&q.replace("Bearer a", "Bearer b"), &s), None);
        assert_eq!(
            route(q.split("\r\nAuthorization").next().unwrap(), &s),
            None
        );
        assert_eq!(
            route(&(q.clone() + "\r\nOrigin: https://example.org"), &s),
            None
        );
        s.closed.store(true, Ordering::Release);
        assert_eq!(route(&q, &s), None);
        s.closed.store(false, Ordering::Release);
        s.expiry.as_mut().unwrap().deadline = Instant::now();
        assert_eq!(route(&q, &s), None);
    }
    #[test]
    fn viewer_and_state_roundtrip_on_loopback() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let mut s = example();
        s.host = addr.to_string();
        let worker = thread::spawn(move || {
            for _ in 0..4 {
                let (stream, _) = listener.accept().unwrap();
                serve(stream, &s).unwrap()
            }
        });
        let call = |path: &str, auth: bool| {
            let mut client = TcpStream::connect(addr).unwrap();
            client
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let auth = if auth {
                format!("Authorization: Bearer {}\r\n", "a".repeat(48))
            } else {
                String::new()
            };
            write!(client, "GET {path} HTTP/1.1\r\nHost: {addr}\r\n{auth}\r\n").unwrap();
            let mut raw = String::new();
            client.read_to_string(&mut raw).unwrap();
            raw
        };
        let page = call("/", false);
        assert!(page.ends_with(VIEWER));
        assert!(!VIEWER.contains("/api/") && !VIEWER.contains("127.0.0.1"));
        assert!(call("/view/state/0", false).starts_with("HTTP/1.1 403"));
        let answer = call("/view/state/0", true);
        assert!(answer.starts_with("HTTP/1.1 200"));
        let state: Value = serde_json::from_str(answer.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(state["rows"]["rev"], 1);
        assert!(state.get("shareUntil").is_none());
        assert!(call("/api/profile", true).starts_with("HTTP/1.1 403"));
        worker.join().unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn enumerate_local_adapters_without_binding() {
        if let Ok(adapters) = networks() {
            println!("Eligible interfaces: {}", adapters.len());
            assert!(adapters.iter().all(|n| n.accepts(n.ip)))
        }
    }
}
