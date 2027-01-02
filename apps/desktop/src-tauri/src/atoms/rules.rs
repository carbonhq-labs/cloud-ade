use super::{atom_mut, hash, service, Fail, Harness, GUIDE, SERVICE};
use anyhow::ensure;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Rules {
    pub machine: Option<String>,
    pub harness: Option<crate::harness::Harness>,
    pub limit: Option<u32>,
    pub wait_for_reset: bool,
    pub standing: String,
    pub instructions: String,
}

impl Rules {
    pub(crate) fn limit(&self, global: u32) -> usize {
        let own = self.limit.unwrap_or(8);
        (if global == 0 { own } else { global.min(own) }) as usize
    }

    fn validate(&self) -> anyhow::Result<()> {
        ensure!(self.limit.is_none_or(|n| (1..=64).contains(&n)), "Choose between 1 and 64 concurrent threads.");
        ensure!(self.machine.as_ref().is_none_or(|s| !s.is_empty() && s.len() <= 256), "Invalid machine.");
        ensure!(self.standing.len() <= 32_768 && self.instructions.len() <= 32_768, "Keep each instruction under 32 KB.");
        Ok(())
    }
}

pub(crate) async fn save(id: String, rules: Rules, expected: Rules) -> Result<(), Fail> {
    rules.validate()?;
    service()?.update(|state| {
        let atom = atom_mut(state, &id)?;
        ensure!(atom.rules == expected, "The rules changed elsewhere. Discard your changes to load the latest version.");
        atom.rules = rules;
        Ok(())
    }).await?;
    crate::orchestration::pool::wake();
    Ok(())
}

pub(crate) fn notify() {
    if let Some(service) = SERVICE.get() { let _ = service.sink.emit(super::ATOMS_CHANGED, ()); }
}

pub(crate) async fn assigned(session: &str) -> std::collections::BTreeSet<String> {
    let Some(service) = SERVICE.get() else { return Default::default() };
    let state = service.state.lock().await;
    state.atoms.iter().find(|a| a.session_id == session).map(|a| a.assigned.clone()).unwrap_or_default()
}

pub(crate) async fn for_owner(session: &str) -> Option<Rules> {
    let service = SERVICE.get()?;
    let state = service.state.lock().await;
    state.atoms.iter().find(|a| a.session_id == session && a.moving.is_none()).map(|a| a.rules.clone())
}

pub(crate) async fn with_instructions(session: &str, harness: Harness, text: String) -> String {
    let Some(rules) = for_owner(session).await else { return text };
    instructions(harness, text, &rules.standing)
}

/// Grok and fx keep their original rules on resume. Generic ACP has no prompt override.
fn instructions(harness: Harness, mut text: String, standing: &str) -> String {
    if matches!(harness, Harness::Grok | Harness::Fx | Harness::Acp(_) | Harness::Vibe) {
        static HINT: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
            let revision = hash(GUIDE);
            format!("\n\nCarbon Atom guide {}. Read ATOM.md in your folder if you haven't read this revision.", &revision[..12])
        });
        text.push_str(&HINT);
    }
    if !standing.trim().is_empty() {
        text.push_str("\n\nStanding instructions for this Atom:\n");
        text.push_str(standing);
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_agents_without_fresh_system_instructions_need_the_guide_reminder() {
        for harness in [Harness::Grok, Harness::Fx, Harness::Acp("example"), Harness::Vibe] {
            let sent = instructions(harness, "Check CI".into(), "Report failures");
            assert!(sent.starts_with("Check CI\n\n"));
            assert!(sent.contains(&hash(GUIDE)[..12]));
            assert!(sent.contains("ATOM.md"));
            assert!(sent.ends_with("Report failures"));
        }
        for harness in [Harness::Codex, Harness::Pi, Harness::ClaudeCode] {
            assert_eq!(instructions(harness, "Check CI".into(), ""), "Check CI");
        }
    }
    #[test]
    fn old_rosters_get_a_bounded_cloud_first_default() {
        let rules: Rules = serde_json::from_str("{}").unwrap();
        assert_eq!(rules.limit(0), 8);
        assert_eq!(rules.limit(2), 2);
        assert!(rules.machine.is_none());
        assert!(!rules.wait_for_reset);
    }

    #[test]
    fn rules_round_trip_and_only_tighten_the_server_limit() {
        let rules = Rules { limit: Some(12), instructions: "Isolate tests".into(), ..Default::default() };
        assert_eq!(rules.limit(4), 4);
        assert_eq!(rules.limit(24), 12);
        assert_eq!(serde_json::from_value::<Rules>(serde_json::to_value(&rules).unwrap()).unwrap(), rules);
        assert!(Rules { limit: Some(0), ..rules }.validate().is_err());
    }
}

/// Membership leaves the thread's lineage, checkout and permissions intact.
pub(crate) async fn assign(id: String, session_id: String, add: bool) -> Result<(), Fail> {
    let service = service()?;
    if add {
        let eligible = crate::store::get_session_index_item(&session_id).await?
            .is_some_and(|s| !s.archived && s.parent_session_id.is_none() && !std::path::Path::new(&s.project_path).starts_with(service.root()));
        if !eligible { return Err(anyhow::anyhow!("Choose an active standalone thread on this machine.").into()); }
    }
    service.update(|state| {
        if add {
            ensure!(!state.atoms.iter().any(|a| a.session_id == session_id || a.assigned.contains(&session_id)), "This thread already belongs to an Atom.");
            atom_mut(state, &id)?.assigned.insert(session_id);
        } else {
            atom_mut(state, &id)?.assigned.remove(&session_id);
        }
        Ok(())
    }).await?;
    Ok(())
}
