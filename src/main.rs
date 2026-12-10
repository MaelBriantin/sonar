mod api;
mod compose;
mod flows;
mod live;

use std::{
    net::{Ipv4Addr, SocketAddr},
    path::{Path, PathBuf},
    sync::Arc,
};

use anyhow::Context;
use clap::Parser;

/// Shows a Docker Compose stack as a sonar screen in the browser.
#[derive(Parser)]
#[command(version, about)]
struct Cli {
    /// Folder holding the Compose stack.
    #[arg(default_value = ".")]
    dir: PathBuf,

    /// Port to listen on, on localhost.
    #[arg(long, default_value_t = 7878)]
    port: u16,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();
    let root: Arc<Path> = cli
        .dir
        .canonicalize()
        .with_context(|| format!("cannot open {}", cli.dir.display()))?
        .into();

    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, cli.port));
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .with_context(|| format!("cannot listen on {addr}"))?;
    println!("sonar on http://{addr}");
    axum::serve(listener, api::router(root)).await?;
    Ok(())
}
