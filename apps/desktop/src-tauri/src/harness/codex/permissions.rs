//! Codex's approval requests onto Carbon's permission card.
//!
//! The same bargain [`claude_code::permissions`](crate::harness::claude_code::permissions)
//! makes, and for the same reason: **the options are the server's, not ours**.
//! Codex names what it will accept in `availableDecisions`, and each button
//! carries that value back untouched — so a decision Carbon never has to compose
//! is one it can never compose wrongly.
//!
//! What differs is the reply. Claude answers a `control_request` with a
//! double-wrapped verdict; Codex answers a JSON-RPC request with
//! `{"decision": …}` against the id it asked on. MCP consent uses an
//! elicitation result with `action` and `content` instead.

use crate::events::{AgentEventPayload, PermissionBehavior, PermissionOption, PermissionOptionKind};
use crate::harness::claude_code::permissions::{PendingRequest, Reply, ResolvedOption};
use anyhow::{ensure, Result};
use serde::Deserialize;
use serde_json::{json, Value};

use super::parser::ApprovalRequest;

/// The request's protocol and the tool name used on its permission card.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ApprovalKind {
    /// The tool name the transcript already drew this call under, so the card
    /// and the row agree about what is being asked for.
    pub tool_name: &'static str,
    pub display_name: &'static str,
}

impl ApprovalKind {
    pub const COMMAND: Self = Self { tool_name: "shell", display_name: "Shell" };
    pub const FILE_CHANGE: Self = Self { tool_name: "apply_patch", display_name: "Edit" };
    pub const MCP: Self = Self { tool_name: "mcp", display_name: "MCP" };

    /// Keeps MCP consent on the approval path rather than the unknown-request path.
    pub fn for_method(method: &str) -> Option<Self> {
        match method {
            "item/commandExecution/requestApproval" => Some(Self::COMMAND),
            "item/fileChange/requestApproval" => Some(Self::FILE_CHANGE),
            "mcpServer/elicitation/request" => Some(Self::MCP),
            _ => None,
        }
    }
}

/// The shells whose quoting [`is_one_carbon_send`] reads. Whole paths, since the
/// model may name the shell and a binary it wrote itself would run unsandboxed.
const SHELLS: [&str; 4] = ["/bin/zsh", "/bin/bash", "/usr/bin/zsh", "/usr/bin/bash"];

/// Whether a command approval asks for one plain `carbon session send` and
/// nothing beside it, which is accepted with no card: a permission mode never
/// decides whom an agent may talk to, and Codex's sandbox blocks Carbon's socket.
///
/// Accepting runs the command **outside the sandbox**, so whatever this cannot
/// vouch for is left to the user.
pub fn is_carbon_send(params: &Value) -> bool {
    let unset = |field: &str| params.get(field).is_none_or(Value::is_null);
    let unset_or = |field: &str, value: &str| unset(field) || params[field] == value;
    // The same request can ask for a network host, wider permissions or input
    // to a running terminal, with this command only named beside it.
    let asks_for_the_command_alone = unset_or("kind", "command")
        && unset_or("environmentId", "local")
        && unset("networkApprovalContext")
        && unset("additionalPermissions");
    let can_accept = params["availableDecisions"].as_array().is_some_and(|d| d.iter().any(|d| d == "accept"));
    if !asks_for_the_command_alone || !can_accept {
        return false;
    }
    let Some(Ok(argv)) = params["command"].as_str().map(shell_words::split) else { return false };
    let [shell, flag, script] = argv.as_slice() else { return false };
    SHELLS.contains(&shell.as_str()) && matches!(flag.as_str(), "-lc" | "-c") && is_one_carbon_send(script)
}

/// Whether zsh and bash both read `script` as a single `carbon session send`
/// that expands, redirects and chains nothing. Characters are allowed by name
/// outside quotes, so unknown syntax fails.
fn is_one_carbon_send(script: &str) -> bool {
    let mut words = script.split([' ', '\t']).filter(|w| !w.is_empty());
    if [words.next(), words.next(), words.next()] != [Some("carbon"), Some("session"), Some("send")] {
        return false;
    }
    let mut chars = script.chars();
    while let Some(c) = chars.next() {
        let closed = match c {
            '\'' => chars.any(|c| c == '\''),
            '"' => closes(&mut chars, '"', &['$', '`']),
            // `$'…'` takes escapes and expands nothing.
            '$' => chars.next() == Some('\'') && closes(&mut chars, '\'', &[]),
            ' ' | '\t' | '-' | '_' | '.' | '/' | ':' | ',' | '=' | '@' => true,
            c => c.is_ascii_alphanumeric(),
        };
        if !closed {
            return false;
        }
    }
    true
}

