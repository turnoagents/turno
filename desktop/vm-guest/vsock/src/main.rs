//! #491 M2 — AF_VSOCK 1024 → 127.0.0.1:3001. A pipe: no token is read, added or removed.
//! Built for the guest only (linux musl); on the Mac the lib test is what `cargo test --lib` runs.
#![cfg(target_os = "linux")]

use std::fs::File;
use std::io;
use std::net::TcpStream;
use std::os::fd::{FromRawFd, OwnedFd};
use std::thread;

use turno_vsock_proxy::relay;

const VSOCK_PORT: u32 = 1024;
const API: &str = "127.0.0.1:3001";

unsafe fn listen_vsock() -> io::Result<OwnedFd> {
    let fd = libc::socket(libc::AF_VSOCK, libc::SOCK_STREAM, 0);
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let fd = OwnedFd::from_raw_fd(fd);
    let mut address: libc::sockaddr_vm = std::mem::zeroed();
    address.svm_family = libc::AF_VSOCK as u16;
    address.svm_cid = libc::VMADDR_CID_ANY;
    address.svm_port = VSOCK_PORT;
    if libc::bind(
        std::os::fd::AsRawFd::as_raw_fd(&fd),
        &address as *const _ as *const libc::sockaddr,
        std::mem::size_of::<libc::sockaddr_vm>() as u32,
    ) < 0
    {
        return Err(io::Error::last_os_error());
    }
    if libc::listen(std::os::fd::AsRawFd::as_raw_fd(&fd), 16) < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(fd)
}

fn main() -> io::Result<()> {
    let listener = unsafe { listen_vsock()? };
    loop {
        let client = unsafe {
            libc::accept(
                std::os::fd::AsRawFd::as_raw_fd(&listener),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        if client < 0 {
            continue;
        }
        let client = File::from(unsafe { OwnedFd::from_raw_fd(client) });
        /*
         * THE API COMES UP AFTER THIS PROXY. A health request can arrive while the server is still
         * migrating; a failed dial must close that one client, not end the proxy for the rest of
         * the boot (the M1/M2 bench never hit it because its server was already listening).
         */
        let upstream = match TcpStream::connect(API) {
            Ok(upstream) => upstream,
            Err(_) => {
                drop(client);
                continue;
            }
        };
        let downstream = match client.try_clone() {
            Ok(downstream) => downstream,
            Err(_) => continue,
        };
        let mut upstream_write = upstream.try_clone()?;
        let up = thread::spawn(move || {
            let _ = relay(downstream, &mut upstream_write);
        });
        let _ = relay(upstream, &client);
        let _ = up.join();
    }
}
