import { clientsClaim } from 'workbox-core'
import {
	cleanupOutdatedCaches,
	createHandlerBoundToURL,
	precacheAndRoute,
} from 'workbox-precaching'
import { NavigationRoute, registerRoute } from 'workbox-routing'

const MIGRATION_CACHE_NAME = 'bs2-pwa-migrations'
const MIGRATION_MARKER = '/pwa-update-bridge-v1'

precacheAndRoute(self.__WB_MANIFEST)
cleanupOutdatedCaches()
clientsClaim()

self.addEventListener('message', (event) => {
	if (event.data?.type === 'SKIP_WAITING') {
		self.skipWaiting()
	}
})

async function migrationNeeded() {
	const cache = await caches.open(MIGRATION_CACHE_NAME)
	return !(await cache.match(MIGRATION_MARKER))
}

// The first custom SW is a one-time bridge for clients running the broken
// pre-bridge updater. Future SW versions use the normal prompt flow.
self.addEventListener('install', (event) => {
	event.waitUntil((async () => {
		if (await migrationNeeded()) {
			await self.skipWaiting()
		}
	})())
})

self.addEventListener('activate', (event) => {
	event.waitUntil((async () => {
		const cache = await caches.open(MIGRATION_CACHE_NAME)
		const needsMigration = !(await cache.match(MIGRATION_MARKER))

		if (needsMigration) {
			await cache.put(
				MIGRATION_MARKER,
				new Response('done', { headers: { 'Content-Type': 'text/plain' } }),
			)
		}

		await self.clients.claim()

		if (!needsMigration) return

		// Make old, already-open pages load the new precached index immediately.
		const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
		const scope = self.registration.scope
		await Promise.all(
			clients
				.filter((client) => client.url.startsWith(scope))
				.map((client) => (typeof client.navigate === 'function' ? client.navigate(client.url) : undefined)),
		)
	})())
})

registerRoute(
	new NavigationRoute(createHandlerBoundToURL('index.html'), {
		denylist: [/^\/api/, /^\/onedrive-auth\.html/],
	}),
)
