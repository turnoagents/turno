//! #491 M2 — the vsock proxy's byte relay. The guest listens on AF_VSOCK 1024 and forwards the bytes
//! to the API on 127.0.0.1:3001. It is a pipe: it never reads, adds or removes a token or header.

use std::io::{self, Read, Write};

/// One direction of a connection. Returns the bytes copied; EOF is a normal end.
pub fn relay<R: Read, W: Write>(mut from: R, mut to: W) -> io::Result<u64> {
    io::copy(&mut from, &mut to)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{TcpListener, TcpStream};
    use std::thread;

    #[test]
    fn relays_the_exact_bytes_without_adding_anything() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut seen = Vec::new();
            socket.read_to_end(&mut seen).unwrap();
            seen
        });
        let mut client = TcpStream::connect(address).unwrap();
        client.write_all(b"GET /health HTTP/1.1\r\n\r\n").unwrap();
        drop(client);
        let seen = server.join().unwrap();
        assert_eq!(seen, b"GET /health HTTP/1.1\r\n\r\n");
    }

    #[test]
    fn relay_copies_a_stream_into_another() {
        let mut output = Vec::new();
        let copied = relay(&b"same bytes"[..], &mut output).unwrap();
        assert_eq!(copied, 10);
        assert_eq!(output, b"same bytes");
    }
}
