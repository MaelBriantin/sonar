//! Finds where each value of a service is defined, by reading its Compose files in the order Docker
//! Compose merges them. The values themselves come from `docker compose config`.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

use anyhow::{Context as _, bail};
use saphyr::{LoadableYamlNode, MarkedYaml};
use serde_json::Value;

use super::{
    dotenv, files,
    model::{Entry, Origin, Variable, VariableSource},
    yaml::{self, Node},
};

const SECRET_MARKERS: [&str; 5] = ["TOKEN", "SECRET", "PASSWORD", "PASSWD", "KEY"];

type EntryKey = (String, Option<String>);

/// The entries of service `name`, with the values of `resolved`, its `docker compose config` output.
pub fn entries(root: &Path, name: &str, resolved: &Value) -> anyhow::Result<Vec<Entry>> {
    let mut origins = Origins::default();
    for document in files::documents(root)? {
        let text = read(&document.path)?;
        let docs = parse(&document.path, &text)?;
        let Some(services) = docs
            .first()
            .and_then(|doc| doc.data.as_mapping_get("services"))
        else {
            continue;
        };
        let Some((_, key, service)) = yaml::entries(services)
            .into_iter()
            .find(|(n, ..)| *n == name)
        else {
            continue;
        };
        let env = Env::load(root, &document.env_files);
        let context = Context {
            root,
            file: display(root, &document.path),
            path: document.path.clone(),
            project_dir: document.project_dir.clone(),
            services,
            env: &env,
            via: None,
        }
        .through(key, service);
        origins.apply_service(service, &context, 0)?;
    }
    Ok(origins.into_entries(resolved))
}

struct Context<'a, 'input> {
    root: &'a Path,
    /// The file being read, as shown to the user.
    file: String,
    path: PathBuf,
    project_dir: PathBuf,
    /// The `services` mapping of the file, for `extends` within it.
    services: &'a Node<'input>,
    env: &'a Env,
    via: Option<u32>,
}

impl Context<'_, '_> {
    /// The context for the value of `key`. An alias copies the content of its anchor with its
    /// positions, and an anchor always comes before its aliases: content placed above its key came
    /// through one.
    fn through(&self, key: &Node, value: &Node) -> Self {
        let via = self
            .via
            .or_else(|| (yaml::first_line(value) < yaml::line(key)).then(|| yaml::line(key)));
        Context {
            via,
            file: self.file.clone(),
            path: self.path.clone(),
            project_dir: self.project_dir.clone(),
            ..*self
        }
    }

    fn origin(&self, line: u32, raw: Option<String>, texts: &[String]) -> Origin {
        Origin {
            file: self.file.clone(),
            line,
            via_line: self.via.filter(|via| *via != line),
            raw,
            reset: false,
            variables: texts
                .iter()
                .flat_map(|text| self.env.variables(text))
                .collect(),
        }
    }
}

#[derive(Default)]
struct Origins {
    entries: BTreeMap<EntryKey, Vec<Origin>>,
    /// The env files of the service, in the order Compose reads them.
    env_files: Vec<(PathBuf, String)>,
}

impl Origins {
    fn push(&mut self, section: &str, key: Option<String>, origin: Origin) {
        self.entries
            .entry((section.to_owned(), key))
            .or_default()
            .push(origin);
    }

    fn apply_service(
        &mut self,
        node: &Node,
        context: &Context,
        depth: usize,
    ) -> anyhow::Result<()> {
        let entries = yaml::entries(node);
        if let Some((_, key, extends)) = entries.iter().find(|(name, ..)| *name == "extends") {
            self.apply_extends(extends, &context.through(key, extends), depth)?;
        }
        for (_, key, merged) in entries.iter().filter(|(name, ..)| *name == "<<") {
            for mapping in yaml::items(merged) {
                self.apply_service(mapping, &context.through(key, merged), depth)?;
            }
        }
        for (name, key, value) in entries {
            if !matches!(name, "extends" | "<<") {
                self.apply_key(name, key, value, &context.through(key, value));
            }
        }
        Ok(())
    }

