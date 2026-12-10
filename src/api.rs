use std::{path::Path, sync::Arc};

use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use serde::Serialize;
use ts_rs::TS;

use crate::compose::{self, Stack};

#[derive(Serialize, TS)]
#[ts(export)]
struct Info {
    root: String,
}

pub fn router(root: Arc<Path>) -> Router {
    Router::new()
        .route("/api/info", get(info))
        .route("/api/stack", get(stack))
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
