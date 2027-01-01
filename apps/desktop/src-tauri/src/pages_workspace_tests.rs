use std::process::Stdio;

use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
};

use super::*;

const PNG: &[u8] = b"\x89PNG\r\n\x1a\nnot much of a picture";

async fn ask(library: &Arc<Library>, command: &str, args: Value) -> Result<Value, String> {
    Ok(run(library, command, args, library.sink.clone()).await?)
}

#[test]
fn a_title_becomes_a_safe_file_name() {
    assert_eq!(file_name("Q3 / launch: plan"), "Q3 - launch- plan");
    assert_eq!(file_name("../.."), "-----");
    assert_eq!(file_name("  "), "Untitled");
    assert!(file_name(&"é".repeat(300)).len() <= 100);
}

#[tokio::test]
#[ignore = "Runs the Node 24 Cloud fixture with a home of its own. Run this test alone."]
async fn two_people_share_a_workspace() {
    let home = std::env::temp_dir().join(format!("spaces-{}", uuid::Uuid::now_v7()));
    std::env::set_var("CARBON_HOME", &home);
    let mut fixture = Command::new("node")
        .current_dir("../../cloud")
        .arg("fixture-board.mjs")
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(fixture.stdout.take().unwrap()).lines();
    let data: Value = serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
    let text = |value: &Value| value.as_str().unwrap().to_owned();
    let person = |who: &str, home: PathBuf| {
        let sink = Sink::new(|_, _| {});
        let (token, member) = (text(&data[who]["token"]), text(&data[who]["member"]));
        Arc::new(Library::new(&text(&data["endpoint"]), token, text(&data["workspace"]), member, &home, sink).unwrap())
    };
    // The member's home is this process's own, so moves go in and out of it.
    let (owner, member) = (person("owner", home.join("other")), person("member", home.clone()));
    let sink = member.sink.clone();

    // A Personal page with a picture moves in, and its image opens for somebody else.
    let store = PagesStore::open().await.unwrap();
    let local = store.create("Launch".into(), "One\n\nTwo".into(), vec!["/repo/a".into()]).await.unwrap();
    let picture = uuid::Uuid::now_v7().to_string();
    store.write_asset(&local.id, "shot.png".into(), &picture, 0, STANDARD.encode(PNG), true).await.unwrap();
    ask(&member, "move_in", json!({ "kind": "page", "id": local.id })).await.unwrap();
    assert!(store.read(&local.id).await.is_err());
    assert!(!store.assets.join(&local.id).exists());
    let pages = ask(&owner, "list_pages", json!({})).await.unwrap();
    assert_eq!((&pages[0]["title"], &pages[0]["shared"]["creatorName"]), (&json!("Launch"), &json!("member")));
    let assets = ask(&owner, "list_page_assets", json!({ "id": local.id })).await.unwrap();
    assert_eq!(assets[0]["url"], format!("carbon-asset://{}/{picture}", local.id));
    let file = owner.files_of(&local.id).await.map_err(String::from).unwrap().remove(0);
    assert_eq!(std::fs::read(owner.fetch(&file).await.map_err(String::from).unwrap()).unwrap(), PNG);

    // Both edit: the later one is refused rather than written over, and sees what changed.
    let update = |revision: u64, body: &str| json!({ "id": local.id, "revision": revision, "markdown": body });
    assert_eq!(ask(&owner, "update_page", update(1, "One!\n\nTwo")).await.unwrap()["revision"], 2);
    let refused = ask(&member, "update_page", update(1, "One\n\nTwo!")).await.unwrap_err();
    assert!(refused.contains("Revision conflict"), "{refused}");
    assert_eq!(ask(&member, "read_page", json!({ "id": local.id })).await.unwrap()["markdown"], "One!\n\nTwo");
    assert_eq!(ask(&member, "page_history", json!({ "id": local.id })).await.unwrap().as_array().unwrap().len(), 2);

    // It comes back with the edit, its projects and its picture, on a revision its history has not used.
    ask(&member, "move_out", json!({ "id": local.id })).await.unwrap();
    let back = store.read(&local.id).await.unwrap();
    assert_eq!((back.markdown.as_str(), back.revision, back.project_paths.len()), ("One!\n\nTwo", 2, 1));
    assert_eq!(store.list_assets(&local.id).await.unwrap()[0].id, picture);
    member.look().await;
    assert_eq!(ask(&member, "list_pages", json!({})).await.unwrap(), json!([]));

    // Only who made it, or someone who runs the workspace, takes it away.
    let made = ask(&owner, "create_page", json!({ "title": "Plan", "markdown": "Text" })).await.unwrap();
    let id = text(&made["id"]);
    assert!(ask(&member, "move_out", json!({ "id": id })).await.is_err());
    assert!(ask(&member, "set_page_trashed", json!({ "id": id, "trashed": true })).await.is_err());
    ask(&member, "move_out", json!({ "id": id, "keep": true })).await.unwrap();
    assert_eq!(store.read(&id).await.unwrap().title, "Plan");
    assert!(ask(&member, "move_in", json!({ "kind": "page", "id": id })).await.is_err());

    // A file larger than one piece, read from its middle first as a player does.
    let big = home.join("clip.bin");
    let bytes: Vec<u8> = (0..PIECE + 1000).map(|n| (n % 251) as u8).collect();
    std::fs::write(&big, &bytes).unwrap();
    let video = member.add_file(&uuid::Uuid::now_v7().to_string(), "video", "Clip", "Clip.mp4", &big, json!({ "durationMs": 5 })).await;
    let video = video.map_err(String::from).unwrap();
    let file = owner.files_of(&video.id).await.map_err(String::from).unwrap().remove(0);
    let part = owner.pieces(&file, PIECE + 10, 20).await.map_err(String::from).unwrap();
    assert_eq!(std::fs::read(&part).unwrap()[PIECE as usize..], bytes[PIECE as usize..]);
    assert_eq!(part.extension().unwrap(), "part");
    let whole = owner.fetch(&file).await.map_err(String::from).unwrap();
    assert_eq!(std::fs::read(whole).unwrap(), bytes);

    // With the service gone, what was opened stays readable and nothing claims to be saved.
    ask(&member, "read_page", json!({ "id": id })).await.unwrap();
    let canvas = ask(&member, "create_canvas", json!({ "title": "Board" })).await.unwrap();
    let working = home.join("canvas/shared").join(text(&canvas["id"]));
    std::fs::create_dir_all(&working).unwrap();
    ask(&member, "items", json!({})).await.unwrap();
    drop(fixture.stdin.take());
    fixture.wait().await.unwrap();
    let again = person("member", home.clone());
    assert_eq!(ask(&again, "read_page", json!({ "id": id })).await.unwrap()["markdown"], "Text");
    assert_eq!(ask(&again, "list_pages", json!({ "query": "plan" })).await.unwrap().as_array().unwrap().len(), 1);
    let lost = ask(&again, "update_page", json!({ "id": id, "revision": 1, "markdown": "Later" })).await.unwrap_err();
    assert!(lost.contains("can’t reach"), "{lost}");
    assert_eq!(ask(&again, "state", json!({})).await.unwrap()["online"], false);

    // Losing access takes the copies with it.
    again.clear().await;
    assert!(ask(&again, "read_page", json!({ "id": id })).await.is_err());
    assert!(!working.exists());
    drop(sink);
    std::fs::remove_dir_all(home).unwrap();
}
