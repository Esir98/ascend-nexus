use super::{
    profiles::{Catalog, Limits},
    Host, Inventory,
};
use russh::keys::{known_hosts::learn_known_hosts_path, HashAlg, PublicKey};
use serde::{Deserialize, Serialize};
use std::net::SocketAddrV4;
use std::{
    env, fs,
    io::{self, Write},
    path::PathBuf,
};
use zeroize::{Zeroize, Zeroizing};

pub type Result<T> = std::result::Result<T, &'static str>;
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Groups {
    #[serde(rename = "A")]
    a: Vec<u8>,
    #[serde(rename = "B")]
    b: Vec<u8>,
}
fn home() -> Result<PathBuf> {
    env::var_os("USERPROFILE").map(PathBuf::from).ok_or("local")
}
fn list_path() -> Result<PathBuf> {
    crate::profiles::legacy_file()
}
fn keys_path() -> Result<PathBuf> {
    Ok(home()?.join(".ssh/known_hosts"))
}
fn read(path: PathBuf) -> Result<String> {
    match fs::read_to_string(path) {
        Ok(raw) => Ok(raw),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(String::new()),
        _ => Err("local"),
    }
}
impl Groups {
    pub fn ids(&self) -> Vec<u8> {
        let mut ids = self.a.clone();
        ids.extend(&self.b);
        ids.sort_unstable();
        ids
    }
    pub fn push(&mut self, id: u8, group: &str) {
        if group == "A" {
            self.a.push(id)
        } else {
            self.b.push(id)
        }
    }

    pub fn load() -> Result<Self> {
        let p = list_path()?;
        if !p.try_exists().map_err(|_| "inventory")? {
            return Ok(Self::default());
        }
        let raw = read(p)?;
        Self::parse(&raw)
    }
    fn parse(raw: &str) -> Result<Self> {
        let groups: Self =
            serde_json::from_str(raw.trim_start_matches('\u{feff}')).map_err(|_| "inventory")?;
        let mut seen = [false; 256];
        for &id in groups.a.iter().chain(&groups.b) {
            if id == 0 || id == 255 || seen[id as usize] {
                return Err("inventory");
            }
            seen[id as usize] = true;
        }
        Ok(groups)
    }
    pub fn group(&self, id: u8) -> Result<char> {
        if self.a.contains(&id) {
            Ok('A')
        } else if self.b.contains(&id) {
            Ok('B')
        } else {
            Err("inventory")
        }
    }
    pub fn save(&self) -> Result<()> {
        let path = list_path()?;
        fs::create_dir_all(path.parent().unwrap()).map_err(|_| "local")?;
        let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
        let mut file = fs::File::create_new(&tmp).map_err(|_| "local")?;
        let result = (|| -> io::Result<()> {
            serde_json::to_writer(&mut file, self)?;
            file.write_all(b"\n")?;
            file.sync_all()?;
            drop(file);
            fs::rename(&tmp, path)
        })();
        if result.is_err() {
            let _ = fs::remove_file(tmp);
        }
        result.map_err(|_| "local")
    }
}

fn address(addr: SocketAddrV4) -> String {
    if addr.port() == 22 {
        addr.ip().to_string()
    } else {
        format!("[{}]:{}", addr.ip(), addr.port())
    }
}
pub fn digest(key: &PublicKey) -> String {
    key.fingerprint(HashAlg::Sha256)
        .to_string()
        .trim_start_matches("SHA256:")
        .replace('+', "-")
        .replace('/', "_")
}

