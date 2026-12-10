use std::path::{Path, PathBuf};

use anyhow::{Context, bail};
use saphyr::{LoadableYamlNode, MarkedYaml};

use super::{dotenv, yaml};

/// Names Docker Compose looks for when no file is given, by priority.
const FILE_NAMES: [&str; 4] = [
    "compose.yaml",
    "compose.yml",
    "docker-compose.yaml",
    "docker-compose.yml",
];
const OVERRIDE_NAMES: [&str; 4] = [
    "compose.override.yaml",
    "compose.override.yml",
    "docker-compose.override.yaml",
    "docker-compose.override.yml",
];

/// A Compose file, in the order Docker Compose merges it into the project.
pub struct Document {
    pub path: PathBuf,
    /// Folder the relative paths of the file resolve from.
    pub project_dir: PathBuf,
    /// Env files its `${VAR}` are interpolated from, by increasing priority.
    pub env_files: Vec<PathBuf>,
}

/// Lists the Compose files of the project in `root`, each `include` before the file that includes it.
pub fn documents(root: &Path) -> anyhow::Result<Vec<Document>> {
    let root_env = root.join(".env");
    let mut documents = Vec::new();
    for path in project_files(root, &root_env)? {
        push_with_includes(
            &path,
            root,
            std::slice::from_ref(&root_env),
            &mut documents,
            0,
        )?;
    }
    Ok(documents)
}

fn project_files(root: &Path, root_env: &Path) -> anyhow::Result<Vec<PathBuf>> {
    let compose_file = std::env::var("COMPOSE_FILE").ok().or_else(|| {
        dotenv::read(root_env)
            .into_iter()
            .rfind(|variable| variable.name == "COMPOSE_FILE")
            .map(|variable| variable.value)
    });
    if let Some(compose_file) = compose_file {
        let separator = std::env::var("COMPOSE_PATH_SEPARATOR").unwrap_or_else(|_| ":".into());
        return Ok(compose_file
            .split(separator.as_str())
            .filter(|path| !path.is_empty())
            .map(|path| root.join(path))
            .collect());
    }

    let first_existing = |names: &[&str]| {
        names
            .iter()
            .map(|name| root.join(name))
            .find(|path| path.is_file())
    };
    let Some(base) = first_existing(&FILE_NAMES) else {
        bail!("no Compose file in {}", root.display());
    };
    Ok([Some(base), first_existing(&OVERRIDE_NAMES)]
        .into_iter()
        .flatten()
        .collect())
}

fn push_with_includes(
    path: &Path,
    project_dir: &Path,
    env_files: &[PathBuf],
    documents: &mut Vec<Document>,
    depth: usize,
) -> anyhow::Result<()> {
    if depth > 16 {
        bail!("includes nested too deep at {}", path.display());
    }
    let text =
        std::fs::read_to_string(path).with_context(|| format!("cannot read {}", path.display()))?;
    let docs = MarkedYaml::load_from_str(&text)
        .with_context(|| format!("cannot parse {}", path.display()))?;
    let base_dir = path.parent().unwrap_or(project_dir);

    let includes = docs
        .first()
        .and_then(|doc| doc.data.as_mapping_get("include"));
    for include in includes.map_or_default(yaml::items) {
        let (paths, include_dir, include_env) = if let Some(path) = yaml::as_str(include) {
            (vec![path.to_owned()], None, None)
        } else {
            let field = |name| include.data.as_mapping_get(name);
            (
                field("path").map_or_default(yaml::strings),
                field("project_directory").and_then(yaml::as_str),
                field("env_file").map(yaml::strings),
            )
        };
        let paths: Vec<PathBuf> = paths.iter().map(|path| base_dir.join(path)).collect();
        let Some(first) = paths.first() else { continue };
        let include_dir = match include_dir {
            Some(dir) => base_dir.join(dir),
            None => first.parent().unwrap_or(base_dir).to_path_buf(),
        };
        let include_env: Vec<PathBuf> = match include_env {
            Some(files) => files.iter().map(|file| base_dir.join(file)).collect(),
            None => vec![include_dir.join(".env")],
        };
        for included in &paths {
            push_with_includes(included, &include_dir, &include_env, documents, depth + 1)?;
        }
    }

    documents.push(Document {
        path: path.to_path_buf(),
        project_dir: project_dir.to_path_buf(),
        env_files: env_files.to_vec(),
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn includes_come_before_the_file_that_includes_them() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/mini-stack");
        let order: Vec<String> = documents(&root)
            .unwrap()
            .iter()
            .map(|document| {
                let path: PathBuf = document.path.components().collect();
                path.strip_prefix(&root).unwrap().display().to_string()
            })
            .collect();
        assert_eq!(
            order,
            [
                "docker/traefik.yaml",
                "docker/mysql.yaml",
                "docker/redis.yaml",
                "docker/api.yaml",
                "docker/front.yaml",
                "compose.yaml",
                "compose.override.yaml",
            ]
        );
    }
}
