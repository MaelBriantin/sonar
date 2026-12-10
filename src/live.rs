//! What the containers of the stack are doing, as Docker reports it: the state of each service
//! first, then each change as it happens.

use std::collections::{BTreeMap, HashMap};

use bollard::{
    Docker,
    models::{ContainerInspectResponse, ContainerStateStatusEnum, HealthStatusEnum},
    query_parameters::{EventsOptions, ListContainersOptions},
};
use futures_util::{Stream, StreamExt};
use serde::Serialize;
use tokio::sync::mpsc;
use ts_rs::TS;

/// The labels Docker Compose puts on the containers it runs.
pub const PROJECT_LABEL: &str = "com.docker.compose.project";
pub const SERVICE_LABEL: &str = "com.docker.compose.service";
/// What Docker gives a time that never came, such as the start of a container never started.
const NO_TIME: &str = "0001-01-01T00:00:00Z";

/// One message of the live feed.
#[derive(Serialize, TS, Debug, PartialEq)]
#[ts(export)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Live {
    /// Every service with containers, as the feed starts.
    Snapshot { services: Vec<ServiceState> },
    /// A service whose containers changed: none left when they were removed.
    Service { state: ServiceState },
    /// Docker could not be reached, or stopped answering.
    Unavailable { reason: String },
}

/// The containers of a service, taken together.
#[derive(Serialize, TS, Debug, PartialEq, Clone)]
#[ts(export)]
pub struct ServiceState {
    pub service: String,
    pub status: Status,
    /// The worst health among its running containers, when they have a health check.
    pub health: Option<Health>,
    pub running: usize,
    pub total: usize,
    /// Since when it has been in this status: started, or stopped. ISO 8601.
    pub since: Option<String>,
    /// How its last container to stop ended, when none is running.
    pub exit_code: Option<i32>,
}

/// From the most telling, which wins when containers of a service differ, to the least.
#[derive(Serialize, TS, Debug, PartialEq, Eq, PartialOrd, Ord, Clone, Copy)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Restarting,
    Running,
    Paused,
    Dead,
    Exited,
    Created,
    /// No container left.
    Removed,
}

/// From the worst, which wins when containers of a service differ, to the best.
#[derive(Serialize, TS, Debug, PartialEq, Eq, PartialOrd, Ord, Clone, Copy)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum Health {
    Unhealthy,
    Starting,
    Healthy,
}

/// A container, as much of it as a service needs.
#[derive(Debug, Clone, PartialEq)]
struct Container {
    status: Status,
    health: Option<Health>,
    started_at: Option<String>,
    finished_at: Option<String>,
    exit_code: Option<i32>,
}

/// The live feed of Compose project `project`, until the receiver goes away. Docker out of reach
/// ends it after saying so: the browser then connects again on its own a little later.
pub fn feed(project: String) -> impl Stream<Item = Live> {
    let (sender, receiver) = mpsc::channel(64);
    tokio::spawn(async move {
        if let Err(error) = follow(&project, &sender).await {
            let reason = format!("{error:#}");
            let _ = sender.send(Live::Unavailable { reason }).await;
        }
    });
    futures_util::stream::unfold(receiver, |mut receiver| async move {
        receiver.recv().await.map(|live| (live, receiver))
    })
}

async fn follow(project: &str, sender: &mpsc::Sender<Live>) -> anyhow::Result<()> {
    let docker = Docker::connect_with_local_defaults()?;
    // Listening first, so that no change slips by between the snapshot and the first event.
    let mut events = docker.events(Some(EventsOptions {
        filters: Some(HashMap::from([
            ("type".to_owned(), vec!["container".to_owned()]),
            (
                "label".to_owned(),
                vec![format!("{PROJECT_LABEL}={project}")],
            ),
        ])),
        ..Default::default()
    }));
    let services = snapshot(&docker, project).await?;
    // One change of a container comes as several events, such as kill, die then stop: only what
    // the service then looks like, if it changed, goes out.
    let mut sent: HashMap<String, ServiceState> = services
        .iter()
        .map(|state| (state.service.clone(), state.clone()))
        .collect();
    if sender.send(Live::Snapshot { services }).await.is_err() {
        return Ok(());
    }
    while let Some(event) = events.next().await {
        let event = event?;
        if !matters(event.action.as_deref().unwrap_or_default()) {
            continue;
        }
        let Some(service) = event
            .actor
            .and_then(|actor| actor.attributes)
            .and_then(|mut attributes| attributes.remove(SERVICE_LABEL))
        else {
            continue;
        };
        let containers = containers(&docker, project, Some(&service)).await?;
        let state = summarize(
            &service,
            &containers.into_values().flatten().collect::<Vec<_>>(),
        );
        if sent.get(&service) == Some(&state) {
            continue;
        }
        sent.insert(service, state.clone());
        if sender.send(Live::Service { state }).await.is_err() {
            return Ok(());
        }
    }
    Ok(())
}

