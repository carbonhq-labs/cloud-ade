//! Changes to one JSON document as people make them, the way the workspace's service keeps them
//! (`apps/cloud/jsonPatch.mjs` and `canvasTree.mjs`). Both are held to one set of examples.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Where something is: keys, and the ids of a list's items.
type At = Vec<String>;

/// One change. An item of `Order` is its id, the one it comes after, and itself. Without itself it only
/// moves, and one that is gone by then stays gone.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Op {
    Order(Order, At, Vec<String>, Vec<Placed>),
    Set(Set, At, Value),
    Delete(Delete, At),
}

macro_rules! tag {
    ($name:ident, $text:literal) => {
        #[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
        pub enum $name { #[serde(rename = $text)] Is }
    };
}
tag!(Order, "o");
tag!(Set, "s");
tag!(Delete, "d");

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Placed {
    New(String, Option<String>, Value),
    Known(String, Option<String>),
}

impl Placed {
    fn id(&self) -> &str { match self { Placed::New(id, ..) | Placed::Known(id, _) => id } }
    fn after(&self) -> Option<&str> { match self { Placed::New(_, after, _) | Placed::Known(_, after) => after.as_deref() } }
}

#[cfg(test)]
pub fn set(path: &[&str], value: Value) -> Op { Op::Set(Set::Is, path.iter().map(|s| (*s).to_owned()).collect(), value) }
#[cfg(test)]
pub fn delete(path: &[&str]) -> Op { Op::Delete(Delete::Is, path.iter().map(|s| (*s).to_owned()).collect()) }

impl Op {
    pub fn path(&self) -> &[String] { match self { Op::Order(_, at, ..) | Op::Set(_, at, _) | Op::Delete(_, at) => at } }
}

fn id_of(value: &Value) -> Option<&str> { value.as_str().or_else(|| value.as_object()?.get("id")?.as_str()) }

/// The ids of a list whose items can each be told apart.
fn ids_of(list: &[Value]) -> Option<Vec<&str>> {
    if !(list.iter().all(Value::is_string) || list.iter().all(Value::is_object)) { return None; }
    let ids: Vec<&str> = list.iter().map(id_of).collect::<Option<_>>()?;
    (ids.iter().collect::<HashSet<_>>().len() == ids.len()).then_some(ids)
}

/// Whether the two hold items of one sort, where an empty list holds any.
fn alike(a: &[Value], b: &[Value]) -> bool { a.first().zip(b.first()).is_none_or(|(a, b)| a.is_string() == b.is_string()) }

/// Which of `list`'s numbers to keep so that they only grow, as many as can be.
fn growing(list: &[usize]) -> HashSet<usize> {
    let mut ends: Vec<usize> = Vec::new();
    let mut before = vec![None; list.len()];
    for (at, number) in list.iter().enumerate() {
        let low = ends.partition_point(|end| list[*end] < *number);
        before[at] = low.checked_sub(1).map(|i| ends[i]);
        if low == ends.len() { ends.push(at) } else { ends[low] = at }
    }
    let mut found = HashSet::new();
    let mut at = ends.last().copied();
    while let Some(here) = at { found.insert(here); at = before[here]; }
    found
}

/// What turns `from` into `to`.
pub fn diff(from: &Value, to: &Value) -> Vec<Op> {
    let mut ops = Vec::new();
    note(from, to, &mut Vec::new(), &mut ops);
    ops
}

fn note(from: &Value, to: &Value, path: &mut At, ops: &mut Vec<Op>) {
    if from == to { return; }
    let inside = |path: &At, key: &str| path.iter().cloned().chain([key.to_owned()]).collect::<At>();
    match (from, to) {
        (Value::Object(a), Value::Object(b)) => {
            for key in a.keys().filter(|k| !b.contains_key(*k)) { ops.push(Op::Delete(Delete::Is, inside(path, key))); }
            for (key, value) in b {
                match a.get(key) {
                    Some(old) => { path.push(key.clone()); note(old, value, path, ops); path.pop(); }
                    None => ops.push(Op::Set(Set::Is, inside(path, key), value.clone())),
                }
            }
        }
        (Value::Array(a), Value::Array(b)) if alike(a, b) && let (Some(before), Some(after)) = (ids_of(a), ids_of(b)) => {
            let at: HashMap<&str, usize> = before.iter().enumerate().map(|(i, id)| (*id, i)).collect();
            let kept: Vec<&str> = after.iter().copied().filter(|id| at.contains_key(id)).collect();
            let still = growing(&kept.iter().map(|id| at[id]).collect::<Vec<_>>());
            let stays: HashSet<&str> = kept.iter().enumerate().filter(|(i, _)| still.contains(i)).map(|(_, id)| *id).collect();
            let stands: HashSet<&str> = after.iter().copied().collect();
            let removed: Vec<String> = before.iter().filter(|id| !stands.contains(*id)).map(|id| (*id).to_owned()).collect();
            let placed: Vec<Placed> = after.iter().enumerate().filter(|(_, id)| !stays.contains(*id)).map(|(i, id)| {
                let follows = i.checked_sub(1).map(|i| after[i].to_owned());
                if at.contains_key(id) && !b[i].is_string() { Placed::Known((*id).to_owned(), follows) } else { Placed::New((*id).to_owned(), follows, b[i].clone()) }
            }).collect();
            if !removed.is_empty() || !placed.is_empty() { ops.push(Op::Order(Order::Is, path.clone(), removed, placed)); }
            for (i, id) in after.iter().enumerate() {
                if let Some(old) = at.get(id) { path.push((*id).to_owned()); note(&a[*old], &b[i], path, ops); path.pop(); }
            }
        }
        _ => ops.push(Op::Set(Set::Is, path.clone(), to.clone())),
    }
}

fn find<'a>(value: &'a mut Value, path: &[String]) -> Option<&'a mut Value> {
    path.iter().try_fold(value, |found, key| match found {
        Value::Array(list) => list.iter_mut().find(|item| item.is_object() && id_of(item) == Some(key)),
        Value::Object(map) => map.get_mut(key),
        _ => None,
    })
}

