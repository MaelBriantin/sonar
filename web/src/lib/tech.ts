import {
	siAdminer,
	siAngular,
	siApache,
	siApachekafka,
	siAstro,
	siCaddy,
	siClickhouse,
	siDeno,
	siElasticsearch,
	siExpress,
	siGo,
	siGrafana,
	siInfluxdb,
	siKeycloak,
	siKibana,
	siLaravel,
	siMariadb,
	siMeilisearch,
	siMetabase,
	siMinio,
	siMongodb,
	siMysql,
	siNeo4j,
	siNestjs,
	siNextdotjs,
	siNginx,
	siNodedotjs,
	siNuxt,
	siOpensearch,
	siPhp,
	siPhpmyadmin,
	siPostgresql,
	siPrometheus,
	siPuppeteer,
	siPython,
	siRabbitmq,
	siReact,
	siRedis,
	siSentry,
	siSvelte,
	siSwagger,
	siSymfony,
	siTemporal,
	siTraefikproxy,
	siVuedotjs,
	type SimpleIcon
} from 'simple-icons';

/** Every slug the back can detect, in src/compose/tech.rs. Imported one by one to keep the rest out of the bundle. */
const ICONS = new Map<string, SimpleIcon>(
	[
		siAdminer,
		siAngular,
		siApache,
		siApachekafka,
		siAstro,
		siCaddy,
		siClickhouse,
		siDeno,
		siElasticsearch,
		siExpress,
		siGo,
		siGrafana,
		siInfluxdb,
		siKeycloak,
		siKibana,
		siLaravel,
		siMariadb,
		siMeilisearch,
		siMetabase,
		siMinio,
		siMongodb,
		siMysql,
		siNeo4j,
		siNestjs,
		siNextdotjs,
		siNginx,
		siNodedotjs,
		siNuxt,
		siOpensearch,
		siPhp,
		siPhpmyadmin,
		siPostgresql,
		siPrometheus,
		siPuppeteer,
		siPython,
		siRabbitmq,
		siReact,
		siRedis,
		siSentry,
		siSvelte,
		siSwagger,
		siSymfony,
		siTemporal,
		siTraefikproxy,
		siVuedotjs
	].map((icon) => [icon.slug, icon])
);

/** The icon of what a service runs, from the slug the back detected. */
export function techIcon(slug: string | null): SimpleIcon | undefined {
	return slug === null ? undefined : ICONS.get(slug);
}

/** What a service is there for, from what it runs: it gives its star a color on the map. */
export type Role = 'data' | 'tool' | 'app';

/** Slugs of what stores, queues or searches data. */
const DATA = new Set([
	'apachekafka',
	'clickhouse',
	'elasticsearch',
	'influxdb',
	'mariadb',
	'meilisearch',
	'minio',
	'mongodb',
	'mysql',
	'neo4j',
	'opensearch',
	'postgresql',
	'rabbitmq',
	'redis',
	'temporal'
]);
/** Slugs of what people look into the stack with. */
const TOOLS = new Set([
	'adminer',
	'grafana',
	'kibana',
	'metabase',
	'phpmyadmin',
	'prometheus',
	'sentry',
	'swagger'
]);

/** The hue of an active service of each role, on the map and in its card alike. */
export const ROLE_COLOR: Record<Role, string> = {
	app: '#7dd3fc',
	data: '#fdba74',
	tool: '#c4b5fd'
};

export function techRole(slug: string | null): Role {
	if (slug !== null && DATA.has(slug)) return 'data';
	if (slug !== null && TOOLS.has(slug)) return 'tool';
	return 'app';
}
