//! The traffic between the services of the stack, as the kernel counts it: every TCP connection
//! between two of its containers, the shortest included, with the bytes it carried each way.
//!
//! The kernel of the Docker machine tracks each connection that crosses its bridges (conntrack),
//! and keeps it for a while once closed. A probe container, on the network of that machine, lists
//! them every second: what each one carried since the last listing is what went over the link
//! between the services at its two ends.

use std::{
    collections::{BTreeMap, HashMap},
    time::Duration,
};

use bollard::{
    Docker, body_full,
    container::LogOutput,
    exec::StartExecResults,
    models::{ContainerCreateBody, ExecConfig, HostConfig},
    query_parameters::{
        BuildImageOptions, InspectImageOptions, ListContainersOptions, RemoveContainerOptions,
    },
};
use futures_util::{Stream, StreamExt};
use serde::Serialize;
use tokio::sync::mpsc;
use ts_rs::TS;

use crate::live::{PROJECT_LABEL, SERVICE_LABEL};

/// The image of the probe, built by sonar from its Dockerfile: a new Dockerfile takes a new tag.
const PROBE_IMAGE: &str = "sonar-probe:1";
const PROBE_DOCKERFILE: &[u8] = include_bytes!("../probe/Dockerfile");
/// Marks the probes of sonar among the containers.
const PROBE_LABEL: &str = "sonar.probe";
/// The probe turns on the counting of bytes, off by default, then waits for sonar, which touches
/// its file at each listing. Should sonar go without removing it, the probe ends on its own soon
/// after, and Docker removes it.
const PROBE_SCRIPT: &str = "echo 1 > /proc/sys/net/netfilter/nf_conntrack_acct \
    && touch /tmp/alive \
    && while [ $(( $(date +%s) - $(date -r /tmp/alive +%s) )) -lt 10 ]; do sleep 1; done";
const LISTING: &str = "touch /tmp/alive && conntrack -L -p tcp 2>/dev/null";
const TICK: Duration = Duration::from_secs(1);

/// One message of the traffic feed.
#[derive(Serialize, TS, Debug, PartialEq)]
#[ts(export)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Flows {
    /// What went between services over the last second: links without any traffic are left out.
    Traffic { links: Vec<Flow> },
    /// Docker could not be reached, or the probe could not run.
    Unavailable { reason: String },
}

/// The traffic between two services over the last second, through the connections one opened to
/// the other.
#[derive(Serialize, TS, Debug, PartialEq, Eq, Clone, Default)]
#[ts(export)]
pub struct Flow {
    /// The service that opened the connections.
    pub from: String,
    /// The service it opened them to.
    pub to: String,
    /// Bytes from `from` to `to`.
    pub sent: u32,
    /// Bytes from `to` back to `from`.
    pub received: u32,
    /// Connections opened.
    pub opened: u32,
}

/// The addresses and ports at both ends of a connection.
type Key = (String, String, String, String);

/// A TCP connection as conntrack lists it: who opened it to whom, and the bytes it carried so far.
#[derive(Debug, PartialEq, Eq, Clone)]
struct Connection {
    /// Tells it apart from the others.
    key: Key,
    from: String,
    to: String,
    sent: u64,
    received: u64,
}

/// The traffic feed of Compose project `project`, until the receiver goes away. Docker out of
/// reach ends it after saying so: the browser then connects again on its own a little later.
pub fn feed(project: String) -> impl Stream<Item = Flows> {
    let (sender, receiver) = mpsc::channel(8);
    tokio::spawn(async move {
        let Ok(docker) = Docker::connect_with_local_defaults() else {
            let reason = "Docker cannot be reached".to_owned();
            let _ = sender.send(Flows::Unavailable { reason }).await;
            return;
        };
        let probe = match start_probe(&docker).await {
            Ok(probe) => probe,
            Err(error) => {
                let reason = format!("{error:#}");
                let _ = sender.send(Flows::Unavailable { reason }).await;
                return;
            }
        };
        let result = follow(&docker, &probe, &project, &sender).await;
        // Removing it right away: it would otherwise end on its own only a few seconds later.
        let _ = docker
            .remove_container(
                &probe,
                Some(RemoveContainerOptions {
                    force: true,
                    ..Default::default()
                }),
            )
            .await;
        if let Err(error) = result {
            let reason = format!("{error:#}");
            let _ = sender.send(Flows::Unavailable { reason }).await;
        }
    });
    futures_util::stream::unfold(receiver, |mut receiver| async move {
        receiver.recv().await.map(|flows| (flows, receiver))
    })
}

