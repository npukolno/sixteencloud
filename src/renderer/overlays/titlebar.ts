import { t, getScriptTranslations } from '../../shared/i18n';

// Frameless window titlebar: logo, page navigation (back / forward / reload),
// live indicators in the free space (sleep timer, Geo-Bypass proxy, download
// progress; fed by status-hub.ts) and the window controls.

const LOGO_SVG = `
        <svg width="16" height="16" viewBox="0 0 800 800" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
          <path d="M101.875 389.688C99.375 389.688 97.5 391.563 97.1875 394.375L90 481.875L97.1875 566.563C97.5 569.063 99.375 571.25 101.875 571.25C104.375 571.25 106.25 569.375 106.563 566.563L114.687 481.875L106.563 394.375C106.25 391.563 104.063 389.688 101.875 389.688Z"/>
          <path d="M133.75 395.312C130.938 395.312 128.438 397.5 128.438 400.625L121.875 481.875L128.438 567.187C128.75 570.312 130.938 572.5 133.75 572.5C136.563 572.5 138.75 570.312 139.062 567.187L146.562 481.875L139.062 400.625C138.75 397.5 136.563 395.312 133.75 395.312Z"/>
          <path d="M38.75 406.562C37.1875 406.562 35.6249 407.812 35.3124 409.688L27.4999 481.562L35.3124 551.875C35.6249 553.75 36.875 555 38.75 555C40.3125 555 41.875 553.75 42.1875 551.875L51.25 481.562L42.1875 409.688C41.5625 408.125 40.3125 406.562 38.75 406.562Z"/>
          <path d="M9.06248 434.062C7.49998 434.062 5.93748 435.313 5.93748 437.188L0 481.875L5.93748 525.625C6.24998 527.5 7.49998 528.75 9.06248 528.75C10.625 528.75 11.875 527.5 12.1875 525.625L19.0625 481.875L12.1875 437.5C11.875 435.625 10.625 434.062 9.06248 434.062Z"/>
          <path d="M198.438 312.812C194.688 312.812 191.875 315.625 191.563 319.375L185.625 481.875L191.563 566.875C191.875 570.625 194.688 573.437 198.438 573.437C202.188 573.437 205 570.625 205.313 566.875L211.875 481.875L205.313 319.375C205 315.625 201.875 312.812 198.438 312.812Z"/>
          <path d="M70 392.5C67.8125 392.5 66.25 394.062 65.9375 396.562L58.4375 481.875L65.9375 564.062C66.25 566.25 67.8125 568.125 70 568.125C72.1875 568.125 73.75 566.562 74.0625 564.375L82.5 482.188L74.0625 396.875C73.75 394.375 72.1875 392.5 70 392.5Z"/>
          <path d="M165.938 343.75C162.813 343.75 160 346.25 160 349.687L153.75 481.875L160 567.188C160.313 570.625 162.813 573.125 165.938 573.125C169.063 573.125 171.875 570.625 171.875 567.188L179.063 481.875L171.875 349.687C171.875 346.25 169.063 343.75 165.938 343.75Z"/>
          <path d="M364.375 268.438C358.75 268.438 354.375 272.813 354.375 278.438L350.625 481.563L354.375 563.125C354.375 568.75 359.063 573.125 364.375 573.125C370 573.125 374.375 568.438 374.375 563.125L378.75 481.563L374.375 278.438C374.688 273.125 370 268.438 364.375 268.438Z"/>
          <path d="M230.937 298.438C226.875 298.438 223.75 301.562 223.438 305.937L217.812 481.875L223.438 565.937C223.438 570 226.875 573.125 230.937 573.125C235 573.125 238.125 570 238.438 565.625L244.688 481.563L238.438 305.625C238.438 301.875 235 298.438 230.937 298.438Z"/>
          <path d="M701.562 376.875C688.125 376.875 675.312 379.688 663.437 384.375C655.625 295.625 581.25 226.25 490.625 226.25C468.437 226.25 446.875 230.625 427.812 238.125C420.312 240.938 418.437 244.063 418.437 249.688V561.875C418.437 567.813 423.125 572.813 429.062 573.438C429.375 573.438 700 573.438 701.875 573.438C756.25 573.438 800.312 529.375 800.312 475C800 420.938 755.937 376.875 701.562 376.875Z"/>
          <path d="M398.125 249.375C392.187 249.375 387.5 254.375 387.187 260.312L382.812 481.875L387.187 562.187C387.187 568.125 392.187 572.812 398.125 572.812C404.062 572.812 408.75 567.812 409.062 561.875L413.75 481.25L409.062 259.687C408.75 254.375 404.062 249.375 398.125 249.375Z"/>
          <path d="M264.062 291.875C259.687 291.875 256.25 295.313 255.937 300L250.938 481.875L255.937 565.313C255.937 569.688 259.687 573.438 264.062 573.438C268.437 573.438 271.875 570 272.188 565.313L277.812 481.875L272.188 300C271.875 295.313 268.437 291.875 264.062 291.875Z"/>
          <path d="M297.188 295.938C292.5 295.938 288.438 299.687 288.438 304.687L283.75 481.875L288.438 564.688C288.438 569.688 292.5 573.437 297.188 573.437C301.875 573.437 305.937 569.688 305.937 564.688L311.25 481.875L305.937 304.687C305.937 299.687 302.188 295.938 297.188 295.938Z"/>
          <path d="M330.625 301.562C325.313 301.562 321.25 305.625 321.25 310.938L316.875 481.875L321.25 564.062C321.25 569.375 325.625 573.438 330.625 573.438C335.938 573.438 340 569.375 340 564.062L344.688 481.875L340 310.938C340 305.937 335.938 301.562 330.625 301.562Z"/>
          <path d="M532.8 561H478.8V458.4L452.025 476.85L426.825 437.7L483.3 401.7H532.8V561ZM650.294 565.5C613.169 565.5 580.544 546.15 580.544 505.2C580.544 485.175 589.769 467.4 600.344 452.775L636.794 401.7H701.819L663.119 451.425V451.65H665.594C693.044 451.65 720.044 470.775 720.044 504.75C720.044 544.8 687.419 565.5 650.294 565.5ZM650.294 521.4C660.419 521.4 667.169 514.2 667.169 504.975C667.169 495.975 660.419 489 650.294 489C640.619 489 633.869 495.975 633.869 504.975C633.869 514.2 640.619 521.4 650.294 521.4Z" fill="var(--sc-bg)"/>
        </svg>`;

