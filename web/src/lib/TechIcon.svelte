<script lang="ts">
	import type { SimpleIcon } from 'simple-icons';

	let { icon, size = 13 }: { icon: SimpleIcon; size?: number } = $props();
</script>

<svg
	viewBox="0 0 24 24"
	width={size}
	height={size}
	fill="currentColor"
	role="img"
	aria-label={icon.title}
>
	<title>{icon.title}</title>
	<path d={icon.path} />
</svg>

<style>
	svg {
		flex-shrink: 0;
	}
</style>
