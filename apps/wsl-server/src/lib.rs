//! AVA's server inside a WSL distro, as VS Code runs its own there: AVA on Windows starts it once with `wsl.exe` and
//! asks it, over its standard input and output, to run programs and terminals natively in Linux, instead of paying a
//! `wsl.exe` (and a trip through the Windows console) for each one.
//!
//! The library holds what both sides share: the protocol, and the client AVA uses. The server itself is Linux's.

pub mod client;
pub mod protocol;
#[cfg(unix)]
pub mod server;
