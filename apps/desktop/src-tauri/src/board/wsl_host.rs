//! Windows: the address agents in WSL reach AVA's servers at (the boards' port and the IDE's WebSocket).
//!
//! WSL 2's default networking (NAT) runs the distro in a VM of its own, where `127.0.0.1` is the VM, not Windows. There
//! Windows is the distro's default gateway: the Windows side of the `vEthernet (WSL)` adapter. With mirrored networking
//! (`networkingMode=mirrored`) the distro shares Windows' loopback and `127.0.0.1` is right. Off Windows it always is.
//!
//! NAT or not: `.wslconfig` saying mirrored settles it (`wsl::wsl_status`). Otherwise the gateway is Windows only if
//! Windows can listen on it: in mirrored mode (set some other way) or behind any other setup, the distro's gateway is
//! the network's router, an address Windows does not own. An answer is kept: WSL gives its NAT network a new subnet only
//! when it restarts (after `wsl --shutdown` while AVA runs, AVA needs a restart too). WSL not answering (starting, timed
//! out, no route yet) is no answer: the loopback meanwhile, WSL asked again after [`RETRY`], and the listeners follow.
//!
//! The servers listen on that address as well as on `127.0.0.1`, with the same handler, so the same token, Host and
//! Origin checks; the URLs and the environment AVA gives agents name it.
//!
//! All that is the fallback. First AVA's server in WSL (`wsl::server`) carries each port into the distro, where agents
//! reach it at `127.0.0.1` over a connection Windows opened: no listening on WSL's network, so no firewall prompt nor
//! rule to block it, as VS Code's and Orca's servers in WSL do it.

use std::net::{Ipv4Addr, TcpStream};
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

pub const LOOPBACK: &str = "127.0.0.1";

/// How long after WSL did not answer it is asked again.
const RETRY: Duration = Duration::from_secs(15);

/// The host of the URLs given to agents in WSL: the Windows side of WSL's NAT network, else `127.0.0.1`.
pub fn host() -> &'static str {
    #[cfg(windows)]
    return if crate::wsl::server::forwarding() {
        LOOPBACK
    } else {
        RESOLVER.host(detect)
    };
    #[cfg(not(windows))]
    LOOPBACK
}

/// [`host`]'s answer on Windows.
#[cfg(windows)]
static RESOLVER: Resolver = Resolver::new(RETRY);

/// Whether [`host`] has its answer for good (always off Windows).
fn settled() -> bool {
    #[cfg(windows)]
    return RESOLVER.settled();
    #[cfg(not(windows))]
    true
}

/// What a look at WSL's network found.
#[cfg_attr(not(windows), allow(dead_code))]
enum Found {
    /// The Windows side of WSL's NAT network.
    Gateway(Ipv4Addr),
    /// The loopback, for good: mirrored networking, or a gateway Windows does not own.
    Loopback,
    /// Nothing: WSL did not answer, asked again later.
    Unknown,
}

/// The host, kept once found; while WSL does not answer, the loopback and another look at most every `retry`.
#[cfg_attr(not(windows), allow(dead_code))]
struct Resolver {
    found: OnceLock<String>,
    failed: Mutex<Option<Instant>>,
    retry: Duration,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl Resolver {
    const fn new(retry: Duration) -> Self {
        Self {
            found: OnceLock::new(),
            failed: Mutex::new(None),
            retry,
        }
    }

    fn host(&self, detect: impl FnOnce() -> Found) -> &str {
        if let Some(host) = self.found.get() {
            return host;
        }
        // One look at a time: the others wait for it and take its answer.
        let mut failed = self.failed.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(host) = self.found.get() {
            return host;
        }
        if failed.is_some_and(|at| at.elapsed() < self.retry) {
            return LOOPBACK;
        }
        let host = match detect() {
            Found::Gateway(gateway) => gateway.to_string(),
            Found::Loopback => LOOPBACK.to_owned(),
            Found::Unknown => {
                *failed = Some(Instant::now());
                return LOOPBACK;
            }
        };
        self.found.get_or_init(|| host)
    }

    fn settled(&self) -> bool {
        self.found.get().is_some()
    }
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
        // Through AVA's server in WSL; on WSL's network only should AVA give that up.
        #[cfg(windows)]
        if crate::wsl::server::forward(port) {
            crate::wsl::server::wait_for_fallback();
        }
        // Until WSL answers: the loopback listener serves meanwhile.
        let host = loop {
            let host = host();
            if host != LOOPBACK {
                break host;
            }
            if settled() {
                return;
            }
            std::thread::sleep(RETRY);
        };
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

/// The distro's default gateway, when Windows owns it (NAT); the loopback with mirrored networking; unknown when WSL
/// does not answer, or has no default route yet.
#[cfg(windows)]
fn detect() -> Found {
    if crate::wsl::wsl_status().mirrored {
        return Found::Loopback;
    }
    // `ip` comes with most distros; the kernel's table is there in every one.
    let mut command = crate::wsl::Command::new("sh");
    command.args(["-c", "ip route show default 2>/dev/null || cat /proc/net/route"]);
    let Some(gateway) = crate::agents::run(&mut command, Duration::from_secs(10))
        .and_then(|output| gateway(&String::from_utf8_lossy(&output.stdout)))
    else {
        return Found::Unknown;
    };
    // Windows owns the address only when it is its side of WSL's NAT network.
    if std::net::TcpListener::bind((gateway, 0)).is_err() {
        return Found::Loopback;
    }
    eprintln!("ava: WSL: NAT networking, agents reach AVA at {gateway}");
    Found::Gateway(gateway)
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
    fn asks_wsl_again_once_it_answers() {
        let resolver = Resolver::new(Duration::ZERO);
        assert_eq!(resolver.host(|| Found::Unknown), LOOPBACK);
        assert!(!resolver.settled(), "no answer is not kept");
        assert_eq!(
            resolver.host(|| Found::Gateway(Ipv4Addr::new(172, 26, 224, 1))),
            "172.26.224.1"
        );
        assert!(resolver.settled());
        assert_eq!(resolver.host(|| panic!("asked again")), "172.26.224.1");
    }

    #[test]
    fn waits_before_asking_wsl_again() {
        let resolver = Resolver::new(Duration::from_secs(3600));
        assert_eq!(resolver.host(|| Found::Unknown), LOOPBACK);
        assert_eq!(resolver.host(|| panic!("asked too soon")), LOOPBACK);
        assert!(!resolver.settled());
    }

    #[test]
    fn keeps_the_loopback_once_settled() {
        let resolver = Resolver::new(Duration::ZERO);
        assert_eq!(resolver.host(|| Found::Loopback), LOOPBACK);
        assert!(resolver.settled());
        assert_eq!(resolver.host(|| panic!("asked again")), LOOPBACK);
    }

    #[test]
    fn stays_on_the_loopback_off_windows() {
        if !crate::wsl::ACTIVE {
            assert_eq!(host(), LOOPBACK);
            assert!(!serves("127.0.0.1:9130", 9130));
        }
    }
}
