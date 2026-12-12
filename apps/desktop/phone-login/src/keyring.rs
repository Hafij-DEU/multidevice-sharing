use super::{write_atomic, Result, BASE64};
use base64::Engine;
use ring::digest::{self, SHA256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use zeroize::Zeroizing;

pub struct Keyring {
    pub id: String,
    pub public: String,
    private: PathBuf,
}

impl Keyring {
    pub fn load(directory: &Path) -> Result<Option<Self>> {
        let private = directory.join("keyring-private.pem");
        let public = match fs::read(directory.join("keyring-public.der")) {
            Ok(bytes) if private.is_file() => bytes,
            Ok(_) => return Ok(None),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        Ok(Some(Self {
            id: BASE64.encode(digest::digest(&SHA256, &public)),
            public: BASE64.encode(public),
            private,
        }))
    }

    pub fn create(directory: &Path) -> Result<Self> {
        let private = Zeroizing::new(openssl(
            &[
                "genpkey",
                "-algorithm",
                "RSA",
                "-pkeyopt",
                "rsa_keygen_bits:2048",
            ],
            &[],
        )?);
        let public = openssl(&["pkey", "-pubout", "-outform", "DER"], &private)?;
        write_atomic(&directory.join("keyring-private.pem"), &private, 0o600)?;
        write_atomic(&directory.join("keyring-public.der"), &public, 0o600)?;
        Self::load(directory)?.ok_or_else(|| "Could not create the keyring key".into())
    }

    pub fn forget(directory: &Path) -> Result<()> {
        for name in ["keyring-public.der", "keyring-private.pem"] {
            match fs::remove_file(directory.join(name)) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.into()),
            }
        }
        fs::File::open(directory)?.sync_all()?;
        Ok(())
    }

    pub fn decrypt(&self, wrapped: &str) -> Result<Zeroizing<Vec<u8>>> {
        let ciphertext = BASE64.decode(wrapped)?;
        if ciphertext.len() != 256 {
            return Err("Invalid keyring credential length".into());
        }
        let output = openssl(
            &[
                "pkeyutl",
                "-decrypt",
                "-inkey",
                self.private.to_str().ok_or("Invalid key path")?,
                "-pkeyopt",
                "rsa_padding_mode:oaep",
                "-pkeyopt",
                "rsa_oaep_md:sha256",
                "-pkeyopt",
                "rsa_mgf1_md:sha256",
            ],
            &ciphertext,
        )?;
        let password = Zeroizing::new(output);
        if password.is_empty() || password.contains(&0) {
            return Err("Invalid keyring credential".into());
        }
        Ok(password)
    }
}

fn openssl(args: &[&str], input: &[u8]) -> Result<Vec<u8>> {
    let mut cmd = Command::new("/usr/bin/openssl")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let written = cmd
        .stdin
        .take()
        .ok_or("Missing OpenSSL pipe")?
        .write_all(input);
    let result = cmd.wait_with_output()?;
    written?;
    if !result.status.success() {
        return Err("Keyring cryptography failed".into());
    }
    Ok(result.stdout)
}
