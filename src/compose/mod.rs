mod dotenv;
mod files;
mod model;
mod origins;
mod tech;
mod yaml;

use std::{
    collections::{BTreeMap, HashMap},
    path::Path,
};

use anyhow::{Context, bail};
use serde::Deserialize;
use tokio::process::Command;

use model::{Condition, Dependency, Mount, Service};
pub use model::{ServiceDetail, Stack};

/// Reads the stack of `root` as Docker Compose resolves it, every profile included.
pub async fn load(root: &Path) -> anyhow::Result<Stack> {
    let project: Project = serde_json::from_value(config(root).await?)
        .context("unexpected output from docker compose config")?;
    Ok(project.into_stack(root))
}

/// The values of service `name` with the files they come from, `None` when the stack has no such
/// service.
pub async fn load_service(root: &Path, name: &str) -> anyhow::Result<Option<ServiceDetail>> {
    let config = config(root).await?;
    let Some(resolved) = config
        .get("services")
        .and_then(|services| services.get(name))
    else {
        return Ok(None);
    };
    Ok(Some(ServiceDetail {
        name: name.to_owned(),
        entries: origins::entries(root, name, resolved)?,
    }))
}

async fn config(root: &Path) -> anyhow::Result<serde_json::Value> {
    let output = Command::new("docker")
        .args(["compose", "--profile", "*", "config", "--format", "json"])
        .current_dir(root)
        .output()
        .await
        .context("cannot run docker compose")?;
    if !output.status.success() {
        bail!(
            "docker compose config failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    serde_json::from_slice(&output.stdout).context("unexpected output from docker compose config")
}

// The output of `docker compose config --format json`, reduced to what sonar shows. Optional fields may
// come as an explicit null, hence `Option` rather than `#[serde(default)]`.

#[derive(Deserialize)]
struct Project {
    name: String,
    services: Option<BTreeMap<String, ProjectService>>,
}

#[derive(Deserialize)]
struct ProjectService {
    image: Option<String>,
    build: Option<Build>,
    depends_on: Option<BTreeMap<String, ProjectDependency>>,
    networks: Option<BTreeMap<String, serde_json::Value>>,
    volumes: Option<Vec<Mount>>,
    labels: Option<BTreeMap<String, String>>,
    profiles: Option<Vec<String>>,
    deploy: Option<Deploy>,
}

#[derive(Deserialize)]
struct ProjectDependency {
    condition: Condition,
}

#[derive(Deserialize)]
struct Build {
    context: Option<String>,
    dockerfile: Option<String>,
}

#[derive(Deserialize)]
struct Deploy {
    replicas: Option<u32>,
}

impl Project {
    fn into_stack(self, root: &Path) -> Stack {
        let mut services = self
            .services
            .unwrap_or_default()
            .into_iter()
            .map(|(name, service)| Service {
                tech: tech::detect(
                    &name,
                    service.image.as_deref(),
                    service
                        .build
                        .as_ref()
                        .and_then(|build| {
                            Some(tech::Build {
                                context: Path::new(build.context.as_deref()?),
                                dockerfile: build.dockerfile.as_deref(),
                            })
                        })
                        .as_ref(),
                )
                .map(str::to_owned),
                name,
                image: service.image,
                build: service.build.and_then(|build| build.context).map(
                    |context| match Path::new(&context).strip_prefix(root) {
                        Ok(relative) => relative.display().to_string(),
                        Err(_) => context,
                    },
                ),
                depends_on: service
                    .depends_on
                    .unwrap_or_default()
                    .into_iter()
                    .map(|(service, dependency)| Dependency {
                        service,
                        condition: dependency.condition,
                    })
                    .collect(),
                networks: service.networks.unwrap_or_default().into_keys().collect(),
                volumes: service.volumes.unwrap_or_default(),
                labels: service.labels.unwrap_or_default(),
                profiles: service.profiles.unwrap_or_default(),
                replicas: service.deploy.and_then(|deploy| deploy.replicas),
            })
            .collect::<Vec<_>>();
        // A service may run an image another one builds: it runs what that one does.
        let built: HashMap<String, Option<String>> = services
            .iter()
            .filter(|service| service.build.is_some())
            .filter_map(|service| Some((service.image.clone()?, service.tech.clone())))
            .collect();
        for service in &mut services {
            if service.build.is_none()
                && let Some(tech) = service.image.as_ref().and_then(|image| built.get(image))
            {
                service.tech.clone_from(tech);
            }
        }
        Stack {
            name: self.name,
            services,
        }
    }
}
