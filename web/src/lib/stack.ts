import type { Service } from './types/Service';
import type { Stack } from './types/Stack';

/** Whether `docker compose up` starts the service: not turned off, not behind a profile. */
export function isActive(service: Service): boolean {
	return service.replicas !== 0 && service.profiles.length === 0;
}

export function dependents(stack: Stack, name: string): Service[] {
	return stack.services.filter((service) =>
		service.depends_on.some((dependency) => dependency.service === name)
	);
}

/** The URLs Traefik routes to the service, read from its `Host(…)` rules. */
export function routes(service: Service): string[] {
	const urls: string[] = [];
	for (const [key, rule] of Object.entries(service.labels)) {
		const router = key.match(/^traefik\.http\.routers\.([^.]+)\.rule$/)?.[1];
		if (!router || !rule) continue;
		const scheme =
			service.labels[`traefik.http.routers.${router}.tls`] === 'true' ? 'https' : 'http';
		for (const [, host] of rule.matchAll(/Host\(`([^`]+)`\)/g)) urls.push(`${scheme}://${host}`);
	}
	return urls;
}
