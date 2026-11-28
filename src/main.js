import './styles.css';
import { Game } from './game/Game.js';

const loading = document.getElementById('loading');
const loadingStatus = document.getElementById('loading-status');
const loadingDetail = document.getElementById('loading-detail');
const retryButton = document.getElementById('loading-retry');
let settled = false;
const OFFLINE_CACHE = 'vice-horizon-v3';

function showBootError(error, timedOut = false) {
  if (!loading) return;
  loading.classList.remove('gone');
  loading.classList.add('failed');
  if (loadingStatus) loadingStatus.textContent = timedOut ? '城市加载超时' : '城市加载失败';
  if (loadingDetail) {
    const githubPages = location.hostname.endsWith('github.io');
    loadingDetail.textContent = githubPages
      ? '可能是当前网络无法稳定访问 GitHub Pages。请切换 Wi-Fi/移动网络后重试；若仍失败，需要使用国内可访问的镜像站点。'
      : '请检查网络连接并重试。若持续失败，请确认浏览器支持 WebGL。';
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
}, 35000);
const slowNetworkHint = window.setTimeout(() => {
  if (settled || !loadingDetail) return;
  loadingDetail.textContent = '网络较慢，仍在继续下载。若长时间无响应，可切换 Wi-Fi/移动网络后重新加载。';
}, 12000);

const game = new Game();
game.boot().then(() => {
  settled = true;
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
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
    // Offline caching is optional; the game still works without it.
  });
}