/// Reads to the closing `quote`, past backslash escapes. False where a
/// `forbidden` character comes first or the quote never closes.
fn closes(chars: &mut std::str::Chars, quote: char, forbidden: &[char]) -> bool {
    while let Some(c) = chars.next() {
        if c == quote {
            return true;
        }
        if forbidden.contains(&c) || (c == '\\' && chars.next().is_none()) {
            return false;
        }
    }
    false
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpApproval {
    server_name: String,
    mode: String,
    message: String,
    #[serde(rename = "_meta")]
    meta: McpApprovalMeta,
    requested_schema: ConsentSchema,
}

#[derive(Deserialize)]
struct McpApprovalMeta {
    codex_approval_kind: String,
    tool_params: Value,
    tool_title: Option<String>,
    connector_name: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ConsentSchema {
    #[serde(rename = "type")]
    kind: String,
    properties: serde_json::Map<String, Value>,
    #[serde(default, deserialize_with = "crate::harness::null_as_default")]
    required: Vec<String>,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

/// Keeps tool consent distinct from MCP forms that require user-supplied data.
pub fn pending_for_mcp(
    params: Value,
    rpc_id: crate::harness::codex::rpc::RequestId,
    request_id: &str,
) -> Result<(PendingRequest, AgentEventPayload)> {
    let request: McpApproval = serde_json::from_value(params)?;
    ensure!(
        request.mode == "form"
            && request.meta.codex_approval_kind == "mcp_tool_call"
            && request.requested_schema.kind == "object"
            && request.requested_schema.properties.is_empty()
            && request.requested_schema.required.is_empty()
            && request.meta.tool_params.is_object(),
        "unsupported MCP elicitation: expected tool consent with an empty form"
    );

    let options = [
        (
            "mcp-allow",
            "Allow once",
            PermissionOptionKind::Once,
            PermissionBehavior::Allow,
            json!({"action": "accept", "content": {}}),
        ),
        (
            "mcp-deny",
            "Deny",
            PermissionOptionKind::Deny,
            PermissionBehavior::Deny,
            json!({"action": "decline"}),
        ),
    ]
    .into_iter()
    .map(|(id, label, kind, behavior, decision)| ResolvedOption {
        option: PermissionOption {
            id: id.to_string(),
            label: label.to_string(),
            kind,
            behavior,
        },
        updates: Vec::new(),
        decision: Some(decision),
    })
    .collect::<Vec<_>>();
    let offered = options.iter().map(|r| r.option.clone()).collect();
    let input = json!({"command": serde_json::to_string_pretty(&request.meta.tool_params)?});
    let pending = PendingRequest {
        tool_use_id: request_id.to_string(),
        tool_name: ApprovalKind::MCP.tool_name.to_string(),
        input: Value::Null,
        options: options
            .into_iter()
            .map(|r| (r.option.id.clone(), r))
            .collect(),
        reply: Reply::McpElicitation(rpc_id),
    };
    let event = AgentEventPayload::PermissionRequested {
        request_id: request_id.to_string(),
        tool_use_id: pending.tool_use_id.clone(),
        tool_name: pending.tool_name.clone(),
        display_name: Some(request.meta.connector_name.unwrap_or(request.server_name)),
        title: request.meta.tool_title,
        description: Some(request.message),
        input,
        blocked_path: None,
        decision_reason: None,
        decision_reason_type: None,
        agent_id: None,
        options: offered,
    };
    Ok((pending, event))
}

/// Builds the held request and the buttons for it in one pass, so what the user
/// is offered and what can be sent back cannot drift apart.
pub fn pending_for(
    request: &ApprovalRequest,
    kind: ApprovalKind,
    rpc_id: crate::harness::codex::rpc::RequestId,
) -> (PendingRequest, Vec<PermissionOption>) {
    let resolved = build_options(request);
    let offered = resolved.iter().map(|r| r.option.clone()).collect();

    let options = resolved
        .into_iter()
        .map(|r| (r.option.id.clone(), r))
        .collect();

    let pending = PendingRequest {
        tool_use_id: request.item_id.clone(),
        tool_name: kind.tool_name.to_string(),
        // Codex rebuilds nothing from what we send back — the answer is the
        // decision alone — so there is no input to echo.
        input: Value::Null,
        options,
        reply: Reply::Rpc(rpc_id),
    };

    (pending, offered)
}

/// One button per decision the server offered, in the order the card reads:
/// allow first, standing grants in the middle, refusal last.
///
/// A decision this build cannot put into words is **dropped** rather than drawn
/// generically — the rule the Claude side already follows, and the reason the
/// wire value is carried rather than reconstructed.
fn build_options(request: &ApprovalRequest) -> Vec<ResolvedOption> {
    let mut options: Vec<ResolvedOption> = Vec::new();

    for decision in &request.available_decisions {
        let Some((label, kind, behavior)) = describe(decision, request) else {
            continue;
        };

        options.push(ResolvedOption {
            option: PermissionOption {
                id: format!("codex-{}", options.len()),
                label,
                kind,
                behavior,
            },
            updates: Vec::new(),
            decision: Some(decision.clone()),
        });
    }

    options.sort_by_key(|o| order(o.option.kind));

    // A card with no way to say no cannot be answered honestly, and the server
    // has offered lists without one. `decline` is in both decision enums, so it
    // is always a legal answer even where it was not named.
    if !options
        .iter()
        .any(|o| o.option.behavior == PermissionBehavior::Deny)
    {
        options.push(ResolvedOption {
            option: PermissionOption {
                id: format!("codex-{}", options.len()),
                label: "Deny".to_string(),
                kind: PermissionOptionKind::Deny,
                behavior: PermissionBehavior::Deny,
            },
            updates: Vec::new(),
            decision: Some(Value::String("decline".to_string())),
        });
    }

    options
}

/// What a decision does, said plainly enough to put on a button.
fn describe(
    decision: &Value,
    request: &ApprovalRequest,
) -> Option<(String, PermissionOptionKind, PermissionBehavior)> {
    use PermissionBehavior::{Allow, Deny};
    use PermissionOptionKind as Kind;

    if let Some(name) = decision.as_str() {
        return match name {
            "accept" => Some(("Allow once".to_string(), Kind::Once, Allow)),
            "acceptForSession" => Some((
                "Allow for this session".to_string(),
                Kind::AlwaysRule,
                Allow,
            )),
            // Two refusals, and the difference is worth a reader's attention:
            // one answers the model, the other ends the turn.
            "decline" => Some(("Deny".to_string(), Kind::Deny, Deny)),
            "cancel" => Some(("Stop the turn".to_string(), Kind::Deny, Deny)),
            _ => None,
        };
    }

    // The object forms carry the rule they would establish, which is what makes
    // them statable at all.
    let (name, body) = decision.as_object()?.iter().next()?;
    match name.as_str() {
        "acceptWithExecpolicyAmendment" => {
            // The whole command, not the amendment's argv: the reader is
            // agreeing to what they can see on the row above.
            let what = request.command.as_deref().unwrap_or("this command");
            Some((
                format!("Always allow {}", first_line(what)),
                Kind::AlwaysRule,
                Allow,
            ))
        }
        "applyNetworkPolicyAmendment" => {
            let host = body
                .get("network_policy_amendment")
                .and_then(|a| a.get("host"))
                .and_then(Value::as_str)?;
            Some((format!("Always allow {host}"), Kind::AlwaysRule, Allow))
        }
        _ => None,
    }
}

/// Allow first, standing grants next, refusal last — the order every permission
/// card in this app reads in.
fn order(kind: PermissionOptionKind) -> u8 {
    match kind {
        PermissionOptionKind::Once => 0,
        PermissionOptionKind::AlwaysRule
        | PermissionOptionKind::AlwaysDirectory
        | PermissionOptionKind::SwitchMode => 1,
        PermissionOptionKind::Deny => 2,
    }
}

/// A label is one line. A shell command is often several, and the rest of it is
/// on the row above anyway.
fn first_line(command: &str) -> String {
    let line = command.lines().next().unwrap_or(command).trim();
    if line.chars().count() > 40 {
        let cut: String = line.chars().take(39).collect();
        format!("{cut}…")
    } else {
        line.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn mcp_forms_needing_input_never_become_allow_buttons() {
        let captured: Value =
            serde_json::from_str(include_str!("fixtures/mcp_approval.json")).unwrap();
        for (field, value) in [
            ("/mode", json!("url")),
            ("/_meta/codex_approval_kind", json!("unknown")),
            ("/_meta/tool_params", Value::Null),
            ("/requestedSchema/type", json!("string")),
            (
                "/requestedSchema/properties",
                json!({"email": {"type": "string"}}),
            ),
            (
                "/requestedSchema",
                json!({"type": "object", "properties": {}, "required": ["email"]}),
            ),
            (
                "/requestedSchema",
                json!({"type": "object", "properties": {}, "allOf": []}),
            ),
            ("/requestedSchema", Value::Null),
        ] {
            let mut params = captured["params"].clone();
            *params.pointer_mut(field).unwrap() = value;
            assert!(
                pending_for_mcp(params, 0.into(), "request-1").is_err(),
                "accepted unsupported {field}"
            );
        }
        let mut params = captured["params"].clone();
        params.as_object_mut().unwrap().remove("_meta");
        assert!(pending_for_mcp(params, 0.into(), "request-1").is_err());
    }

    fn captured_sends() -> Vec<Value> {
        let requests: Vec<Value> = serde_json::from_str(include_str!("fixtures/carbon_send_approvals.json")).unwrap();
        requests.into_iter().map(|mut r| r["params"].take()).collect()
    }

    /// A first ask, its retry outside the sandbox, and an escalation.
    #[test]
    fn the_captured_sends_need_no_card() {
        let sends = captured_sends();
        assert_eq!(sends.len(), 3);
        assert!(sends.iter().all(is_carbon_send));
    }

    #[test]
    fn a_send_that_carries_another_grant_is_the_users_to_answer() {
        for (field, value) in [
            ("kind", json!("writeStdin")),
            ("kind", json!("humanCommand")),
            ("environmentId", json!("remote-1")),
            ("networkApprovalContext", json!({"host": "example.com", "protocol": "https"})),
            ("additionalPermissions", json!({"network": {"enabled": true}})),
            ("availableDecisions", json!(["decline", "cancel"])),
            ("availableDecisions", Value::Null),
            ("command", Value::Null),
        ] {
            let mut params = captured_sends().remove(0);
            params[field] = value.clone();
            assert!(!is_carbon_send(&params), "accepted {field}: {value}");
        }
    }

    #[test]
    fn only_a_system_shell_is_trusted_to_run_the_send() {
        let mut params = captured_sends().remove(0);
        for (command, plain) in [
            ("/bin/bash -c 'carbon session send id hi'", true),
            ("/tmp/repo/zsh -lc 'carbon session send id hi'", false),
            ("zsh -lc 'carbon session send id hi'", false),
            // fish and sh read some quotes differently.
            ("/opt/homebrew/bin/fish -lc 'carbon session send id hi'", false),
            ("/bin/sh -lc 'carbon session send id hi'", false),
            ("/bin/zsh -ic 'carbon session send id hi'", false),
            ("/bin/zsh -lc 'carbon session send id hi' extra", false),
            ("carbon session send id hi", false),
        ] {
            params["command"] = json!(command);
            assert_eq!(is_carbon_send(&params), plain, "{command}");
        }
    }

    #[test]
    fn a_plain_send_is_one_command_that_expands_nothing() {
        for script in [
            "carbon session send id hello",
            "carbon session send --task --request-id=a-1 id 'it; is | done && $(fine) `here`'",
            r#"carbon session send id "say \"hi\" for \$5; done""#,
            r"carbon session send id $'it\'s done\n$(literal)'",
            "carbon session send id 'two\nlines'",
            "carbon session send id 'it'\"'\"'s done'",
        ] {
            assert!(is_one_carbon_send(script), "asked about {script}");
        }
        for script in [
            "carbon session send id hi; rm -rf x",
            "carbon session send id hi && rm x",
            "carbon session send id hi | sh",
            "carbon session send id hi &",
            "carbon session send id hi\nrm x",
            "carbon session send id hi > ~/.zshrc",
            "carbon session send id < secret",
            "carbon session send id <(rm x)",
            "carbon session send id $(rm x)",
            "carbon session send id \"$(rm x)\"",
            "carbon session send id \"`rm x`\"",
            "carbon session send id `rm x`",
            "carbon session send id $HOME",
            "carbon session send id \"$HOME\"",
            r#"carbon session send id "a\\$(rm x)""#,
            r"carbon session send id 'a\'; rm x",
            r"carbon session send id $'a\\'; rm x",
            r#"carbon session send id $"$(rm x)""#,
            "carbon session send id *",
            "carbon session send id {a,b}",
            r"carbon session send id a\ b",
            "carbon session send id 'open",
            "carbon session send id \"open",
            "carbon session send id \"open\\",
            "carbon session send id $",
            "carbon session send-all id hi",
            "carbon session new hi",
            "carbon --machine far session send id hi",
            "PATH=/tmp/x carbon session send id hi",
            "env carbon session send id hi",
            "./carbon session send id hi",
            "carbon",
            "",
        ] {
            assert!(!is_one_carbon_send(script), "accepted {script}");
        }
    }

    fn request_offering(decisions: Value) -> ApprovalRequest {
        ApprovalRequest {
            item_id: "exec-1".to_string(),
            command: Some("printf 'hello' > notes.txt".to_string()),
            available_decisions: decisions.as_array().unwrap().clone(),
            ..Default::default()
        }
    }

    /// The real capture, which is the case worth pinning: this request offered
    /// no `decline` at all, so a card built only from what was named would have
    /// had no way to refuse.
    #[test]
    fn the_captured_request_gets_a_refusal_it_was_not_offered() {
        let request = request_offering(json!([
            "accept",
            {"acceptWithExecpolicyAmendment": {"execpolicy_amendment": ["/bin/zsh", "-lc", "printf"]}},
            "cancel"
        ]));

        let (pending, offered) = pending_for(&request, ApprovalKind::COMMAND, 7.into());

        let labels: Vec<&str> = offered.iter().map(|o| o.label.as_str()).collect();
        assert_eq!(
            labels,
            [
                "Allow once",
                "Always allow printf 'hello' > notes.txt",
                "Stop the turn",
            ]
        );
        assert!(offered
            .iter()
            .any(|o| o.behavior == PermissionBehavior::Deny));
        assert_eq!(pending.reply, Reply::Rpc(7.into()));
        assert_eq!(pending.tool_use_id, "exec-1");
    }

    /// The value goes back exactly as it arrived. Retyping an amendment is the
    /// one way this could grant something the server never offered.
    #[test]
    fn a_button_carries_the_servers_own_decision() {
        let amendment = json!({"acceptWithExecpolicyAmendment": {"execpolicy_amendment": ["/bin/zsh"]}});
        let request = request_offering(json!(["accept", amendment.clone(), "decline"]));

        let (pending, offered) = pending_for(&request, ApprovalKind::COMMAND, 1.into());
        let always = offered
            .iter()
            .find(|o| o.kind == PermissionOptionKind::AlwaysRule)
            .expect("the amendment is offered");

        assert_eq!(
            pending.options[&always.id].decision.as_ref().unwrap(),
            &amendment
        );
    }

    /// A decision whose effect cannot be stated is dropped, not drawn as a
    /// button nobody can predict.
    #[test]
    fn an_unstatable_decision_is_dropped() {
        let request = request_offering(json!([
            "accept",
            {"somethingNewEntirely": {}},
            {"applyNetworkPolicyAmendment": {"network_policy_amendment": {"host": "example.com", "action": "allow"}}},
            "decline"
        ]));

        let (_, offered) = pending_for(&request, ApprovalKind::COMMAND, 1.into());
        let labels: Vec<&str> = offered.iter().map(|o| o.label.as_str()).collect();
        assert_eq!(
            labels,
            ["Allow once", "Always allow example.com", "Deny"]
        );
    }

    /// A file change carries no command, so the amendment label has nothing to
    /// name — and the request kind is what the card says instead.
    #[test]
    fn a_file_change_names_its_own_tool() {
        let request = ApprovalRequest {
            item_id: "patch-1".to_string(),
            available_decisions: vec![json!("accept"), json!("decline")],
            ..Default::default()
        };

        let (pending, _) = pending_for(&request, ApprovalKind::FILE_CHANGE, 2.into());
        assert_eq!(pending.tool_name, "apply_patch");
    }
}