const ICONS = {
  menu: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h10"/></svg>',
  back: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>',
  forward: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>',
  reload: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/></svg>',
  moon: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/></svg>',
  globe: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.2 2.4 3.3 5.4 3.3 9s-1.1 6.6-3.3 9c-2.2-2.4-3.3-5.4-3.3-9S9.8 5.4 12 3Z"/></svg>',
  download: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m-4-4 4 4 4-4M5 20h14"/></svg>',
  min: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 18h14"/></svg>',
  max: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="5" width="14" height="14" rx="1"/></svg>',
  restore: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 9h10v10H9z"/><path d="M5 15V5h10"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>',
};

export function getTitlebarHTML(): string {
  return `
    <div id="sc-titlebar">
      <div class="sc-tb-brand">
        ${LOGO_SVG}
        <span class="sc-tb-name">SixteenCloud</span>
      </div>
      <div class="sc-tb-nav">
        <button type="button" class="sc-tb-btn" id="sc-tb-menu" title="${t('titlebar.menu')}" aria-label="${t('titlebar.menu')}">${ICONS.menu}</button>
        <button type="button" class="sc-tb-btn" id="sc-tb-back" title="${t('titlebar.back')}" aria-label="${t('titlebar.back')}">${ICONS.back}</button>
        <button type="button" class="sc-tb-btn" id="sc-tb-forward" title="${t('titlebar.forward')}" aria-label="${t('titlebar.forward')}">${ICONS.forward}</button>
        <button type="button" class="sc-tb-btn" id="sc-tb-reload" title="${t('titlebar.reload')}" aria-label="${t('titlebar.reload')}">${ICONS.reload}</button>
      </div>
      <div class="sc-tb-status" aria-live="polite">
        <button type="button" class="sc-tb-chip sc-tb-chip-sleep" id="sc-tb-sleep" data-panel="player" hidden>${ICONS.moon}<span></span></button>
        <button type="button" class="sc-tb-chip sc-tb-chip-geo" id="sc-tb-geo" data-panel="geo-bypass" hidden>${ICONS.globe}<span></span></button>
        <button type="button" class="sc-tb-chip sc-tb-chip-dl" id="sc-tb-dl" data-panel="downloader" hidden>${ICONS.download}<span></span><i class="sc-tb-chip-bar"><b></b></i></button>
      </div>
      <div id="sc-titlebar-controls">
        <button type="button" class="sc-tb-win" id="sc-tb-min" aria-label="Minimize">${ICONS.min}</button>
        <button type="button" class="sc-tb-win" id="sc-tb-max" aria-label="Maximize">${ICONS.max}</button>
        <button type="button" class="sc-tb-win sc-tb-win-close" id="sc-tb-close" aria-label="Close">${ICONS.close}</button>
      </div>
    </div>
  `;
}

