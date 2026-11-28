import './styles.css';
import { Game } from './game/Game.js';

const game = new Game();
game.boot().catch((error) => {
  console.error(error);
  const loading = document.getElementById('loading');
  if (loading) {
    loading.innerHTML = `
      <div style="max-width:520px;padding:28px;text-align:center;color:#fff5e8;font-family:system-ui">
        <h1 style="font-size:28px;margin:0 0 12px">城市生成失败</h1>
        <p style="color:#b9aaa7;font-size:13px;line-height:1.6">请确认浏览器已启用 WebGL，然后刷新页面。</p>
        <pre style="white-space:pre-wrap;text-align:left;font-size:11px;color:#ff8ca8">${String(error?.message ?? error)}</pre>
      </div>`;
  }
});