// The lab enrolls exact IPs and ED25519 host keys. Never fall back to an
// alternate key type, a wildcard or trust-on-first-use.
fn pinned(text: &str, id: SocketAddrV4) -> Result<Option<String>> {
    let addr = address(id);
    let mut found = None;
    for line in text.lines() {
        let mut fields = line.split_ascii_whitespace();
        let Some(mut names) = fields.next() else {
            continue;
        };
        let marker = names.starts_with('@');
        if marker {
            names = fields.next().unwrap_or("")
        }
        if !names.split(',').any(|n| n == addr) {
            continue;
        }
        if marker {
            return Err("hostkey");
        }
        if fields.next() != Some("ssh-ed25519") {
            continue;
        }
        let data = fields.next().ok_or("hostkey")?;
        let key = PublicKey::from_openssh(&format!("ssh-ed25519 {data}")).map_err(|_| "hostkey")?;
        let value = digest(&key);
        if found.as_ref().is_some_and(|v| v != &value) {
            return Err("hostkey");
        }
        found = Some(value);
    }
    Ok(found)
}

pub fn inventory() -> Result<Inventory> {
    let cat = Catalog::load()?;
    let keys = read(keys_path()?)?;
    let mut hosts = vec![];
    let mut rows = vec![];
    if let Some(c) = cat.current() {
        for n in &c.nodes {
            let id = n.id;
            let pin = pinned(&keys, cat.endpoint(id)?);
            let known = matches!(pin, Ok(Some(_)));
            hosts.push(Host { id, known });
            rows.push(
                serde_json::json!({"id":id,"known":known,"conflict":pin.is_err(),"group":n.group}),
            );
        }
    }
    Ok(Inventory {
        hosts,
        json: cat.context(rows)?,
    })
}
#[derive(PartialEq)]
pub struct Identity {
    pub endpoint: SocketAddrV4,
    pub target: String,
    pub pin: String,
    pub limits: Limits,
}
pub fn identity(id: u8) -> Result<Identity> {
    let cat = Catalog::load()?;
    let endpoint = cat.endpoint(id)?;
    let target = cat.target(&cat.node(id)?.group)?;
    let pin = pinned(&read(keys_path()?)?, endpoint)?.ok_or("hostkey")?;
    Ok(Identity {
        endpoint,
        target,
        pin,
        limits: cat.current().ok_or("inventory")?.limits,
    })
}
pub fn trust(cat: &Catalog, id: u8, value: String) -> Result<()> {
    let endpoint = cat.endpoint(id)?;
    let path = keys_path()?;
    let absent = || -> Result<()> {
        let text = read(path.clone())?;
        let host = address(endpoint);
        if pinned(&text, endpoint)?.is_some()
            || text.lines().any(|l| {
                l.split_whitespace()
                    .next()
                    .is_some_and(|f| f.split(',').any(|n| n == host))
            })
        {
            return Err("hostkey");
        }
        Ok(())
    };
    absent()?;
    let verified = super::native::verify(endpoint, value)?;
    absent()?;
    fs::create_dir_all(path.parent().unwrap()).map_err(|_| "local")?;
    learn_known_hosts_path(&endpoint.ip().to_string(), endpoint.port(), &verified, path)
        .map_err(|_| "local")
}
#[derive(Serialize, Deserialize, zeroize::ZeroizeOnDrop)]
pub struct Login {
    pub login: String,
    pub password: String,
}

pub fn credentials(name: &str) -> Result<Login> {
    use windows_sys::Win32::Security::Credentials::{CredFree, CredReadW, CRED_TYPE_GENERIC};
    let target: Vec<u16> = name.encode_utf16().chain([0]).collect();
    let mut ptr = std::ptr::null_mut();
    // CredReadW allocates one buffer. Copy only the requested UTF-16 blob
    // to zeroizing storage, wipe its original bytes, and release immediately.
    let words = unsafe {
        if CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut ptr) == 0 || ptr.is_null() {
            return Err("local");
        }
        let n = (*ptr).CredentialBlobSize as usize;
        let data = (*ptr).CredentialBlob;
        if data.is_null() || n == 0 || n % 2 != 0 {
            CredFree(ptr.cast());
            return Err("local");
        }
        let bytes = std::slice::from_raw_parts_mut(data, n);
        let copy = Zeroizing::new(
            bytes
                .chunks_exact(2)
                .map(|v| u16::from_le_bytes([v[0], v[1]]))
                .collect::<Vec<_>>(),
        );
        bytes.zeroize();
        CredFree(ptr.cast());
        copy
    };
    let value = Zeroizing::new(String::from_utf16(&words).map_err(|_| "local")?);
    serde_json::from_str(&value).map_err(|_| "local")
}