    /// Applies the service `extends` points to, before the values of the service itself.
    fn apply_extends(
        &mut self,
        extends: &Node,
        context: &Context,
        depth: usize,
    ) -> anyhow::Result<()> {
        if depth > 8 {
            bail!("extends nested too deep in {}", context.file);
        }
        let field = |name| extends.data.as_mapping_get(name).and_then(yaml::as_str);
        let Some(service) = yaml::as_str(extends).or_else(|| field("service")) else {
            return Ok(());
        };

        let Some(file) = field("file") else {
            let Some(node) = context.services.data.as_mapping_get(service) else {
                return Ok(());
            };
            let context = Context {
                via: None,
                ..context.through(node, node)
            };
            return self.apply_service(node, &context, depth + 1);
        };
        let path = context.path.parent().unwrap_or(context.root).join(file);
        let text = read(&path)?;
        let docs = parse(&path, &text)?;
        let Some(services) = docs
            .first()
            .and_then(|doc| doc.data.as_mapping_get("services"))
        else {
            return Ok(());
        };
        let Some(node) = services.data.as_mapping_get(service) else {
            return Ok(());
        };
        let context = Context {
            root: context.root,
            file: display(context.root, &path),
            project_dir: path.parent().unwrap_or(context.root).to_path_buf(),
            path,
            services,
            env: context.env,
            via: None,
        };
        self.apply_service(node, &context, depth + 1)
    }

    fn apply_key(&mut self, name: &str, key: &Node, value: &Node, context: &Context) {
        let (tag, value) = yaml::untag(value);
        if matches!(tag, Some("reset" | "override")) {
            self.entries.retain(|(section, _), _| section != name);
            if name == "env_file" {
                self.env_files.clear();
            }
            if tag == Some("reset") {
                let mut origin = context.origin(yaml::line(key), None, &[]);
                origin.reset = true;
                self.push(name, None, origin);
                return;
            }
        }

        match name {
            "environment" | "labels" => {
                for (entry, raw, line) in assignments(value) {
                    let origin = context.origin(line, raw.clone(), raw.as_slice());
                    self.push(name, Some(entry), origin);
                }
            }
            "depends_on" | "networks" => {
                for (entry, item) in named_items(value) {
                    let raw = item.data.as_mapping_get("condition").and_then(yaml::scalar);
                    self.push(
                        name,
                        Some(entry),
                        context.origin(yaml::line(item), raw, &[]),
                    );
                }
            }
            "volumes" => {
                for item in yaml::items(value) {
                    let raw = yaml::scalar(item);
                    let target = match &raw {
                        Some(short) => short_volume_target(short),
                        None => item.data.as_mapping_get("target").and_then(yaml::scalar),
                    };
                    if let Some(target) = target {
                        let mut texts = Vec::new();
                        yaml::scalars(item, &mut texts);
                        self.push(
                            name,
                            Some(target),
                            context.origin(yaml::line(item), raw, &texts),
                        );
                    }
                }
            }
            "env_file" => {
                for item in yaml::items(value) {
                    let Some(file) = yaml::scalar(item)
                        .or_else(|| item.data.as_mapping_get("path").and_then(yaml::scalar))
                    else {
                        continue;
                    };
                    let path = context.project_dir.join(&file);
                    let shown = display(context.root, &path);
                    self.env_files.push((path, shown.clone()));
                    let origin = context.origin(yaml::line(item), Some(file.clone()), &[file]);
                    self.push(name, Some(shown), origin);
                }
            }
            _ => {
                let mut texts = Vec::new();
                yaml::scalars(value, &mut texts);
                let origin = context.origin(yaml::line(key), yaml::scalar(value), &texts);
                self.push(name, None, origin);
            }
        }
    }

    fn into_entries(mut self, resolved: &Value) -> Vec<Entry> {
        // Compose reads every env file before `environment`, whatever the order of the files.
        let mut from_files: BTreeMap<String, Vec<Origin>> = BTreeMap::new();
        for (path, file) in &self.env_files {
            for variable in dotenv::read(path) {
                from_files.entry(variable.name).or_default().push(Origin {
                    file: file.clone(),
                    line: variable.line,
                    via_line: None,
                    raw: Some(variable.value),
                    reset: false,
                    variables: Vec::new(),
                });
            }
        }
        for (name, mut origins) in from_files {
            let key = ("environment".to_owned(), Some(name));
            origins.extend(self.entries.remove(&key).unwrap_or_default());
            self.entries.insert(key, origins);
        }

        self.entries
            .into_iter()
            .map(|((section, key), origins)| Entry {
                value: resolved_value(resolved, &section, key.as_deref()),
                secret: section == "environment"
                    && key.as_ref().is_some_and(|key| {
                        let key = key.to_uppercase();
                        SECRET_MARKERS.iter().any(|marker| key.contains(marker))
                    }),
                section,
                key,
                origins,
            })
            .collect()
    }
}

