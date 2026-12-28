//! End to end with the actual server binary and its isolated reader processes.

use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};

use serde_json::{Value, json};

fn with_server(test: impl FnOnce(&mut dyn FnMut(&str, Value) -> Result<Value, String>)) {
    let dir = tempfile::tempdir().expect("directory");
    let mut server = Command::new(env!("CARGO_BIN_EXE_design-mcp"))
        .arg("--stdio")
        .env("DESIGN_DATA_DIR", dir.path()).env_remove("DESIGN_SQLITE_PATH")
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().expect("server");
    let mut input = server.stdin.take().expect("stdin");
    let mut output = BufReader::new(server.stdout.take().expect("stdout"));
    {
        let mut id = 0;
        let mut request = |method: &str, params: Value| {
            id += 1;
            writeln!(input, "{}", json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})).expect("request");
            input.flush().expect("send request");
            let mut line = String::new();
            assert_ne!(output.read_line(&mut line).expect("read response"), 0, "no reply to {method}");
            let reply: Value = serde_json::from_str(&line).expect("JSON-RPC response");
            assert_eq!(reply["id"], id);
            reply
        };
        let init = request("initialize", json!({"clientInfo":{"name":"codex"}}));
        assert!(init["result"].is_object(), "{init}");
        let mut call = |tool: &str, args: Value| {
            let reply = request("tools/call", json!({"name":tool,"arguments":args}));
            let text = reply["result"]["content"][0]["text"].as_str().expect("MCP text block");
            if reply["result"]["isError"].as_bool().expect("MCP tool status") {
                Err(text.to_owned())
            } else {
                Ok(serde_json::from_str::<Value>(text).expect("tool result"))
            }
        };

        test(&mut call);
    }
    drop(input);
    assert!(server.wait().expect("server exit").success());
}

#[test]
fn an_agent_lists_a_kit_and_places_its_jsx() {
    with_server(|call| {
        let kit = call("catalog", json!({"op":"listUiKits","kit":"shadcn","component":"button"})).expect("button catalog");
        let variants = &kit["props"]["variant"]["options"];
        assert!(variants.as_array().is_some_and(|v| v.contains(&json!("outline"))));

        let design = call("design", json!({"op":"createDesign","name":"Kit"})).expect("design");
        let design = design["id"].as_str().expect("design id");
        let card = call("insert", json!({
            "op":"insertUiKit","designId":design,
            "code":r#"<Card><CardHeader className="text-center sm:text-left"><CardTitle>Team</CardTitle></CardHeader><CardFooter><Button variant="outline">Invite</Button></CardFooter></Card>"#,
        })).expect("insert card");
        let button = call("insert", json!({
            "op":"insertUiKit","designId":design,"component":"button","props":{"variant":"destructive"},
        })).expect("insert button");
        let html = call("inspect", json!({"op":"getWebHTML","designId":design,"rootId":card["rootIds"][0]})).expect("inspect card");
        assert_eq!(card["instances"].as_array().map(Vec::len), Some(1), "{card}");
        assert!(card["namedIds"]["Card Title"].is_string());
        assert!(card["instances"][0]["component"].is_string(), "{card}");
        assert_eq!(button["instances"][0]["component"], card["instances"][0]["component"], "one Button in the design");
        assert!(html["html"].as_str().is_some_and(|h| h.contains("text-align:left") && !h.contains("text-align:center")), "{html}");

        for (extra, hint) in [
            (json!({"component":"button","props":{"variant":"nope"}}), "does not take variant"),
            (json!({"component":"buton"}), "listUiKits"),
            (json!({"code":"<Nothing />"}), "no <Nothing>"),
            (json!({"component":"button","parentId":"gone"}), "cannot hold layers"),
            (json!({}), "Pass `code`"),
        ] {
            let mut args = json!({"op":"insertUiKit","designId":design});
            args.as_object_mut().expect("arguments").extend(extra.as_object().expect("extra arguments").clone());
            let refusal = call("insert", args).expect_err("invalid kit insertion");
            assert!(refusal.contains(hint), "{refusal} should say {hint}");
        }
        call("catalog", json!({"op":"listComponents","designId":design})).expect("list components");
    });
}

