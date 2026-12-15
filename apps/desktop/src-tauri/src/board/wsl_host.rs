//! Windows: the address agents in WSL reach AVA's servers at (the boards' port and the IDE's WebSocket).
//!
//! WSL 2's default networking (NAT) runs the distro in a VM of its own, where `127.0.0.1` is the VM, not Windows. There
//! Windows is the distro's default gateway: the Windows side of the `vEthernet (WSL)` adapter. With mirrored networking
//! (`networkingMode=mirrored`) the distro shares Windows' loopback and `127.0.0.1` is right. Off Windows it always is.
//!
//! NAT or not: `.wslconfig` saying mirrored settles it (`wsl::wsl_status`). Otherwise the gateway is Windows only if
//! Windows can listen on it: in mirrored mode (set some other way) or behind any other setup, the distro's gateway is
//! the network's router, an address Windows does not own. The answer is read once: WSL gives its NAT network a new
//! subnet only when it restarts (after `wsl --shutdown` while AVA runs, AVA needs a restart too).
//!
//! The servers listen on that address as well as on `127.0.0.1`, with the same handler, so the same token, Host and
//! Origin checks; the URLs and the environment AVA gives agents name it.

use std::net::{Ipv4Addr, TcpStream};

pub const LOOPBACK: &str = "127.0.0.1";

/// The host of the URLs given to agents in WSL: the Windows side of WSL's NAT network, else `127.0.0.1`.
pub fn host() -> &'static str {
    #[cfg(windows)]
    return detected();
    #[cfg(not(windows))]
    LOOPBACK
}

/// [`host`] on Windows, found once.
#[cfg(windows)]
fn detected() -> &'static str {
    static HOST: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    HOST.get_or_init(|| match detect() {
        Some(gateway) => {
            eprintln!("ava: WSL: NAT networking, agents reach AVA at {gateway}");
            gateway.to_string()
        }
        None => LOOPBACK.to_owned(),
    })
}

/// Whether a request's `Host` names the WSL address (with `port`): a server accepts it as it does `127.0.0.1`.
pub fn serves(header: &str, port: u16) -> bool {
    names(header, host(), port)
}

/// Also listens on the WSL address when it is not the loopback, on the `port` the loopback listener has, each
/// connection given to `serve`. Nothing off Windows, nor with mirrored networking. Windows Firewall may ask once.
pub fn listen(port: u16, serve: impl Fn(TcpStream) + Send + 'static) {
    if !crate::wsl::ACTIVE {
        return;
    }
    // Finding the address runs a program in WSL: off the thread that starts the servers.
    std::thread::spawn(move || {
        let host = host();
        if host == LOOPBACK {
            return;
        }
        match std::net::TcpListener::bind((host, port)) {
            Ok(listener) => {
                for stream in listener.incoming().flatten() {
                    serve(stream);
                }
            }
            Err(e) => eprintln!("ava: WSL: could not listen on {host}:{port}: {e}"),
        }
    });
}

/// The distro's default gateway, when Windows owns it (NAT); `None` with mirrored networking, or when WSL is silent.
#[cfg(windows)]
fn detect() -> Option<Ipv4Addr> {
    if crate::wsl::wsl_status().mirrored {
        return None;
    }
    // `ip` comes with most distros; the kernel's table is there in every one.
    let mut command = crate::wsl::Command::new("sh");
    command.args(["-c", "ip route show default 2>/dev/null || cat /proc/net/route"]);
    let output = crate::agents::run(&mut command, std::time::Duration::from_secs(10))?;
    let gateway = gateway(&String::from_utf8_lossy(&output.stdout))?;
    // Windows owns the address only when it is its side of WSL's NAT network.
    std::net::TcpListener::bind((gateway, 0)).ok()?;
    Some(gateway)
}

/// The default gateway in `ip route show default`'s output (`default via 172.26.224.1 dev eth0 ...`), or in
/// `/proc/net/route`'s (the row whose destination is `00000000`, its gateway in little-endian hex).
#[cfg_attr(not(windows), allow(dead_code))]
fn gateway(text: &str) -> Option<Ipv4Addr> {
    text.lines().find_map(|line| {
        let words: Vec<&str> = line.split_whitespace().collect();
        match words.as_slice() {
            ["default", "via", address, ..] => address.parse().ok(),
            [_, "00000000", hex, ..] => u32::from_str_radix(hex, 16)
                .ok()
                .map(|value| Ipv4Addr::from(value.to_le_bytes()))
                .filter(|address| !address.is_unspecified()),
            _ => None,
        }
    })
}

/// Whether `header` is `host:port`, `host` not being the loopback (which servers check on their own).
fn names(header: &str, host: &str, port: u16) -> bool {
    host != LOOPBACK && header == format!("{host}:{port}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_gateway_from_ip_route() {
        let text = "default via 172.26.224.1 dev eth0 proto kernel \n";
        assert_eq!(gateway(text), Some(Ipv4Addr::new(172, 26, 224, 1)));
        assert_eq!(
            gateway("172.26.224.0/20 dev eth0 proto kernel scope link src 172.26.227.9\n"),
            None
        );
        assert_eq!(gateway(""), None);
    }

    #[test]
    fn reads_the_gateway_from_the_kernels_table() {
        let text = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n\
            eth0\t0000E0AC\t00000000\t0001\t0\t0\t0\t00F0FFFF\t0\t0\t0\n\
            eth0\t00000000\t01E01AAC\t0003\t0\t0\t0\t00000000\t0\t0\t0\n";
        assert_eq!(gateway(text), Some(Ipv4Addr::new(172, 26, 224, 1)));
    }

    #[test]
    fn accepts_the_wsl_host_only_with_the_port() {
        assert!(names("172.26.224.1:9130", "172.26.224.1", 9130));
        assert!(!names("172.26.224.1:9131", "172.26.224.1", 9130));
        assert!(!names("172.26.224.1", "172.26.224.1", 9130));
        assert!(!names("evil.example:9130", "172.26.224.1", 9130));
        // Loopback stays the servers' own check.
        assert!(!names("127.0.0.1:9130", LOOPBACK, 9130));
    }

    #[test]
    fn stays_on_the_loopback_off_windows() {
        if !crate::wsl::ACTIVE {
            assert_eq!(host(), LOOPBACK);
            assert!(!serves("127.0.0.1:9130", 9130));
        }
    }
}
