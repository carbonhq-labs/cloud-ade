//! Serves the web version on this machine only unless `--hosted` is supplied:
//! `cargo run -p design-server --example web -- <copy of a design.db>`. It prints a new pairing code
//! each time one is used up.

use std::path::PathBuf;
use std::time::Duration;

use design_db::Db;
use design_server::web::Web;

const PORT: u16 = 4177;

fn main() -> Result<(), String> {
    let path = PathBuf::from(std::env::args().nth(1).ok_or("Name a copy of a design.db to serve.")?);
    let db = Db::open(&path).map_err(|e| e.to_string())?;
    let _sync = design_db::repository::projects::SyncWorker::start(&path).map_err(|e| e.to_string())?;
    drop(db);
    let hosted = std::env::args().nth(2).as_deref() == Some("--hosted");
    let web = if hosted {
        Web::hosted(&path)?
    } else {
        Web::start(&path, format!("localhost:{PORT}"), PORT)?
    };
    println!("Open {}", web.host());
    let mut shown = None;
    loop {
        if web.code().is_none() {
            web.new_code_with_sync(hosted)?;
        }
        if let Some((code, _)) = web.ready_code() && shown.as_ref() != Some(&code) {
            println!("Code: {code}");
            shown = Some(code);
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}
