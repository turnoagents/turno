//! VM assets for the `vm-runtime` feature: the embedded manifest, resumable downloads and the
//! SHA-256 check that decides whether a file may be used.
//!
//! The manifest is compiled into the signed app with `include_str!`; a downloaded manifest alone
//! never decides which bytes run. The base and app layers are separate entries from the start, even
//! though the production layer pipeline comes after this phase.
//!
//! Nothing here is called by the app yet. The feature is off in release builds; phase 2c reads it.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// The manifest versioned with the app. `include_str!` is the point: a manifest fetched at run time
/// cannot choose the hashes the signed binary trusts.
pub const EMBEDDED_MANIFEST: &str = include_str!("../resources/vm-manifest.json");

/// The contract between the release pipeline and the app.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VmManifest {
    pub schema: u32,
    /// `ready` for a published manifest; `placeholder` while the beta.15 layers do not exist.
    pub status: String,
    pub vm_version: String,
    pub arch: String,
    #[serde(rename = "minMacOS")]
    pub min_macos: String,
    pub files: Vec<VmFile>,
    pub base: VmLayer,
    pub app: VmLayer,
}

/// One VM file that is not a layer: vfkit, the kernel or the initrd.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VmFile {
    pub name: String,
    pub version: String,
    pub size: u64,
    pub sha256: String,
    /// SHA-256 of the uncompressed payload (the kernel Image, the initrd cpio), when it differs
    /// from the downloaded file (#491 M1/M4).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uncompressed_sha256: Option<String>,
    pub url: String,
}

/// A base or app layer. The app layer is mounted over the base; the data disk is separate.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VmLayer {
    pub version: String,
    pub size: u64,
    pub sha256: String,
    /// SHA-256 of the uncompressed layer (the ext4 image inside rootfs.zst).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uncompressed_sha256: Option<String>,
    pub url: String,
}

impl VmManifest {
    pub fn is_ready(&self) -> bool {
        self.status == "ready"
    }

    /// Reject a manifest before any of its bytes are trusted. The size may be zero only while the
    /// manifest is a placeholder; a ready manifest has a real size and an HTTPS URL for every file.
    pub fn validate(&self) -> Result<(), String> {
        if self.schema != 1 {
            return Err(format!("unsupported VM manifest schema {}", self.schema));
        }
        if self.status != "ready" && self.status != "placeholder" {
            return Err(format!("unknown VM manifest status {:?}", self.status));
        }
        if self.vm_version.trim().is_empty() {
            return Err("the VM manifest has no version".into());
        }
        if self.arch != "arm64" {
            return Err(format!("the VM manifest is for {:?}, not arm64", self.arch));
        }
        if self.min_macos.trim().is_empty() {
            return Err("the VM manifest has no minimum macOS".into());
        }
        for name in ["vfkit", "kernel", "initrd"] {
            if !self.files.iter().any(|file| file.name == name) {
                return Err(format!("the VM manifest is missing {name}"));
            }
        }
        for file in &self.files {
            validate_digest(&file.name, &file.sha256)?;
            if let Some(sha) = &file.uncompressed_sha256 {
                validate_digest(&format!("{}-uncompressed", file.name), sha)?;
            }
            if self.is_ready() {
                if file.size == 0 {
                    return Err(format!("{} has no size", file.name));
                }
                if !file.url.starts_with("https://") {
                    return Err(format!("{} is not served over HTTPS", file.name));
                }
            }
        }
        self.base.validate("base", self.is_ready())?;
        self.app.validate("app", self.is_ready())?;
        Ok(())
    }
}

impl VmLayer {
    fn validate(&self, name: &str, ready: bool) -> Result<(), String> {
        if self.version.trim().is_empty() {
            return Err(format!("the {name} layer has no version"));
        }
        validate_digest(name, &self.sha256)?;
        if let Some(sha) = &self.uncompressed_sha256 {
            validate_digest(&format!("{name}-uncompressed"), sha)?;
        }
        if ready {
            if self.size == 0 {
                return Err(format!("the {name} layer has no size"));
            }
            if !self.url.starts_with("https://") {
                return Err(format!("the {name} layer is not served over HTTPS"));
            }
        }
        Ok(())
    }
}