async fn follow(
    docker: &Docker,
    probe: &str,
    project: &str,
    sender: &mpsc::Sender<Flows>,
) -> anyhow::Result<()> {
    let mut ticks = tokio::time::interval(TICK);
    // The first listing only tells what the connections carried before: it sets where to count from.
    let mut seen: Option<HashMap<Key, (u64, u64)>> = None;
    loop {
        ticks.tick().await;
        let services = addresses(docker, project).await?;
        let connections = conntrack(docker, probe).await?;
        let Some(before) = &seen else {
            seen = Some(counted(&connections));
            continue;
        };
        let links = tally(before, &connections, &services);
        seen = Some(counted(&connections));
        if sender.send(Flows::Traffic { links }).await.is_err() {
            return Ok(());
        }
    }
}

/// What each connection had carried, each way, by connection.
fn counted(connections: &[Connection]) -> HashMap<Key, (u64, u64)> {
    connections
        .iter()
        .map(|connection| {
            (
                connection.key.clone(),
                (connection.sent, connection.received),
            )
        })
        .collect()
}

/// What went between services since listing `before`: a connection new since then counts whole,
/// and as opened. Connections with an end outside the stack are left out.
fn tally(
    before: &HashMap<Key, (u64, u64)>,
    connections: &[Connection],
    services: &HashMap<String, String>,
) -> Vec<Flow> {
    let mut links: BTreeMap<(String, String), Flow> = BTreeMap::new();
    for connection in connections {
        let (Some(from), Some(to)) = (services.get(&connection.from), services.get(&connection.to))
        else {
            continue;
        };
        let earlier = before.get(&connection.key);
        // Counters going back belong to another connection between the same ends.
        let since = |now: u64, then: u64| if now >= then { now - then } else { now };
        let (sent, received) = earlier.map_or((connection.sent, connection.received), |&(s, r)| {
            (since(connection.sent, s), since(connection.received, r))
        });
        let link = links
            .entry((from.clone(), to.clone()))
            .or_insert_with(|| Flow {
                from: from.clone(),
                to: to.clone(),
                ..Flow::default()
            });
        link.sent = link.sent.saturating_add(narrow(sent));
        link.received = link.received.saturating_add(narrow(received));
        link.opened += u32::from(earlier.is_none());
    }
    links
        .into_values()
        .filter(|link| link.sent > 0 || link.received > 0 || link.opened > 0)
        .collect()
}

fn narrow(bytes: u64) -> u32 {
    u32::try_from(bytes).unwrap_or(u32::MAX)
}

/// A line of `conntrack -L`: the first `src`, `dst`, `sport`, `dport` and `bytes` describe the way
/// out, from the end that opened the connection; the second `bytes`, the way back. Without byte
/// counts, as for a connection opened before they were turned on, it carried nothing so far.
fn parse(line: &str) -> Option<Connection> {
    let mut fields: HashMap<&str, Vec<&str>> = HashMap::new();
    for (name, value) in line
        .split_whitespace()
        .filter_map(|token| token.split_once('='))
    {
        fields.entry(name).or_default().push(value);
    }
    let first = |name: &str| fields.get(name).and_then(|values| values.first()).copied();
    let (from, to) = (first("src")?, first("dst")?);
    let bytes = fields.get("bytes");
    let count = |at: usize| {
        bytes
            .and_then(|values| values.get(at))
            .and_then(|value| value.parse().ok())
            .unwrap_or(0)
    };
    Some(Connection {
        key: (
            from.to_owned(),
            first("sport")?.to_owned(),
            to.to_owned(),
            first("dport")?.to_owned(),
        ),
        from: from.to_owned(),
        to: to.to_owned(),
        sent: count(0),
        received: count(1),
    })
}

