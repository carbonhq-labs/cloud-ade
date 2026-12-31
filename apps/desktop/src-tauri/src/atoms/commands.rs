//! `carbon atom`: Atoms made and managed from the command line, over the same
//! store the Atoms page saves to.

use super::{auto_or_first, create_atom, read_identity, service, valid_name, Atom, NewAtom, Service, NAMED};
use crate::{
    automations::find_named,
    events::{ApprovalPolicy, MessageSender},
    harness::Harness,
    models::ModelId,
    store, Fail,
};
use anyhow::{anyhow, bail, ensure, Context, Result};
use carbon_proto::AtomFields;
use serde_json::{json, Value};

pub(crate) async fn list() -> Result<Value> {
    let service = service()?;
    let atoms = service.state.lock().await.atoms.clone();
    let mut rows = Vec::with_capacity(atoms.len());
    for atom in &atoms {
        rows.push(view(service, atom).await?);
    }
    Ok(json!({ "atoms": rows }))
}

pub(crate) async fn show(key: &str) -> Result<Value> {
    let service = service()?;
    view(service, &named(service, key).await?).await
}

/// `ceiling` is the calling session's mode, `None` from a terminal.
pub(crate) async fn create(
    fields: AtomFields,
    prompt: Option<(String, Option<MessageSender>)>,
    harness: Harness,
    model: Option<ModelId>,
    ceiling: Option<ApprovalPolicy>,
) -> Result<Value> {
    if let Some(prompt) = &fields.prompt {
        ensure!(!prompt.trim().is_empty(), "The first message is empty. Leave --prompt out to have the Atom greet you.");
    }
    let role = fields.role.as_deref().map(valid_role).transpose()?.map(str::to_owned);
    let opening_mode = ceiling.map(|c| opening_mode(harness, c)).transpose()?;
    let service = service()?;
    let _named = NAMED.lock().await;
    // The app numbers a second one. Here the name is how every command finds an
    // Atom, and a retry after a lost reply must not leave two.
    free_name(service, valid_name(&fields.name)?, None).await?;
    let new = NewAtom { id: None, name: fields.name, look: fields.look, harness, model, follows: Vec::new(), role, prompt, opening_mode, numbered: false };
    view(service, &create_atom(service, new).await?).await
}

pub(crate) async fn rename(key: &str, name: String) -> Result<Value> {
    let service = service()?;
    let atom = named(service, key).await?;
    let _named = NAMED.lock().await;
    free_name(service, valid_name(&name)?, Some(&atom.id)).await?;
    super::rename(atom.id.clone(), name).await.map_err(failed)?;
    view(service, &service.atom(&atom.id).await?).await
}

/// Answers with the Atom as it was.
pub(crate) async fn remove(key: &str) -> Result<Value> {
    let service = service()?;
    let atom = named(service, key).await?;
    let gone = view(service, &atom).await?;
    super::delete(atom.id).await.map_err(failed)?;
    Ok(gone)
}

fn failed(e: Fail) -> anyhow::Error {
    anyhow!("{:#}", e.0)
}

/// Every Atom with its live name.
async fn names(service: &Service) -> Vec<(Atom, String)> {
    let atoms = service.state.lock().await.atoms.clone();
    let mut out = Vec::with_capacity(atoms.len());
    for atom in atoms {
        let (name, _) = read_identity(&service.folder(&atom.id), &atom.name).await;
        out.push((atom, name));
    }
    out
}

async fn named(service: &Service, key: &str) -> Result<Atom> {
    let rows = names(service).await;
    find_named(&rows, key, |(atom, name)| (&atom.id, name), "Atom", "`carbon atom ls` lists them").map(|(atom, _)| atom.clone())
}

async fn free_name(service: &Service, name: &str, own: Option<&str>) -> Result<()> {
    let taken = names(service).await.into_iter().find(|(atom, live)| own != Some(&atom.id) && live.eq_ignore_ascii_case(name));
    if let Some((atom, live)) = taken {
        bail!("There is already an Atom named {live} ({}). Pick another name.", atom.id);
    }
    Ok(())
}

/// `read_identity` takes the first line of prose, and stops at a `#` or a `(`.
fn valid_role(role: &str) -> Result<&str> {
    let role = role.trim();
    ensure!(
        !role.is_empty() && !role.chars().any(char::is_control) && !role.starts_with(['#', '(']),
        "Write the role on one line, like \"Watches our pull requests\"."
    );
    Ok(role)
}

/// The usual mode, stepped down where it would run freer than the agent asking.
fn opening_mode(harness: Harness, ceiling: ApprovalPolicy) -> Result<ApprovalPolicy> {
    // Carbon's mode never reaches an ACP agent, so nothing would hold it to the ceiling.
    ensure!(
        !matches!(harness, Harness::Acp(_)) || ceiling == ApprovalPolicy::BypassPermissions,
        "{} picks its own permission mode, so an Atom on it could run freer than this session, which is in {}. \
         Pick another --harness, or ask the user to create it on the Atoms page.",
        harness.label(),
        ceiling.as_arg(),
    );
    let usual = auto_or_first(harness);
    let controls = harness.controls();
    if controls.effective(usual).rank() <= ceiling.rank() {
        return Ok(usual);
    }
    controls.step_down(ceiling).with_context(|| format!("{} offers no mode as narrow as {}", harness.label(), ceiling.as_arg()))
}

async fn view(service: &Service, atom: &Atom) -> Result<Value> {
    let folder = service.folder(&atom.id);
    let (name, role) = read_identity(&folder, &atom.name).await;
    let chat = store::get_session_index_item(&atom.session_id).await?;
    Ok(json!({
        "id": atom.id,
        "name": name,
        "role": role,
        "harness": atom.harness.wire_name(),
        "model": chat.as_ref().map(|c| c.model.as_str()),
        "permissionMode": chat.as_ref().map(|c| c.permission_mode.as_arg()),
        "sessionId": atom.session_id,
        "folder": folder,
        "created": atom.created,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_role_is_one_line_the_page_reads_back() {
        assert_eq!(valid_role("  Watches our PRs ").unwrap(), "Watches our PRs");
        for bad in ["", "  ", "One\nTwo", "# Boss", "(none)"] {
            assert!(valid_role(bad).is_err(), "{bad:?}");
        }
        let written = super::super::agents_md("Scout", Some("Watches our PRs"));
        assert_eq!(super::super::identity(&written), (Some("Scout".into()), Some("Watches our PRs".into())));
    }

    #[test]
    fn an_atom_never_opens_freer_than_the_agent_that_made_it() {
        use ApprovalPolicy as P;
        assert_eq!(opening_mode(Harness::ClaudeCode, P::BypassPermissions).unwrap(), P::Auto);
        assert_eq!(opening_mode(Harness::ClaudeCode, P::Manual).unwrap(), P::Manual);
        let acp = Harness::from_wire_name("acp:fixture").unwrap();
        assert!(opening_mode(acp, P::Auto).unwrap_err().to_string().contains("--harness"));
        assert!(opening_mode(acp, P::BypassPermissions).is_ok());
        for harness in Harness::ALL {
            for ceiling in [P::Auto, P::BypassPermissions] {
                let mode = opening_mode(harness, ceiling).unwrap();
                assert!(harness.controls().effective(mode).rank() <= ceiling.rank(), "{harness:?} under {ceiling:?} opens in {mode:?}");
            }
        }
    }
}
