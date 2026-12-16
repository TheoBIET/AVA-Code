//! What AVA and its server in WSL say to each other over the server's standard input and output: frames of
//! `[length: u32][kind: u8][id: u32][payload]`, little-endian, the length counting what follows it. `id` names a
//! process AVA asked for (AVA picks it); a spawn's request is JSON, data is raw bytes.

use std::io::{self, Read, Write};

use serde::{Deserialize, Serialize};

/// The server's protocol version: AVA starts the server of its own version, and checks this on `Hello`.
pub const VERSION: u32 = 2;

/// The most a frame's payload may hold: a larger one means the stream is broken.
const MOST: usize = 64 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Kind {
    // AVA to the server.
    /// A `Spawn` as JSON.
    Spawn = 1,
    /// Bytes for the process's standard input (or the terminal's keyboard).
    Stdin = 2,
    /// Its standard input is closed.
    CloseStdin = 3,
    /// The process and every process of its group end (SIGKILL).
    Kill = 4,
    /// A terminal's new size: `cols: u16, rows: u16`.
    Resize = 5,
    /// Listen on `127.0.0.1:<id>` in Linux and hand AVA each connection (`Accepted`): agents in WSL reach AVA's
    /// servers there, over a connection AVA opened, so Windows never listens on WSL's network (nor asks its firewall).
    Listen = 6,

    // Both ways.
    /// Bytes for a forwarded connection.
    Data = 7,
    /// The sender's side of a forwarded connection ended.
    Close = 8,

    // The server to AVA.
    /// The server is up: its `VERSION` as a u32 (id 0).
    Hello = 10,
    /// The process started: its pid in Linux as a u32.
    Spawned = 11,
    /// It could not start: why, as UTF-8 text; a missing program starts with `not found:`.
    Failed = 12,
    /// Bytes of its standard output (a terminal's whole output).
    Stdout = 13,
    /// Bytes of its standard error.
    Stderr = 14,
    /// Its standard output ended.
    StdoutEnd = 15,
    /// Its standard error ended.
    StderrEnd = 16,
    /// It ended, after its output: its exit code as an i32, or 128 + the signal that ended it.
    Exit = 17,
    /// The port (`id`) listens.
    Listening = 18,
    /// The port (`id`) could not listen: why, as text.
    ListenFailed = 19,
    /// A connection (`id`, the server's number) came on a port, the port as a u16.
    Accepted = 20,
}

impl Kind {
    fn of(byte: u8) -> Option<Self> {
        Some(match byte {
            1 => Self::Spawn,
            2 => Self::Stdin,
            3 => Self::CloseStdin,
            4 => Self::Kill,
            5 => Self::Resize,
            6 => Self::Listen,
            7 => Self::Data,
            8 => Self::Close,
            10 => Self::Hello,
            11 => Self::Spawned,
            12 => Self::Failed,
            13 => Self::Stdout,
            14 => Self::Stderr,
            15 => Self::StdoutEnd,
            16 => Self::StderrEnd,
            17 => Self::Exit,
            18 => Self::Listening,
            19 => Self::ListenFailed,
            20 => Self::Accepted,
            _ => return None,
        })
    }
}

/// What a process's standard input, output or error is.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Io {
    /// AVA writes or reads it.
    Piped,
    /// Nothing.
    #[default]
    Null,
}

/// A process to start, its paths already Linux ones.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Spawn {
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    /// Changes to the server's environment, in order: a value sets the variable, `None` removes it.
    #[serde(default)]
    pub env: Vec<(String, Option<String>)>,
    #[serde(default)]
    pub stdin: Io,
    #[serde(default)]
    pub stdout: Io,
    #[serde(default)]
    pub stderr: Io,
    /// In a terminal of this size (`cols`, `rows`) rather than with pipes: its output comes as `Stdout`.
    #[serde(default)]
    pub pty: Option<(u16, u16)>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Frame {
    pub kind: Kind,
    pub id: u32,
    pub payload: Vec<u8>,
}