fn validate_digest(name: &str, digest: &str) -> Result<(), String> {
    if digest.len() != 64 || !digest.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(format!("{name} has no valid SHA-256"));
    }
    Ok(())
}

/// Parse and validate the manifest compiled into this binary.
pub fn embedded_manifest() -> Result<VmManifest, String> {
    let manifest: VmManifest = serde_json::from_str(EMBEDDED_MANIFEST)
        .map_err(|error| format!("the embedded VM manifest is not valid JSON: {error}"))?;
    manifest.validate()?;
    Ok(manifest)
}

/// `~/Library/Application Support/Turno/vm` on macOS, or a test/CI override.
pub fn default_cache_root() -> Result<PathBuf, String> {
    if let Some(directory) = std::env::var_os("TURNO_VM_ASSETS_DIR") {
        return Ok(PathBuf::from(directory));
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME").ok_or("HOME is not set")?;
        Ok(PathBuf::from(home).join("Library/Application Support/Turno/vm"))
    }
    #[cfg(target_os = "windows")]
    {
        let local = std::env::var_os("LOCALAPPDATA").ok_or("LOCALAPPDATA is not set")?;
        Ok(PathBuf::from(local).join("Turno/vm"))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let home = std::env::var_os("HOME").ok_or("HOME is not set")?;
        Ok(PathBuf::from(home).join(".local/share/turno/vm"))
    }
}

/// Where the prepared VM files live: `TURNO_VM_BASE` when set (development and proofs), otherwise
/// `<cache_root>/local`, the folder the Docker-to-VM move fills while no download is hosted (beta 20,
/// DECISOES 06/12). An app opened from Finder or the Dock never sees shell variables, so the folder
/// is the only route there. `None` when neither exists.
pub fn prepared_base_dir(
    env_base: Option<std::ffi::OsString>,
    cache_root: &Path,
) -> Option<PathBuf> {
    if let Some(base) = env_base {
        return Some(PathBuf::from(base));
    }
    let local = cache_root.join("local");
    local.is_dir().then_some(local)
}

/// Download one layer into `<cache_root>/<vm_version>/`, resuming a `.part` file when there is one.
/// The final name appears only after the SHA-256 matches.
pub fn download_layer(
    manifest: &VmManifest,
    name: &str,
    layer: &VmLayer,
    cache_root: &Path,
    client: &Client,
) -> Result<PathBuf, String> {
    if !manifest.is_ready() {
        return Err("the VM manifest is a placeholder; no layer may be downloaded yet".into());
    }
    if name != "base" && name != "app" {
        return Err(format!("unknown VM layer {name:?}"));
    }
    if layer.size == 0 {
        return Err(format!("the {name} layer has no size"));
    }
    let directory = cache_root.join(safe_name(&manifest.vm_version));
    fs::create_dir_all(&directory)
        .map_err(|error| format!("could not create {}: {error}", directory.display()))?;
    let final_path = directory.join(format!("{name}-{}.img", safe_name(&layer.version)));
    if final_path.is_file() {
        if hash_file(&final_path)? == layer.sha256.to_ascii_lowercase() {
            return Ok(final_path);
        }
        let _ = fs::remove_file(&final_path);
    }
    let part_path = final_path.with_extension("img.part");
    download_with_resume(client, &layer.url, &part_path, layer.size)?;
    let actual = hash_file(&part_path)?;
    if actual != layer.sha256.to_ascii_lowercase() {
        let _ = fs::remove_file(&part_path);
        return Err(format!(
            "the {name} layer failed its SHA-256 check (expected {}, got {actual})",
            layer.sha256
        ));
    }
    fs::rename(&part_path, &final_path)
        .map_err(|error| format!("could not publish {}: {error}", final_path.display()))?;
    Ok(final_path)
}

fn safe_name(version: &str) -> String {
    version
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '.' || character == '-' {
                character
            } else {
                '_'
            }
        })
        .collect()
}

