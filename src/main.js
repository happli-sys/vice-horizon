import './styles.css';
import { Game } from './game/Game.js';

window.clearTimeout(window.__VH_EARLY_BOOT_TIMER__);
const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev';
const loading = document.getElementById('loading');
const loadingStatus = document.getElementById('loading-status');
const loadingDetail = document.getElementById('loading-detail');
const retryButton = document.getElementById('loading-retry');
const versionNode = document.getElementById('loading-version');
let settled = false;
const bootStartedAt = performance.now();
const OFFLINE_CACHE = 'vice-horizon-v13';

window.__VH_VERSION__ = APP_VERSION;
window.__VH_ERRORS__ = window.__VH_ERRORS__ ?? [];
window.__VH_BOOT_STARTED_AT__ = bootStartedAt;
const debugBuild = new URLSearchParams(location.search).has('debug')
  || new URLSearchParams(location.search).has('diag');
if (versionNode) {
  versionNode.hidden = !debugBuild;
  versionNode.textContent = debugBuild ? `BUILD ${APP_VERSION}` : '';
}

function recordRuntimeError(error) {
  const message = error?.message || String(error);
  window.__VH_ERRORS__.push({ message, at: Date.now() });
  if (window.__VH_ERRORS__.length > 8) window.__VH_ERRORS__.shift();
}

window.addEventListener('error', (event) => {
  const target = event.target;
  if (target && target !== window && target !== document) {
    recordRuntimeError(new Error(`${target.tagName || 'Resource'} failed: ${target.currentSrc || target.src || target.href || 'unknown'}`));
    return;
  }
  recordRuntimeError(event.error || event.message);
}, true);
window.addEventListener('unhandledrejection', (event) => recordRuntimeError(event.reason));

function showBootError(error, timedOut = false) {
  if (!loading) return;
  recordRuntimeError(error);
  loading.classList.remove('gone');
  loading.classList.add('failed');
  if (loadingStatus) loadingStatus.textContent = timedOut ? '城市加载超时' : '城市加载失败';
  if (loadingDetail) {
    const githubPages = location.hostname.endsWith('github.io');
    if (!navigator.onLine) {
      loadingDetail.textContent = '设备当前处于离线状态。连接网络后点“重新加载”。';
    } else {
      loadingDetail.textContent = githubPages
        ? '当前网络可能无法稳定访问 GitHub Pages。请切换 Wi-Fi/移动网络重试；若仍失败，请使用项目提供的国内镜像。'
        : '请检查网络连接并重试。若持续失败，请确认浏览器支持 WebGL。';
    }
  }
  if (retryButton) {
    retryButton.hidden = false;
    retryButton.onclick = () => location.reload();
  }
  console.error(error);
}

const watchdog = window.setTimeout(() => {
  if (settled) return;
  showBootError(new Error('Boot timed out while loading remote assets.'), true);
}, 30000);
const slowNetworkHint = window.setTimeout(() => {
  if (settled || !loadingDetail) return;
  const connection = navigator.connection?.effectiveType;
  loadingDetail.textContent = navigator.onLine
    ? `网络较慢${connection ? `（${connection.toUpperCase()}）` : ''}，仍在继续下载。可切换 Wi-Fi/移动网络后重试。`
    : '设备已离线，等待网络恢复。';
}, 10000);

window.addEventListener('online', () => {
  if (!settled && loadingDetail) loadingDetail.textContent = '网络已恢复，继续加载城市资源…';
});
window.addEventListener('offline', () => {
  if (!settled && loadingDetail) loadingDetail.textContent = '设备已离线，恢复网络后会自动继续。';
});

const game = new Game();
game.boot().then(() => {
  settled = true;
  window.__VH_BOOT_READY_AT__ = performance.now();
  window.__VH_BOOT_DURATION_MS__ = window.__VH_BOOT_READY_AT__ - bootStartedAt;
  window.clearTimeout(watchdog);
  window.clearTimeout(slowNetworkHint);
  window.setTimeout(warmRuntimeCache, 1200);
}).catch((error) => {
  settled = true;
  window.clearTimeout(watchdog);
  window.clearTimeout(slowNetworkHint);
  showBootError(error);
});

async function warmRuntimeCache() {
  if (!('caches' in window)) return;
  try {
    const cache = await caches.open(OFFLINE_CACHE);
    const baseUrl = new URL(import.meta.env.BASE_URL, location.href).href;
    const urls = new Set([location.href.split('#')[0], baseUrl]);
    for (const entry of performance.getEntriesByType('resource')) {
      const url = new URL(entry.name);
      if (url.origin === location.origin) urls.add(url.href);
    }
    await Promise.allSettled([...urls].map(async (url) => {
      if (await cache.match(url, { ignoreVary: true })) return;
      await cache.add(url);
    }));
  } catch {
    // Cache warming is a progressive enhancement only.
  }
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const wasControlled = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // A newly deployed worker should not leave the current tab on stale JS.
    if (wasControlled) location.reload();
  });
  const swUrl = `${import.meta.env.BASE_URL}sw.js?v=${encodeURIComponent(APP_VERSION)}`;
  navigator.serviceWorker.register(swUrl, {
    updateViaCache: 'none',
  }).then((registration) => {
    registration.update().catch(() => {});
  }).catch(() => {
    // Offline caching is optional; the game still works without it.
  });
}
