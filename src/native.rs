use crate::{
    devices::{self, Result},
    faults, metrics, traffic,
};
use russh::{
    client,
    keys::{Algorithm, PublicKey, PublicKeyOrCertificate},
    ChannelMsg,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io,
    sync::{mpsc, Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{runtime, task::JoinHandle, time::timeout};

struct Pin {
    expected: String,
    observed: Arc<Mutex<Option<PublicKey>>>,
}
impl client::Handler for Pin {
    type Error = russh::Error;
    async fn check_server_key(
        &mut self,
        server: &PublicKeyOrCertificate,
    ) -> std::result::Result<bool, russh::Error> {
        let PublicKeyOrCertificate::PublicKey { key, .. } = server else {
            return Ok(false);
        };
        if key.algorithm() != Algorithm::Ed25519 {
            return Ok(false);
        }
        *self.observed.lock().unwrap() = Some(key.clone());
        Ok(devices::digest(key) == self.expected)
    }
}

type Session = client::Handle<Pin>;
fn reactor() -> io::Result<runtime::Runtime> {
    runtime::Builder::new_current_thread().enable_all().build()
}

async fn handshake(
    endpoint: std::net::SocketAddrV4,
    expected: String,
) -> Result<(Session, PublicKey)> {
    let observed = Arc::new(Mutex::new(None));
    let pin = Pin {
        expected,
        observed: observed.clone(),
    };
    let mut config = client::Config::default();
    config.preferred.key = vec![Algorithm::Ed25519].into();
    config.preferred.host_key_certificates = vec![].into();
    config.window_size = 128 * 1024;
    config.channel_buffer_size = 16;
    config.inactivity_timeout = Some(Duration::from_secs(45));
    let conn = timeout(
        Duration::from_secs(9),
        client::connect(Arc::new(config), std::net::SocketAddr::V4(endpoint), pin),
    )
    .await
    .map_err(|_| "timeout")?;
    let saved = observed.lock().unwrap().take();
    let session = conn.map_err(|_| if saved.is_some() { "hostkey" } else { "ssh" })?;
    Ok((session, saved.ok_or("hostkey")?))
}

pub fn verify(endpoint: std::net::SocketAddrV4, expected: String) -> Result<PublicKey> {
    let (_, key) = reactor()
        .map_err(|_| "local")?
        .block_on(handshake(endpoint, expected))?;
    Ok(key)
}

async fn connect(id: u8, identity: &devices::Identity) -> Result<Arc<Session>> {
    let (mut session, _) = handshake(identity.endpoint, identity.pin.clone()).await?;
    if devices::identity(id)? != *identity {
        return Err("hostkey");
    }
    let mut login = devices::credentials(&identity.target)?;
    let outcome = timeout(
        Duration::from_secs(9),
        session.authenticate_password(
            std::mem::take(&mut login.login),
            std::mem::take(&mut login.password),
        ),
    )
    .await
    .map_err(|_| "auth")?
    .map_err(|_| "auth")?;
    if !outcome.success() {
        return Err("auth");
    }
    Ok(Arc::new(session))
}

// Only fixed, embedded read-only commands are sent to an authenticated host.
async fn query(session: &Session, script: &str, seconds: u64) -> Result<String> {
    timeout(Duration::from_secs(seconds),async {
        let mut ch=session.channel_open_session().await.map_err(|_|"ssh")?;
        ch.exec(true,"exec env LC_ALL=C PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin bash --noprofile --norc -s").await.map_err(|_|"ssh")?;
        ch.data(script.replace("\r\n","\n").as_bytes()).await.map_err(|_|"ssh")?;
        ch.eof().await.map_err(|_|"ssh")?;
        let mut data=Vec::new();
        let mut ok=false;
        while let Some(msg)=ch.wait().await{
            match msg{
                ChannelMsg::Data{data:chunk}=>{
                    if data.len()+chunk.len()>2*1024*1024{return Err("probe")}
                    data.extend_from_slice(&chunk);
                }
                ChannelMsg::ExitStatus{exit_status}=>ok=exit_status==0,
                ChannelMsg::Failure=>return Err("probe"),
                ChannelMsg::Close=>break,
                _=>{}
            }
        }
        if !ok{return Err(if session.is_closed(){"ssh"}else{"probe"})}
        String::from_utf8(data).map_err(|_|"probe")
    }).await.map_err(|_|"timeout")?
}

struct Slow {
    value: Value,
    due: Instant,
    pending: Option<JoinHandle<Value>>,
}
impl Slow {
    fn new() -> Self {
        Self {
            value: Value::Null,
            due: Instant::now(),
            pending: None,
        }
    }
    async fn refresh(
        &mut self,
        period: u64,
        force: bool,
        wait: bool,
        job: impl std::future::Future<Output = Value> + Send + 'static,
    ) {
        if self.pending.as_ref().is_some_and(|j| j.is_finished()) {
            self.value = self.pending.take().unwrap().await.unwrap_or_default();
        }
        if self.pending.is_none() && (force || Instant::now() >= self.due) {
            self.due = Instant::now() + Duration::from_secs(period);
            self.pending = Some(tokio::spawn(job));
        }
        if wait {
            if let Some(j) = self.pending.take() {
                self.value = j.await.unwrap_or_default();
            }
        }
    }
}
impl Drop for Slow {
    fn drop(&mut self) {
        if let Some(j) = &self.pending {
            j.abort()
        }
    }
}

struct Server {
    session: Arc<Session>,
    ip: std::net::Ipv4Addr,
    limits: crate::profiles::Limits,
    tasks: Slow,
    fabric: Slow,
    fault_targets: faults::Targets,
    faults: Slow,
    bandwidth: Slow,
    id: u8,
    rotation: traffic::Rotation,
    ports: Vec<Value>,
    nfs: traffic::Nfs,
    diagnostics: crate::diagnostics::Window,
}
impl Server {
    async fn open(id: u8) -> Result<Self> {
        let identity = devices::identity(id)?;
        Ok(Self {
            ip: *identity.endpoint.ip(),
            limits: identity.limits,
            session: connect(id, &identity).await?,
            tasks: Slow::new(),
            fabric: Slow::new(),
            fault_targets: Vec::new(),
            faults: Slow::new(),
            bandwidth: Slow::new(),
            id,
            rotation: Default::default(),
            ports: Vec::new(),
            nfs: traffic::Nfs::default(),
            diagnostics: Default::default(),
        })
    }
    async fn sample(&mut self, force: bool, full: bool) -> Result<String> {
        let mode = crate::observe::mode(self.id);
        let info = query(&self.session, &traffic::command(mode.extended), 10).await?;
        let (info, engines) = info.split_once("::ENGINES\n").unwrap_or((&info, ""));
        let (info, mounts) = info.split_once("::NFS\n").unwrap_or((&info, ""));
        let (mut cards, active) = metrics::cards(info);
        if mode.extended {
            traffic::merge_engines(&mut cards, engines);
        }
        // Dropping Slow cancels any in-flight query from an earlier alarm.
        let targets = faults::targets(&cards);
        if targets != self.fault_targets {
            self.fault_targets = targets;
            self.faults = Slow::new();
        }
        if !self.fault_targets.is_empty() {
            let session = self.session.clone();
            let wanted = self.fault_targets.clone();
            self.faults
                .refresh(60, force, full, async move {
                    query(&session, &faults::script(&wanted), 12)
                        .await
                        .map(|out| faults::parse(&out, &wanted, traffic::timestamp()))
                        .unwrap_or_default()
                })
                .await;
        }
        let s = self.session.clone();
        let t = self.session.clone();
        let ip = self.ip;
        let previous = if self.tasks.pending.is_none()
            && (force || Instant::now() >= self.tasks.due)
            || self.tasks.pending.as_ref().is_some_and(|j| j.is_finished())
        {
            self.tasks.value.clone()
        } else {
            Value::Null
        };
        let live = active.clone();
        let jobs = async move {
            let script = format!(
                "server_ip={ip}\nactive='{}'\n{}",
                active
                    .keys()
                    .map(|n| n.to_string())
                    .collect::<Vec<_>>()
                    .join(" "),
                include_str!("tasks.sh")
            );
            query(&s, &script, 9)
                .await
                .map(|out| {
                    let mut result = metrics::workloads(&out, &active);
                    metrics::compare_work(&previous, &mut result, traffic::timestamp());
                    result
                })
                .unwrap_or_default()
        };
        let topology = async move {
            query(&t, include_str!("fabric.sh"), 35)
                .await
                .map(|out| metrics::fabric(&out))
                .unwrap_or_default()
        };
        let old_fabric = if self
            .fabric
            .pending
            .as_ref()
            .is_some_and(|j| j.is_finished())
        {
            Some(self.fabric.value.clone())
        } else {
            None
        };
        tokio::join!(
            self.tasks.refresh(10, force, full, jobs),
            self.fabric.refresh(60, force, full, topology)
        );
        if old_fabric.as_ref().is_some_and(|v| v != &self.fabric.value) {
            self.ports.clear();
            self.bandwidth = Slow::new();
        }
        let nfs = self.nfs.update(mounts, Instant::now());
        // Never block the 2 s card poll on a port query or queue a second one.
        if self
            .bandwidth
            .pending
            .as_ref()
            .is_none_or(|j| j.is_finished())
        {
            let plan = self.rotation.choose(&self.fabric.value, mode.focus);
            let session = self.session.clone();
            self.bandwidth
                .refresh(0, false, false, async move {
                    let Some(plan) = plan else { return Value::Null };
                    let at = traffic::timestamp();
                    query(&session, &plan.script(), 5)
                        .await
                        .map(|out| plan.parse(&out, at))
                        .unwrap_or_default()
                })
                .await;
        }
        let bw = &self.bandwidth.value;
        let now = traffic::timestamp() as u64;
        self.ports.retain(|p| {
            p["at"]
                .as_u64()
                .is_some_and(|at| now >= at && now - at <= 120000)
        });
        if let Some(id) = bw["id"].as_u64().filter(|_| {
            bw["at"]
                .as_u64()
                .is_some_and(|t| now >= t && now - t < 5500)
        }) {
            if let Some(prev) = self.ports.iter_mut().find(|p| p["id"] == id) {
                if prev["at"] != bw["at"] {
                    prev.clone_from(bw)
                }
            } else if self.ports.len() < 64 {
                self.ports.push(bw.clone());
            }
        }
        let work = &self.tasks.value;
        self.diagnostics.limits = self.limits;
        let analysis = self
            .diagnostics
            .observe(traffic::timestamp() as u64, &cards, &live, work);
        Ok(json!({"cardReadable":!cards.is_empty(),"cards":cards,"analysis":analysis,"tasks":work["tasks"],"workAt":work["at"],"storage":work["storage"],"fabric":self.fabric.value,
                  "faults":self.faults.value,"bandwidth":bw,"portSamples":self.ports,"nfs":nfs}).to_string())
    }
}

pub fn inspect(id: u8) -> Result<String> {
    reactor()
        .map_err(|_| "local")?
        .block_on(async { Server::open(id).await?.sample(true, true).await })
}

// One asynchronous reactor serves all hosts. Each device has a single-slot
// queue. Dropping the pool closes every connection and cancels slow reads.
pub struct Pool {
    commands: tokio::sync::mpsc::Sender<(u8, bool)>,
    pub replies: mpsc::Receiver<(u8, Result<String>)>,
}
impl Pool {
    pub fn start() -> io::Result<Self> {
        let rt = reactor()?;
        let (commands, mut requests) = tokio::sync::mpsc::channel::<(u8, bool)>(32);
        let (tx, replies) = mpsc::channel();
        std::thread::Builder::new()
            .name("ssh".into())
            .spawn(move || {
                rt.block_on(async move {
                    let mut workers = HashMap::new();
                    while let Some((id, force)) = requests.recv().await {
                        let worker = workers.entry(id).or_insert_with(|| {
                            let (sender, mut rx) = tokio::sync::mpsc::channel(1);
                            let out = tx.clone();
                            tokio::spawn(async move {
                                let mut server = None;
                                while let Some(request) = rx.recv().await {
                                    let result = async {
                                        if server.is_none() {
                                            server = Some(Server::open(id).await?)
                                        }
                                        server.as_mut().unwrap().sample(request, false).await
                                    }
                                    .await;
                                    if matches!(result, Err("probe")) {
                                        if let Some(s) = &mut server {
                                            s.diagnostics = Default::default();
                                            s.faults = Slow::new();
                                        }
                                    } else if result.is_err() {
                                        server = None
                                    }
                                    if out.send((id, result)).is_err() {
                                        return;
                                    }
                                }
                            });
                            sender
                        });
                        if worker.try_send(force).is_err() {
                            break;
                        }
                    }
                })
            })?;
        Ok(Self { commands, replies })
    }
    pub fn request(&self, id: u8, force: bool) -> io::Result<()> {
        self.commands
            .try_send((id, force))
            .map_err(|_| io::Error::other("scheduler stopped"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "read-only sampling of the current verified inventory"]
    fn live_pool() {
        let live = devices::inventory().unwrap();
        let ids: Vec<_> = live
            .hosts
            .iter()
            .filter(|h| h.known)
            .map(|h| h.id)
            .collect();
        assert!(!ids.is_empty());
        let pool = Pool::start().unwrap();
        for round in 0..12 {
            let start = Instant::now();
            for &id in &ids {
                pool.request(id, false).unwrap();
            }
            let mut cards = 0;
            let mut fabric = 0;
            let mut jobs = 0;
            for _ in &ids {
                let (id, r) = pool.replies.recv_timeout(Duration::from_secs(12)).unwrap();
                let json = r.unwrap_or_else(|e| panic!("Server {id} {e}"));
                let v: Value = serde_json::from_str(&json).unwrap();
                cards += v["cards"].as_array().unwrap().len();
                if v["fabric"]["links"].is_array() {
                    fabric += 1
                }
                if v["tasks"]["containers"].is_array() {
                    jobs += 1
                }
            }
            println!(
                "round={} hosts={} cards={} tasks={} fabric={} elapsed_ms={}",
                round + 1,
                ids.len(),
                cards,
                jobs,
                fabric,
                start.elapsed().as_millis()
            );
            if round == 11 {
                assert_eq!((jobs, fabric), (ids.len(), ids.len()))
            }
            std::thread::sleep(Duration::from_secs(2).saturating_sub(start.elapsed()));
        }
    }
}
