//! What a service runs, to show its icon. The answers are Simple Icons slugs.

use std::{collections::HashMap, fs, path::Path};

/// Words found in image and service names, by priority (`phpmyadmin` before `php`), with what they
/// stand for. A word matches the start of a name token: `pgadmin` matches `pgadmin4`.
const KEYWORDS: &[(&str, &str)] = &[
    ("phpmyadmin", "phpmyadmin"),
    ("pgadmin", "postgresql"),
    ("postgres", "postgresql"),
    ("mysql", "mysql"),
    ("mariadb", "mariadb"),
    ("mongo", "mongodb"),
    ("redis", "redis"),
    ("rabbitmq", "rabbitmq"),
    ("amqproxy", "rabbitmq"),
    ("kafka", "apachekafka"),
    ("nginx", "nginx"),
    ("traefik", "traefikproxy"),
    ("caddy", "caddy"),
    ("httpd", "apache"),
    ("opensearch", "opensearch"),
    ("elasticsearch", "elasticsearch"),
    ("kibana", "kibana"),
    ("meilisearch", "meilisearch"),
    ("influx", "influxdb"),
    ("clickhouse", "clickhouse"),
    ("neo4j", "neo4j"),
    ("grafana", "grafana"),
    ("prometheus", "prometheus"),
    ("metabase", "metabase"),
    ("temporal", "temporal"),
    ("minio", "minio"),
    ("keycloak", "keycloak"),
    ("sentry", "sentry"),
    ("adminer", "adminer"),
    ("swagger", "swagger"),
    ("puppeteer", "puppeteer"),
    ("node", "nodedotjs"),
    ("deno", "deno"),
    ("php", "php"),
    ("python", "python"),
    ("golang", "go"),
];

/// npm packages that name the framework of a Node service, by priority: Next.js before React.
const NPM_FRAMEWORKS: &[(&str, &str)] = &[
    ("next", "nextdotjs"),
    ("nuxt", "nuxt"),
    ("@nestjs/core", "nestjs"),
    ("@angular/core", "angular"),
    ("astro", "astro"),
    ("svelte", "svelte"),
    ("vue", "vuedotjs"),
    ("react", "react"),
    ("express", "express"),
];

const COMPOSER_FRAMEWORKS: &[(&str, &str)] = &[
    ("symfony/framework-bundle", "symfony"),
    ("laravel/framework", "laravel"),
];

pub struct Build<'a> {
    pub context: &'a Path,
    /// Relative to the context, `Dockerfile` when unset.
    pub dockerfile: Option<&'a str>,
}

/// What service `name` runs. A built service is told by its build folder: the framework of its
/// manifest, else the base image of its Dockerfile, else the language of its manifest. A pulled
/// image is told by its name. The service name comes last, for both.
pub fn detect(name: &str, image: Option<&str>, build: Option<&Build>) -> Option<&'static str> {
    let found = match build {
        Some(build) => from_build(build),
        None => image.and_then(|image| keyword(repository(image))),
    };
    found.or_else(|| keyword(name))
}

fn from_build(build: &Build) -> Option<&'static str> {
    let package = read_json(&build.context.join("package.json"));
    let composer = read_json(&build.context.join("composer.json"));
    let dockerfile =
        fs::read_to_string(build.context.join(build.dockerfile.unwrap_or("Dockerfile")));

    let framework = |manifest: Option<&serde_json::Value>,
                     sections: &[&str],
                     frameworks: &[(&str, &'static str)]| {
        let manifest = manifest?;
        frameworks
            .iter()
            .find(|(package, _)| {
                sections.iter().any(|section| {
                    manifest
                        .get(section)
                        .and_then(|deps| deps.get(package))
                        .is_some()
                })
            })
            .map(|(_, slug)| *slug)
    };

    framework(
        package.as_ref(),
        &["dependencies", "devDependencies"],
        NPM_FRAMEWORKS,
    )
    .or_else(|| framework(composer.as_ref(), &["require"], COMPOSER_FRAMEWORKS))
    .or_else(|| {
        let base = base_image(&dockerfile.ok()?)?;
        keyword(repository(&base))
    })
    .or_else(|| composer.as_ref().map(|_| "php"))
    .or_else(|| package.as_ref().map(|_| "nodedotjs"))
}

fn read_json(path: &Path) -> Option<serde_json::Value> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

/// The image the last stage of `dockerfile` starts from: a stage built on an earlier one, as in
/// `FROM base AS prod`, gives the image that earlier stage starts from.
fn base_image(dockerfile: &str) -> Option<String> {
    let mut stages: HashMap<String, String> = HashMap::new();
    let mut base = None;
    for line in dockerfile.lines() {
        let mut words = line.split_whitespace();
        if !words
            .next()
            .is_some_and(|word| word.eq_ignore_ascii_case("FROM"))
        {
            continue;
        }
        let words: Vec<&str> = words.filter(|word| !word.starts_with("--")).collect();
        let Some(image) = words.first() else {
            continue;
        };
        let resolved = stages
            .get(&image.to_lowercase())
            .cloned()
            .unwrap_or_else(|| (*image).to_owned());
        if let [_, keyword, alias] = words[..]
            && keyword.eq_ignore_ascii_case("AS")
        {
            stages.insert(alias.to_lowercase(), resolved.clone());
        }
        base = Some(resolved);
    }
    base
}

/// `redis` in `docker.io/library/redis:8@sha256:…`.
fn repository(image: &str) -> &str {
    let without_digest = image.split('@').next().unwrap_or(image);
    let last = without_digest.rsplit('/').next().unwrap_or(without_digest);
    last.split(':').next().unwrap_or(last)
}

fn keyword(text: &str) -> Option<&'static str> {
    let text = text.to_lowercase();
    let tokens: Vec<&str> = text
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|token| !token.is_empty())
        .collect();
    KEYWORDS
        .iter()
        .find(|(word, _)| tokens.iter().any(|token| token.starts_with(word)))
        .map(|(_, slug)| *slug)
}
