//! Helpers over the positioned YAML tree of `saphyr`.

use saphyr::{MarkedYaml, Scalar, YamlData};

pub type Node<'input> = MarkedYaml<'input>;

pub fn line(node: &Node) -> u32 {
    u32::try_from(node.span.start.line()).unwrap_or(u32::MAX)
}

/// The line of the first thing written in `node`: the alias node itself takes the position of the
/// alias, only its content keeps the position of the anchor.
pub fn first_line(node: &Node) -> u32 {
    let node = untag(node).1;
    match &node.data {
        YamlData::Mapping(map) => map.keys().next().map_or_else(|| line(node), first_line),
        YamlData::Sequence(items) => items.first().map_or_else(|| line(node), first_line),
        _ => line(node),
    }
}

/// Splits a tagged node (`!reset`, `!override`) into its tag and the node under it.
pub fn untag<'a, 'input>(node: &'a Node<'input>) -> (Option<&'a str>, &'a Node<'input>) {
    match &node.data {
        YamlData::Tagged(tag, inner) => (Some(tag.suffix.as_str()), inner),
        _ => (None, node),
    }
}

pub fn as_str<'a>(node: &'a Node) -> Option<&'a str> {
    untag(node).1.data.as_str()
}

/// The text of a scalar, as Compose reads it.
pub fn scalar(node: &Node) -> Option<String> {
    match &untag(node).1.data {
        YamlData::Value(Scalar::String(value)) => Some(value.to_string()),
        YamlData::Value(Scalar::Integer(value)) => Some(value.to_string()),
        YamlData::Value(Scalar::FloatingPoint(value)) => Some(value.to_string()),
        YamlData::Value(Scalar::Boolean(value)) => Some(value.to_string()),
        YamlData::Representation(raw, _, _) => Some(raw.to_string()),
        _ => None,
    }
}

/// The items of a sequence, or the node itself when Compose also accepts a single value there.
pub fn items<'a, 'input>(node: &'a Node<'input>) -> Vec<&'a Node<'input>> {
    let node = untag(node).1;
    match &node.data {
        YamlData::Sequence(items) => items.iter().collect(),
        YamlData::Value(Scalar::Null) => Vec::new(),
        _ => vec![node],
    }
}

pub fn strings(node: &Node) -> Vec<String> {
    items(node).into_iter().filter_map(scalar).collect()
}

/// The entries of a mapping, with keys that are not strings left out.
pub fn entries<'a, 'input>(
    node: &'a Node<'input>,
) -> Vec<(&'a str, &'a Node<'input>, &'a Node<'input>)> {
    match &untag(node).1.data {
        YamlData::Mapping(map) => map
            .iter()
            .filter_map(|(key, value)| Some((key.data.as_str()?, key, value)))
            .collect(),
        _ => Vec::new(),
    }
}

/// Every scalar under `node`, to find the variables it interpolates.
pub fn scalars(node: &Node, found: &mut Vec<String>) {
    let node = untag(node).1;
    match &node.data {
        YamlData::Sequence(items) => items.iter().for_each(|item| scalars(item, found)),
        YamlData::Mapping(map) => map.values().for_each(|value| scalars(value, found)),
        _ => found.extend(scalar(node)),
    }
}