/// The service of each address of the running containers of `project`.
async fn addresses(docker: &Docker, project: &str) -> anyhow::Result<HashMap<String, String>> {
    let summaries = docker
        .list_containers(Some(ListContainersOptions {
            filters: Some(HashMap::from([(
                "label".to_owned(),
                vec![format!("{PROJECT_LABEL}={project}")],
            )])),
            ..Default::default()
        }))
        .await?;
    let mut services = HashMap::new();
    for summary in summaries {
        let Some(service) = summary
            .labels
            .and_then(|mut labels| labels.remove(SERVICE_LABEL))
        else {
            continue;
        };
        let networks = summary
            .network_settings
            .and_then(|settings| settings.networks)
            .unwrap_or_default();
        for network in networks.into_values() {
            if let Some(address) = network.ip_address.filter(|address| !address.is_empty()) {
                services.insert(address, service.clone());
            }
        }
    }
    Ok(services)
}

/// The TCP connections the kernel of the Docker machine tracks, through the probe.
async fn conntrack(docker: &Docker, probe: &str) -> anyhow::Result<Vec<Connection>> {
    let exec = docker
        .create_exec(
            probe,
            ExecConfig {
                cmd: Some(vec!["sh".into(), "-c".into(), LISTING.into()]),
                attach_stdout: Some(true),
                ..Default::default()
            },
        )
        .await?;
    let StartExecResults::Attached { mut output, .. } = docker.start_exec(&exec.id, None).await?
    else {
        anyhow::bail!("the probe gave no listing");
    };
    let mut listing = Vec::new();
    while let Some(chunk) = output.next().await {
        if let LogOutput::StdOut { message } = chunk? {
            listing.extend_from_slice(&message);
        }
    }
    Ok(String::from_utf8_lossy(&listing)
        .lines()
        .filter_map(parse)
        .collect())
}

