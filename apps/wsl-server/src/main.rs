//! `ava-wsl-server serve`: serves AVA on standard input and output (see the library's documentation).
//! `ava-wsl-server --version`: the protocol version it speaks.

fn main() {
    let argument = std::env::args().nth(1).unwrap_or_default();
    if argument == "--version" {
        println!("{}", ava_wsl_server::protocol::VERSION);
        return;
    }
    if argument != "serve" {
        eprintln!("usage: ava-wsl-server serve | --version");
        std::process::exit(2);
    }
    #[cfg(unix)]
    if let Err(e) = ava_wsl_server::server::serve(std::io::stdin().lock(), std::io::stdout()) {
        eprintln!("ava-wsl-server: {e}");
        std::process::exit(1);
    }
    #[cfg(not(unix))]
    {
        eprintln!("ava-wsl-server runs in Linux");
        std::process::exit(1);
    }
}
