/**
 * PWA 更新提示（registerType: 'prompt'）
 *
 * 监听 Service Worker 更新：检测到「有新版本」时置 available=true，
 * 由上层 UI 展示「发现新版本 → 点击刷新」浮条，用户确认后再触发 skipWaiting + 刷新。
 *
 * 更新链路必须兼容手机浏览器和旧 Service Worker：
 * - vite-plugin-pwa 的 onNeedRefresh 没有 updateSW 参数，updateSW 是 registerSW 的返回值；
 * - 正常 skipWaiting 没有在限定时间内接管页面时，注销 SW、清 Cache Storage，再用缓存破坏 URL 重载；
 * - 页面重新获得焦点和定时主动 update()，避免后台 PWA 长时间不检查新版本。
 */
import { reactive } from 'vue'
import { registerSW } from 'virtual:pwa-register'

export const pwaUpdateState = reactive({
	// 是否有新版本待应用
	available: false,
	// 是否正在执行更新，防止手机端重复点击
	updating: false,
	// 用户点「刷新」后执行：skipWaiting + reload，必要时走硬重置兜底
	refresh: null,
});

const OFFLINE_TIP_KEY = 'bs2_pwa_offline_tip';
const MIGRATION_CACHE_NAME = 'bs2-pwa-migrations';
const FORCE_REFRESH_PARAM = 'bs2_pwa_refresh';
const UPDATE_CHECK_INTERVAL_MS = 10 * 60 * 1000;
const FALLBACK_TIMEOUT_MS = 5 * 1000;

let updateSW = null;
let swRegistration = null;
let updateCheckTimer = null;
let fallbackTimer = null;
let initialized = false;

function reloadWithCacheBust() {
	const url = new URL(window.location.href);
	url.searchParams.set(FORCE_REFRESH_PARAM, String(Date.now()));
	window.location.replace(url.href);
}

async function hardRefresh() {
	// localStorage / IndexedDB（设置和聊天记录）不受影响，只清理静态资源缓存。
	try {
		const registrations = await navigator.serviceWorker.getRegistrations();
		await Promise.all(registrations.map((registration) => registration.unregister()));
	} catch (_) { /* ignore and continue to reload */ }

	try {
		if ('caches' in window) {
			const cacheNames = await window.caches.keys();
			await Promise.all(
				cacheNames
					.filter((cacheName) => cacheName !== MIGRATION_CACHE_NAME)
					.map((cacheName) => window.caches.delete(cacheName)),
			);
		}
	} catch (_) { /* ignore and continue to reload */ }

	reloadWithCacheBust();
}

function scheduleHardRefreshFallback() {
	if (fallbackTimer) window.clearTimeout(fallbackTimer);
	fallbackTimer = window.setTimeout(() => {
		// 正常流程会在 controllerchange 时自动离开当前页面；仍停留在前台才进入硬重置。
		if (document.visibilityState !== 'hidden') {
			void hardRefresh();
		}
	}, FALLBACK_TIMEOUT_MS);
}

function checkForUpdate() {
	if (!swRegistration || document.visibilityState === 'hidden') return;
	swRegistration.update().catch(() => {
		// 网络暂时不可用时保留当前版本，下次 focus/定时器继续检查。
	});
}

export function initPwaUpdate() {
	if (initialized || typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
	initialized = true;

	const checkWhenVisible = () => {
		if (document.visibilityState === 'visible') checkForUpdate();
	};
	window.addEventListener('focus', checkWhenVisible);
	document.addEventListener('visibilitychange', checkWhenVisible);

	// onNeedRefresh 没有参数；updateSW 必须接收 registerSW 的返回值。
	updateSW = registerSW({
		immediate: true,
		onRegisteredSW(_swScriptUrl, registration) {
			swRegistration = registration;
			checkForUpdate();
			if (!updateCheckTimer) {
				updateCheckTimer = window.setInterval(checkForUpdate, UPDATE_CHECK_INTERVAL_MS);
			}
		},
		onNeedRefresh() {
			pwaUpdateState.available = true;
			pwaUpdateState.refresh = async () => {
				if (pwaUpdateState.updating) return;
				pwaUpdateState.updating = true;
				pwaUpdateState.available = false;
				scheduleHardRefreshFallback();
				try {
					if (typeof updateSW === 'function') await updateSW(true);
				} catch (_) { /* hard refresh fallback is already scheduled */ }
			};
		},
		onOfflineReady() {
			// 首次离线就绪只提示一次
			try {
				if (!window.localStorage.getItem(OFFLINE_TIP_KEY)) {
					window.localStorage.setItem(OFFLINE_TIP_KEY, '1');
					window.dispatchEvent(new Event('bs2-pwa-offline-ready'));
				}
			} catch (_) { /* ignore */ }
		},
	});
}