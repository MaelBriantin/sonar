<script lang="ts">
	import type { Info } from './lib/types/Info';

	const info: Promise<Info> = fetch('/api/info').then((response) => response.json());
</script>

<main>
	{#await info}
		<p>Connecting…</p>
	{:then { root }}
		<p>sonar · {root}</p>
	{:catch}
		<p>Cannot reach the sonar server.</p>
	{/await}
</main>