/// Starts a probe, building its image first when Docker does not have it: privileged and on the
/// network of the Docker machine, the only way to see the connections of all the containers.
async fn start_probe(docker: &Docker) -> anyhow::Result<String> {
    if docker
        .inspect_image(PROBE_IMAGE, None::<InspectImageOptions>)
        .await
        .is_err()
    {
        build_probe(docker).await?;
    }
    let probe = docker
        .create_container(
            None,
            ContainerCreateBody {
                image: Some(PROBE_IMAGE.to_owned()),
                cmd: Some(vec!["sh".into(), "-c".into(), PROBE_SCRIPT.into()]),
                labels: Some(HashMap::from([(PROBE_LABEL.to_owned(), "true".to_owned())])),
                host_config: Some(HostConfig {
                    privileged: Some(true),
                    network_mode: Some("host".to_owned()),
                    auto_remove: Some(true),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )
        .await?
        .id;
    docker.start_container(&probe, None).await?;
    Ok(probe)
}

async fn build_probe(docker: &Docker) -> anyhow::Result<()> {
    let mut context = tar::Builder::new(Vec::new());
    let mut header = tar::Header::new_gnu();
    header.set_size(PROBE_DOCKERFILE.len() as u64);
    header.set_mode(0o644);
    header.set_cksum();
    context.append_data(&mut header, "Dockerfile", PROBE_DOCKERFILE)?;
    let context = context.into_inner()?;
    let mut build = docker.build_image(
        BuildImageOptions {
            dockerfile: "Dockerfile".to_owned(),
            t: Some(PROBE_IMAGE.to_owned()),
            rm: true,
            ..Default::default()
        },
        None,
        Some(body_full(context.into())),
    );
    while let Some(info) = build.next().await {
        if let Some(error) = info?.error_detail.and_then(|detail| detail.message) {
            anyhow::bail!("cannot build the probe: {error}");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const OPEN: &str = "tcp      6 431999 ESTABLISHED src=10.0.0.3 dst=10.0.0.2 sport=50160 \
        dport=8080 packets=8 bytes=499 src=10.0.0.2 dst=10.0.0.3 sport=8080 dport=50160 \
        packets=6 bytes=20446 [ASSURED] mark=0 use=1";

    fn connection(from: &str, sport: &str, to: &str, sent: u64, received: u64) -> Connection {
        Connection {
            key: (from.into(), sport.into(), to.into(), "8080".into()),
            from: from.into(),
            to: to.into(),
            sent,
            received,
        }
    }

    fn stack() -> HashMap<String, String> {
        HashMap::from([
            ("10.0.0.2".into(), "server".into()),
            ("10.0.0.3".into(), "client".into()),
            ("10.0.0.4".into(), "keeper".into()),
        ])
    }

    #[test]
    fn reads_both_ways_of_a_connection() {
        assert_eq!(
            parse(OPEN),
            Some(connection("10.0.0.3", "50160", "10.0.0.2", 499, 20446))
        );
    }

    #[test]
    fn a_connection_without_byte_counts_carried_nothing_so_far() {
        let line = "tcp 6 117 TIME_WAIT src=10.0.0.3 dst=10.0.0.2 sport=50160 dport=8080 \
            src=10.0.0.2 dst=10.0.0.3 sport=8080 dport=50160 [ASSURED] mark=0 use=1";
        assert_eq!(
            parse(line),
            Some(connection("10.0.0.3", "50160", "10.0.0.2", 0, 0))
        );
    }

    #[test]
    fn skips_what_is_not_a_connection() {
        assert_eq!(
            parse("conntrack v1.4.8 (conntrack-tools): 12 flow entries have been shown."),
            None
        );
    }

    #[test]
    fn a_new_connection_counts_whole_and_as_opened() {
        let now = [connection("10.0.0.3", "1", "10.0.0.2", 500, 20000)];
        assert_eq!(
            tally(&HashMap::new(), &now, &stack()),
            vec![Flow {
                from: "client".into(),
                to: "server".into(),
                sent: 500,
                received: 20000,
                opened: 1,
            }]
        );
    }

    #[test]
    fn a_known_connection_counts_what_it_carried_since() {
        let before = counted(&[connection("10.0.0.3", "1", "10.0.0.2", 500, 20000)]);
        let now = [connection("10.0.0.3", "1", "10.0.0.2", 700, 50000)];
        let links = tally(&before, &now, &stack());
        assert_eq!(
            (links[0].sent, links[0].received, links[0].opened),
            (200, 30000, 0)
        );
    }

    #[test]
    fn a_quiet_connection_leaves_no_link() {
        let quiet = [connection("10.0.0.3", "1", "10.0.0.2", 500, 20000)];
        assert_eq!(tally(&counted(&quiet), &quiet, &stack()), vec![]);
    }

    #[test]
    fn connections_between_the_same_services_add_up() {
        let now = [
            connection("10.0.0.3", "1", "10.0.0.2", 100, 1000),
            connection("10.0.0.3", "2", "10.0.0.2", 50, 500),
            connection("10.0.0.4", "3", "10.0.0.2", 10, 20),
        ];
        let links = tally(&HashMap::new(), &now, &stack());
        let link = |from: &str| links.iter().find(|link| link.from == from).cloned();
        assert_eq!(
            link("client").map(|link| (link.sent, link.received, link.opened)),
            Some((150, 1500, 2))
        );
        assert_eq!(
            link("keeper").map(|link| (link.sent, link.received, link.opened)),
            Some((10, 20, 1))
        );
    }

    #[test]
    fn leaves_out_connections_with_an_end_outside_the_stack() {
        let now = [connection("10.0.0.3", "1", "1.1.1.1", 100, 1000)];
        assert_eq!(tally(&HashMap::new(), &now, &stack()), vec![]);
    }

    #[test]
    fn counters_going_back_start_another_count() {
        let before = counted(&[connection("10.0.0.3", "1", "10.0.0.2", 900, 9000)]);
        let now = [connection("10.0.0.3", "1", "10.0.0.2", 100, 1000)];
        let links = tally(&before, &now, &stack());
        assert_eq!((links[0].sent, links[0].received), (100, 1000));
    }
}
