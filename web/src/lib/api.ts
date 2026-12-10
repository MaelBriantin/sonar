import type { ServiceDetail } from './types/ServiceDetail';

const details = new Map<string, Promise<ServiceDetail>>();

/** The values of a service and their origins, fetched once per service: hovering asks for them often. */
export function serviceDetail(name: string): Promise<ServiceDetail> {
	let detail = details.get(name);
	if (!detail) {
		detail = fetch(`/api/services/${encodeURIComponent(name)}`).then(async (response) => {
			if (!response.ok) throw new Error(await response.text());
			return response.json();
		});
		detail.catch(() => details.delete(name));
		details.set(name, detail);
	}
	return detail;
}