impl Frame {
    pub fn new(kind: Kind, id: u32, payload: impl Into<Vec<u8>>) -> Self {
        Self {
            kind,
            id,
            payload: payload.into(),
        }
    }

    /// The frame's bytes, ready to write.
    pub fn bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(9 + self.payload.len());
        let length = u32::try_from(5 + self.payload.len()).unwrap_or(u32::MAX);
        out.extend_from_slice(&length.to_le_bytes());
        out.push(self.kind as u8);
        out.extend_from_slice(&self.id.to_le_bytes());
        out.extend_from_slice(&self.payload);
        out
    }

    /// Writes the frame and flushes it.
    pub fn write(&self, to: &mut impl Write) -> io::Result<()> {
        to.write_all(&self.bytes())?;
        to.flush()
    }

    /// The next frame; `None` at the end of the stream.
    pub fn read(from: &mut impl Read) -> io::Result<Option<Self>> {
        let mut length = [0u8; 4];
        match from.read_exact(&mut length) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
            Err(e) => return Err(e),
        }
        let length = u32::from_le_bytes(length) as usize;
        if !(5..=MOST + 5).contains(&length) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!("a frame of {length} bytes"),
            ));
        }
        let mut head = [0u8; 5];
        from.read_exact(&mut head)?;
        let kind = Kind::of(head[0])
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, format!("a frame of kind {}", head[0])))?;
        let id = u32::from_le_bytes([head[1], head[2], head[3], head[4]]);
        let mut payload = vec![0; length - 5];
        from.read_exact(&mut payload)?;
        Ok(Some(Self { kind, id, payload }))
    }

    /// The payload as a u32 (`Hello`, `Spawned`), an i32 (`Exit`).
    pub fn u32(&self) -> Option<u32> {
        Some(u32::from_le_bytes(self.payload.get(..4)?.try_into().ok()?))
    }

    pub fn i32(&self) -> Option<i32> {
        Some(i32::from_le_bytes(self.payload.get(..4)?.try_into().ok()?))
    }
}

/// A `Resize`'s payload.
pub fn size(cols: u16, rows: u16) -> Vec<u8> {
    let mut out = cols.to_le_bytes().to_vec();
    out.extend_from_slice(&rows.to_le_bytes());
    out
}

/// A `Resize`'s columns and rows.
pub fn size_of(payload: &[u8]) -> Option<(u16, u16)> {
    let cols = u16::from_le_bytes(payload.get(..2)?.try_into().ok()?);
    let rows = u16::from_le_bytes(payload.get(2..4)?.try_into().ok()?);
    Some((cols, rows))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_go_through_and_the_stream_ends_cleanly() {
        let mut bytes = Vec::new();
        Frame::new(Kind::Stdout, 7, b"a\0b".to_vec()).write(&mut bytes).unwrap();
        Frame::new(Kind::Exit, 7, 3i32.to_le_bytes()).write(&mut bytes).unwrap();
        let mut reader = bytes.as_slice();
        let first = Frame::read(&mut reader).unwrap().unwrap();
        assert_eq!(
            (first.kind, first.id, first.payload.as_slice()),
            (Kind::Stdout, 7, &b"a\0b"[..])
        );
        assert_eq!(Frame::read(&mut reader).unwrap().unwrap().i32(), Some(3));
        assert!(Frame::read(&mut reader).unwrap().is_none());
    }

    #[test]
    fn a_broken_stream_is_an_error() {
        let mut bad: &[u8] = &[2, 0, 0, 0, 1, 0];
        assert!(Frame::read(&mut bad).is_err());
        let mut unknown: &[u8] = &[5, 0, 0, 0, 99, 0, 0, 0, 0];
        assert!(Frame::read(&mut unknown).is_err());
    }

    #[test]
    fn a_size_goes_through() {
        assert_eq!(size_of(&size(120, 40)), Some((120, 40)));
    }
}
