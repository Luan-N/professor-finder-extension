import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

describe('Professor Finder API', () => {
	it('reports its health', async () => {
		const response = await SELF.fetch('https://example.com/health');

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			status: 'ok',
			service: 'professor-finder-api',
		});
	});

	it('returns JSON for unknown routes', async () => {
		const response = await SELF.fetch('https://example.com/unknown');

		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: 'Not found.' });
	});

	it('requires JSON for AI requests', async () => {
		const response = await SELF.fetch('https://example.com/v1/ai', {
			method: 'POST',
			headers: { 'x-install-id': 'abcdefghijklmnop' },
			body: 'hello',
		});

		expect(response.status).toBe(415);
	});

	it('requires a question', async () => {
		const response = await SELF.fetch('https://example.com/v1/ai', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ professor: { id: 'p1', name: 'Test Professor' } }),
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: 'Question is required.' });
	});

});
