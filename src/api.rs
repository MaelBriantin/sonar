use std::{path::Path, sync::Arc};

use axum::{
    Json, Router,
    extract::{Path as UrlPath, State},
    http::StatusCode,
    response::sse::{Event, KeepAlive, Sse},
    routing::get,
};
use futures_util::{Stream, StreamExt};
use serde::Serialize;
use ts_rs::TS;

use crate::{
    compose::{self, ServiceDetail, Stack},
    flows, live,
};

#[derive(Serialize, TS)]
#[ts(export)]
struct Info {
    root: String,
}

pub fn router(root: Arc<Path>) -> Router {
    Router::new()
        .route("/api/info", get(info))
        .route("/api/stack", get(stack))
        .route("/api/services/{name}", get(service))
        .route("/api/live", get(feed))
        .route("/api/flows", get(traffic))
        .with_state(root)
}

async fn info(State(root): State<Arc<Path>>) -> Json<Info> {
    Json(Info {
        root: root.display().to_string(),
    })
}

async fn stack(State(root): State<Arc<Path>>) -> Result<Json<Stack>, (StatusCode, String)> {
    compose::load(&root)
        .await
        .map(Json)
        .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}")))
}

/// What the containers of the stack are doing, as server-sent events: one `Live` message each.
async fn feed(
    State(root): State<Arc<Path>>,
) -> Result<Sse<impl Stream<Item = Result<Event, axum::Error>>>, (StatusCode, String)> {
    let stack = compose::load(&root)
        .await
        .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}")))?;
    let events = live::feed(stack.name).map(|live| Event::default().json_data(live));
    Ok(Sse::new(events).keep_alive(KeepAlive::default()))
}

/// The traffic between the services of the stack, as server-sent events: one `Flows` message
/// a second.
async fn traffic(
    State(root): State<Arc<Path>>,
) -> Result<Sse<impl Stream<Item = Result<Event, axum::Error>>>, (StatusCode, String)> {
    let stack = compose::load(&root)
        .await
        .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}")))?;
    let events = flows::feed(stack.name).map(|flows| Event::default().json_data(flows));
    Ok(Sse::new(events).keep_alive(KeepAlive::default()))
}

async fn service(
    State(root): State<Arc<Path>>,
    UrlPath(name): UrlPath<String>,
) -> Result<Json<ServiceDetail>, (StatusCode, String)> {
    match compose::load_service(&root, &name).await {
        Ok(Some(detail)) => Ok(Json(detail)),
        Ok(None) => Err((
            StatusCode::NOT_FOUND,
            format!("no service {name} in the stack"),
        )),
        Err(error) => Err((StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}"))),
    }
}
