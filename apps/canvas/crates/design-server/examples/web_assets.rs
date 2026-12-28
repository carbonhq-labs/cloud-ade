use std::{fs, path::PathBuf};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let out = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../web/dist");
    for folder in ["font", "shader", "icons"] { fs::create_dir_all(out.join(folder))?; }
    for file in ["app.wasm.br", "app.js.gz", "index.html"] {
        fs::copy(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("web").join(file), out.join(file))?;
    }
    let interface = "allo-interface.ttf.gz";
    fs::copy(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("web").join(interface), out.join("font").join(interface))?;
    for face in design_render::fonts::FACE_FILES {
        fs::write(out.join("font").join(face.file), design_render::fonts::file(face.file).ok_or(face.file)?)?;
    }
    for name in design_icons::FILES {
        fs::write(out.join("icons").join(name), design_icons::file(name).ok_or(name)?)?;
    }
    // What an earlier build left would still be deployed.
    let _ = fs::remove_file(out.join("app.wasm.gz"));
    for shader in design_shaders::all() {
        fs::write(out.join("shader").join(&shader.name), design_shaders::element::wgsl(shader)?)?;
    }
    Ok(())
}