// The browser only selects a local credential group. Windows owns the input UI.
pub fn prompt(name: &str, caption: &str) -> Result<()> {
    use std::sync::Mutex;
    use windows_sys::Win32::Security::Credentials::*;
    static DIALOG: Mutex<()> = Mutex::new(());
    let _lock = DIALOG.try_lock().map_err(|_| "busy")?;
    let wide = |v: &str| v.encode_utf16().chain([0]).collect::<Vec<_>>();
    let mut target = wide(name);
    let title = wide("Ascend Nexus · SSH");
    let message = wide(&format!(
        "为 {caption} 保存或替换本机 SSH 凭据。仅在你发起此操作时填写。"
    ));
    let ui = CREDUI_INFOW {
        cbSize: std::mem::size_of::<CREDUI_INFOW>() as u32,
        pszCaptionText: title.as_ptr(),
        pszMessageText: message.as_ptr(),
        ..Default::default()
    };
    let mut user = Zeroizing::new(vec![0u16; 514]);
    let mut pass = Zeroizing::new(vec![0u16; 256]);
    let mut save = 0;
    let result = unsafe {
        CredUIPromptForCredentialsW(
            &ui,
            target.as_ptr(),
            std::ptr::null(),
            0,
            user.as_mut_ptr(),
            user.len() as u32,
            pass.as_mut_ptr(),
            pass.len() as u32,
            &mut save,
            CREDUI_FLAGS_GENERIC_CREDENTIALS
                | CREDUI_FLAGS_ALWAYS_SHOW_UI
                | CREDUI_FLAGS_DO_NOT_PERSIST,
        )
    };
    if result == 1223 {
        return Err("cancelled");
    }
    if result != 0 {
        return Err("local");
    }
    fn text(v: &[u16]) -> Result<String> {
        let end = v.iter().position(|&x| x == 0).ok_or("local")?;
        if end == 0 {
            return Err("local");
        }
        String::from_utf16(&v[..end]).map_err(|_| "local")
    }
    let login = Login {
        login: text(&user)?,
        password: text(&pass)?,
    };
    let payload = Zeroizing::new(serde_json::to_string(&login).map_err(|_| "local")?);
    let mut data = Zeroizing::new(payload.encode_utf16().collect::<Vec<_>>());
    if data.len() > 1280 {
        return Err("local");
    }
    let record = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: target.as_mut_ptr(),
        UserName: user.as_mut_ptr(),
        CredentialBlob: data.as_mut_ptr().cast(),
        CredentialBlobSize: (data.len() * 2) as u32,
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..Default::default()
    };
    if unsafe { CredWriteW(&record, 0) } == 0 {
        return Err("local");
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn trust_includes_the_port() {
        let endpoint = "192.0.2.4:2222".parse().unwrap();
        assert_eq!(pinned("192.0.2.4 ssh-ed25519 bad", endpoint), Ok(None));
        assert_eq!(
            pinned("[192.0.2.4]:2222 ssh-ed25519 bad", endpoint),
            Err("hostkey")
        );
        assert_eq!(
            pinned("@revoked [192.0.2.4]:2222 ssh-ed25519 bad", endpoint),
            Err("hostkey")
        );
    }
    #[test]
    fn compatible_groups() {
        assert!(Groups::parse(r#"{"A":[4],"B":[4]}"#).is_err());
        assert_eq!(
            Groups::parse(r#"{"A":[5],"B":[4]}"#).unwrap().ids(),
            vec![4, 5]
        );
    }
}