export function getTitlebarScript(): string {
  const escapedHtml = JSON.stringify(getTitlebarHTML());
  const tr = JSON.stringify(getScriptTranslations([
    'titlebar.sleep_track', 'titlebar.sleep_title', 'titlebar.geo_title', 'titlebar.dl_title',
  ]));
  return `
    (function() {
      if (document.getElementById('sc-titlebar')) return;
      var _tr = ${tr};
      function _t(k) { return _tr[k] || k; }

      var holder = document.createElement('div');
      holder.innerHTML = ${escapedHtml};
      var titlebar = holder.firstElementChild;
      document.body.prepend(titlebar);

      // Push body content down
      document.body.style.paddingTop = '32px';

      function $(id) { return document.getElementById(id); }

      // ---- Page navigation (SoundCloud is a single-page app: the history
      // stack is its router, so back/forward never reload the document) ----
      // The rail can sit tucked away at the window edge; this always opens the hub.
      $('sc-tb-menu').addEventListener('click', function() { if (window.__scToggleOverlay) window.__scToggleOverlay(); });
      $('sc-tb-back').addEventListener('click', function() { history.back(); });
      $('sc-tb-forward').addEventListener('click', function() { history.forward(); });
      $('sc-tb-reload').addEventListener('click', function() { location.reload(); });

      // ---- Indicators ----
      function openPanel(id) {
        if (typeof window.__scOpenSection === 'function') { window.__scOpenSection(id); return; }
        var item = document.querySelector('#sc-overlay-rail .sc-nav-item[data-target="' + id + '"]');
        if (item) item.click();
      }
      Array.prototype.forEach.call(titlebar.querySelectorAll('.sc-tb-chip'), function(chip) {
        chip.addEventListener('click', function() { openPanel(chip.getAttribute('data-panel')); });
      });

      function fmt(ms) {
        var s = Math.max(0, Math.round(ms / 1000));
        var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
        return (h ? h + ':' + ('0' + m).slice(-2) : m) + ':' + ('0' + sec).slice(-2);
      }
      function show(chip, on, text, title) {
        chip.hidden = !on;
        if (!on) return;
        var label = chip.querySelector('span');
        if (label.textContent !== text) label.textContent = text;
        if (title && chip.title !== title) chip.title = title;
      }

      var sleepTimer = null;
      function renderSleep() {
        var st = (window.__scStatus && window.__scStatus.sleep) || {};
        var chip = $('sc-tb-sleep');
        if (st.track) show(chip, true, _t('titlebar.sleep_track'), _t('titlebar.sleep_title'));
        else if (st.end && st.end > Date.now()) show(chip, true, fmt(st.end - Date.now()), _t('titlebar.sleep_title'));
        else show(chip, false);
        var ticking = !!(st.end && st.end > Date.now());
        if (ticking && !sleepTimer) sleepTimer = setInterval(renderSleep, 1000);
        if (!ticking && sleepTimer) { clearInterval(sleepTimer); sleepTimer = null; }
      }
      function renderGeo() {
        var g = (window.__scStatus && window.__scStatus.geo) || {};
        show($('sc-tb-geo'), !!(g.enabled && g.proxy), g.country || 'Proxy', _t('titlebar.geo_title'));
      }
      function renderDl() {
        var d = (window.__scStatus && window.__scStatus.dl) || {};
        var chip = $('sc-tb-dl');
        show(chip, !!d.busy, d.label || '', _t('titlebar.dl_title'));
        if (d.busy) chip.querySelector('.sc-tb-chip-bar b').style.width = Math.round((d.fraction || 0) * 100) + '%';
      }
      function renderAll() { renderSleep(); renderGeo(); renderDl(); }
      document.addEventListener('sc16:status', function(e) {
        var part = e && e.detail && e.detail.part;
        if (part === 'sleep') renderSleep();
        else if (part === 'geo') renderGeo();
        else if (part === 'dl') renderDl();
      });
      renderAll();

      var api = window.sixteenCloud;
      if (!api) return;

      // ---- Window controls ----
      $('sc-tb-min').addEventListener('click', function() { api.windowMinimize(); });
      $('sc-tb-max').addEventListener('click', function() { api.windowMaximize(); updateMaxBtn(); });
      $('sc-tb-close').addEventListener('click', function() { api.windowClose(); });

      var MAX_ICON = ${JSON.stringify(ICONS.max)};
      var RESTORE_ICON = ${JSON.stringify(ICONS.restore)};
      function updateMaxBtn() {
        if (api.windowIsMaximized) {
          api.windowIsMaximized().then(function(isMax) {
            $('sc-tb-max').innerHTML = isMax ? RESTORE_ICON : MAX_ICON;
          });
        }
      }
      updateMaxBtn();
      window.addEventListener('resize', updateMaxBtn);
    })();
  `;
}