/// Download `url` to `destination`, appending when the server honors `Range`.
///
/// A server that answers 200 has ignored the range; the file is rewritten from zero. A 206 is
/// appended after checking that its `Content-Range` starts where the local file ends.
pub fn download_with_resume(
    client: &Client,
    url: &str,
    destination: &Path,
    expected_size: u64,
) -> Result<(), String> {
    let mut existing = fs::metadata(destination)
        .map(|metadata| metadata.len())
        .unwrap_or(0);
    if expected_size > 0 && existing > expected_size {
        fs::remove_file(destination)
            .map_err(|error| format!("could not reset {}: {error}", destination.display()))?;
        existing = 0;
    }
    if expected_size > 0 && existing == expected_size {
        return Ok(());
    }
    let mut request = client.get(url);
    if existing > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={existing}-"));
    }
    let mut response = request
        .send()
        .map_err(|error| format!("could not download {url}: {error}"))?;
    let status = response.status();
    if status == reqwest::StatusCode::PARTIAL_CONTENT {
        if let Some(content_range) = response
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|value| value.to_str().ok())
        {
            let start = content_range
                .strip_prefix("bytes ")
                .and_then(|value| value.split('-').next())
                .and_then(|value| value.parse::<u64>().ok());
            if start != Some(existing) {
                return Err(format!(
                    "the server resumed at {content_range:?}, not at byte {existing}"
                ));
            }
        }
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(destination)
            .map_err(|error| format!("could not open {}: {error}", destination.display()))?;
        io::copy(&mut response, &mut file)
            .map_err(|error| format!("could not write {}: {error}", destination.display()))?;
        file.flush()
            .map_err(|error| format!("could not flush {}: {error}", destination.display()))?;
    } else if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
        if expected_size == existing {
            return Ok(());
        }
        return Err(format!(
            "the server refused to resume at byte {existing} (expected {expected_size})"
        ));
    } else if status.is_success() {
        let mut file = File::create(destination)
            .map_err(|error| format!("could not create {}: {error}", destination.display()))?;
        io::copy(&mut response, &mut file)
            .map_err(|error| format!("could not write {}: {error}", destination.display()))?;
        file.flush()
            .map_err(|error| format!("could not flush {}: {error}", destination.display()))?;
    } else {
        return Err(format!("the server answered {} for {url}", status.as_u16()));
    }
    let written = fs::metadata(destination)
        .map_err(|error| format!("could not read {}: {error}", destination.display()))?
        .len();
    if expected_size > 0 && written != expected_size {
        return Err(format!(
            "the download stopped at {written} of {expected_size} bytes"
        ));
    }
    Ok(())
}

