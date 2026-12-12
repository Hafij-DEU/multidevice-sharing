use base64::{engine::general_purpose::URL_SAFE_NO_PAD as BASE64, Engine};
use libc::{c_char, c_int, c_void};
use std::{
    ffi::CStr,
    io::{Read, Write},
    net::Shutdown,
    os::unix::net::UnixStream,
    ptr,
    time::Duration,
};
use zeroize::Zeroizing;

// pam_appl.h constants shared by Ubuntu's supported Linux-PAM versions.
const PAM_SUCCESS: c_int = 0;
const PAM_IGNORE: c_int = 25;
const PAM_SERVICE: c_int = 1;
const PAM_USER: c_int = 2;
const PAM_RHOST: c_int = 4;
const PAM_AUTHTOK: c_int = 6;

#[link(name = "libpam.so.0", kind = "dylib", modifiers = "+verbatim")]
extern "C" {
    fn pam_get_item(handle: *mut c_void, kind: c_int, value: *mut *const c_void) -> c_int;
    fn pam_getenv(handle: *mut c_void, name: *const c_char) -> *const c_char;
    fn pam_set_item(handle: *mut c_void, kind: c_int, value: *const c_void) -> c_int;
}

unsafe fn item(handle: *mut c_void, kind: c_int) -> Option<String> {
    let mut value = ptr::null();
    if pam_get_item(handle, kind, &mut value) != PAM_SUCCESS || value.is_null() {
        return None;
    }
    CStr::from_ptr(value.cast())
        .to_str()
        .ok()
        .map(str::to_owned)
}

fn consume(account: &str) -> Option<Zeroizing<Vec<u8>>> {
    let mut stream = UnixStream::connect("/run/meshdrop-phone-login/control").ok()?;
    stream
        .set_read_timeout(Some(Duration::from_millis(1500)))
        .ok()?;
    stream
        .set_write_timeout(Some(Duration::from_millis(500)))
        .ok()?;
    stream
        .write_all(
            &serde_json::to_vec(&serde_json::json!({"op":"consume-keyring","account":account}))
                .ok()?,
        )
        .ok()?;
    stream.shutdown(Shutdown::Write).ok()?;
    let mut bytes = Zeroizing::new(Vec::new());
    stream.take(2048).read_to_end(&mut bytes).ok()?;
    // Borrow from the zeroized frame so no second JSON-owned credential is needed.
    #[derive(serde::Deserialize)]
    struct Reply<'a> {
        ok: bool,
        token: Option<&'a str>,
    }
    let reply: Reply = serde_json::from_slice(&bytes).ok()?;
    if !reply.ok {
        return None;
    }
    let mut token = Zeroizing::new(match reply.token {
        Some(token) => BASE64.decode(token).ok()?,
        None => Vec::new(),
    });
    if !token.is_empty() {
        if token.contains(&0) {
            return None;
        }
        token.push(0);
    }
    Some(token)
}

unsafe fn authenticate(handle: *mut c_void) -> Option<()> {
    if handle.is_null()
        || libc::geteuid() != 0
        || item(handle, PAM_SERVICE).as_deref() != Some("gdm-password")
        || item(handle, PAM_RHOST).is_some_and(|host| !host.is_empty())
    {
        return None;
    }
    let seat = pam_getenv(handle, c"XDG_SEAT".as_ptr());
    if seat.is_null() || CStr::from_ptr(seat).to_bytes() != b"seat0" {
        return None;
    }
    let user = item(handle, PAM_USER)?;
    let shadow = Zeroizing::new(std::fs::read_to_string("/etc/shadow").ok()?);
    if !shadow.lines().any(|line| {
        let mut fields = line.split(':');
        fields.next() == Some(&user)
            && fields
                .next()
                .is_some_and(|hash| !hash.is_empty() && !hash.starts_with(['!', '*']))
    }) {
        return None;
    }
    let token = consume(&user)?;
    if !token.is_empty() {
        // PAM copies the password for the subsequent GNOME keyring auth module.
        let _ = pam_set_item(handle, PAM_AUTHTOK, token.as_ptr().cast());
    }
    Some(())
}

#[no_mangle]
pub unsafe extern "C" fn pam_sm_authenticate(
    handle: *mut c_void,
    _: c_int,
    _: c_int,
    _: *const *const c_char,
) -> c_int {
    match std::panic::catch_unwind(|| authenticate(handle)) {
        Ok(Some(())) => PAM_SUCCESS,
        _ => PAM_IGNORE,
    }
}

#[no_mangle]
pub extern "C" fn pam_sm_setcred(
    _: *mut c_void,
    _: c_int,
    _: c_int,
    _: *const *const c_char,
) -> c_int {
    PAM_IGNORE
}
