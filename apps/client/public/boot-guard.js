/* Says why the app did not start instead of leaving a blank dark screen. Plain old JavaScript on purpose: it has
   to run in engines that cannot run the app. Loaded before the app; does nothing once the app has drawn. */
(function () {
  var TEXT = {
    'zh-TW': ['流光無法在這台裝置上啟動', '啟動時間比平常久', '系統的瀏覽器元件版本太舊（Chrome {v}）。請到應用程式商店更新「Android System WebView」或「Chrome」，再重新開啟流光。', '請先重新載入。若仍然無法開啟，請把下方訊息截圖回報。', '第一次開啟可能需要多等一下。若一直沒有畫面，請重新載入。', '重新載入'],
    'zh-CN': ['流光无法在这台设备上启动', '启动时间比平常久', '系统的浏览器组件版本太旧（Chrome {v}）。请到应用商店更新「Android System WebView」或「Chrome」，再重新打开流光。', '请先重新加载。如果仍然无法打开，请把下方信息截图反馈。', '第一次打开可能需要多等一会儿。如果一直没有画面，请重新加载。', '重新加载'],
    'en-US': ['Lumina Drift could not start on this device', 'Starting is taking longer than usual', 'The browser component of this system is too old (Chrome {v}). Update “Android System WebView” or “Chrome” in your app store, then open Lumina Drift again.', 'Reload first. If it still does not open, please report it with a screenshot of the message below.', 'The first start can take a little longer. If nothing appears, reload.', 'Reload'],
    'ja-JP': ['この端末では流光を起動できませんでした', '起動に時間がかかっています', 'システムのブラウザ部品が古すぎます（Chrome {v}）。アプリストアで「Android System WebView」または「Chrome」を更新してから、もう一度開いてください。', 'まず再読み込みしてください。それでも開けない場合は、下のメッセージのスクリーンショットを添えてご報告ください。', '初回の起動は少し時間がかかることがあります。何も表示されない場合は再読み込みしてください。', '再読み込み']
  };
  var OLD = 98; // below this the app relies on filled-in features
  var SLOW_MS = 15000;
  var problem = '';
  var card = null;
  var watcher = null;

  function language() {
    var saved = '';
    try { saved = localStorage.getItem('atelier_language') || ''; } catch (e) { /* storage may be blocked */ }
    if (TEXT[saved]) return saved;
    var own = String(navigator.language || '').toLowerCase();
    if (own.indexOf('zh') === 0) return /tw|hk|mo|hant/.test(own) ? 'zh-TW' : 'zh-CN';
    return own.indexOf('ja') === 0 ? 'ja-JP' : 'en-US';
  }
  function chromeVersion() {
    var found = /Chrom(?:e|ium)\/(\d+)/.exec(navigator.userAgent);
    return found ? Number(found[1]) : 0;
  }
  function started() {
    var root = document.getElementById('root');
    return !!(root && root.firstChild);
  }
  function finish() {
    if (card && card.parentNode) card.parentNode.removeChild(card);
    card = null;
    if (watcher) watcher.disconnect();
    window.removeEventListener('error', onError, true);
    window.removeEventListener('unhandledrejection', onRejection);
  }
  function line(tag, text, css) {
    var el = document.createElement(tag);
    el.textContent = text;
    el.style.cssText = css;
    return el;
  }
  // The web app keeps its files on the device. When they do not start, fetch them all again; artwork is kept elsewhere
  function withoutKeptFiles(next) {
    if (!problem || !navigator.onLine || !navigator.serviceWorker || !navigator.serviceWorker.controller || !window.caches) return next();
    setTimeout(next, 3000);
    navigator.serviceWorker.getRegistrations().then(function (all) {
      return Promise.all(all.map(function (one) { return one.unregister(); }));
    }).then(function () { return caches.keys(); }).then(function (keys) {
      return Promise.all(keys.map(function (key) { return key.indexOf('lumina-app-') === 0 ? caches.delete(key) : null; }));
    }).then(next, next);
  }
  function show() {
    if (started()) return finish();
    if (!document.body) return;
    var text = TEXT[language()];
    var version = chromeVersion();
    var old = version > 0 && version < OLD;
    if (card && card.parentNode) card.parentNode.removeChild(card);
    card = document.createElement('div');
    card.id = 'boot-guard';
    card.setAttribute('role', 'alert');
    card.style.cssText = 'position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:20px;background:#111217;color:#e5e5ea;font-family:system-ui,sans-serif;-webkit-user-select:text;user-select:text';
    var box = document.createElement('div');
    box.style.cssText = 'width:100%;max-width:460px;max-height:100%;overflow:auto;box-sizing:border-box;padding:24px;border:1px solid #34363f;border-radius:18px;background:#1a1b23';
    box.appendChild(line('h1', problem ? text[0] : text[1], 'margin:0 0 10px;font-size:18px;line-height:1.4;font-weight:700;color:#fff'));
    box.appendChild(line('p', problem ? (old ? text[2].replace('{v}', String(version)) : text[3]) : text[4], 'margin:0 0 16px;font-size:14px;line-height:1.7'));
    if (problem) box.appendChild(line('p', problem + (version ? '  [Chrome ' + version + ']' : ''), 'margin:0 0 16px;padding:10px;border-radius:10px;background:#0c0d11;color:#fda4af;font:12px/1.5 monospace;word-break:break-word'));
    var reload = line('button', text[5], 'min-height:44px;padding:0 20px;border:0;border-radius:12px;background:#6366f1;color:#fff;font-size:14px;font-weight:700');
    reload.type = 'button';
    reload.onclick = function () { withoutKeptFiles(function () { window.location.reload(); }); };
    box.appendChild(reload);
    card.appendChild(box);
    document.body.appendChild(card);
  }
  function fail(message) {
    if (started()) return;
    if (!problem) problem = String(message || 'Error').slice(0, 300);
    // The app may still recover by itself, for example with another language file
    setTimeout(show, 1200);
  }
  function onError(event) {
    var from = event.target;
    if (from && from !== window) {
      if (from.tagName === 'SCRIPT') fail('Could not load ' + String(from.src).split('/').pop());
      return;
    }
    fail(event.message);
  }
  function onRejection(event) {
    var reason = event.reason;
    fail(reason && reason.message ? reason.message : reason);
  }

  window.addEventListener('error', onError, true);
  window.addEventListener('unhandledrejection', onRejection);
  document.addEventListener('DOMContentLoaded', function () {
    var root = document.getElementById('root');
    if (root && window.MutationObserver) {
      watcher = new MutationObserver(function () { if (started()) finish(); });
      watcher.observe(root, { childList: true });
    }
  });
  setTimeout(show, SLOW_MS);
})();