pub fn hash_file(path: &Path) -> Result<String, String> {
    let mut file =
        File::open(path).map_err(|error| format!("could not open {}: {error}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|error| format!("could not read {}: {error}", path.display()))?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// A prepared cache: the three VM files and the two layers, all hash-checked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstalledAssets {
    pub files: Vec<(String, PathBuf)>,
    pub base: PathBuf,
    pub app: PathBuf,
}

/// Download and verify every file the manifest names. The cache is reused file by file; a bad hash
/// never produces a final name.
pub fn install_assets(
    manifest: &VmManifest,
    cache_root: &Path,
    client: &Client,
) -> Result<InstalledAssets, String> {
    manifest.validate()?;
    if !manifest.is_ready() {
        return Err("the VM manifest is a placeholder; no asset may be installed yet".into());
    }
    let directory = cache_root.join(safe_name(&manifest.vm_version));
    fs::create_dir_all(&directory)
        .map_err(|error| format!("could not create {}: {error}", directory.display()))?;
    let mut files = Vec::new();
    for file in &manifest.files {
        let path = download_file(file, &directory, client)?;
        files.push((file.name.clone(), path));
    }
    let base = download_layer(manifest, "base", &manifest.base, cache_root, client)?;
    let app = download_layer(manifest, "app", &manifest.app, cache_root, client)?;
    Ok(InstalledAssets { files, base, app })
}

fn download_file(file: &VmFile, directory: &Path, client: &Client) -> Result<PathBuf, String> {
    validate_digest(&file.name, &file.sha256)?;
    let final_path = directory.join(format!(
        "{}-{}.img",
        safe_name(&file.name),
        safe_name(&file.version)
    ));
    if final_path.is_file() {
        if hash_file(&final_path)? == file.sha256.to_ascii_lowercase() {
            return Ok(final_path);
        }
        let _ = fs::remove_file(&final_path);
    }
    let part_path = final_path.with_extension("img.part");
    download_with_resume(client, &file.url, &part_path, file.size)?;
    let actual = hash_file(&part_path)?;
    if actual != file.sha256.to_ascii_lowercase() {
        let _ = fs::remove_file(&part_path);
        return Err(format!(
            "{} failed its SHA-256 check (expected {}, got {actual})",
            file.name, file.sha256
        ));
    }
    fs::rename(&part_path, &final_path)
        .map_err(|error| format!("could not publish {}: {error}", final_path.display()))?;
    Ok(final_path)
}

/// A client with a bounded timeout; the caller can share it across layers.
pub fn download_client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|error| format!("could not build the VM download client: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};
    use std::thread;

    #[test]
    fn the_prepared_folder_is_found_without_the_shell_variable() {
        let cache = temporary("prepared");
        assert_eq!(prepared_base_dir(None, &cache), None);
        fs::create_dir_all(cache.join("local")).unwrap();
        assert_eq!(prepared_base_dir(None, &cache), Some(cache.join("local")));
        assert_eq!(
            prepared_base_dir(Some("/elsewhere".into()), &cache),
            Some(PathBuf::from("/elsewhere"))
        );
        fs::remove_dir_all(&cache).unwrap();
    }

    fn temporary(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "turno-vm-assets-{label}-{}-{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn digest(body: &[u8]) -> String {
        let mut hasher = Sha256::new();
        hasher.update(body);
        format!("{:x}", hasher.finalize())
    }

    struct TestServer {
        port: u16,
        requests: Arc<Mutex<Vec<String>>>,
        _thread: thread::JoinHandle<()>,
    }

    impl TestServer {
        fn start(body: Vec<u8>, honor_range: bool, expected: usize) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let requests = Arc::new(Mutex::new(Vec::new()));
            let seen = requests.clone();
            let thread = thread::spawn(move || {
                for _ in 0..expected {
                    let Ok((mut stream, _)) = listener.accept() else {
                        break;
                    };
                    let mut request = Vec::new();
                    let mut buffer = [0_u8; 1024];
                    loop {
                        let Ok(count) = stream.read(&mut buffer) else {
                            break;
                        };
                        if count == 0 {
                            break;
                        }
                        request.extend_from_slice(&buffer[..count]);
                        if request.windows(4).any(|window| window == b"\r\n\r\n") {
                            break;
                        }
                    }
                    let text = String::from_utf8_lossy(&request).to_string();
                    seen.lock().unwrap().push(text.clone());
                    let start = text
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("range: bytes=")
                                .and_then(|value| value.split('-').next())
                                .and_then(|value| value.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    let (status, headers, chunk) = if honor_range && start > 0 && start < body.len()
                    {
                        (
                            "206 Partial Content",
                            format!(
                                "Content-Range: bytes {}-{}/{}\r\nAccept-Ranges: bytes\r\n",
                                start,
                                body.len() - 1,
                                body.len()
                            ),
                            body[start..].to_vec(),
                        )
                    } else if honor_range && start >= body.len() && start > 0 {
                        ("416 Range Not Satisfiable", String::new(), Vec::new())
                    } else {
                        (
                            "200 OK",
                            "Accept-Ranges: bytes\r\n".to_string(),
                            body.clone(),
                        )
                    };
                    let head = format!(
                        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n{headers}\r\n",
                        chunk.len()
                    );
                    let _ = stream.write_all(head.as_bytes());
                    let _ = stream.write_all(&chunk);
                    let _ = stream.flush();
                }
            });
            Self {
                port,
                requests,
                _thread: thread,
            }
        }

        fn url(&self) -> String {
            format!("http://127.0.0.1:{}/asset", self.port)
        }

        fn requests(&self) -> Vec<String> {
            self.requests.lock().unwrap().clone()
        }
    }

    fn file(name: &str) -> VmFile {
        VmFile {
            name: name.into(),
            version: "1".into(),
            size: 1,
            sha256: "0".repeat(64),
            uncompressed_sha256: None,
            url: format!("https://example.test/{name}"),
        }
    }

    fn manifest(body: &[u8], url: String, sha256: String) -> VmManifest {
        let layer = VmLayer {
            version: "1".into(),
            size: body.len() as u64,
            sha256,
            uncompressed_sha256: None,
            url,
        };
        VmManifest {
            schema: 1,
            status: "ready".into(),
            vm_version: "test-version".into(),
            arch: "arm64".into(),
            min_macos: "14.0".into(),
            files: vec![file("vfkit"), file("kernel"), file("initrd")],
            base: layer.clone(),
            app: layer,
        }
    }

    #[test]
    fn the_embedded_manifest_has_the_layers_and_the_files() {
        let manifest = embedded_manifest().unwrap();
        assert_eq!(manifest.arch, "arm64");
        assert!(manifest.files.iter().any(|file| file.name == "vfkit"));
        assert!(manifest.files.iter().any(|file| file.name == "kernel"));
        assert!(manifest.files.iter().any(|file| file.name == "initrd"));
        assert_eq!(manifest.base.version, manifest.vm_version);
        assert_eq!(manifest.app.version, manifest.vm_version);
    }

    #[test]
    fn a_bad_sha256_is_rejected_before_any_download() {
        let mut manifest = manifest(
            b"body",
            "https://example.test/asset".into(),
            digest(b"body"),
        );
        manifest.base.sha256 = "not-a-hash".into();
        assert!(manifest.validate().unwrap_err().contains("SHA-256"));
    }

    #[test]
    fn a_placeholder_manifest_is_not_downloaded() {
        let cache = temporary("placeholder");
        let mut manifest = embedded_manifest().unwrap();
        manifest.status = "placeholder".into();
        let error = download_layer(
            &manifest,
            "base",
            &manifest.base,
            &cache,
            &download_client().unwrap(),
        )
        .unwrap_err();
        assert!(error.contains("placeholder"), "{error}");
        fs::remove_dir_all(cache).ok();
    }

    #[test]
    fn install_assets_rejects_a_placeholder_manifest() {
        let cache = temporary("install-placeholder");
        let mut manifest = embedded_manifest().unwrap();
        manifest.status = "placeholder".into();
        let error = install_assets(&manifest, &cache, &download_client().unwrap()).unwrap_err();
        assert!(error.contains("placeholder"), "{error}");
        fs::remove_dir_all(cache).ok();
    }

    #[test]
    fn install_assets_reuses_a_complete_cache() {
        let body = b"fixture".to_vec();
        let cache = temporary("install-cache");
        let directory = cache.join("test-version");
        fs::create_dir_all(&directory).unwrap();
        let mut files = Vec::new();
        for name in ["vfkit", "kernel", "initrd"] {
            let file_body = format!("{name}-body").into_bytes();
            let path = directory.join(format!("{name}-1.img"));
            fs::write(&path, &file_body).unwrap();
            files.push(VmFile {
                name: name.into(),
                version: "1".into(),
                size: file_body.len() as u64,
                sha256: digest(&file_body),
                uncompressed_sha256: None,
                url: format!("https://example.test/{name}"),
            });
        }
        fs::write(directory.join("base-1.img"), &body).unwrap();
        fs::write(directory.join("app-1.img"), &body).unwrap();
        let mut manifest = manifest(&body, "https://example.test/base".into(), digest(&body));
        manifest.files = files;
        manifest.app.url = "https://example.test/app".into();
        let installed = install_assets(&manifest, &cache, &download_client().unwrap()).unwrap();
        assert_eq!(installed.files.len(), 3);
        assert_eq!(installed.base, directory.join("base-1.img"));
        assert_eq!(installed.app, directory.join("app-1.img"));
        fs::remove_dir_all(cache).ok();
    }

    #[test]
    fn a_wrong_hash_is_refused_and_nothing_is_published() {
        let body = b"the bytes the server sent".to_vec();
        let server = TestServer::start(body.clone(), false, 1);
        let cache = temporary("bad-hash");
        let manifest = manifest(&body, server.url(), digest(b"different bytes"));
        let error = download_layer(
            &manifest,
            "base",
            &manifest.base,
            &cache,
            &download_client().unwrap(),
        )
        .unwrap_err();
        assert!(error.contains("SHA-256"), "{error}");
        let directory = cache.join("test-version");
        assert!(!directory.join("base-1.img").exists());
        assert!(!directory.join("base-1.img.part").exists());
        fs::remove_dir_all(cache).ok();
    }

    #[test]
    fn a_download_resumes_from_the_partial_file() {
        let body = b"0123456789abcdef".to_vec();
        let server = TestServer::start(body.clone(), true, 1);
        let cache = temporary("resume");
        let directory = cache.join("test-version");
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("base-1.img.part"), &body[..6]).unwrap();
        let manifest = manifest(&body, server.url(), digest(&body));
        let path = download_layer(
            &manifest,
            "base",
            &manifest.base,
            &cache,
            &download_client().unwrap(),
        )
        .unwrap();
        assert_eq!(fs::read(&path).unwrap(), body);
        let requests = server.requests();
        assert!(
            requests[0].to_ascii_lowercase().contains("range: bytes=6-"),
            "{}",
            requests[0]
        );
        fs::remove_dir_all(cache).ok();
    }

    #[test]
    fn a_server_that_ignores_the_range_restarts_cleanly() {
        let body = b"complete body".to_vec();
        let server = TestServer::start(body.clone(), false, 1);
        let cache = temporary("ignore-range");
        let directory = cache.join("test-version");
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("base-1.img.part"), b"stale").unwrap();
        let manifest = manifest(&body, server.url(), digest(&body));
        let path = download_layer(
            &manifest,
            "base",
            &manifest.base,
            &cache,
            &download_client().unwrap(),
        )
        .unwrap();
        assert_eq!(fs::read(&path).unwrap(), body);
        fs::remove_dir_all(cache).ok();
    }

    #[test]
    fn a_matching_cache_is_reused_without_a_request() {
        let body = b"cached bytes".to_vec();
        let server = TestServer::start(body.clone(), false, 1);
        let cache = temporary("cache");
        let manifest = manifest(&body, server.url(), digest(&body));
        let first = download_layer(
            &manifest,
            "base",
            &manifest.base,
            &cache,
            &download_client().unwrap(),
        )
        .unwrap();
        let second = download_layer(
            &manifest,
            "base",
            &manifest.base,
            &cache,
            &download_client().unwrap(),
        )
        .unwrap();
        assert_eq!(first, second);
        assert_eq!(server.requests().len(), 1);
        fs::remove_dir_all(cache).ok();
    }

    #[test]
    fn a_complete_partial_file_is_verified_without_another_request() {
        let body = b"already here".to_vec();
        let cache = temporary("complete-part");
        let directory = cache.join("test-version");
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("base-1.img.part"), &body).unwrap();
        let manifest = manifest(&body, "https://example.test/asset".into(), digest(&body));
        let path = download_layer(
            &manifest,
            "base",
            &manifest.base,
            &cache,
            &download_client().unwrap(),
        )
        .unwrap();
        assert_eq!(fs::read(&path).unwrap(), body);
        fs::remove_dir_all(cache).ok();
    }

    #[test]
    fn a_download_that_stops_short_is_an_error() {
        let body = b"short".to_vec();
        let server = TestServer::start(body.clone(), false, 1);
        let cache = temporary("short");
        let manifest = VmManifest {
            schema: 1,
            status: "ready".into(),
            vm_version: "test-version".into(),
            arch: "arm64".into(),
            min_macos: "14.0".into(),
            files: vec![file("vfkit"), file("kernel"), file("initrd")],
            base: VmLayer {
                version: "1".into(),
                size: 100,
                sha256: digest(&body),
                uncompressed_sha256: None,
                url: server.url(),
            },
            app: VmLayer {
                version: "1".into(),
                size: 100,
                sha256: digest(&body),
                uncompressed_sha256: None,
                url: "https://example.test/app".into(),
            },
        };
        let error = download_layer(
            &manifest,
            "base",
            &manifest.base,
            &cache,
            &download_client().unwrap(),
        )
        .unwrap_err();
        assert!(error.contains("of 100 bytes"), "{error}");
        fs::remove_dir_all(cache).ok();
    }

    #[test]
    fn the_hash_matches_for_known_bytes() {
        let path = temporary("hash").join("bytes");
        fs::write(&path, b"abc").unwrap();
        assert_eq!(
            hash_file(&path).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        fs::remove_dir_all(path.parent().unwrap()).ok();
    }

    #[test]
    fn the_cache_root_can_be_overridden_for_a_test() {
        let previous = std::env::var_os("TURNO_VM_ASSETS_DIR");
        std::env::set_var("TURNO_VM_ASSETS_DIR", "/tmp/turno-vm-test");
        assert_eq!(
            default_cache_root().unwrap(),
            PathBuf::from("/tmp/turno-vm-test")
        );
        match previous {
            Some(value) => std::env::set_var("TURNO_VM_ASSETS_DIR", value),
            None => std::env::remove_var("TURNO_VM_ASSETS_DIR"),
        }
    }

    /// #491 M1: the manifest the build-assets.sh writes must parse into this schema, and a file whose
    /// bytes do not match the SHA it names must be refused before it becomes a final asset.
    #[test]
    fn a_generated_manifest_fixture_reads_and_rejects_a_swapped_sha() {
        let manifest: VmManifest =
            serde_json::from_str(include_str!("../tests/fixtures/vm-manifest.generated.json"))
                .unwrap();
        manifest.validate().unwrap();
        let body = b"fixture asset bytes".to_vec();
        let server = TestServer::start(body.clone(), false, 1);
        let mut file = manifest
            .files
            .iter()
            .find(|file| file.name == "vfkit")
            .unwrap()
            .clone();
        file.url = server.url();
        file.size = body.len() as u64;
        file.sha256 = digest(b"another body");
        let cache = temporary("swapped-sha");
        let error = download_file(&file, &cache, &download_client().unwrap()).unwrap_err();
        assert!(error.contains("SHA-256"), "{error}");
        fs::remove_dir_all(cache).ok();
    }

    /// #653: embedded manifest points to GitHub Releases with flat arch-prefixed names; local HTTP
    /// download verifies SHA-256 on valid bytes and refuses tampered bytes.
    #[test]
    fn github_release_manifest_urls_are_flat_and_http_download_verifies_sha() {
        let manifest: VmManifest =
            serde_json::from_str(include_str!("../resources/vm-manifest.json")).unwrap();
        let all_urls: Vec<&str> = manifest
            .files
            .iter()
            .map(|f| f.url.as_str())
            .chain([manifest.base.url.as_str(), manifest.app.url.as_str()])
            .collect();
        for url in &all_urls {
            assert!(
                url.starts_with("https://github.com/turnoagents/releases/releases/download/v"),
                "expected GitHub Releases URL: {url}"
            );
            let after_download = url.split("/releases/download/").nth(1).unwrap();
            let parts: Vec<&str> = after_download.split('/').collect();
            assert_eq!(parts.len(), 2, "asset name must be flat (tag/name): {url}");
            assert!(
                parts[1].starts_with("turno-vm-arm64-"),
                "asset name must include arch prefix: {url}"
            );
        }

        // Valid download from local HTTP server
        let body = b"signed-vfkit-payload-bytes".to_vec();
        let good_server = TestServer::start(body.clone(), false, 1);
        let good_file = VmFile {
            name: "vfkit".to_string(),
            version: "1.1.0-beta.21".to_string(),
            size: body.len() as u64,
            sha256: digest(&body),
            uncompressed_sha256: None,
            url: format!("{}/turno-vm-arm64-vfkit", good_server.url()),
        };
        let cache = temporary("gh-release-ok");
        let saved = download_file(&good_file, &cache, &download_client().unwrap()).unwrap();
        assert_eq!(fs::read(&saved).unwrap(), body);

        // Tampered download from local HTTP server must be refused
        let bad_server = TestServer::start(b"tampered-vfkit-payload-xxx".to_vec(), false, 1);
        let bad_file = VmFile {
            url: format!("{}/turno-vm-arm64-vfkit", bad_server.url()),
            ..good_file
        };
        let bad_cache = temporary("gh-release-bad");
        let err = download_file(&bad_file, &bad_cache, &download_client().unwrap()).unwrap_err();
        assert!(err.contains("SHA-256"), "{err}");

        fs::remove_dir_all(cache).ok();
        fs::remove_dir_all(bad_cache).ok();
    }
}
