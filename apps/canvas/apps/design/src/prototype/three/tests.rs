use super::*;
use design_model::{Document, Transaction, html::Target};

const BOX: &str = include_str!("../../../../../crates/design-model/tests/fixtures/three.json");

fn frame(contents: &str, images: &Images) -> (Frame, NodeId, Vec<NodeId>) {
    let doc = Document::empty("three", "Three", 0.);
    let html = format!("<section style='position:relative;width:800px;height:540px'>{contents}</section>");
    let plan = doc.import_html(&html, Target::Append { parent: None }).expect("markup");
    let doc = doc.apply(&Transaction::new("Insert", plan.operations)).expect("insert").document;
    let root = doc.visible_roots(&None).remove(0);
    let ids = doc
        .descendants(&doc.index(), &root)
        .into_iter()
        .filter(|id| doc.element(id).is_some_and(|e| e.attributes.contains_key(ATTRIBUTE)))
        .collect();
    let (styled, layout) = design_render::lay_out(&doc, &None, images);
    ((Arc::new(doc), Arc::new(styled), Arc::new(layout)), root, ids)
}

#[test]
fn three_visibility_clips_in_each_transformed_ancestors_own_space() {
    let images = Images::default();
    let (frame, root, ids) = frame(&format!(
        "<div style='position:absolute;left:-200px;top:0;width:100px;height:100px;transform:translateX(250px);overflow:hidden'>
            <div data-design-three='{BOX}' style='position:absolute;left:-200px;top:0;width:100px;height:80px;transform:translateX(250px)'></div>
            <div data-design-three='{BOX}' style='position:absolute;left:0;top:0;width:100px;height:80px;transform:translateX(110px)'></div>
        </div>"), &images);
    let mut scenes = Scenes::default();
    scenes.sync(&frame, &root, &ids, 0., &images);
    assert_eq!(scenes.layers[&ids[0]].size, [150, 120], "keep the full raster even though only half is visible");
    assert!(!scenes.layers.contains_key(&ids[1]), "translated beyond the parent's clip");
}

#[test]
fn three_play_checks_visibility_in_the_selected_roots_painted_space() {
    let images = Images::default();
    let (frame, _, ids) = frame(&format!(
        "<div style='position:relative;width:100px;height:100px;transform:translateX(200px);overflow:visible'>
            <div data-design-three='{BOX}' style='position:absolute;left:0;top:0;width:100px;height:80px'></div>
            <div data-design-three='{BOX}' style='position:absolute;left:-200px;top:0;width:100px;height:80px'></div>
        </div>"), &images);
    let root = frame.0.element(&ids[0]).expect("layer").parent_id.as_deref().expect("selected frame");
    let mut scenes = Scenes::default();
    scenes.sync(&frame, root, &ids, 0., &images);
    assert!(scenes.wheel(&ids[0], -100.), "visible layer accepts zoom");
    assert_eq!(scenes.layers[&ids[0]].size, [150, 120]);
    assert!(!scenes.layers.contains_key(&ids[1]), "only overlaps the untransformed frame");
}

#[test]
fn three_resize_keeps_the_live_view_and_clock_and_renders_the_latest_size() {
    let images = Images::default();
    let data = BOX.replace("\"spin\":[0,0,0]", "\"spin\":[0,1,0]");
    let (mut frame, root, ids) =
        frame(&format!("<div data-design-three='{data}' style='width:120px;height:80px'></div>"), &images);
    let mut scenes = Scenes::default();
    scenes.sync(&frame, &root, &ids, 2., &images);
    let id = &ids[0];
    let view = View { yaw: 0.6, pitch: -0.3, zoom: 1.4, seconds: 1.2 };
    let layer = scenes.layers.get_mut(id).expect("visible");
    layer.view = view;
    layer.draw();
    let index = frame.2.by_node[id];
    for width in [140., 160.] {
        let layout = Arc::make_mut(&mut frame.2);
        Arc::make_mut(&mut layout.boxes[index]).rect[2] = width;
        scenes.sync(&frame, &root, &ids, 3.2, &images);
    }
    let layer = &scenes.layers[id];
    assert!(layer.view == view);
    assert_eq!(layer.start, 2.);
    let pixels = &layer.frames.pixels;
    let start = std::time::Instant::now();
    while pixels.size() != (240, 120) && start.elapsed().as_secs() < 3 {
        std::thread::sleep(Duration::from_millis(1));
    }
    assert_eq!(pixels.size(), (240, 120));
    let expected = Renderer::new(Scene::parse(&data).expect("scene")).render([240, 120], view);
    assert_eq!(pixels.rgba(), expected.rgba());
}