/// The `NAME=value` items of a list, or the entries of a mapping, with the line of each.
fn assignments(node: &Node) -> Vec<(String, Option<String>, u32)> {
    let entries = yaml::entries(node);
    if !entries.is_empty() {
        return entries
            .into_iter()
            .map(|(name, key, value)| (name.to_owned(), yaml::scalar(value), yaml::line(key)))
            .collect();
    }
    yaml::items(node)
        .into_iter()
        .filter_map(|item| {
            let text = yaml::scalar(item)?;
            let (name, raw) = match text.split_once('=') {
                Some((name, raw)) => (name.to_owned(), Some(raw.to_owned())),
                None => (text, None),
            };
            Some((name, raw, yaml::line(item)))
        })
        .collect()
}

/// The names of a list, or the keys of a mapping with their value.
fn named_items<'a, 'input>(node: &'a Node<'input>) -> Vec<(String, &'a Node<'input>)> {
    let entries = yaml::entries(node);
    if !entries.is_empty() {
        return entries
            .into_iter()
            .map(|(name, key, value)| {
                (
                    name.to_owned(),
                    if value.data.is_null() { key } else { value },
                )
            })
            .collect();
    }
    yaml::items(node)
        .into_iter()
        .filter_map(|item| Some((yaml::scalar(item)?, item)))
        .collect()
}

/// `source:target[:mode]`, or a lone target for an anonymous volume.
fn short_volume_target(short: &str) -> Option<String> {
    let mut parts = short.split(':');
    let first = parts.next()?;
    Some(parts.next().unwrap_or(first).to_owned())
}

fn resolved_value(resolved: &Value, section: &str, key: Option<&str>) -> Option<String> {
    let text = |value: &Value| match value {
        Value::Null => None,
        Value::String(text) => Some(text.clone()),
        other => Some(other.to_string()),
    };
    let section_value = resolved.get(section)?;
    match (section, key) {
        (_, None) => text(section_value),
        ("depends_on", Some(key)) => text(section_value.get(key)?.get("condition")?),
        ("networks", Some(key)) => section_value.get(key).map(|_| String::new()),
        ("volumes", Some(key)) => {
            let mount = section_value
                .as_array()?
                .iter()
                .find(|mount| mount.get("target").and_then(Value::as_str) == Some(key))?;
            Some(match mount.get("source").and_then(Value::as_str) {
                Some(source) => format!("{source}:{key}"),
                None => key.to_owned(),
            })
        }
        (_, Some(key)) => text(section_value.get(key)?),
    }
}

/// The variables a Compose file interpolates from its env files.
struct Env {
    files: Vec<(String, Vec<dotenv::Variable>)>,
}

impl Env {
    fn load(root: &Path, files: &[PathBuf]) -> Self {
        Env {
            files: files
                .iter()
                .map(|path| (display(root, path), dotenv::read(path)))
                .collect(),
        }
    }

    fn variables(&self, text: &str) -> Vec<Variable> {
        references(text)
            .into_iter()
            .map(|(name, has_default)| {
                let source = if std::env::var_os(&name).is_some() {
                    VariableSource::Shell
                } else if let Some((file, line)) =
                    self.files.iter().rev().find_map(|(file, variables)| {
                        let variable = variables.iter().rfind(|variable| variable.name == name)?;
                        Some((file.clone(), variable.line))
                    })
                {
                    VariableSource::File { file, line }
                } else if has_default {
                    VariableSource::Default
                } else {
                    VariableSource::Unset
                };
                Variable { name, source }
            })
            .collect()
    }
}

/// The `$NAME` and `${NAME…}` of a text, with whether a default follows the name; `$$` escapes.
fn references(text: &str) -> Vec<(String, bool)> {
    let is_name = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let mut found = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find('$') {
        rest = &rest[start + 1..];
        if let Some(after) = rest.strip_prefix('$') {
            rest = after;
        } else if let Some(braced) = rest.strip_prefix('{') {
            let end = braced.find('}').unwrap_or(braced.len());
            let inner = &braced[..end];
            let name_end = inner.find(|c| !is_name(c)).unwrap_or(inner.len());
            let modifier = &inner[name_end..];
            found.push((
                inner[..name_end].to_owned(),
                modifier.starts_with(":-") || modifier.starts_with('-'),
            ));
            rest = &braced[end..];
        } else {
            let name_end = rest.find(|c| !is_name(c)).unwrap_or(rest.len());
            if name_end > 0 {
                found.push((rest[..name_end].to_owned(), false));
            }
            rest = &rest[name_end..];
        }
    }
    found
}

