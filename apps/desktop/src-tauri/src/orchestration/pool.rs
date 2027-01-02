use super::*;
use crate::{accounts::AccountState, atoms::rules, machines, Fail};
use anyhow::{anyhow, ensure};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{collections::BTreeMap, sync::LazyLock, time::Duration};
use tokio::sync::Mutex;

const HOME: &str = "home";
type Locks = BTreeMap<String, std::sync::Weak<Mutex<()>>>;
static DISPATCH: Mutex<Locks> = Mutex::const_new(BTreeMap::new());

async fn lock(owner: &str) -> tokio::sync::OwnedMutexGuard<()> {
    let dispatch = {
        let mut locks = DISPATCH.lock().await;
        locks.retain(|_, weak| weak.strong_count() > 0);
        let entry = locks.entry(owner.to_owned()).or_default();
        let lock = entry.upgrade().unwrap_or_default();
        *entry = std::sync::Arc::downgrade(&lock);
        lock
    };
    dispatch.lock_owned().await
}

pub(crate) async fn idle_queue(owner: &str) -> Result<tokio::sync::OwnedMutexGuard<()>> {
    let guard = lock(owner).await;
    ensure!(!read().await?.pending.iter().any(|j| j.owner == owner), "Wait for queued threads to start or cancel them in Threads first.");
    Ok(guard)
}

