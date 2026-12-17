import type { APIRoute } from 'astro';
// Serves the agent skill shipped inside @delightstack/components so agents
// (and the `delightstack-agents` setup command docs) can fetch it directly.
// A `?raw` import, because a path built from import.meta.url points into the
// bundled prerender chunk, not this source file.
import skill from '../../../../packages/components/SKILL.md?raw';

export const GET: APIRoute = () => {
	return new Response(skill, {
		headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
	});
};