/// Changes `value` in place. A change to something that is gone lands nowhere.
pub fn apply(value: &mut Value, ops: &[Op]) { for op in ops { land(value, op); } }

fn land(value: &mut Value, op: &Op) -> Option<()> {
    if let Op::Order(_, path, removed, placed) = op {
        let list = find(value, path)?.as_array_mut()?;
        let named: HashSet<&str> = placed.iter().map(Placed::id).collect();
        let gone: HashSet<&str> = removed.iter().map(String::as_str).collect();
        let mut moving: HashMap<String, Value> = HashMap::new();
        // Each item with the place of the one after it. The first place stands before them all.
        let mut chain: Vec<(Value, usize)> = vec![(Value::Null, 0)];
        let mut links: HashMap<String, usize> = HashMap::new();
        let mut last = 0;
        let mut link = |chain: &mut Vec<(Value, usize)>, links: &mut HashMap<String, usize>, item: Value, before: Option<usize>| {
            let (before, place) = (before.unwrap_or(last), chain.len());
            if let Some(id) = id_of(&item) { links.entry(id.to_owned()).or_insert(place); }
            chain.push((item, chain[before].1));
            chain[before].1 = place;
            if before == last { last = place; }
        };
        for item in std::mem::take(list) {
            match id_of(&item) {
                Some(id) if named.contains(id) => { moving.entry(id.to_owned()).or_insert(item); }
                Some(id) if gone.contains(id) => {}
                _ => link(&mut chain, &mut links, item, None),
            }
        }
        for one in placed {
            let item = match (moving.remove(one.id()), one) {
                (Some(item), _) => item,
                (None, Placed::New(.., fresh)) => fresh.clone(),
                (None, Placed::Known(..)) => continue,
            };
            let before = one.after().map_or(Some(0), |after| links.get(after).copied());
            link(&mut chain, &mut links, item, before);
        }
        let mut at = chain[0].1;
        while at != 0 {
            let (item, next) = &mut chain[at];
            list.push(item.take());
            at = *next;
        }
        return Some(());
    }
    let (key, holder) = op.path().split_last()?;
    match (find(value, holder)?, op) {
        (Value::Array(list), op) => {
            let at = list.iter().position(|item| item.is_object() && id_of(item) == Some(key))?;
            if let Op::Set(_, _, value) = op { list[at] = value.clone(); } else { list.remove(at); }
        }
        (Value::Object(map), Op::Set(_, _, value)) => { map.insert(key.clone(), value.clone()); }
        (Value::Object(map), _) => { map.remove(key)?; }
        _ => return None,
    }
    Some(())
}

