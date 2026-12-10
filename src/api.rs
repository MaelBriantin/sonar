use std::{path::Path, sync::Arc};

use axum::{
    Json, Router,
    extract::{Path as UrlPath, State},
    http::StatusCode,
    routing::get,
};
use serde::Serialize;
use ts_rs::TS;

use crate::compose::{self, ServiceDetail, Stack};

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
