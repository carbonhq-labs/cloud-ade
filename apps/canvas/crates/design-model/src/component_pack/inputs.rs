//! Keep prop values in the component's public interface as authored. A single prop
//! can feed CSS, displayed text, attributes and comparisons at the same time.
use std::collections::{BTreeMap, BTreeSet, HashMap};

use design_jsx::{Expr, Value};

use super::Definition;
use crate::{PropKind, PropValue};

pub(super) type Values = HashMap<String, BTreeSet<String>>;

/// Follow saved inputs from owners to their dependencies. Only a CSS expression
/// that reads a prop will use its values for collecting or translating references.
pub(super) fn values(definitions: &[Definition]) -> HashMap<String, Values> {
    let mut inputs = HashMap::<String, Values>::new();
    for def in definitions.iter().rev() {
        let mut own = inputs.remove(&def.component.id).unwrap_or_default();
        for prop in &def.component.props {
            match &prop.kind {
                PropKind::String { default } => { own.entry(prop.name.clone()).or_default().insert(default.clone()); }
                PropKind::Variant { options, .. } => own.entry(prop.name.clone()).or_default().extend(options.iter().cloned()),
                _ => {}
            }
        }
        let defaults = def.component.program.as_ref().map(|p| p.inputs(&def.component, &BTreeMap::new())).unwrap_or_default();
        for instance in &def.instances {
            let child = inputs.entry(instance.component_id.clone()).or_default();
            for (name, value) in &instance.props {
                if let PropValue::Text(text) = value {
                    child.entry(name.clone()).or_default().insert(text.clone());
                }
            }
            if let Some(part) = def.component.program.as_ref().and_then(|p| p.parts.get(&instance.root_id)) {
                for (name, expr) in &part.forward {
                    forwarded(expr, &own, &defaults, child.entry(name.clone()).or_default());
                }
            }
        }
        inputs.insert(def.component.id.clone(), own);
    }
    inputs
}

fn forwarded(expr: &Expr, inputs: &Values, defaults: &BTreeMap<String, Value>, out: &mut BTreeSet<String>) {
    match expr {
        Expr::Literal(Value::Text(text)) => { out.insert(text.clone()); }
        Expr::Prop(name) => out.extend(inputs.get(name).into_iter().flatten().cloned()),
        Expr::Coalesce(a, b) | Expr::If(_, a, b) => {
            forwarded(a, inputs, defaults, out);
            forwarded(b, inputs, defaults, out);
        }
        Expr::Concat(_) => {
            // Keep the other interpolations at their authored defaults while
            // following an input through a template string.
            if let Value::Text(text) = expr.eval(defaults) { out.insert(text); }
            for (name, values) in inputs {
                let mut args = defaults.clone();
                for value in values {
                    args.insert(name.clone(), Value::Text(value.clone()));
                    if let Value::Text(text) = expr.eval(&args) { out.insert(text); }
                }
            }
        }
        _ => {}
    }
}

/// Translate at the CSS read, leaving tests and all non-CSS reads untouched.
/// Use ordinary JSX expressions so the renderer and code exports agree. A new
/// value supplied after placement still falls through to the live prop.
pub(super) fn visit(expr: &mut Expr, inputs: &Values, translate: &mut impl FnMut(&mut String)) {
    match expr {
        Expr::Literal(Value::Text(s)) => translate(s),
        Expr::Prop(name) => {
            let Some(values) = inputs.get(name) else { return };
            let changes: Vec<_> = values.iter().filter_map(|old| {
                let mut new = old.clone();
                translate(&mut new);
                (new != *old).then_some((old, new))
            }).collect();
            if !changes.is_empty() {
                *expr = lookup(name, &changes, Expr::Prop(name.clone()));
            }
        }
        Expr::Coalesce(a, b) | Expr::If(_, a, b) => {
            visit(a, inputs, translate);
            visit(b, inputs, translate);
        }
        Expr::Concat(parts) => parts.iter_mut().for_each(|part| visit(part, inputs, translate)),
        _ => {}
    }
}

// Balance multiple saved values so a long list of nested instances can't make
// the serialized expression hundreds of levels deep.
fn lookup(name: &str, changes: &[(&String, String)], fallback: Expr) -> Expr {
    if let [(old, new)] = changes {
        let test = Expr::Equal(Box::new(Expr::Prop(name.into())), Box::new(Expr::Literal(Value::Text((*old).clone()))));
        return Expr::If(Box::new(test), Box::new(Expr::Literal(Value::Text(new.clone()))), Box::new(fallback));
    }
    let (a, b) = changes.split_at(changes.len() / 2);
    Expr::Coalesce(Box::new(lookup(name, a, Expr::Literal(Value::Null))), Box::new(lookup(name, b, fallback)))
}