#[test]
fn three_scene_is_one_replayable_edit_and_exports_from_its_parent() {
    with_server(|call| {
        let design = call("design", json!({"op":"createDesign","name":"Orbit"})).expect("design");
        let id = &design["id"];
        let frame = call("writeHtml", json!({"designId":id, "html":"<section></section>"})).expect("frame");
        let parent = &frame["rootIds"][0];
        let code = "const size: number = 2; scene.add(new THREE.Mesh(new THREE.BoxGeometry(size), new THREE.MeshNormalMaterial()));";
        let insert = json!({"op":"insertThree","designId":id,"parentId":parent,"code":code,
            "width":360,"height":200,"expectedRevision":1,"idempotencyKey":"box"});
        let first = call("insert", insert.clone()).expect("scene");
        assert_eq!(first["revision"], 2);
        assert!(first["nodeId"].is_string());
        assert_eq!(first["nodeId"], call("insert", insert).expect("retry")["nodeId"]);
        let export = json!({"designId":id,"rootId":parent,"format":"three"});
        let file = call("exportCode", export.clone()).expect("code");
        let module = file["code"].as_str().expect("TypeScript");
        assert!(module.contains("new THREE.BoxGeometry(2,") && !module.contains("const size:"));
        assert_eq!(call("exportDesign", export.clone()).expect("file")["data"], module);
        let mut replace = json!({"op":"insertThree","designId":id,"replaceId":first["nodeId"],"expectedRevision":2,
            "code":"scene.add(new THREE.Group());"});
        let err = call("insert", replace.clone()).expect_err("no mesh");
        assert!(err.contains("mesh"), "{err}");
        replace["code"] = json!(code.replace("BoxGeometry", "SphereGeometry"));
        let next = call("insert", replace.clone()).expect("update in place");
        assert_eq!(next["revision"], 3);
        assert_eq!(next["nodeId"], first["nodeId"]);
        replace["code"] = json!(code);
        let stale = call("insert", replace).expect("revision check");
        assert_eq!(stale, json!({"applied":false,"reason":"stale","revision":3}));
        let out = call("exportCode", export).expect("updated scene");
        assert!(out["code"].as_str().is_some_and(|s| s.contains("new THREE.SphereGeometry(2,")));
    });
}

#[test]
fn three_native_reader_and_export_agree_on_primitive_constructors() {
    with_server(|call| {
        let design = call("design", json!({"op":"createDesign","name":"Primitives"})).expect("design");
        let code = r#"
            for (const shape of ['Box','Plane','Sphere','Cylinder','Cone','Torus','TorusKnot','Icosahedron','Octahedron','Tetrahedron']) {
                scene.add(new THREE.Mesh(new THREE[shape + 'Geometry'](), new THREE.MeshNormalMaterial()));
            }
        "#;
        let result = call("insert", json!({"op":"insertThree","designId":design["id"],"code":code})).expect("primitives");
        assert_eq!(result["objects"], 10);
        let file = call("exportDesign", json!({"designId":design["id"],"format":"three"})).expect("export");
        assert!(file["filename"].as_str().is_some_and(|s| s.ends_with(".ts")));
        let ts = file["data"].as_str().expect("module");
        assert_eq!(ts.matches("new THREE.Mesh(").count(), 10);
        assert!(ts.contains("new THREE.CylinderGeometry(0, 1, 1, 32, 1, false,"), "cone");
        assert!(ts.contains("new THREE.IcosahedronGeometry(1, 0)"));
    });
}

#[test]
fn three_transformed_scene_keeps_all_256_object_slots() {
    with_server(|call| {
        let design = call("design", json!({"op":"createDesign","name":"Full scene"})).expect("design");
        let id = &design["id"];
        let code = r#"
            scene.position.x = 1;
            scene.userData.spin = [0, 1, 0];
            const box = new THREE.BoxGeometry();
            const material = new THREE.MeshNormalMaterial();
            for (let i = 0; i < 256; i++) scene.add(new THREE.Mesh(box, material));
        "#;
        let insert = |code: &str| json!({"op":"insertThree","designId":id,"code":code});
        let full = call("insert", insert(code)).expect("full scene");
        assert_eq!(full["objects"], 256);
        let file = call("exportCode", json!({"designId":id,"format":"three"})).expect("export");
        let ts = file["code"].as_str().expect("module");
        assert!(ts.contains("root.position.fromArray([1.0, 0.0, 0.0])"));
        assert!(ts.contains("spin(root, 0, 1, 0)"));
        assert_eq!(ts.matches("root.add(object").count(), 256);
        let err = call("insert", insert(&code.replace("256", "257"))).expect_err("over the limit");
        assert!(err.contains("256"), "{err}");
    });
}

#[test]
fn three_scenes_wrap_on_bounded_pages_and_stop_when_full() {
    with_server(|call| {
        let design = call("design", json!({"op":"createDesign","name":"Placement"})).expect("design");
        let id = &design["id"];
        let code = "scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshNormalMaterial()));";
        for open in [false, true] {
            let page = call("design", json!({"op":"createPage","designId":id,"open":open,"width":768,"height":600})).expect("page");
            let args = json!({"op":"insertThree","designId":id,"pageId":page["pageId"],"code":code});
            let first = call("insert", args.clone()).expect("first scene");
            let second = call("insert", args.clone());
            let doc = call("inspect", json!({"op":"getWebDocument","designId":id})).expect("document");
            let style = |receipt: &Value| &doc["document"]["nodes"][receipt["nodeId"].as_str().expect("id")]["styles"];
            if open {
                assert_eq!(style(&first)["left"], "80px");
                assert_eq!(style(&second.expect("open page"))["left"], "768px");
            } else {
                assert_eq!(style(&first)["left"], "0px");
                assert_eq!(style(&first)["top"], "0px");
                assert!(second.expect_err("full page").contains("fit"));
                assert_eq!(doc["revision"], first["revision"]);
                let mut small = args;
                small["height"] = json!(100);
                let wrapped = call("insert", small).expect("room on a second row");
                let doc = call("inspect", json!({"op":"getWebDocument","designId":id})).expect("updated");
                let style = &doc["document"]["nodes"][wrapped["nodeId"].as_str().expect("id")]["styles"];
                assert_eq!(style["left"], "0px");
                assert_eq!(style["top"], "480px");
            }
        }
    });
}
