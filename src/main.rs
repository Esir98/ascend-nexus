#![cfg_attr(all(target_os = "windows", not(test)), windows_subsystem = "windows")]
mod diagnostics;
mod faults;
mod history;
mod observe;
mod share;
mod traffic;
mod tray;
use std::env;
use std::io::{self, Read, Write};
use std::net::{TcpListener, TcpStream};
mod devices;
mod metrics;
mod native;
mod profiles;
use devices::inventory;
use native::inspect;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const BIND: &str = "127.0.0.1:38647";
const ORIGIN: &str = "http://127.0.0.1:38647";
const HTML: &str = include_str!("../target/desktop.html");
mod monitor;
static OPERATION: Mutex<()> = Mutex::new(());
static CONNECTIONS: AtomicUsize = AtomicUsize::new(0);

#[derive(Debug, PartialEq)]
struct Host {
    id: u8,
    known: bool,
}

struct Inventory {
    hosts: Vec<Host>,
    json: String,
}

fn snapshot() -> Result<String, &'static str> {
    let hosts = inventory()?.hosts;
    Ok(snapshot_with(&hosts, inspect))
}

fn snapshot_with(
    hosts: &[Host],
    probe: impl Fn(u8) -> Result<String, &'static str> + Sync,
) -> String {
    let next = AtomicUsize::new(0);
    let rows = Mutex::new(vec![String::new(); hosts.len()]);
    thread::scope(|scope| {
        for _ in 0..hosts.len().min(4) {
            scope.spawn(|| loop {
                let index = next.fetch_add(1, Ordering::Relaxed);
                let Some(&Host { id, known }) = hosts.get(index) else {
                    break;
                };
                let result = if known { probe(id) } else { Err("pending") };
                let row = match result {
                    Ok(data) => format!(r#"{{"id":{id},"status":"ok","data":{data}}}"#),
                    Err(status) => format!(r#"{{"id":{id},"status":"{status}"}}"#),
                };
                rows.lock().unwrap()[index] = row;
            });
        }
    });
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let hosts = rows.into_inner().unwrap().join(",");
    format!(r#"{{"time":{time},"hosts":[{hosts}]}}"#)
}

#[derive(Debug, PartialEq)]
enum Route {
    Home,
    State(u128),
    Delta(u128),
    Recent(u64),
    Observation(usize),
    Observe(String),
    History(u64),
    Inventory,
    Detect,
    Sharing(usize),
    Share(String),
    Profile(usize),
    Command(String),
    Denied,
    Missing,
}

fn route(headers: &str) -> Route {
    let mut len = None;
    let mut json = false;
    let mut delta = false;
    let mut lines = headers.split("\r\n");
    let request = lines.next().unwrap_or_default();
    let (mut host, mut origin, mut scan) = (false, false, false);
    for line in lines {
        let Some((key, value)) = line.split_once(':') else {
            return Route::Denied;
        };
        let value = value.trim();
        match key.to_ascii_lowercase().as_str() {
            "x-nexus-delta" if value == "1" => delta = true,
            "host" if !host && value == BIND => host = true,
            "origin" if !origin && value == ORIGIN => origin = true,
            "x-nexus-scan" if !scan && value == "1" => scan = true,
            "host" | "origin" | "x-nexus-scan" | "transfer-encoding" => return Route::Denied,
            "content-length" => {
                if len.is_some() || !value.bytes().all(|b| b.is_ascii_digit()) {
                    return Route::Denied;
                }
                let Ok(size) = value.parse::<usize>() else {
                    return Route::Denied;
                };
                if size > 196608 {
                    return Route::Denied;
                }
                len = Some(size);
            }
            "content-type" if !json && value == "application/json" => json = true,
            "content-type" => return Route::Denied,
            _ => {}
        }
    }
    if !host {
        return Route::Denied;
    }
    if let Some(size) = len.filter(|n| *n != 0) {
        return if request == "POST /api/profile HTTP/1.1" && origin && json && scan {
            Route::Profile(size)
        } else if request == "POST /api/share HTTP/1.1" && origin && json && scan && size <= 512 {
            Route::Sharing(size)
        } else if request == "POST /api/observe HTTP/1.1" && origin && json && scan && size <= 512 {
            Route::Observation(size)
        } else {
            Route::Denied
        };
    }
    match request {
        "GET / HTTP/1.1" => Route::Home,
        _ if request.starts_with("GET /api/recent/") && scan => request
            .strip_prefix("GET /api/recent/")
            .and_then(|s| s.strip_suffix(" HTTP/1.1"))
            .and_then(|s| s.parse().ok())
            .map_or(Route::Missing, Route::Recent),
        _ if request.starts_with("GET /api/history/") => {
            if !scan {
                return Route::Denied;
            }
            request
                .strip_prefix("GET /api/history/")
                .and_then(|s| s.strip_suffix(" HTTP/1.1"))
                .and_then(|s| s.parse().ok())
                .map_or(Route::Missing, Route::History)
        }
        _ if request.starts_with("GET /api/state/") => {
            if !scan {
                return Route::Denied;
            }
            request
                .strip_prefix("GET /api/state/")
                .and_then(|s| s.strip_suffix(" HTTP/1.1"))
                .and_then(|s| s.parse().ok())
                .map_or(
                    Route::Missing,
                    if delta { Route::Delta } else { Route::State },
                )
        }
        "GET /api/inventory HTTP/1.1" if scan => Route::Inventory,
        "GET /api/inventory HTTP/1.1" => Route::Denied,
        _ => {
            let Some(path) = request
                .strip_prefix("POST ")
                .and_then(|s| s.strip_suffix(" HTTP/1.1"))
            else {
                return Route::Missing;
            };
            if !origin || !scan {
                return Route::Denied;
            }
            if path == "/api/detect" {
                Route::Detect
            } else {
                Route::Missing
            }
        }
    }
}

fn read_route(stream: &mut TcpStream) -> io::Result<Route> {
    let start = Instant::now();
    stream.set_read_timeout(Some(Duration::from_secs(3)))?;
    let mut buf = [0; 8192];
    let mut n = 0;
    while n < buf.len() && start.elapsed() < Duration::from_secs(4) {
        let read = stream.read(&mut buf[n..])?;
        if read == 0 {
            break;
        }
        n += read;
        if let Some(end) = buf[..n].windows(4).position(|s| s == b"\r\n\r\n") {
            let action = std::str::from_utf8(&buf[..end]).map_or(Route::Denied, route);
            let start_body = end + 4;
            if let Route::Profile(size) | Route::Observation(size) | Route::Sharing(size) = action {
                let used = n - start_body;
                if used > size {
                    return Ok(Route::Denied);
                }
                let mut bytes = vec![0u8; size];
                bytes[..used].copy_from_slice(&buf[start_body..n]);
                stream.read_exact(&mut bytes[used..])?;
                return Ok(String::from_utf8(bytes).map_or(
                    Route::Denied,
                    if matches!(action, Route::Sharing(_)) {
                        Route::Share
                    } else if matches!(action, Route::Observation(_)) {
                        Route::Observe
                    } else {
                        Route::Command
                    },
                ));
            }
            if start_body != n {
                return Ok(Route::Denied);
            }
            return Ok(action);
        }
    }
    Ok(Route::Denied)
}

fn reply(stream: &mut TcpStream, status: &str, mime: &str, body: &str) -> io::Result<()> {
    write!(
        stream,
        "HTTP/1.1 {status}\r\n\
        Content-Type: {mime}; charset=utf-8\r\n\
        Content-Length: {}\r\n\
        X-Content-Type-Options: nosniff\r\n\
        X-Frame-Options: DENY\r\n\
        Referrer-Policy: same-origin\r\n\
        Cross-Origin-Resource-Policy: same-origin\r\n\
        Cache-Control: no-store\r\n\
        Connection: close\r\n\r\n",
        body.len()
    )?;
    stream.write_all(body.as_bytes())
}

fn serve(mut stream: TcpStream) -> io::Result<()> {
    stream.set_write_timeout(Some(Duration::from_secs(8)))?;
    let json = "application/json";
    match read_route(&mut stream)? {
        Route::Home => reply(&mut stream, "200 OK", "text/html", HTML),
        Route::State(version) => {
            reply(&mut stream, "200 OK", json, &monitor::state(version, false))
        }
        Route::Delta(version) => reply(&mut stream, "200 OK", json, &monitor::state(version, true)),
        Route::Recent(from) => reply(&mut stream, "200 OK", json, &history::recent_index(from)),
        Route::History(t) => match history::get(t) {
            Some(data) => reply(&mut stream, "200 OK", json, &data),
            None => reply(&mut stream, "404 Not Found", json, "{}"),
        },
        Route::Missing => reply(&mut stream, "404 Not Found", json, "{}"),
        Route::Denied => reply(&mut stream, "403 Forbidden", json, "{}"),
        api => {
            let result = match api {
                Route::Share(body) => share::command(&body),
                Route::Observe(body) => monitor::observe(&body),
                Route::Command(body) => profiles::command(&body),
                Route::Inventory => inventory().map(|data| data.json),
                Route::Detect => monitor::refresh(),
                _ => Err("invalid_profile"),
            };
            match result {
                Ok(body) => reply(&mut stream, "200 OK", json, &body),
                Err(error) => reply(
                    &mut stream,
                    "409 Conflict",
                    json,
                    &format!(r#"{{"error":"{error}"}}"#),
                ),
            }
        }
    }
}

#[cfg(windows)]
fn open_dashboard() {
    let url = format!("{ORIGIN}/#fabric");
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: isize,
            action: *const u16,
            file: *const u16,
            args: *const u16,
            dir: *const u16,
            show: i32,
        ) -> isize;
    }
    let url: Vec<_> = url.encode_utf16().chain([0]).collect();
    let null = std::ptr::null();
    // The fixed loopback URL stays NUL-terminated until ShellExecuteW returns.
    if unsafe { ShellExecuteW(0, null, url.as_ptr(), null, null, 1) } <= 32 {
        tray::error(&format!("无法自动打开浏览器，请访问 {ORIGIN}/#fabric"));
    }
}

// Reuse only a listener serving this build's bundled dashboard.
fn same_dashboard(addr: std::net::SocketAddr) -> io::Result<bool> {
    let limit = Duration::from_secs(2);
    let mut stream = TcpStream::connect_timeout(&addr, limit)?;
    stream.set_write_timeout(Some(limit))?;
    write!(
        stream,
        "GET / HTTP/1.1\r\nHost: {BIND}\r\nConnection: close\r\n\r\n"
    )?;
    let mut reply = Vec::with_capacity(HTML.len() + 1024);
    let start = Instant::now();
    let mut buf = [0u8; 8192];
    while reply.len() <= HTML.len() + 4096 {
        stream.set_read_timeout(Some(
            limit
                .checked_sub(start.elapsed())
                .ok_or(io::ErrorKind::TimedOut)?,
        ))?;
        let n = stream.read(&mut buf)?;
        if n == 0 {
            return Ok(reply.starts_with(b"HTTP/1.1 200 OK\r\n")
                && reply
                    .windows(4)
                    .position(|w| w == b"\r\n\r\n")
                    .is_some_and(|end| &reply[end + 4..] == HTML.as_bytes()));
        }
        reply.extend_from_slice(&buf[..n]);
    }
    Ok(false)
}

fn main() {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let open = match args.as_slice() {
        [] => true,
        [arg] if arg == "--no-open" => false,
        [arg] if arg == "--snapshot" => {
            match snapshot() {
                Ok(body) => println!("{body}"),
                Err(_) => {
                    eprintln!("请检查本机设备清单和 SSH 主机公钥文件。");
                    std::process::exit(1);
                }
            }
            return;
        }
        _ => {
            eprintln!("用法：Ascend-Nexus.exe [--no-open | --snapshot]");
            std::process::exit(2);
        }
    };

    let listener = TcpListener::bind(BIND).unwrap_or_else(|error| {
        if error.kind() == io::ErrorKind::AddrInUse {
            if open && same_dashboard(BIND.parse().unwrap()).unwrap_or(false) {
                #[cfg(windows)]
                open_dashboard();
                std::process::exit(0);
            }
        }
        let text = if error.kind() == io::ErrorKind::AddrInUse {
            "端口 38647 正在使用。若有旧版在运行，请右键点击系统托盘中的 Ascend Nexus 并退出，再启动新版。"
        } else {
            "无法监听本机端口 38647。"
        };
        if open {
            tray::error(text)
        } else {
            eprintln!("{text}")
        }
        std::process::exit(1);
    });
    let Some(_tray) = tray::install() else {
        let text = "无法添加系统托盘图标，请检查 Windows 资源管理器后重试。";
        if open {
            tray::error(text)
        } else {
            eprintln!("{text}")
        }
        std::process::exit(1);
    };
    thread::spawn(monitor::schedule);
    thread::spawn(move || listen(listener));
    println!("Ascend Nexus · Rust SSH  {ORIGIN}/#fabric");
    if open {
        open_dashboard();
    }
    tray::run();
}

fn listen(listener: TcpListener) {
    for stream in listener.incoming().flatten() {
        if CONNECTIONS.fetch_add(1, Ordering::Relaxed) >= 12 {
            CONNECTIONS.fetch_sub(1, Ordering::Relaxed);
            continue;
        }
        thread::spawn(move || {
            let _ = serve(stream);
            CONNECTIONS.fetch_sub(1, Ordering::Relaxed);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reuse_only_the_same_dashboard() {
        for body in [HTML, "<html>other app</html>"] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let server = thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                assert_eq!(read_route(&mut socket).unwrap(), Route::Home);
                reply(&mut socket, "200 OK", "text/html", body).unwrap();
            });
            assert_eq!(same_dashboard(addr).unwrap(), body == HTML);
            server.join().unwrap();
        }
    }

    #[test]
    fn only_same_origin_bodyless_detection() {
        let req = format!(
            "POST /api/detect HTTP/1.1\r\nHost: {BIND}\r\nOrigin: {ORIGIN}\r\nX-Nexus-Scan: 1"
        );
        assert_eq!(route(&req), Route::Detect);
        assert_eq!(route(&format!("{req}\r\nContent-Length: 0")), Route::Detect);
        for extra in [
            "Content-Length: 1",
            "Transfer-Encoding: chunked",
            "Host: other",
            "Origin: null",
            "X-Nexus-Scan: 1",
        ] {
            assert_eq!(route(&format!("{req}\r\n{extra}")), Route::Denied);
        }
        assert_eq!(route(&req.replace("http://", "https://")), Route::Denied);
        assert_eq!(
            route(&req.replace("X-Nexus-Scan", "X-Other")),
            Route::Denied
        );
        assert_eq!(route(&req.replace("Origin:", "Other:")), Route::Denied);
        assert_eq!(route(&req.replace("POST", "GET")), Route::Missing);
        assert_eq!(
            route(&req.replace("detect", "detect?host=1")),
            Route::Missing
        );
        assert_eq!(
            route(&format!("GET / HTTP/1.1\r\nHost: {BIND}")),
            Route::Home
        );
        assert_eq!(route("GET / HTTP/1.1\r\nHost: other"), Route::Denied);
    }

    #[test]
    fn snapshot_has_no_fallback_and_skips_unverified_hosts() {
        let hosts = [
            Host {
                id: 31,
                known: false,
            },
            Host {
                id: 93,
                known: true,
            },
            Host {
                id: 91,
                known: true,
            },
        ];
        let called = AtomicUsize::new(0);
        let result = snapshot_with(&hosts, |id| {
            assert!(matches!(id, 91 | 93));
            called.fetch_add(1, Ordering::Relaxed);
            if id == 93 {
                Err("banner")
            } else {
                Ok(r#"{"mounts":[]}"#.to_owned())
            }
        });
        assert_eq!(called.load(Ordering::Relaxed), 2);
        assert!(result.contains(r#"{"id":31,"status":"pending"}"#));
        assert!(result.contains(r#"{"id":93,"status":"banner"}"#));
        assert!(result.contains(r#"{"id":91,"status":"ok","data":{"mounts":[]}}"#));
        assert!(serde_json::from_str::<serde_json::Value>(&result).is_ok());

        let response = snapshot_with(&[], |_| panic!("unexpected SSH"));
        assert!(response.contains(r#""hosts":[]"#));
    }

    #[test]
    fn local_observer_and_incremental_endpoints() {
        let plain = format!("Host: {BIND}\r\nX-Nexus-Scan: 1");
        let req=format!("POST /api/observe HTTP/1.1\r\n{plain}\r\nOrigin: {ORIGIN}\r\nContent-Type: application/json\r\nContent-Length: 8");
        assert_eq!(route(&req), Route::Observation(8));
        assert_eq!(
            route(&req.replace("Length: 8", "Length: 513")),
            Route::Denied
        );
        assert_eq!(route(&req.replace("Origin:", "Other:")), Route::Denied);
        assert_eq!(
            route(&format!(
                "GET /api/state/13 HTTP/1.1\r\n{plain}\r\nX-Nexus-Delta: 1"
            )),
            Route::Delta(13)
        );
        assert_eq!(
            route(&format!("GET /api/recent/24 HTTP/1.1\r\n{plain}")),
            Route::Recent(24)
        );
    }
    #[test]
    fn inventory_routes_enforce_fixed_actions() {
        let headers = format!("HTTP/1.1\r\nHost: {BIND}\r\nX-Nexus-Scan: 1");
        let post = |op: &str| route(&format!("POST /api/{op} {headers}\r\nOrigin: {ORIGIN}"));
        assert_eq!(
            route(&format!("GET /api/inventory {headers}")),
            Route::Inventory
        );
        assert_eq!(
            route(&format!("GET /api/inventory {headers}\r\nOrigin: null")),
            Route::Denied
        );
        assert_eq!(
            route(&format!("POST /api/add/1/A {headers}")),
            Route::Denied
        );
        let body=format!("POST /api/profile {headers}\r\nOrigin: {ORIGIN}\r\nContent-Type: application/json\r\nContent-Length: 12");
        let share = body.replace("/api/profile", "/api/share");
        assert_eq!(route(&share), Route::Sharing(12));
        assert_eq!(
            route(&share.replace(ORIGIN, "http://example.org")),
            Route::Denied
        );
        assert_eq!(
            route(&share.replace("Length: 12", "Length: 513")),
            Route::Denied
        );
        assert_eq!(route(&body), Route::Profile(12));
        assert_eq!(
            route(&format!("{body}\r\nContent-Length: 1")),
            Route::Denied
        );
        assert_eq!(
            route(&body.replace("Length: 12", "Length: 999999")),
            Route::Denied
        );
        assert_eq!(post("add/1/A"), Route::Missing);
        for op in [
            "add/0/A",
            "remove/255/A",
            "remove/01/A",
            "add/+1/A",
            "add/1/C",
            "add/1/A/",
            "add/1/A?x",
            "run/1/A",
            "trust/125/abc",
            "trust/125/+/=",
        ] {
            assert_eq!(post(op), Route::Missing, "{op}");
        }
    }
}
