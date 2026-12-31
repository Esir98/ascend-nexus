//! The viewer's persistent link has its own per-user credential on this PC.
//! No SSH records are read, written or included in this blob.
use super::{Result, Saved};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_NOT_FOUND},
    Security::Credentials::*,
};
use zeroize::{Zeroize, Zeroizing};

fn target() -> Vec<u16> {
    #[cfg(not(test))]
    let name = String::from("AscendNexus/ReadOnlyShare/v1");
    #[cfg(test)]
    let name = format!("AscendNexus/ReadOnlyShare/test/{}", std::process::id());
    name.encode_utf16().chain([0]).collect()
}

pub(super) fn save(record: &Saved) -> Result<()> {
    let mut name = target();
    let mut data = Zeroizing::new(serde_json::to_vec(record).map_err(|_| "vault")?);
    if data.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
        return Err("vault");
    }
    let cred = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: name.as_mut_ptr(),
        CredentialBlob: data.as_mut_ptr(),
        CredentialBlobSize: data.len() as u32,
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..Default::default()
    };
    if unsafe { CredWriteW(&cred, 0) } == 0 {
        return Err("vault");
    }
    Ok(())
}
pub(super) fn load() -> Result<Option<Saved>> {
    let mut ptr = std::ptr::null_mut();
    // WinCred owns one allocation. Decode in place, wipe the temporary
    // credential bytes and return the allocation to WinCred on every path.
    unsafe {
        if CredReadW(target().as_ptr(), CRED_TYPE_GENERIC, 0, &mut ptr) == 0 {
            return if GetLastError() == ERROR_NOT_FOUND {
                Ok(None)
            } else {
                Err("vault")
            };
        }
        let Some(cred) = ptr.as_ref() else {
            return Err("vault");
        };
        let n = cred.CredentialBlobSize as usize;
        let value = if cred.CredentialBlob.is_null()
            || n == 0
            || n > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize
        {
            Err("vault")
        } else {
            let bytes = std::slice::from_raw_parts_mut(cred.CredentialBlob, n);
            let value = serde_json::from_slice::<Saved>(bytes).map_err(|_| "vault");
            bytes.zeroize();
            value
        };
        CredFree(ptr.cast());
        value.map(Some)
    }
}
pub(super) fn forget() -> Result<()> {
    unsafe {
        if CredDeleteW(target().as_ptr(), CRED_TYPE_GENERIC, 0) == 0
            && GetLastError() != ERROR_NOT_FOUND
        {
            return Err("vault");
        }
    }
    Ok(())
}
