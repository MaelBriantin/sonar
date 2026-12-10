import type { Flow } from './types/Flow';
import type { Flows } from './types/Flows';
import type { Live } from './types/Live';
import type { ServiceState } from './types/ServiceState';

/** What Docker says of the containers of the stack, by service, or why it cannot say. */
export type LiveView =
	| { available: true; services: ReadonlyMap<string, ServiceState> }
	| { available: false; reason: string };

/**
 * Follows the live feed, handing over a new view at each message. The browser connects again on
 * its own when the feed ends, as when Docker is out of reach. Returns what stops following.
 */
export function follow(onview: (view: LiveView) => void): () => void {
	const source = new EventSource('/api/live');
	let services = new Map<string, ServiceState>();
	source.onmessage = (event) => {
		const live: Live = JSON.parse(event.data);
		if (live.kind === 'unavailable') {
			onview({ available: false, reason: live.reason });
			return;
		}
		if (live.kind === 'snapshot') {
			services = new Map(live.services.map((state) => [state.service, state]));
		} else {
			services = new Map(services).set(live.state.service, live.state);
		}
		onview({ available: true, services });
	};
	return () => source.close();
}

/**
 * Follows the traffic between services, handing over the links that had some over the last second,
 * each second. Nothing comes while Docker is out of reach. Returns what stops following.
 */
export function followFlows(onflows: (links: Flow[]) => void): () => void {
	const source = new EventSource('/api/flows');
	source.onmessage = (event) => {
		const flows: Flows = JSON.parse(event.data);
		onflows(flows.kind === 'traffic' ? flows.links : []);
	};
	return () => source.close();
}

/** Two services seen talking: the one that opened the connections, then the other. */
export type Observed = [string, string];

const OBSERVED_KEY = 'sonar:observed:';

/** The services of stack `stack` seen talking on earlier visits. */
export function keptObserved(stack: string): Observed[] {
	try {
		return JSON.parse(localStorage.getItem(OBSERVED_KEY + stack) ?? '[]');
	} catch {
		return [];
	}
}

/**
 * Adds the services talking in `flows` to those of `observed`, kept for the next visits of stack
 * `stack`. The same list, when none talked for the first time.
 */
export function observe(stack: string, observed: Observed[], flows: Flow[]): Observed[] {
	const known = new Set(observed.map(([from, to]) => `${from} ${to}`));
	const fresh: Observed[] = flows
		.filter(({ from, to }) => from !== to && !known.has(`${from} ${to}`))
		.map(({ from, to }) => [from, to]);
	if (fresh.length === 0) return observed;
	const all = [...observed, ...fresh];
	localStorage.setItem(OBSERVED_KEY + stack, JSON.stringify(all));
	return all;
}

/** Whether a service has a container running. */
export function isUp(state: ServiceState | undefined): boolean {
	return state !== undefined && state.running > 0;
}

/**
 * How a container that stopped ended: an exit code other than 0 is a failure, unless a stop
 * caused it, as `docker stop` does through SIGTERM (143), then SIGKILL (137).
 */
function failed(exitCode: number | null): boolean {
	return exitCode !== null && ![0, 137, 143].includes(exitCode);
}

/** What calls for attention in a service: trouble, a wait, or nothing. */
export function signal(state: ServiceState | undefined): 'trouble' | 'waiting' | null {
	if (!state) return null;
	if (state.health === 'unhealthy') return 'trouble';
	if ((state.status === 'exited' || state.status === 'dead') && failed(state.exit_code)) {
		return 'trouble';
	}
	if (state.status === 'restarting' || state.health === 'starting') return 'waiting';
	return null;
}

/**
 * How a service stands, for the map to tell at a glance: running; in trouble, unhealthy or stopped
 * on a failure; waiting for its containers to start; or stopped.
 */
export type Condition = 'running' | 'trouble' | 'waiting' | 'stopped';

/** From the most pressing to the least, as the legend lists them. */
export const CONDITIONS: Condition[] = ['trouble', 'waiting', 'stopped', 'running'];

/** The one color of each condition, on the map and in the card alike. */
export const CONDITION_COLOR: Record<Condition, string> = {
	running: '#7dd3fc',
	trouble: '#f87171',
	waiting: '#fbbf24',
	stopped: '#94a3b8'
};

/** How the legend names each condition. */
export const CONDITION_LABEL: Record<Condition, string> = {
	running: 'running',
	trouble: 'failing',
	waiting: 'starting',
	stopped: 'stopped'
};

/**
 * How service `name` stands, `null` for one turned off in Compose that runs nothing. Before Docker
 * says, or without it, a service turned on counts as running, as the map showed it until then.
 */
export function conditionOf(
	view: LiveView | null,
	name: string,
	active: boolean
): Condition | null {
	if (!view?.available) return active ? 'running' : null;
	const state = view.services.get(name);
	const alert = signal(state);
	if (alert) return alert;
	if (isUp(state)) return 'running';
	return active || state ? 'stopped' : null;
}

/** Whether the star of service `name` shows hollow: turned on, yet running nothing. */
export function isHollow(view: LiveView | null, name: string): boolean {
	return view?.available === true && !isUp(view.services.get(name));
}

/** How long ago `since` was, short: 40 s, 5 min, 2 h, 3 d. */
function ago(since: string, now: number): string {
	const seconds = Math.max(0, Math.round((now - Date.parse(since)) / 1000));
	if (seconds < 60) return `${seconds} s`;
	if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
	if (seconds < 86400) return `${Math.floor(seconds / 3600)} h`;
	return `${Math.floor(seconds / 86400)} d`;
}

/** One line on what the containers of a service are doing: running · healthy · 2 h. */
export function describe(state: ServiceState | undefined, now: number): string {
	if (!state || state.status === 'removed') return 'no container';
	const parts: string[] = [state.status];
	if (state.total > 1 && isUp(state)) parts[0] += ` ${state.running}/${state.total}`;
	if (state.exit_code !== null && !isUp(state)) parts[0] += ` (${state.exit_code})`;
	if (state.health && isUp(state)) parts.push(state.health);
	if (state.status === 'created') parts.push('never started');
	if (state.since) parts.push(isUp(state) ? ago(state.since, now) : `${ago(state.since, now)} ago`);
	return parts.join(' · ');
}