/// Every service of `project` with containers, by name.
async fn snapshot(docker: &Docker, project: &str) -> anyhow::Result<Vec<ServiceState>> {
    Ok(containers(docker, project, None)
        .await?
        .into_iter()
        .map(|(service, containers)| summarize(&service, &containers))
        .collect())
}

/// The containers of `project`, of `service` only when given, by service.
async fn containers(
    docker: &Docker,
    project: &str,
    service: Option<&str>,
) -> anyhow::Result<BTreeMap<String, Vec<Container>>> {
    let mut labels = vec![format!("{PROJECT_LABEL}={project}")];
    labels.extend(service.map(|service| format!("{SERVICE_LABEL}={service}")));
    let summaries = docker
        .list_containers(Some(ListContainersOptions {
            all: true,
            filters: Some(HashMap::from([("label".to_owned(), labels)])),
            ..Default::default()
        }))
        .await?;
    let mut services: BTreeMap<String, Vec<Container>> = BTreeMap::new();
    for summary in summaries {
        let (Some(id), Some(service)) = (
            summary.id,
            summary
                .labels
                .and_then(|mut labels| labels.remove(SERVICE_LABEL)),
        ) else {
            continue;
        };
        // Gone between listing and inspecting: it no longer counts.
        let Ok(inspect) = docker.inspect_container(&id, None).await else {
            continue;
        };
        services
            .entry(service)
            .or_default()
            .push(container(&inspect));
    }
    Ok(services)
}

/// Whether event `action` may change what a container is doing. Health checks run as execs,
/// every few seconds: their own events say nothing, the health status they lead to does.
fn matters(action: &str) -> bool {
    !action.starts_with("exec_")
        && !matches!(
            action,
            "attach" | "detach" | "copy" | "export" | "resize" | "top" | "commit" | "archive-path"
        )
}

fn container(inspect: &ContainerInspectResponse) -> Container {
    let state = inspect.state.clone().unwrap_or_default();
    let status = match state.status {
        Some(ContainerStateStatusEnum::RUNNING) => Status::Running,
        Some(ContainerStateStatusEnum::RESTARTING) => Status::Restarting,
        Some(ContainerStateStatusEnum::PAUSED) => Status::Paused,
        Some(ContainerStateStatusEnum::DEAD) => Status::Dead,
        Some(ContainerStateStatusEnum::CREATED) => Status::Created,
        _ => Status::Exited,
    };
    let health = match state.health.and_then(|health| health.status) {
        Some(HealthStatusEnum::HEALTHY) => Some(Health::Healthy),
        Some(HealthStatusEnum::UNHEALTHY) => Some(Health::Unhealthy),
        Some(HealthStatusEnum::STARTING) => Some(Health::Starting),
        _ => None,
    };
    let time = |time: Option<String>| time.filter(|time| time != NO_TIME && !time.is_empty());
    Container {
        status,
        health,
        started_at: time(state.started_at),
        finished_at: time(state.finished_at),
        exit_code: state.exit_code.and_then(|code| i32::try_from(code).ok()),
    }
}

