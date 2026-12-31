//! User-local catalog. Only Cluster is portable. Trust and credentials never enter it.
use crate::devices::{self, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    net::{Ipv4Addr, SocketAddrV4},
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Node {
    pub id: u8,
    pub host: Ipv4Addr,
    pub port: u16,
    pub group: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub rack: String,
    #[serde(default)]
    pub color: String,
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
struct Asset {
    name: String,
    kind: String,
    #[serde(default)]
    host: String,
    #[serde(default)]
    members: Vec<u8>,
}
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Limits {
    pub busy: u32,
    pub peer: u32,
    pub kv: u32,
    pub memory: u32,
}
impl Default for Limits {
    fn default() -> Self {
        Self {
            busy: 90,
            peer: 60,
            kv: 90,
            memory: 95,
        }
    }
}
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Cluster {
    format: u8,
    name: String,
    pub nodes: Vec<Node>,
    #[serde(default)]
    pairs: Vec<[u8; 2]>,
    #[serde(default)]
    assets: Vec<Asset>,
    #[serde(default)]
    positions: BTreeMap<String, [f32; 2]>,
    #[serde(default)]
    pub limits: Limits,
}
#[derive(Serialize, Deserialize, Default)]
pub struct Catalog {
    pub active: u64,
    rev: u64,
    clusters: BTreeMap<u64, Cluster>,
}
#[derive(Deserialize)]
struct Bridge {
    folder: String,
    namespace: String,
    prefix: [u8; 3],
    pairs: Vec<[u8; 2]>,
}
fn label(s: &str) -> bool {
    s.len() <= 96
        && s.trim() == s
        && !s.contains(['<', '>', '"', '\'', '&', '`'])
        && !s.chars().any(char::is_control)
}
fn valid(g: &str) -> bool {
    !g.is_empty()
        && g.len() <= 40
        && g.chars()
            .all(|ch| ch.is_alphanumeric() || "_-.".contains(ch))
}
impl Cluster {
    fn check(&self, legacy: Option<[u8; 3]>) -> Result<()> {
        let fail = Err("invalid_profile");
        if self.format != 1
            || !label(&self.name)
            || self.name.is_empty()
            || self.nodes.len() > 254
            || self.assets.len() > 64
            || self.positions.len() > 640
        {
            return fail;
        }
        let l = self.limits;
        if [l.peer, l.busy, l.memory, l.kv]
            .iter()
            .any(|n| !(1..=100).contains(n))
        {
            return fail;
        }
        let mut ids = BTreeSet::new();
        let mut addresses = BTreeSet::new();
        for n in &self.nodes {
            if n.id == 0
                || n.id == 255
                || n.port == 0
                || !ids.insert(n.id)
                || !addresses.insert((n.host, n.port))
                || !valid(&n.group)
                || !label(&n.name)
                || !label(&n.rack)
                || (!n.color.is_empty()
                    && !(n.color.len() == 7
                        && n.color.starts_with('#')
                        && n.color[1..].bytes().all(|b| b.is_ascii_hexdigit())))
                || n.host.is_multicast()
                || n.host.is_unspecified()
                || n.host.is_broadcast()
            {
                return fail;
            }
            if let Some([a, b, c]) = legacy {
                if n.host.octets() != [a, b, c, n.id]
                    || n.port != 22
                    || !matches!(n.group.as_str(), "A" | "B")
                {
                    return Err("legacy");
                }
            }
        }
        let mut paired = BTreeSet::new();
        for id in self.pairs.iter().flatten() {
            if !ids.contains(id) || !paired.insert(*id) {
                return fail;
            }
        }
        for a in &self.assets {
            if !matches!(a.kind.as_str(), "nas" | "switch")
                || !label(&a.name)
                || a.name.is_empty()
                || (!a.host.is_empty() && a.host.parse::<Ipv4Addr>().is_err())
                || a.members.len() > 254
                || a.members.iter().any(|id| !ids.contains(id))
            {
                return fail;
            }
        }
        for (k, p) in &self.positions {
            if k.len() > 80
                || !k.starts_with(['s', 'l', 'n', 'a'])
                || !k
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b":._-".contains(&b))
                || p.iter().any(|x| !(0.0..=100.0).contains(x))
            {
                return fail;
            }
        }
        Ok(())
    }
}
pub fn dir() -> Result<PathBuf> {
    Ok(
        PathBuf::from(std::env::var_os("USERPROFILE").ok_or("local")?)
            .join("AppData/Local/AscendNexus"),
    )
}
pub fn path() -> Result<PathBuf> {
    Ok(dir()?.join("clusters.json"))
}
fn bridge() -> Result<Option<Bridge>> {
    let path = dir()?.join("compat.json");
    if !path.try_exists().map_err(|_| "local")? {
        return Ok(None);
    }
    serde_json::from_slice(&fs::read(path).map_err(|_| "local")?)
        .map(Some)
        .map_err(|_| "inventory")
}
pub fn legacy_file() -> Result<PathBuf> {
    let b = bridge()?.ok_or("legacy")?;
    if !valid(&b.folder) || b.folder == "." || b.folder == ".." {
        return Err("legacy");
    }
    Ok(
        PathBuf::from(std::env::var_os("USERPROFILE").ok_or("local")?)
            .join(b.folder)
            .join("tools/npu_devices.json"),
    )
}
pub fn prefix() -> Result<Option<[u8; 3]>> {
    Ok(bridge()?.map(|b| b.prefix))
}
impl Catalog {
    pub fn load() -> Result<Self> {
        let file = path()?;
        let mut c: Self = if file.try_exists().map_err(|_| "local")? {
            serde_json::from_slice(&fs::read(file).map_err(|_| "inventory")?)
                .map_err(|_| "inventory")?
        } else {
            Self::default()
        };
        if let Some(b) = bridge()? {
            let [x, y, z] = b.prefix;
            let old = devices::Groups::load()?;
            let lab = c.clusters.entry(1).or_insert_with(|| Cluster {
                format: 1,
                name: "本机机房".into(),
                pairs: b.pairs,
                ..Default::default()
            });
            let mut nodes = vec![];
            for id in old.ids() {
                let group = old.group(id)?.to_string();
                let mut n = lab
                    .nodes
                    .iter()
                    .find(|n| n.id == id)
                    .cloned()
                    .unwrap_or(Node {
                        id,
                        host: Ipv4Addr::new(x, y, z, id),
                        port: 22,
                        group: String::new(),
                        name: String::new(),
                        rack: String::new(),
                        color: String::new(),
                    });
                n.group = group;
                nodes.push(n);
            }
            lab.nodes = nodes;
            lab.pairs
                .retain(|pair| pair.iter().all(|id| old.group(*id).is_ok()));
            for a in &mut lab.assets {
                a.members.retain(|id| old.group(*id).is_ok())
            }
            if c.active == 0 {
                c.active = 1
            }
        } else if c.clusters.contains_key(&1) {
            return Err("legacy");
        }
        if let Some(profile) = c.current() {
            profile.check(if c.active == 1 { prefix()? } else { None })?
        } else if c.active != 0 {
            return Err("inventory");
        }
        Ok(c)
    }
    pub fn current(&self) -> Option<&Cluster> {
        self.clusters.get(&self.active)
    }
    pub fn target(&self, group: &str) -> Result<String> {
        if !valid(group)
            || !self
                .current()
                .is_some_and(|c| c.nodes.iter().any(|n| n.group == group))
        {
            return Err("inventory");
        }
        if self.active == 1 {
            let [a, b, c] = prefix()?.ok_or("legacy")?;
            let ns = bridge()?.ok_or("legacy")?.namespace;
            if !valid(&ns) {
                return Err("legacy");
            }
            Ok(format!("{ns}/{a}.{b}.{c}/{group}"))
        } else {
            let name = group
                .as_bytes()
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>();
            Ok(format!("AscendNexus/{}/{name}", self.active))
        }
    }
    pub fn node(&self, id: u8) -> Result<&Node> {
        self.current()
            .and_then(|c| c.nodes.iter().find(|n| n.id == id))
            .ok_or("inventory")
    }
    pub fn endpoint(&self, id: u8) -> Result<SocketAddrV4> {
        let n = self.node(id)?;
        Ok(SocketAddrV4::new(n.host, n.port))
    }
    pub fn context(&self, rows: Vec<Value>) -> Result<String> {
        let list: Vec<_> = self
            .clusters
            .iter()
            .map(|(key, c)| json!({"key":key,"name":c.name}))
            .collect();
        Ok(json!({"key":self.active,"rev":self.rev,"list":list,"cluster":self.current(),"rows":rows,"legacy":self.active==1,"prefix":if self.active==1{prefix()?}else{None}}).to_string())
    }
    fn store(&mut self) -> Result<()> {
        let file = path()?;
        fs::create_dir_all(file.parent().unwrap()).map_err(|_| "local")?;
        let tmp = file.with_extension("new");
        self.rev += 1;
        let raw = serde_json::to_vec(self).map_err(|_| "inventory")?;
        fs::write(&tmp, raw)
            .and_then(|_| fs::rename(tmp, file))
            .map_err(|_| "local")
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    op: String,
    rev: u64,
    key: u64,
    cluster: Option<Cluster>,
    group: Option<String>,
    id: Option<u8>,
    digest: Option<String>,
}
pub fn command(body: &str) -> Result<String> {
    let req: Request = serde_json::from_str(body).map_err(|_| "invalid_profile")?;
    let lock = crate::OPERATION.try_lock().map_err(|_| "busy")?;
    let mut cat = Catalog::load()?;
    if cat.rev != req.rev {
        return Err("stale");
    }
    if req.op != "switch" && req.key != cat.active {
        return Err("stale");
    }
    match req.op.as_str() {
        "new" | "save" => {
            let c = req.cluster.ok_or("invalid_profile")?;
            if req.op == "new" {
                if cat.clusters.len() >= 32 {
                    return Err("limit");
                }
                cat.active = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_err(|_| "local")?
                    .as_millis() as u64;
                if cat.clusters.contains_key(&cat.active) {
                    return Err("busy");
                }
            }
            if cat.active == 0 {
                return Err("inventory");
            }
            c.check(if cat.active == 1 { prefix()? } else { None })?;
            let legacy = cat.active == 1
                && cat
                    .current()
                    .unwrap()
                    .nodes
                    .iter()
                    .map(|n| (n.id, &n.group))
                    .collect::<BTreeSet<_>>()
                    != c.nodes
                        .iter()
                        .map(|n| (n.id, &n.group))
                        .collect::<BTreeSet<_>>();
            if legacy {
                let mut groups = devices::Groups::default();
                for n in &c.nodes {
                    groups.push(n.id, &n.group)
                }
                groups.save()?;
            }
            cat.clusters.insert(cat.active, c);
        }
        "switch" => {
            if !cat.clusters.contains_key(&req.key) {
                return Err("inventory");
            }
            cat.active = req.key;
        }
        "trust" => {
            let id = req.id.ok_or("inventory")?;
            let digest = req.digest.ok_or("hostkey")?;
            if digest.len() != 43
                || !digest
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            {
                return Err("hostkey");
            }
            devices::trust(&cat, id, digest)?;
        }
        "credential" => {
            if cat.active == 1 {
                return Err("legacy");
            }
            let group = req.group.ok_or("inventory")?;
            let target = cat.target(&group)?;
            let name = cat.current().ok_or("inventory")?.name.clone();
            drop(lock);
            devices::prompt(&target, &format!("{name} · {group}"))?;
            let _guard = crate::OPERATION.lock().unwrap();
            if Catalog::load()?.active != cat.active {
                return Err("stale");
            }
            let data = devices::inventory()?.json;
            crate::monitor::changed(&data);
            return Ok(data);
        }
        _ => return Err("invalid_profile"),
    }
    cat.store()?;
    let data = devices::inventory()?.json;
    crate::monitor::changed(&data);
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Cluster {
        serde_json::from_str(include_str!("../examples/lab.nexus")).unwrap()
    }
    #[test]
    fn mixed_subnets_and_duplicate_suffix() {
        let mut p = fixture();
        p.check(None).unwrap();
        assert_eq!(p.nodes[0].host.octets()[3], p.nodes[2].host.octets()[3]);
        assert_ne!(p.nodes[0].id, p.nodes[2].id);
        p.nodes[0].host = p.nodes[1].host;
        assert!(p.check(None).is_err());
    }
    #[test]
    fn imported_inventory_never_grants_trust() {
        for k in [
            "password",
            "known",
            "trusted",
            "namespace",
            "key",
            "active",
            "credential",
        ] {
            let mut p = serde_json::to_value(fixture()).unwrap();
            p["nodes"][0][k] = json!("placeholder");
            assert!(serde_json::from_value::<Cluster>(p).is_err())
        }
        let mut p = fixture();
        p.pairs.push([11, 22]);
        assert!(p.check(None).is_err());
        p.pairs.clear();
        p.nodes[0].group = "bad/group".into();
        assert!(p.check(None).is_err());
    }
    #[test]
    fn isolate_clusters() {
        let mut cat = Catalog {
            active: 2,
            rev: 0,
            clusters: BTreeMap::from([(2, fixture()), (3, fixture())]),
        };
        let first = cat.target("team-a").unwrap();
        cat.active = 3;
        assert_ne!(first, cat.target("team-a").unwrap());
        assert!(cat.target("absent").is_err());
        assert!(cat.current().unwrap().check(Some([192, 0, 2])).is_err());
    }
}