/// When things were last written, by their path as one text.
pub type Times = BTreeMap<String, i64>;
const MONTH: i64 = 30 * 24 * 60 * 60 * 1000;
const MOST: usize = 5000;

/// Notes in `times` when each thing in these changes was last written. The oldest are let go.
pub fn stamp(times: &mut Times, ops: &[Op], time: i64) {
    let mut fresh: HashSet<String> = HashSet::new();
    for op in ops {
        let mut inside = |id: &str| { fresh.insert(op.path().iter().map(String::as_str).chain([id]).collect::<Vec<_>>().join("\n")); };
        match op {
            Op::Order(_, _, removed, placed) => {
                for id in removed { inside(id); }
                for one in placed { if let Placed::New(id, _, value) = one && value.is_object() { inside(id); } }
            }
            _ => { fresh.insert(op.path().join("\n")); }
        }
    }
    times.retain(|key, at| *at >= time - MONTH
        && !fresh.contains(key) && !key.match_indices('\n').any(|(end, _)| fresh.contains(&key[..end])));
    times.extend(fresh.into_iter().map(|key| (key, time)));
    if times.len() > MOST {
        let mut all: Vec<i64> = times.values().copied().collect();
        all.sort_unstable();
        let oldest = all[all.len() - MOST];
        times.retain(|_, at| *at >= oldest);
    }
}

/// When something at this path was last written: it, what holds it, or anything in it.
fn time_of(times: &Times, path: &[String]) -> i64 {
    let key = path.join("\n");
    let within = |key: &str, whole: &str| key.strip_prefix(whole).is_some_and(|rest| rest.is_empty() || rest.starts_with('\n'));
    times.iter().filter(|(other, _)| within(other, &key) || within(&key, other)).map(|(_, at)| *at).max().unwrap_or(0)
}

/// Whose work a join left out.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Lost { pub mine: bool, pub theirs: bool }

pub struct Sides<'a> { pub mine: &'a Times, pub theirs: &'a Times }

/// Two people's changes to `base` as one document. Where both changed one thing, what was written
/// last stays.
pub fn join_latest(base: &Value, mine: &Value, theirs: &Value, times: &Sides) -> (Value, Lost) {
    let mut lost = Lost::default();
    (join(&mut Vec::new(), Some(base), Some(mine), Some(theirs), times, &mut lost).unwrap_or_default(), lost)
}