/// The containers of `service` taken together: the most telling status among them, and since
/// when; the worst health among the running ones.
fn summarize(service: &str, containers: &[Container]) -> ServiceState {
    let status = containers
        .iter()
        .map(|container| container.status)
        .min()
        .unwrap_or(Status::Removed);
    let running: Vec<&Container> = containers
        .iter()
        .filter(|container| container.status == Status::Running)
        .collect();
    let health = running
        .iter()
        .filter_map(|container| container.health)
        .min();
    // Running since the first of them started; stopped since the last of them stopped.
    let last_stopped = containers
        .iter()
        .filter(|container| matches!(container.status, Status::Exited | Status::Dead))
        .max_by(|a, b| a.finished_at.cmp(&b.finished_at));
    let (since, exit_code) = match status {
        Status::Running | Status::Restarting | Status::Paused => (
            containers
                .iter()
                .filter(|container| container.status == status)
                .filter_map(|container| container.started_at.clone())
                .min(),
            None,
        ),
        Status::Exited | Status::Dead => (
            last_stopped.and_then(|container| container.finished_at.clone()),
            last_stopped.and_then(|container| container.exit_code),
        ),
        Status::Created | Status::Removed => (None, None),
    };
    ServiceState {
        service: service.to_owned(),
        status,
        health,
        running: running.len(),
        total: containers.len(),
        since,
        exit_code,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A container as `docker inspect` gives it, with only its state.
    fn inspect(state: &serde_json::Value) -> ContainerInspectResponse {
        serde_json::from_value(serde_json::json!({ "State": state })).unwrap()
    }

    fn running(started_at: &str, health: Option<Health>) -> Container {
        Container {
            status: Status::Running,
            health,
            started_at: Some(started_at.to_owned()),
            finished_at: None,
            exit_code: None,
        }
    }

    fn exited(finished_at: &str, exit_code: i32) -> Container {
        Container {
            status: Status::Exited,
            health: None,
            started_at: Some("2026-12-10T08:00:00Z".to_owned()),
            finished_at: Some(finished_at.to_owned()),
            exit_code: Some(exit_code),
        }
    }

    #[test]
    fn reads_a_running_container_with_its_health() {
        let container = container(&inspect(&serde_json::json!({
            "Status": "running",
            "Running": true,
            "ExitCode": 0,
            "StartedAt": "2026-12-10T09:00:00.123Z",
            "FinishedAt": "0001-01-01T00:00:00Z",
            "Health": { "Status": "starting", "FailingStreak": 0, "Log": [] }
        })));
        assert_eq!(container.status, Status::Running);
        assert_eq!(container.health, Some(Health::Starting));
        assert_eq!(
            container.started_at.as_deref(),
            Some("2026-12-10T09:00:00.123Z")
        );
        assert_eq!(container.finished_at, None);
    }

    #[test]
    fn reads_a_container_that_never_started() {
        let container = container(&inspect(&serde_json::json!({
            "Status": "created",
            "StartedAt": "0001-01-01T00:00:00Z",
            "FinishedAt": "0001-01-01T00:00:00Z"
        })));
        assert_eq!(container.status, Status::Created);
        assert_eq!(container.health, None);
        assert_eq!(container.started_at, None);
    }

    #[test]
    fn counts_running_replicas_and_keeps_the_worst_health() {
        let state = summarize(
            "worker",
            &[
                running("2026-12-10T09:30:00Z", Some(Health::Healthy)),
                running("2026-12-10T09:00:00Z", Some(Health::Unhealthy)),
                exited("2026-12-10T09:45:00Z", 137),
            ],
        );
        assert_eq!(state.status, Status::Running);
        assert_eq!(state.health, Some(Health::Unhealthy));
        assert_eq!((state.running, state.total), (2, 3));
        assert_eq!(state.since.as_deref(), Some("2026-12-10T09:00:00Z"));
        assert_eq!(state.exit_code, None);
    }

    #[test]
    fn a_stopped_service_tells_how_its_last_container_ended() {
        let state = summarize(
            "api",
            &[
                exited("2026-12-10T09:00:00Z", 0),
                exited("2026-12-10T10:00:00Z", 1),
            ],
        );
        assert_eq!(state.status, Status::Exited);
        assert_eq!(state.since.as_deref(), Some("2026-12-10T10:00:00Z"));
        assert_eq!(state.exit_code, Some(1));
        assert_eq!(state.running, 0);
    }

    #[test]
    fn a_restarting_container_wins_over_running_ones() {
        let mut restarting = running("2026-12-10T09:10:00Z", None);
        restarting.status = Status::Restarting;
        let state = summarize(
            "worker",
            &[running("2026-12-10T09:00:00Z", None), restarting],
        );
        assert_eq!(state.status, Status::Restarting);
        assert_eq!(state.since.as_deref(), Some("2026-12-10T09:10:00Z"));
    }

    #[test]
    fn a_service_without_containers_is_removed() {
        let state = summarize("api", &[]);
        assert_eq!(state.status, Status::Removed);
        assert_eq!((state.running, state.total), (0, 0));
        assert_eq!(state.since, None);
    }

    #[test]
    fn ignores_events_that_change_nothing() {
        assert!(matters("start"));
        assert!(matters("die"));
        assert!(matters("health_status: unhealthy"));
        assert!(!matters("exec_start: /bin/sh -c healthcheck"));
        assert!(!matters("exec_die"));
        assert!(!matters("attach"));
    }

    #[test]
    fn writes_the_feed_with_its_kind() {
        let live = Live::Service {
            state: summarize("api", &[]),
        };
        let json = serde_json::to_value(&live).unwrap();
        assert_eq!(json["kind"], "service");
        assert_eq!(json["state"]["status"], "removed");
    }
}