static FILE: Mutex<()> = Mutex::const_new(());
static WAKE: LazyLock<tokio::sync::Notify> = LazyLock::new(tokio::sync::Notify::new);

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Route {
    machine: String,
    harness: Harness,
    paid: bool,
    account: String,
    plan: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pending {
    id: String,
    owner: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    requester: Option<inbox::Requester>,
    fingerprint: String,
    create: CreateSession,
    ceiling: Option<Ceiling>,
    machine: Option<String>,
    route: Option<Route>,
    reason: String,
    approved: bool,
    wait: bool,
    #[serde(default)]
    automatic: bool,
    submitted: bool,
    failed: bool,
}

impl Pending {
    fn response(&self) -> Response {
        Response::AtomQueued { request_id: self.id.clone(), reason: self.reason.clone() }
    }

    fn approval(&self) -> bool {
        !self.submitted && !self.failed && !self.approved && self.route.as_ref().is_some_and(|r| r.paid)
    }

    fn key(&self) -> (&str, &str) { (&self.owner, &self.id) }
}

#[derive(Serialize, Deserialize)]
struct Started {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    requester: Option<inbox::Requester>,
    payload: String,
    fingerprint: String,
    route: Route,
    session: String,
    #[serde(default = "initially_active")]
    active: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct Queue {
    pending: Vec<Pending>,
    started: BTreeMap<String, BTreeMap<String, Started>>,
}

fn initially_active() -> bool { true }

#[derive(Default, PartialEq, Serialize)]
pub(crate) struct Counts {
    blocked: usize,
    queued: usize,
}

fn counts(queue: &Queue) -> BTreeMap<String, Counts> {
    let mut result = BTreeMap::<String, Counts>::new();
    for job in &queue.pending {
        let row = result.entry(job.owner.clone()).or_default();
        if job.failed || job.approval() { row.blocked += 1; } else { row.queued += 1; }
    }
    result
}

pub(crate) async fn summary() -> BTreeMap<String, Counts> {
    read().await.map(|q| counts(&q)).unwrap_or_default()
}

async fn read() -> Result<Queue> {
    store::read_json(&store::get_home_app_dir().await?.join("atom-queue.json")).await
}

async fn edit<T>(update: impl FnOnce(&mut Queue) -> Result<T>) -> Result<T> {
    let _guard = FILE.lock().await;
    let mut queue = read().await?;
    let before = counts(&queue);
    let result = update(&mut queue)?;
    let path = store::get_home_app_dir().await?.join("atom-queue.json");
    store::write_private_atomic(&path, &serde_json::to_vec(&queue)?)?;
    if counts(&queue) != before { rules::notify(); }
    Ok(result)
}

pub(crate) async fn list(owner: String) -> Result<serde_json::Value, Fail> {
    let queue = read().await?;
    let pending = queue.pending.iter().filter(|j| j.owner == owner).map(|job| json!({
        "id": job.id, "title": job.create.title.clone().unwrap_or_else(|| job.create.prompt.chars().take(90).collect()),
        "reason": job.reason, "route": job.route, "submitted": job.submitted, "failed": job.failed,
        "approval": job.approval(), "project": job.create.project_path, "machine": job.machine,
    })).collect::<Vec<_>>();
    let routes = queue.started.get(&owner).into_iter().flat_map(|m| m.values())
        .map(|s| (&s.session, &s.route)).collect::<BTreeMap<_,_>>();
    let requesters = queue.started.get(&owner).into_iter().flat_map(|m| m.values())
        .filter_map(|s| Some((&s.session, s.requester.as_ref()?))).collect::<BTreeMap<_,_>>();
    let machines = machines::load().await.into_iter().filter(|m| !m.off)
        .map(|m| json!({"id": m.id, "name": m.name})).collect::<Vec<_>>();
    Ok(json!({ "pending": pending, "routes": routes, "requesters": requesters, "machines": machines }))
}

pub(crate) async fn decide(owner: String, id: String, action: String, route: Option<Route>, machine: Option<String>) -> Result<(), Fail> {
    let _guard = lock(&owner).await;
    if action == "reroute" {
        if let Some(name) = machine.as_deref().filter(|id| *id != HOME) {
            machines::on(name).await.map_err(anyhow::Error::msg)?;
        }
    }
    edit(|queue| {
        let i = queue.pending.iter().position(|j| j.owner == owner && j.id == id).context("This request is no longer queued.")?;
        let job = &mut queue.pending[i];
        ensure!(!job.submitted, "This request was already sent. Check the destination.");
        match action.as_str() {
            "cancel" => { queue.pending.remove(i); }
            "reroute" if !job.failed && route == job.route => {
                job.machine = machine;
                job.approved = false;
                job.route = None;
                job.reason = "Checking availability".into();
            }
            "approve" if job.approval() && route == job.route => {
                job.approved = true;
                job.reason = "Waiting for capacity".into();
            }
            "wait" if job.approval() && route == job.route => {
                job.route = None;
                job.approved = false;
                job.wait = true;
                job.reason = "Waiting for subscription".into();
            }
            _ => bail!("This request changed. Review it again."),
        }
        Ok(())
    }).await?;
    WAKE.notify_one();
    Ok(())
}

pub(crate) async fn load(owner: String) -> Result<Vec<String>, Fail> {
    let assigned = rules::assigned(&owner).await;
    Ok(store::cached_index().await?.iter().filter(|s| !s.archived && (s.parent_session_id.as_deref() == Some(&owner) || assigned.contains(&s.session_id))
        && s.status == store::SessionStatus::InProgress).map(|s| s.session_id.clone()).collect())
}

fn subscription(auth: &str) -> bool {
    matches!(auth, "Claude subscription" | "ChatGPT subscription" | "Grok account" | "Subscription")
}

async fn account(harness: Harness, cwd: &str) -> Result<Option<Route>> {
    if !crate::binpath::agent_available(harness).await { return Ok(None); }
    let rows = crate::accounts::probe(harness, cwd).await?;
    let signed = rows.iter().filter(|a| a.state == AccountState::LoggedIn).collect::<Vec<_>>();
    if signed.is_empty() { return Ok(None); }
    let mut paid = !signed.iter().all(|a| subscription(a.auth_type.as_deref().unwrap_or_default()));
    let mut plan = signed[0].auth_type.clone().unwrap_or_else(|| harness.label().to_string());
    if !paid {
        let rows = crate::subscription_usage::subscription_usage(None).await;
        if let Some(row) = rows.iter().find(|r| r.harness == harness) {
            if row.windows.iter().any(|w| w.remaining_percent <= 0.0) { return Ok(None); }
            if let Some(name) = &row.plan { plan = name.clone(); }
        } else {
            paid = true;
        }
    }
    Ok(Some(Route { machine: HOME.into(), harness, paid, account: receipts::fingerprint(&signed)?, plan }))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Probe {
    owner: String,
    harness: Harness,
    model: Option<String>,
    origin: Option<String>,
}

pub(crate) async fn capacity(probe: Probe) -> Result<Option<Route>, Fail> {
    let Some(origin) = probe.origin else { return Ok(None) };
    let limit = crate::settings::threads().await.crew_limit;
    if limit > 0 && load(probe.owner).await?.len() >= limit as usize { return Ok(None); }
    if resolve_model(probe.model.as_deref(), None, probe.harness).await.is_err() { return Ok(None); }
    for p in crate::projects::read_projects().await? {
        if crate::git::origin(&p.path).await.as_deref() == Some(&origin) {
            return Ok(account(probe.harness, &p.path).await?);
        }
    }
    Ok(None)
}

fn prefer(mut candidates: Vec<Route>, loads: &BTreeMap<String, usize>) -> Option<Route> {
    candidates.sort_by_key(|r| (r.paid, !r.machine.starts_with("cloud-"), loads.get(&r.machine).copied().unwrap_or(0)));
    candidates.into_iter().next()
}

async fn candidates(job: &Pending, harness: Harness) -> Result<Vec<Route>> {
    let create = &job.create;
    let path = create.project_path.as_deref().context("An Atom thread needs a project.")?;
    let origin = crate::git::origin(path).await;
    let probe = Probe { owner: job.owner.clone(), harness, model: create.model.clone(), origin };
    let fixed = job.machine.as_deref();
    let remotes = machines::load().await;
    let candidates = remotes.iter().filter(|m| !m.off && fixed.is_none_or(|id| id == m.id) && probe.origin.is_some());
    let remote = futures_util::future::join_all(candidates.map(|m| {
        let args = json!({ "probe": probe });
        async move {
            let call = machines::call(m, "atom_capacity", args);
            let value = tokio::time::timeout(machines::SWEEP, call).await.ok()?.ok()?;
            let mut route: Route = serde_json::from_value(value).ok()?;
            if route.harness != harness { return None; }
            route.machine = m.id.clone();
            Some(route)
        }
    }));
    let home = async {
        if fixed.is_some_and(|m| m != HOME) { return None; }
        resolve_model(create.model.as_deref(), None, harness).await.ok()?;
        account(harness, path).await.ok().flatten()
    };
    let (here, others) = tokio::join!(home, remote);
    Ok(here.into_iter().chain(others.into_iter().flatten()).collect())
}

async fn pick(job: &Pending, loads: &BTreeMap<String, usize>) -> Result<Option<Route>> {
    let primary = resolve_harness(job.create.harness.as_deref(), None)?;
    let mut agents = vec![primary];
    if job.automatic {
        agents.extend([Harness::ClaudeCode, Harness::Codex, Harness::Grok].into_iter().filter(|&h| h != primary));
    }
    let results = futures_util::future::try_join_all(agents.into_iter().map(|h| candidates(job, h))).await?;
    // Only the requested or inherited agent may ask to use a paid key.
    let available = results.into_iter().flatten().filter(|r| !r.paid || r.harness == primary).collect();
    Ok(prefer(available, loads))
}

async fn verify(route: &Route, path: &str) -> Result<()> {
    let current = account(route.harness, path).await?.context("This subscription is no longer available.")?;
    ensure!(route.account == current.account && route.paid == current.paid && route.plan == current.plan, "This machine's sign-in changed. Review the route again.");
    Ok(())
}

pub(crate) async fn launch(forward: Forward, route: Route, app: Sink) -> Result<Response, Fail> {
    let mut envelope: Envelope = serde_json::from_str(&forward.line).map_err(anyhow::Error::from)?;
    localize(&mut envelope.request, forward.origin.as_deref()).await?;
    let Request::CreateSession(create) = &envelope.request else { return Err(anyhow!("Expected a thread request.").into()) };
    if create.harness.as_deref() != Some(&route.harness.wire_name()) { return Err(anyhow!("Agent changed.").into()); }
    if let Err(e) = verify(&route, create.project_path.as_deref().unwrap_or_default()).await {
        return Ok(Response::error(e.to_string()));
    }
    Ok(answer_forward(forward, app).await)
}

async fn receipt(request: &Request, machine: &str) -> Result<Response> {
    if machine == HOME { return lookup_receipt(request, None, None).await; }
    let mut probe = elsewhere::identity(request).await?;
    probe.line = encode_line(&Envelope::new(Request::LookupReceipt(carbon_proto::ReceiptLookup {
        request: Box::new(request.clone()),
    })))?.trim_end().to_string();
    elsewhere::forward(machine, &probe).await
}

async fn send(job: &Pending, route: &Route, app: &Sink) -> Result<Response> {
    let request = Request::CreateSession(job.create.clone());
    if route.machine == HOME {
        if let Err(e) = verify(route, job.create.project_path.as_deref().unwrap_or_default()).await {
            return Ok(Response::error(e.to_string()));
        }
        return dispatch(request, app, job.ceiling.clone()).await;
    }
    let machine = machines::on(&route.machine).await.map_err(anyhow::Error::msg)?;
    let forward = match elsewhere::prepare(request.clone(), job.ceiling.as_ref()).await {
        Ok(value) => value,
        Err(e) => return Ok(Response::error(e.to_string())),
    };
    let bound = collect::bind(&machine.id, &request).await?;
    let value = machines::call(&machine, "atom_launch", json!({ "forward": forward, "route": route }))
        .await.map_err(anyhow::Error::msg)?;
    let mut response: Response = serde_json::from_value(value)?;
    mark_machine(&mut response, &machine.name);
    collect::note(&machine.id, bound.as_ref(), &response).await;
    Ok(response)
}

async fn save(job: &Pending) -> Result<()> {
    edit(|q| {
        let row = q.pending.iter_mut().find(|j| j.key() == job.key()).context("Thread request was canceled.")?;
        *row = job.clone();
        Ok(())
    }).await
}

fn result(response: &Response) -> &Response {
    match response {
        Response::Recorded { response, .. } => response,
        other => other,
    }
}

async fn finish(job: &mut Pending, response: Response) -> Result<Response> {
    let session = match result(&response) {
        Response::Created { session, .. } => &session.session_id,
        Response::Task { task } => &task.child_session_id,
        Response::Error { message } => {
            job.reason = message.clone();
            job.failed = true;
            job.submitted = false;
            save(job).await?;
            return Ok(response);
        }
        Response::Uncertain { message, .. } => {
            job.reason = message.clone();
            save(job).await?;
            return Ok(job.response());
        }
        _ => return Ok(job.response()),
    };
    let route = job.route.clone().context("Missing route for a submitted job")?;
    edit(|q| {
        q.pending.retain(|j| j.key() != job.key());
        q.started.entry(job.owner.clone()).or_default().insert(job.id.clone(), Started {
            requester: job.requester.clone(),
            payload: receipts::fingerprint(&Request::CreateSession(job.create.clone()))?,
            fingerprint: job.fingerprint.clone(), route, session: session.clone(), active: true,
        });
        Ok(())
    }).await?;
    Ok(response)
}

async fn loads(owner: &str, queue: &Queue) -> Result<BTreeMap<String, usize>> {
    let mut loads = BTreeMap::from([(HOME.to_owned(), load(owner.to_owned()).await?.len())]);
    let mut prior = BTreeMap::new();
    for job in queue.started.get(owner).into_iter().flat_map(|m| m.values()) {
        if job.route.machine != HOME {
            *prior.entry(job.route.machine.clone()).or_insert(0usize) += usize::from(job.active);
        }
    }
    let counts = futures_util::future::join_all(prior.into_iter().map(|(id, last)| async move {
        let count = async {
            let machine = machines::on(&id).await.ok()?;
            let reply = machines::call(&machine, "atom_load", json!({ "owner": owner })).await.ok()?;
            serde_json::from_value::<std::collections::BTreeSet<String>>(reply).ok()
        };
        let active = tokio::time::timeout(machines::SWEEP, count).await.ok().flatten();
        (id, last, active)
    })).await;
    let mut changed = BTreeMap::new();
    for (id, last, active) in counts {
        loads.insert(id.clone(), active.as_ref().map_or(last, |ids| ids.len()));
        if let Some(ids) = active {
            for (key, job) in queue.started.get(owner).into_iter().flatten() {
                if job.route.machine == id && job.active != ids.contains(&job.session) {
                    changed.insert(key.clone(), !job.active);
                }
            }
        }
    }
    if !changed.is_empty() {
        edit(|q| {
            if let Some(jobs) = q.started.get_mut(owner) {
                for (id, active) in changed {
                    if let Some(job) = jobs.get_mut(&id) { job.active = active; }
                }
            }
            Ok(())
        }).await?;
    }
    Ok(loads)
}

async fn attempt(mut job: Pending, queue: &Queue, app: &Sink) -> Result<Response> {
    if job.submitted {
        let route = job.route.as_ref().context("Missing launch destination.")?;
        let reply = receipt(&Request::CreateSession(job.create.clone()), &route.machine).await?;
        if !matches!(reply, Response::ReceiptMissing) { return finish(&mut job, reply).await; }
    }
    let rules = rules::for_owner(&job.owner).await.context("The Atom moved or changed conversations.")?;
    let limit = rules.limit(crate::settings::threads().await.crew_limit);
    let load = loads(&job.owner, queue).await?;
    let reserved = queue.pending.iter().filter(|j| j.owner == job.owner && j.submitted && j.id != job.id).count();
    if load.values().sum::<usize>() + reserved >= limit { return Ok(job.response()); }
    if !job.submitted {
        let before = (job.reason.clone(), job.route.clone(), job.approved);
        let candidate = pick(&job, &load).await?;
        if candidate != job.route { job.approved = false; }
        job.route = candidate;
        let wait = match job.route.as_ref() {
            None => Some("Waiting for a compatible machine and subscription"),
            Some(r) if r.paid && (job.wait || rules.wait_for_reset) => {
                job.route = None;
                Some("Waiting for a subscription reset")
            }
            Some(r) if r.paid && !job.approved => Some("Approve paid API usage for this thread"),
            _ => None,
        };
        if let Some(reason) = wait {
            job.reason = reason.into();
            if before != (job.reason.clone(), job.route.clone(), job.approved) { save(&job).await?; }
            return Ok(job.response());
        }
        job.create.harness = job.route.as_ref().map(|r| r.harness.wire_name());
        job.submitted = true;
        job.reason = "Confirming launch".into();
        save(&job).await?;
    }
    let route = job.route.as_ref().context("No launch destination.")?;
    match send(&job, route, app).await {
        Ok(response) => finish(&mut job, response).await,
        Err(error) => {
            job.reason = format!("Checking launch on the selected machine. {error:#}");
            save(&job).await?;
            Ok(job.response())
        }
    }
}

pub(super) async fn submit(request: &Request, app: &Sink, ceiling: Option<&Ceiling>) -> Result<Option<Response>> {
    let (inner, target) = match request {
        Request::OnMachine(on) => (on.request.as_ref(), Some(on.machine.as_str())),
        _ => (request, None),
    };
    let Request::CreateSession(create) = inner else { return Ok(None) };
    let Some(owner) = create.parent_session_id.as_deref() else { return Ok(None) };
    if !crate::atoms::is_atom(owner).await { return Ok(None); }
    ensure!(!create.prompt.trim().is_empty(), "A thread needs a prompt.");
    let mut create = create.clone();
    let id = create.request_id.get_or_insert_with(|| uuid::Uuid::now_v7().to_string()).clone();
    ensure!(!id.trim().is_empty() && id.len() <= 256 && !id.chars().any(char::is_control), "Invalid request ID.");
    let fingerprint = receipts::fingerprint(&(target, &create))?;
    let requester = manager().requester(owner).await;
    let _guard = lock(owner).await;
    let queue = read().await?;
    if let Some(existing) = queue.pending.iter().find(|j| j.key() == (owner, &id)) {
        ensure!(existing.fingerprint == fingerprint, "Request ID already in use for different work.");
        return Ok(Some(existing.response()));
    }
    if let Some(existing) = queue.started.get(owner).and_then(|m| m.get(&id)) {
        ensure!(existing.fingerprint == fingerprint, "Request ID already in use for different work.");
        let mut original = elsewhere::identity(inner).await?;
        original.request_fingerprint = Some(existing.payload.clone());
        let reply = if existing.route.machine == HOME {
            lookup_receipt(inner, Some(&existing.payload), None).await?
        } else {
            original.line = encode_line(&Envelope::new(Request::LookupReceipt(carbon_proto::ReceiptLookup {
                request: Box::new(inner.clone()),
            })))?.trim_end().to_string();
            elsewhere::forward(&existing.route.machine, &original).await?
        };
        ensure!(!matches!(reply, Response::ReceiptMissing), "The recorded launch needs verification. Do not resubmit.");
        return Ok(Some(reply));
    }
    let rules = rules::for_owner(owner).await.context("This Atom is moving.")?;
    let parent = parent_of(Some(owner)).await?.context("Missing Atom session.")?;
    create.project_path = Some(resolve_project(&create, Some(&parent))?);
    let automatic = create.harness.is_none() && create.model.is_none() && rules.harness.is_none()
        && create.effort.is_none() && !create.fast.unwrap_or(false);
    let harness = if create.harness.is_some() || create.model.is_some() {
        resolve_harness(create.harness.as_deref(), Some(&parent))?
    } else { rules.harness.unwrap_or(parent.harness) };
    if create.model.is_some() && target.is_none() && rules.machine.as_deref() == Some(HOME) {
        resolve_model(create.model.as_deref(), Some(&parent), harness).await?;
    }
    create.harness = Some(harness.wire_name());
    if !rules.instructions.trim().is_empty() {
        create.prompt.push_str("\n\nThread instructions:\n");
        create.prompt.push_str(&rules.instructions);
    }
    let machine = match target {
        Some(name) => Some(machines::on(name).await.map_err(anyhow::Error::msg)?.id),
        None => rules.machine,
    };
    let pending = Pending {
        id, owner: owner.to_owned(), requester, fingerprint, create, machine, automatic, ceiling: ceiling.cloned(), route: None,
        reason: "Waiting for capacity".into(), approved: false, submitted: false, failed: false, wait: false,
    };
    edit(|q| { q.pending.push(pending.clone()); Ok(()) }).await?;
    if queue.pending.iter().any(|j| j.owner == owner && !j.failed && !j.approval()) {
        WAKE.notify_one();
        return Ok(Some(pending.response()));
    }
    Ok(Some(attempt(pending, &queue, app).await?))
}

pub(crate) fn wake() {
    WAKE.notify_one();
}

async fn drain(owner: String, requests: Vec<String>, app: &Sink) {
    for id in requests {
        let _guard = lock(&owner).await;
        let Ok(current) = read().await else { break };
        let Some(job) = current.pending.iter().find(|j| j.key() == (&owner, &id)) else { continue };
        if !job.failed {
            if let Err(e) = attempt(job.clone(), &current, app).await {
                eprintln!("[Atom queue] {e:#}");
            }
        }
    }
}

pub(crate) fn start(app: Sink) {
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(8)) => (),
                _ = WAKE.notified() => (),
            }
            let Ok(queue) = read().await else { continue };
            let mut owners = BTreeMap::<String, Vec<String>>::new();
            for job in queue.pending.into_iter().filter(|j| !j.failed) {
                owners.entry(job.owner).or_default().push(job.id);
            }
            futures_util::future::join_all(owners.into_iter().map(|(owner, jobs)| drain(owner, jobs, &app))).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn route(machine: &str, paid: bool) -> Route {
        Route { machine: machine.into(), harness: Harness::ClaudeCode, paid, account: "test".into(), plan: "test".into() }
    }

    #[test]
    fn prefer_subscriptions_then_cloud_then_the_least_busy_host() {
        let load = BTreeMap::from([("cloud-a".into(), 5), ("cloud-b".into(), 2)]);
        let candidates = vec![route(HOME, false), route("cloud-a", false), route("cloud-b", false)];
        assert_eq!(prefer(candidates, &load), Some(route("cloud-b", false)));
        assert_eq!(prefer(vec![route("cloud-a", true), route(HOME, false)], &load), Some(route(HOME, false)));
        assert_eq!(prefer(vec![], &load), None);
    }

    #[test]
    fn unrecognized_billing_never_qualifies_as_a_subscription() {
        for auth in ["API key", "Anthropic Console", "", "Unknown"] {
            assert!(!subscription(auth));
        }
        for auth in ["Claude subscription", "ChatGPT subscription", "Grok account"] {
            assert!(subscription(auth));
        }
    }

    #[tokio::test]
    async fn concurrent_launches_share_a_lock_only_within_the_same_atom() {
        let guard = lock("first").await;
        assert!(tokio::time::timeout(Duration::from_millis(10), lock("first")).await.is_err());
        let other = lock("second").await;
        drop(guard);
        drop(lock("first").await);
        drop(other);
    }
}
