//! The debugger against the real adapters: js-debug, CodeLLDB and debugpy installed in `AVA_DAP_SERVERS` (a `servers/`
//! folder that `dap_adapters.rs`'s `real_install` fills), on small programs written into a temporary folder.
//! `AVA_DAP_SERVERS=<folder> cargo test -p ava real_ -- --ignored`

use super::*;

/// A project of its own in a temporary folder, and what the debugger said about it.
struct Lab {
    root: PathBuf,
    events: Arc<Mutex<Vec<Value>>>,
    debugger: Debugger,
    breakpoints: Vec<Breakpoint>,
    filters: ExceptionFilters,
}

impl Drop for Lab {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

impl Lab {
    fn new(files: &[(&str, &str)]) -> Self {
        let root = std::env::temp_dir().join(format!("ava-dap-real-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let lab = Self {
            root: root.canonicalize().unwrap(),
            events: Arc::default(),
            debugger: Debugger::default(),
            breakpoints: vec![],
            filters: ExceptionFilters::default(),
        };
        for (name, text) in files {
            let file = lab.root.join(name);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
        }
        lab
    }

    fn stop_at(mut self, path: &str, line: u32) -> Self {
        self.breakpoints.push(Breakpoint {
            path: path.into(),
            line,
            condition: None,
            hit_condition: None,
            log_message: None,
            enabled: true,
        });
        self
    }

    fn stop_on(mut self, adapter: &str, filters: &[&str]) -> Self {
        self.filters
            .insert(adapter.into(), filters.iter().map(|f| (*f).to_owned()).collect());
        self
    }

    fn run(&self, program: &str, args: &[&str]) {
        let mut command = Command::new(program);
        command.args(args).current_dir(&self.root).env("PATH", program_path());
        assert!(command.status().unwrap().success(), "{program} {args:?} failed");
    }

    fn try_start(&self, config: Value, file: Option<&str>) -> Result<String> {
        let events = self.events.clone();
        start(
            &self.debugger,
            Start {
                project_id: "p".into(),
                root: self.root.clone(),
                config,
                file: file.map(|f| self.root.join(f)),
                breakpoints: self.breakpoints.clone(),
                filters: self.filters.clone(),
                servers: PathBuf::from(std::env::var("AVA_DAP_SERVERS").expect("AVA_DAP_SERVERS is not set")),
                sink: Arc::new(move |v| {
                    eprintln!("{v}");
                    lock(&events).push(v);
                }),
            },
        )
    }

    fn start(&self, config: Value, file: Option<&str>) -> String {
        self.try_start(config, file).unwrap()
    }

    /// The event that answers, once it comes; taken, so the next one is waited for.
    fn take(&self, what: impl Fn(&Value) -> bool) -> Value {
        let deadline = Instant::now() + Duration::from_secs(60);
        loop {
            let mut events = lock(&self.events);
            if let Some(at) = events.iter().position(&what) {
                return events.remove(at);
            }
            drop(events);
            assert!(Instant::now() < deadline, "not seen");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn stopped(&self) -> Stop {
        let event = self.take(|e| e["event"] == "stopped");
        let session = self.debugger.get(event["session"].as_str().unwrap()).unwrap();
        let thread = event["body"]["threadId"].as_i64().unwrap_or(1);
        let stack = session
            .ask("stackTrace", json!({ "threadId": thread, "levels": 50 }), WAIT)
            .unwrap();
        Stop {
            session,
            thread,
            reason: event["body"]["reason"].as_str().unwrap_or_default().to_owned(),
            frames: stack["stackFrames"].as_array().cloned().unwrap_or_default(),
        }
    }

    /// Waits for the console to have said `text`: adapters send a line in pieces (debugpy's `print`).
    fn says(&self, text: &str) {
        let deadline = Instant::now() + Duration::from_secs(60);
        loop {
            let said: String = lock(&self.events)
                .iter()
                .filter(|e| e["event"] == "output")
                .filter_map(|e| e["body"]["output"].as_str())
                .collect();
            if said.contains(text) {
                return;
            }
            assert!(Instant::now() < deadline, "not said: {text}; said: {said}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn ended(&self, id: &str) {
        self.take(|e| e["kind"] == "ended" && e["session"] == id);
    }
}

const WAIT: Duration = Duration::from_secs(20);

/// Where a program stopped.
struct Stop {
    session: Arc<Session>,
    thread: i64,
    reason: String,
    frames: Vec<Value>,
}

impl Stop {
    fn ask(&self, command: &str, args: Value) -> Value {
        self.session.ask(command, args, WAIT).unwrap()
    }

    fn at(&self) -> (String, u64) {
        let top = &self.frames[0];
        let name = top["name"].as_str().unwrap_or_default().to_owned();
        (name, top["line"].as_u64().unwrap_or(0))
    }

    /// A variable of the first scope, by name.
    fn local(&self, name: &str) -> Value {
        let scopes = self.ask("scopes", json!({ "frameId": self.frames[0]["id"] }));
        let reference = scopes["scopes"][0]["variablesReference"].clone();
        let list = self.ask("variables", json!({ "variablesReference": reference }));
        let found = list["variables"].as_array().unwrap().iter().find(|v| v["name"] == name);
        found.unwrap_or_else(|| panic!("no {name} in {list}")).clone()
    }

    fn evaluate(&self, expression: &str, context: &str) -> Value {
        self.ask(
            "evaluate",
            json!({ "expression": expression, "frameId": self.frames[0]["id"], "context": context }),
        )["result"]
            .clone()
    }

    fn go(&self, command: &str) {
        self.ask(command, json!({ "threadId": self.thread }));
    }
}

/// A server that runs until it is stopped, for attaching.
fn serve(program: impl AsRef<std::ffi::OsStr>, args: &[&str], root: &std::path::Path) -> Running {
    let mut command = Command::new(program);
    command.args(args).current_dir(root).env("PATH", program_path());
    Running(command.spawn().unwrap())
}

struct Running(Child);

impl Running {
    fn alive(&mut self) -> bool {
        std::thread::sleep(Duration::from_millis(500));
        self.0.try_wait().unwrap().is_none()
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

const ADD_JS: &str =
    "function add(a, b) {\n  const total = a + b;\n  return total;\n}\nconsole.log('sum', add(2, 3));\n";
const LOOP_JS: &str = "let n = 0;\nfunction tick() {\n  n += 1;\n  return n;\n}\nsetInterval(tick, 100);\n";
const THROW_JS: &str = "function check(total) {\n  if (total < 0) throw new RangeError('total is ' + total);\n}\ntry {\n  check(-1);\n} catch {}\ncheck(-2);\n";
const ADD_RS: &str = "fn add(a: i32, b: i32) -> i32 {\n    let total = a + b;\n    total\n}\n\nfn main() {\n    println!(\"sum {}\", add(2, 3));\n}\n";
const LOOP_RS: &str = "fn tick(n: u64) -> u64 {\n    let next = n + 1;\n    next\n}\n\nfn main() {\n    let mut n = 0;\n    loop {\n        n = tick(n);\n        std::thread::sleep(std::time::Duration::from_millis(100));\n    }\n}\n";
const ADD_PY: &str = "def add(a, b):\n    total = a + b\n    return total\n\n\ncart = {'id': 'c1', 'lines': [1, 2]}\nprint('sum', add(2, 3))\nprint('done')\n";

#[test]
#[ignore = "needs js-debug and node: AVA_DAP_SERVERS"]
fn real_js_debug() {
    let lab = Lab::new(&[("app.js", ADD_JS)]).stop_at("app.js", 3);
    let id = lab.start(
        json!({ "type": "node", "request": "launch", "name": "app", "program": "${file}" }),
        Some("app.js"),
    );
    let stop = lab.stopped();
    assert!(stop.at().0.ends_with("add") && stop.at().1 == 3, "{:?}", stop.at());
    assert_eq!(stop.local("total")["value"], "5");
    assert_eq!(stop.evaluate("a * 10", "repl"), "20");
    assert!(stop.session.parent.is_some(), "a child session");
    // Node's own frames have their text from the adapter, a file of the stack from the disk.
    let inside = stop
        .frames
        .iter()
        .find(|f| {
            f["source"]["path"]
                .as_str()
                .is_some_and(|p| p.starts_with("<node_internals>"))
        })
        .unwrap();
    let text = stop.session.source(&inside["source"]).unwrap();
    assert!(text.contains("function"), "{text}");
    let own = stop.session.source(&stop.frames[0]["source"]).unwrap();
    assert_eq!(own, ADD_JS);
    assert!(stop.session.source(&json!({ "path": "/etc/hosts" })).is_err());
    stop.go("continue");
    lab.says("sum 5");
    lab.ended(&id);
}

#[test]
#[ignore = "needs js-debug and node: AVA_DAP_SERVERS"]
fn real_js_exceptions() {
    let config = json!({ "type": "node", "request": "launch", "name": "app", "program": "${file}" });
    // Its defaults let an exception end the program; "all" stops on both, "uncaught" on the second only.
    for (filters, lines) in [(vec!["all"], vec![5, 7]), (vec!["uncaught"], vec![7])] {
        let lab = Lab::new(&[("app.js", THROW_JS)]).stop_on("node", &filters);
        let id = lab.start(config.clone(), Some("app.js"));
        for line in lines {
            let stop = lab.stopped();
            assert_eq!(stop.reason, "exception");
            assert_eq!(stop.frames[1]["line"], line);
            let info = stop.ask("exceptionInfo", json!({ "threadId": stop.thread }));
            eprintln!("INFO {info}");
            assert!(info.to_string().contains("total is -"), "{info}");
            stop.go("continue");
        }
        lab.ended(&id);
    }
}

#[test]
#[ignore = "needs js-debug and node: AVA_DAP_SERVERS"]
fn real_js_attach() {
    let lab = Lab::new(&[("loop.js", LOOP_JS)]).stop_at("loop.js", 4);
    let mut server = serve("node", &["loop.js"], &lab.root);
    std::thread::sleep(Duration::from_millis(500));
    // By its id, twice (the inspector is open the second time), then by port.
    let pid = server.0.id().to_string();
    for by in ["processId", "processId", "port"] {
        let value = match by {
            "port" => json!(crate::status::ports_of(server.0.id())[0]),
            _ => json!(pid),
        };
        let mut config = json!({ "type": "node", "request": "attach", "name": "a" });
        config[by] = value;
        let id = lab.start(config, None);
        let stop = lab.stopped();
        assert_eq!(stop.at().1, 4);
        assert!(stop.local("this").is_object());
        // Stopping while it is paused lets it go on.
        let root = lab.debugger.root_of(&id).unwrap();
        assert!(!root.terminate);
        end(&lab.debugger, &root, root.terminate);
        lab.ended(&id);
        assert!(server.alive(), "detached, not killed");
    }
}

#[test]
#[ignore = "needs CodeLLDB and rustc: AVA_DAP_SERVERS"]
fn real_codelldb() {
    let lab = Lab::new(&[("main.rs", ADD_RS)]).stop_at("main.rs", 3);
    lab.run("rustc", &["-g", "-o", "app", "main.rs"]);
    let id = lab.start(
        json!({ "type": "lldb", "request": "launch", "name": "app", "program": "${workspaceFolder}/app" }),
        None,
    );
    let stop = lab.stopped();
    // LLDB binds line 3 to the next line with code, the function's end: still in `add`, its arguments readable.
    let (name, line) = stop.at();
    assert!(name.contains("add") && (line == 3 || line == 4), "{name} {line}");
    assert_eq!(stop.local("a")["value"], "2");
    assert_eq!(stop.evaluate("a * 10", "repl"), "20");
    stop.go("continue");
    lab.says("sum 5");
    lab.ended(&id);
}

#[test]
#[ignore = "needs CodeLLDB and rustc: AVA_DAP_SERVERS"]
fn real_codelldb_attach() {
    let lab = Lab::new(&[("main.rs", LOOP_RS)]).stop_at("main.rs", 3);
    lab.run("rustc", &["-g", "-o", "ticker", "main.rs"]);
    let program = lab.root.join("ticker");
    let mut server = serve(&program, &[], &lab.root);
    for config in [
        json!({ "type": "lldb", "request": "attach", "name": "a", "pid": server.0.id().to_string() }),
        json!({ "type": "lldb", "request": "attach", "name": "a", "program": "${workspaceFolder}/ticker" }),
    ] {
        let id = lab.start(config, None);
        let stop = lab.take(|e| e["event"] == "stopped" && e["body"]["reason"] == "breakpoint");
        assert_eq!(stop["session"], id.as_str());
        let root = lab.debugger.root_of(&id).unwrap();
        end(&lab.debugger, &root, root.terminate);
        lab.ended(&id);
        assert!(server.alive(), "detached, not killed");
    }
}

#[test]
#[ignore = "needs CodeLLDB and rustc: AVA_DAP_SERVERS"]
fn real_codelldb_panic() {
    let text = "fn main() {\n    let lines: Vec<u32> = vec![];\n    println!(\"{}\", lines[3]);\n}\n";
    let lab = Lab::new(&[("main.rs", text)]);
    lab.run("rustc", &["-g", "-o", "app", "main.rs"]);
    let id = lab.start(
        json!({ "type": "lldb", "request": "launch", "name": "app", "program": "${workspaceFolder}/app", "sourceLanguages": ["rust"] }),
        None,
    );
    let stop = lab.stopped();
    let announced: Vec<Value> = lock(&stop.session.announced).clone();
    assert!(announced.iter().any(|f| f["filter"] == "rust_panic"), "{announced:?}");
    // CodeLLDB stops on its own breakpoint for the panic: the program's line is down the stack.
    assert!(
        stop.frames
            .iter()
            .any(|f| f["source"]["path"].as_str().is_some_and(|p| p.ends_with("main.rs")) && f["line"] == 3),
        "{:?}",
        stop.frames
    );
    stop.go("continue");
    lab.ended(&id);
}

#[test]
#[ignore = "needs debugpy and python3: AVA_DAP_SERVERS"]
fn real_debugpy() {
    let lab = Lab::new(&[("app.py", ADD_PY)]).stop_at("app.py", 2);
    let id = lab.start(
        json!({ "type": "debugpy", "request": "launch", "name": "app", "program": "${file}" }),
        Some("app.py"),
    );
    let stop = lab.stopped();
    assert_eq!(stop.at(), ("add".into(), 2));
    assert_eq!(stop.local("a")["value"], "2");
    assert_eq!(stop.evaluate("a * 10", "repl"), "20");
    assert_eq!(stop.evaluate("cart['lines']", "watch"), "[1, 2]");
    assert_eq!(stop.evaluate("cart", "hover"), "{'id': 'c1', 'lines': [1, 2]}");
    stop.go("next");
    let stop = lab.stopped();
    assert_eq!((stop.reason.as_str(), stop.at().1), ("step", 3));
    assert_eq!(stop.local("total")["value"], "5");
    let scopes = stop.ask("scopes", json!({ "frameId": stop.frames[0]["id"] }));
    let set = stop.ask(
        "setVariable",
        json!({ "variablesReference": scopes["scopes"][0]["variablesReference"], "name": "total", "value": "40 + 2" }),
    );
    assert_eq!(set["value"], "42");
    stop.go("stepOut");
    let stop = lab.stopped();
    assert_eq!(stop.at().1, 7);
    stop.go("continue");
    lab.says("sum 42");
    lab.ended(&id);
}

#[test]
#[ignore = "needs debugpy and python3: AVA_DAP_SERVERS"]
fn real_debugpy_exceptions() {
    let text = "def check(total):\n    if total < 0:\n        raise ValueError(f'total is {total}')\n\n\ntry:\n    check(-1)\nexcept ValueError:\n    pass\ncheck(-2)\n";
    // Uncaught: the one that ends the program. Raised: also the caught one, in each frame it goes through.
    for (filters, first) in [(None, "total is -2"), (Some(vec!["raised"]), "total is -1")] {
        let mut lab = Lab::new(&[("app.py", text)]);
        let raised = filters.is_some();
        if let Some(filters) = filters {
            lab = lab.stop_on("python", &filters);
        }
        let id = lab.start(
            json!({ "type": "debugpy", "request": "launch", "name": "app", "program": "${file}" }),
            Some("app.py"),
        );
        let stop = lab.stopped();
        assert_eq!((stop.reason.as_str(), stop.at().1), ("exception", 3));
        let info = stop.ask("exceptionInfo", json!({ "threadId": stop.thread }));
        assert_eq!(info["exceptionId"], "ValueError");
        assert!(info.to_string().contains(first), "{info}");
        stop.go("continue");
        let mut more = 0;
        loop {
            let event = lab.take(|e| e["event"] == "stopped" || (e["kind"] == "ended" && e["session"] == id.as_str()));
            if event["kind"] == "ended" {
                break;
            }
            more += 1;
            let session = lab.debugger.get(event["session"].as_str().unwrap()).unwrap();
            session
                .ask("continue", json!({ "threadId": event["body"]["threadId"] }), WAIT)
                .unwrap();
        }
        assert_eq!(more > 0, raised, "{more} more stops");
    }
}

#[test]
#[ignore = "needs debugpy and python3: AVA_DAP_SERVERS"]
fn real_debugpy_children() {
    let text = "import subprocess, sys\nif len(sys.argv) > 1:\n    print('child runs')\nelse:\n    subprocess.run([sys.executable, __file__, 'child'])\n    print('parent done')\n";
    let lab = Lab::new(&[("app.py", text)]).stop_at("app.py", 3);
    let id = lab.start(
        json!({ "type": "debugpy", "request": "launch", "name": "app", "program": "${file}" }),
        Some("app.py"),
    );
    let stop = lab.stopped();
    assert_eq!(stop.session.parent.as_deref(), Some(id.as_str()));
    stop.go("continue");
    lab.says("child runs");
    lab.says("parent done");
    lab.ended(&id);
}

#[test]
#[ignore = "needs debugpy and python3: AVA_DAP_SERVERS"]
fn real_debugpy_attach() {
    let text = "import time\nn = 0\nwhile True:\n    n += 1\n    time.sleep(0.1)\n";
    let lab = Lab::new(&[("loop.py", text)]).stop_at("loop.py", 5);
    let python = PathBuf::from(std::env::var("AVA_DAP_SERVERS").unwrap()).join("debugpy/bin/python");
    let port = free_port().unwrap();
    let listen = format!("127.0.0.1:{port}");
    let mut server = serve(&python, &["-m", "debugpy", "--listen", &listen, "loop.py"], &lab.root);
    std::thread::sleep(Duration::from_secs(2));
    for config in [
        json!({ "type": "debugpy", "request": "attach", "name": "a", "connect": { "host": "127.0.0.1", "port": port } }),
        json!({ "type": "python", "request": "attach", "name": "a", "host": "localhost", "port": port }),
    ] {
        let id = lab.start(config, None);
        let stop = lab.stopped();
        assert_eq!(stop.at().1, 5);
        let root = lab.debugger.root_of(&id).unwrap();
        end(&lab.debugger, &root, root.terminate);
        lab.ended(&id);
        assert!(server.alive(), "detached, not killed");
    }
}

/// Debugs a test of the lab's with the configuration AVA makes for it; the stop at its breakpoint.
fn debug_test(lab: &Lab, kind: &str, dir: &str, file: &str, name: &str, group: Option<&str>) -> (String, Stop) {
    let target = serde_json::from_value(json!({ "file": file, "name": name, "exact": true, "group": group })).unwrap();
    let config = crate::test_debug::debug_config(&lab.root, kind, dir, &target).unwrap();
    let id = lab.start(config, None);
    (id, lab.stopped())
}

#[test]
#[ignore = "needs js-debug and npm: AVA_DAP_SERVERS"]
fn real_js_tests() {
    let vitest = "import { expect, test } from 'vitest';\nimport { add } from './add';\n\ntest('other', () => {\n  throw new Error('not this one');\n});\ntest('adds', () => {\n  const sum: number = add(2, 3);\n  expect(sum).toBe(5);\n});\n";
    let jest = "test('other', () => {\n  throw new Error('not this one');\n});\ntest('adds', () => {\n  const sum = 2 + 3;\n  expect(sum).toBe(5);\n});\n";
    let add = "type N = number;\n\nexport function add(a: N, b: N): N {\n  const total = a + b;\n  return total;\n}\n";
    let lab = Lab::new(&[
        ("package.json", "{ \"name\": \"lab\", \"private\": true }"),
        ("web/add.ts", add),
        ("web/add.test.ts", vitest),
        ("old/add.test.js", jest),
        ("old/package.json", "{ \"name\": \"old\", \"jest\": {} }"),
        ("web/package.json", "{ \"name\": \"web\" }"),
    ])
    .stop_at("web/add.ts", 5)
    .stop_at("old/add.test.js", 6);
    lab.run(
        "npm",
        &["install", "--silent", "--no-audit", "--no-fund", "vitest", "jest"],
    );
    let (id, stop) = debug_test(&lab, "vitest", "web", "web/add.test.ts", "adds", None);
    assert!(stop.at().0.ends_with("add") && stop.at().1 == 5, "{:?}", stop.at());
    assert_eq!(stop.local("total")["value"], "5");
    stop.go("continue");
    lab.says("1 passed");
    lab.ended(&id);
    let (id, stop) = debug_test(&lab, "jest", "old", "old/add.test.js", "adds", None);
    assert_eq!(stop.at().1, 6);
    assert_eq!(stop.local("sum")["value"], "5");
    stop.go("continue");
    lab.says("1 passed");
    lab.ended(&id);
}

#[test]
#[ignore = "needs debugpy, pytest and python3: AVA_DAP_SERVERS"]
fn real_pytest() {
    let text = "import pytest\n\n\ndef test_other():\n    assert False\n\n\n@pytest.mark.parametrize('rate', [1, 2])\ndef test_tax(rate):\n    total = 10 * rate\n    assert total == 20\n";
    let lab = Lab::new(&[("api/tests/test_pay.py", text), ("api/pytest.ini", "[pytest]\n")])
        .stop_at("api/tests/test_pay.py", 11);
    lab.run("python3", &["-m", "venv", "api/.venv"]);
    lab.run("api/.venv/bin/python", &["-m", "pip", "install", "--quiet", "pytest"]);
    let name = "tests/test_pay.py::test_tax[2]";
    let (id, stop) = debug_test(&lab, "pytest", "api", "api/tests/test_pay.py", name, None);
    assert_eq!(stop.at(), ("test_tax".into(), 11));
    assert_eq!(stop.local("total")["value"], "20");
    stop.go("continue");
    lab.says("1 passed");
    lab.ended(&id);
}

#[test]
#[ignore = "needs CodeLLDB and cargo: AVA_DAP_SERVERS"]
fn real_cargo_test() {
    let text = "pub fn add(a: i32, b: i32) -> i32 {\n    let total = a + b;\n    total\n}\n\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn adds_more() {\n        panic!(\"not this one\");\n    }\n    #[test]\n    fn adds() {\n        assert!(std::path::Path::new(\"here.txt\").exists());\n        assert_eq!(super::add(2, 3), 5);\n    }\n}\n";
    let lab = Lab::new(&[
        (
            "rust/Cargo.toml",
            "[workspace]\nmembers = [\"pay\"]\nresolver = \"2\"\n",
        ),
        (
            "rust/pay/Cargo.toml",
            "[package]\nname = \"pay\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
        ),
        ("rust/pay/src/lib.rs", text),
        ("rust/pay/here.txt", ""),
    ])
    .stop_at("rust/pay/src/lib.rs", 2);
    let (id, stop) = debug_test(
        &lab,
        "cargo",
        "rust",
        "rust/pay/src/lib.rs",
        "tests::adds",
        Some("pay|lib"),
    );
    assert!(stop.at().0.contains("add"), "{:?}", stop.at());
    assert_eq!(stop.local("a")["value"], "2");
    stop.go("continue");
    lab.says("1 passed");
    lab.ended(&id);
    // A crate that does not build: the compiler's words in the console.
    std::fs::write(lab.root.join("rust/pay/src/lib.rs"), "pub fn add() -> i32 { nope }\n").unwrap();
    let target = json!({ "file": "rust/pay/src/lib.rs", "name": "tests::adds", "exact": true, "group": "pay|lib" });
    let config =
        crate::test_debug::debug_config(&lab.root, "cargo", "rust", &serde_json::from_value(target).unwrap()).unwrap();
    assert!(lab.try_start(config, None).unwrap_err().contains("failed"));
    lab.says("cannot find value `nope`");
}