fn read(path: &Path) -> anyhow::Result<String> {
    std::fs::read_to_string(path).with_context(|| format!("cannot read {}", path.display()))
}

fn parse<'input>(path: &Path, text: &'input str) -> anyhow::Result<Vec<MarkedYaml<'input>>> {
    MarkedYaml::load_from_str(text).with_context(|| format!("cannot parse {}", path.display()))
}

/// `path` relative to the stack folder, without the `./` steps of the files that led to it.
fn display(root: &Path, path: &Path) -> String {
    let path: PathBuf = path.components().collect();
    path.strip_prefix(root)
        .unwrap_or(&path)
        .display()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/mini-stack")
    }

    fn entry(service: &str, section: &str, key: Option<&str>) -> Entry {
        entries(&fixture(), service, &Value::Null)
            .unwrap()
            .into_iter()
            .find(|entry| entry.section == section && entry.key.as_deref() == key)
            .unwrap_or_else(|| panic!("no {section} {key:?} in {service}"))
    }

    /// File, line and alias line of each definition, by increasing priority.
    fn places(entry: &Entry) -> Vec<(&str, u32, Option<u32>)> {
        entry
            .origins
            .iter()
            .map(|origin| (origin.file.as_str(), origin.line, origin.via_line))
            .collect()
    }

    #[test]
    fn environment_overrides_env_file_and_override_file_comes_last() {
        let entry = entry("api", "environment", Some("APP_DEBUG"));
        assert_eq!(
            places(&entry),
            [
                ("envs/api.env", 3, None),
                ("compose.override.yaml", 16, None)
            ]
        );
    }

    #[test]
    fn extends_brings_the_parent_as_written_in_its_file() {
        let name = entry("worker", "environment", Some("APP_NAME"));
        assert_eq!(
            places(&name),
            [("docker/api.yaml", 10, None), ("docker/api.yaml", 27, None)]
        );
        // The override of `api` is not part of what `worker` extends.
        let debug = entry("worker", "environment", Some("APP_DEBUG"));
        assert_eq!(places(&debug), [("envs/api.env", 3, None)]);
    }

    #[test]
    fn reset_drops_what_came_before() {
        let labels = entry("worker", "labels", None);
        assert_eq!(places(&labels), [("docker/api.yaml", 25, None)]);
        assert!(labels.origins[0].reset);
        let entries = entries(&fixture(), "worker", &Value::Null).unwrap();
        assert!(
            !entries
                .iter()
                .any(|entry| entry.section == "labels" && entry.key.is_some())
        );
    }

    #[test]
    fn alias_points_to_the_anchor_and_to_where_it_is_used() {
        let deploy = entry("front", "deploy", None);
        assert_eq!(places(&deploy), [("compose.override.yaml", 2, Some(9))]);
    }

    #[test]
    fn merge_key_points_to_the_anchor_and_to_the_merge() {
        let restart = entry("redis", "restart", None);
        assert_eq!(places(&restart), [("compose.override.yaml", 6, Some(12))]);
    }

    #[test]
    fn interpolated_variables_come_from_the_include_env_file_or_their_default() {
        let rule = entry("api", "labels", Some("traefik.http.routers.api.rule"));
        let variable = &rule.origins[0].variables[0];
        assert_eq!(variable.name, "APP_HOST");
        assert!(
            matches!(&variable.source, VariableSource::File { file, line: 2 } if file == ".env")
        );

        let image = entry("redis", "image", None);
        let variable = &image.origins[0].variables[0];
        assert_eq!(variable.name, "REDIS_VERSION");
        assert!(matches!(variable.source, VariableSource::Default));
    }

    #[test]
    fn env_file_paths_resolve_from_the_include_project_directory() {
        entry("api", "env_file", Some("envs/api.env"));
        entry("api", "env_file", Some("envs/api.local.env"));
    }

    #[test]
    fn secret_names_are_flagged() {
        assert!(entry("mysql", "environment", Some("MYSQL_PASSWORD")).secret);
        assert!(!entry("mysql", "environment", Some("MYSQL_DATABASE")).secret);
    }

    #[test]
    fn references_skip_escapes_and_spot_defaults() {
        assert_eq!(
            references("$$NOT ${A:-x} $B ${C?required} ${D-y}"),
            [
                ("A".to_owned(), true),
                ("B".to_owned(), false),
                ("C".to_owned(), false),
                ("D".to_owned(), true),
            ]
        );
    }
}
