use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Serialize, TS)]
#[ts(export)]
pub struct Stack {
    pub name: String,
    pub services: Vec<Service>,
}

#[derive(Serialize, TS)]
#[ts(export)]
pub struct Service {
    pub name: String,
    pub image: Option<String>,
    /// Build context, relative to the stack folder when it lies inside.
    pub build: Option<String>,
    pub depends_on: Vec<Dependency>,
    pub networks: Vec<String>,
    pub volumes: Vec<Mount>,
    pub labels: BTreeMap<String, String>,
    /// Empty when the service runs without any profile.
    pub profiles: Vec<String>,
    /// `Some(0)` is how a stack turns a service off, in its override file.
    pub replicas: Option<u32>,
    /// What it runs, as a Simple Icons slug: `nextdotjs`, `symfony`, `redis`…
    pub tech: Option<String>,
}

#[derive(Serialize, TS)]
#[ts(export)]
pub struct Dependency {
    pub service: String,
    pub condition: Condition,
}

#[derive(Deserialize, Serialize, TS)]
#[ts(export)]
pub enum Condition {
    #[serde(rename = "service_started")]
    Started,
    #[serde(rename = "service_healthy")]
    Healthy,
    #[serde(rename = "service_completed_successfully")]
    CompletedSuccessfully,
}

#[derive(Deserialize, Serialize, TS)]
#[ts(export)]
pub struct Mount {
    /// bind, volume, tmpfs…
    #[serde(rename = "type")]
    pub kind: String,
    /// Absent for an anonymous volume or a tmpfs.
    pub source: Option<String>,
    pub target: String,
}

#[derive(Serialize, TS)]
#[ts(export)]
pub struct ServiceDetail {
    pub name: String,
    pub entries: Vec<Entry>,
}

/// One value of a service and the definitions it comes from.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct Entry {
    /// `image`, `build`… or the section holding `key`: `environment`, `labels`, `depends_on`,
    /// `networks`, `volumes`, `env_file`.
    pub section: String,
    pub key: Option<String>,
    /// As Docker Compose resolves it; `None` once reset or not part of the resolved service.
    pub value: Option<String>,
    pub secret: bool,
    /// By increasing priority: the last one gives the value.
    pub origins: Vec<Origin>,
}

#[derive(Serialize, TS)]
#[ts(export)]
pub struct Origin {
    /// Relative to the stack folder.
    pub file: String,
    pub line: u32,
    /// Line of the alias or merge key that brought this definition in, when it comes from an anchor.
    pub via_line: Option<u32>,
    /// The value as written, before interpolation.
    pub raw: Option<String>,
    /// `!reset`: drops what earlier files defined.
    pub reset: bool,
    pub variables: Vec<Variable>,
}

#[derive(Serialize, TS)]
#[ts(export)]
pub struct Variable {
    pub name: String,
    pub source: VariableSource,
}

#[derive(Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum VariableSource {
    /// The environment sonar runs in, which wins over every file.
    Shell,
    File {
        file: String,
        line: u32,
    },
    /// The default written in `${VAR:-default}`.
    Default,
    Unset,
}