fn join(path: &mut At, base: Option<&Value>, mine: Option<&Value>, theirs: Option<&Value>, times: &Sides, lost: &mut Lost) -> Option<Value> {
    if mine == base || mine == theirs { return theirs.cloned(); }
    if theirs == base { return mine.cloned(); }
    const NONE: &[Value] = &[];
    let was = base.filter(|b| !b.is_null()).map_or(Some(NONE), |b| b.as_array().map(Vec::as_slice));
    match (mine, theirs, was) {
        (Some(Value::Object(a)), Some(Value::Object(b)), _) => {
            let empty = Map::new();
            let base = base.and_then(Value::as_object).unwrap_or(&empty);
            let mut out = Map::new();
            for key in b.keys().chain(a.keys().filter(|k| !b.contains_key(*k))) {
                path.push(key.clone());
                let value = join(path, base.get(key), a.get(key), b.get(key), times, lost);
                path.pop();
                if let Some(value) = value { out.insert(key.clone(), value); }
            }
            return Some(Value::Object(out));
        }
        (Some(Value::Array(a)), Some(Value::Array(b)), Some(was))
            if alike(a, b) && alike(was, a) && alike(was, b)
                && let (Some(old), Some(ours), Some(other)) = (ids_of(was), ids_of(a), ids_of(b)) =>
        {
            let names = |ids: &[&str]| Value::Array(ids.iter().map(|id| Value::String((*id).to_owned())).collect());
            let mut order = serde_json::json!({ "ids": names(&other) });
            // The places only: what an item holds is settled below.
            apply(&mut order, &diff(&serde_json::json!({ "ids": names(&old) }), &serde_json::json!({ "ids": names(&ours) })));
            let mut order: Vec<String> = order["ids"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect();
            let find = |list: &'_ [Value], ids: &[&str]| -> HashMap<String, Value> { ids.iter().zip(list).map(|(id, v)| ((*id).to_owned(), v.clone())).collect() };
            let (was, a, b) = (find(was, &old), find(a, &ours), find(b, &other));
            let mut values = HashMap::new();
            for id in other.iter().chain(ours.iter().filter(|id| !b.contains_key(**id))) {
                path.push((*id).to_owned());
                let value = join(path, was.get(*id), a.get(*id), b.get(*id), times, lost);
                path.pop();
                if let Some(value) = value { values.insert((*id).to_owned(), value); }
            }
            for ids in [&other, &ours] {
                for (i, id) in ids.iter().enumerate() {
                    if !values.contains_key(*id) || order.iter().any(|o| o == id) { continue; }
                    let at = i.checked_sub(1).map_or(0, |i| order.iter().position(|o| o == ids[i]).map_or(order.len(), |at| at + 1));
                    order.insert(at, (*id).to_owned());
                }
            }
            return Some(Value::Array(order.iter().filter_map(|id| values.remove(id)).collect()));
        }
        _ => {}
    }
    let ahead = time_of(times.mine, path) >= time_of(times.theirs, path);
    if ahead { lost.theirs = true } else { lost.mine = true }
    if ahead { mine } else { theirs }.cloned()
}

/// Where a layer stands: the one that holds it, and its order there.
pub type Places = Vec<(String, (Value, Value))>;

fn nodes(canvas: &Value) -> Option<&Map<String, Value>> { canvas.get("document")?.get("nodes")?.as_object() }
fn nodes_mut(canvas: &mut Value) -> Option<&mut Map<String, Value>> { canvas.get_mut("document")?.get_mut("nodes")?.as_object_mut() }

/// Where the layers these changes may move stand now.
pub fn places(canvas: &Value, ops: &[Op]) -> Places {
    let Some(nodes) = nodes(canvas) else { return Vec::new() };
    let mut found: Places = Vec::new();
    for op in ops {
        let Op::Set(_, path, _) = op else { continue };
        let [document, all, id, rest @ ..] = path.as_slice() else { continue };
        if document != "document" || all != "nodes" || !(rest.is_empty() || rest[0] == "parentId") { continue; }
        let Some(node) = nodes.get(id) else { continue };
        let field = |name: &str| node.get(name).cloned().unwrap_or(Value::Null);
        if !found.iter().any(|(known, _)| known == id) { found.push((id.clone(), (field("parentId"), field("order")))); }
    }
    found
}

/// Keeps the layers a tree after edits that were each made without the others. A layer moved into
/// one that is gone, or into what it holds, is put back; a new one in a layer that is gone goes too.
pub fn repair(canvas: &mut Value, before: &Places) {
    let Some(nodes) = nodes_mut(canvas) else { return };
    let parent = |nodes: &Map<String, Value>, id: &str| nodes.get(id)?.get("parentId")?.as_str().map(str::to_owned);
    let holds = |nodes: &Map<String, Value>, id: Option<&str>| id.is_none_or(|id| nodes.get(id).is_some_and(|n| n["kind"] != "text"));
    let loops = |nodes: &Map<String, Value>, id: &str| {
        let mut at = parent(nodes, id);
        for _ in 0..20_000 {
            let Some(here) = at else { return false };
            if here == id { return true; }
            at = parent(nodes, &here);
        }
        false
    };
    let mut again = true;
    while std::mem::take(&mut again) {
        for (id, (place, order)) in before {
            if !nodes.contains_key(id) { continue; }
            let now = parent(nodes, id);
            if now.as_deref() == place.as_str() { continue; }
            if if holds(nodes, now.as_deref()) { !loops(nodes, id) } else { !holds(nodes, place.as_str()) } { continue; }
            nodes[id]["parentId"] = place.clone();
            nodes[id]["order"] = order.clone();
            again = true;
        }
    }
    let mut children: HashMap<String, Vec<String>> = HashMap::new();
    for id in nodes.keys() { if let Some(parent) = parent(nodes, id) { children.entry(parent).or_default().push(id.clone()); } }
    let mut orphans: Vec<String> = children.iter().filter(|(parent, _)| !holds(nodes, Some(parent))).flat_map(|(_, ids)| ids.clone()).collect();
    while let Some(id) = orphans.pop() {
        if nodes.remove(&id).is_some() { orphans.extend(children.remove(&id).into_iter().flatten()); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn examples(kind: &str) -> Vec<Value> {
        let all: Value = serde_json::from_str(include_str!("../../../../cloud/fixtures/json-patch.json")).unwrap();
        all[kind].as_array().unwrap().clone()
    }

    fn ops(value: &Value) -> Vec<Op> { serde_json::from_value(value.clone()).unwrap() }

    #[test]
    fn every_example_lands_as_it_does_on_the_service() {
        for one in examples("patches") {
            let mut value = one["from"].clone();
            let read = ops(&one["ops"]);
            assert_eq!(serde_json::to_value(&read).unwrap(), one["ops"], "{}", one["name"]);
            apply(&mut value, &read);
            assert_eq!(value, one["to"], "{}", one["name"]);
            let mut back = one["from"].clone();
            apply(&mut back, &ops(&serde_json::to_value(diff(&one["from"], &one["to"])).unwrap()));
            assert_eq!(back, one["to"], "{}, found again", one["name"]);
        }
    }

    #[test]
    fn joins_keep_what_was_written_last() {
        for one in examples("joins") {
            let times = |side: &str| -> Times { serde_json::from_value(one["times"][side].clone()).unwrap() };
            let (value, lost) = join_latest(&one["base"], &one["mine"], &one["theirs"], &Sides { mine: &times("mine"), theirs: &times("theirs") });
            assert_eq!(value, one["value"], "{}", one["name"]);
            assert_eq!(serde_json::to_value(lost).unwrap(), one["lost"], "{}", one["name"]);
        }
    }

    #[test]
    fn layers_stay_a_tree() {
        for one in examples("trees") {
            let mut canvas = serde_json::json!({ "document": { "nodes": one["nodes"] } });
            let ops = ops(&one["ops"]);
            let before = places(&canvas, &ops);
            apply(&mut canvas, &ops);
            repair(&mut canvas, &before);
            let left: Map<String, Value> = nodes(&canvas).unwrap().iter().map(|(id, n)| (id.clone(), n["parentId"].clone())).collect();
            assert_eq!(Value::Object(left), one["left"], "{}", one["name"]);
        }
    }

    #[test]
    fn a_time_covers_what_holds_it_and_what_it_holds() {
        let at = |path: &[&str]| path.iter().map(|s| (*s).to_owned()).collect::<At>();
        let mut times = Times::new();
        stamp(&mut times, &[set(&["nodes", "a", "styles", "width"], 1.into())], 10);
        stamp(&mut times, &[set(&["nodes", "ab"], 1.into())], 20);
        assert_eq!([time_of(&times, &at(&["nodes", "a"])), time_of(&times, &at(&["nodes", "a", "styles", "color"])), time_of(&times, &at(&["nodes", "ab", "x"]))], [10, 0, 20]);
        stamp(&mut times, &[delete(&["nodes", "a"])], 30);
        assert_eq!(times.len(), 2);
    }
}
