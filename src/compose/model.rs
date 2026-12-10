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
    pub depends_on: Vec<Dependency>,
    pub networks: Vec<String>,
    pub volumes: Vec<Mount>,
    pub labels: BTreeMap<String, String>,
    /// Empty when the service runs without any profile.
    pub profiles: Vec<String>,
    /// `Some(0)` is how a stack turns a service off, in its override file.
    pub replicas: Option<u32>,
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
