import { t, getScriptTranslations } from '../../shared/i18n';
import fs from 'fs';
import path from 'path';
import { IMPORT_SERVICES, type ImportService } from '../../shared/import-services';

/** The service's own icon (assets/brands) as a data URL, or its fallback glyph. */
function serviceLogo(service: ImportService): string {
  if (service.icon) {
    try {
      const svg = fs.readFileSync(path.join(__dirname, '../../../assets/brands', service.icon));
      return `<img src="data:image/svg+xml;base64,${svg.toString('base64')}" alt="">`;
    } catch { /* fall back to the glyph */ }
  }
  return `<svg viewBox="0 0 24 24" aria-hidden="true" style="color:${service.logoInk || service.ink}">${service.logo}</svg>`;
}

export function getImportOverlayHTML(): string {
  return `
    <div class="sc-overlay-header">
      <h2>${t('import.title')}</h2>
    </div>
    <div class="sc-overlay-body">
      <div class="sc-overlay-group">
        <span class="sc-overlay-label">${t('import.accounts_title')}</span>
        <div class="sc-imp-accounts">
          ${IMPORT_SERVICES.map(service => `
          <div class="sc-imp-service" data-service="${service.id}" style="--brand:${service.color};--ink:${service.ink}">
            <button type="button" class="sc-imp-service-main" data-action="main">
              <span class="sc-imp-service-logo${service.icon && !service.logoBg ? ' app' : ''}"${service.logoBg ? ` style="background:${service.logoBg}"` : ''}>${serviceLogo(service)}</span>
              <span class="sc-imp-service-text"><span class="sc-imp-service-name">${service.name}</span><span class="sc-imp-service-state">${t('import.connect')}</span></span>
            </button>
            <div class="sc-imp-service-actions" hidden>
              <button type="button" data-action="likes">${t('import.likes')}</button>
              <button type="button" data-action="playlists">${t('import.playlists')}</button>
              <button type="button" data-action="logout" aria-label="${t('import.logout')}" title="${t('import.logout')}">${t('import.logout')}</button>
            </div>
          </div>`).join('')}
        </div>
        <div class="sc-overlay-hint">${t('import.accounts_hint')}</div>
      </div>

      <div class="sc-overlay-group">
        <span class="sc-overlay-label">${t('import.by_link')}</span>
        <div class="sc-overlay-hint">${t('import.sources')}</div>
        <textarea id="sc-imp-input" class="sc-overlay-input" rows="4" style="resize: vertical; min-height: 84px;" placeholder="${t('import.placeholder')}"></textarea>
        <div style="display: flex; gap: 8px; margin-top: 10px;">
          <button class="sc-overlay-btn sc-overlay-btn-primary" id="sc-imp-load" style="flex: 1">${t('import.load')}</button>
          <button class="sc-overlay-btn sc-overlay-btn-secondary" id="sc-imp-file">${t('import.open_file')}</button>
        </div>
      </div>

      <div class="sc-overlay-group" id="sc-imp-window" hidden>
        <div class="sc-overlay-hint">${t('import.window_hint')}</div>
        <div style="display: flex; gap: 8px; margin-top: 8px;">
          <button class="sc-overlay-btn sc-overlay-btn-secondary" id="sc-imp-open-window" style="flex: 1">${t('import.open_window')}</button>
          <button class="sc-overlay-btn sc-overlay-btn-primary" id="sc-imp-from-window" style="flex: 1">${t('import.from_window')}</button>
        </div>
      </div>

      <div class="sc-overlay-hint" id="sc-imp-status" role="status" aria-live="polite"></div>

      <div class="sc-overlay-group" id="sc-imp-loaded" hidden>
        <select class="sc-overlay-select" id="sc-imp-playlist" hidden></select>
        <span class="sc-overlay-label">${t('import.name')}</span>
        <input type="text" class="sc-overlay-input" id="sc-imp-name" maxlength="100">
        <div class="sc-overlay-hint" id="sc-imp-summary"></div>
        <div style="display: flex; gap: 8px; margin-top: 8px;">
          <button class="sc-overlay-btn sc-overlay-btn-primary" id="sc-imp-match" style="flex: 1">${t('import.match')}</button>
          <button class="sc-overlay-btn sc-overlay-btn-secondary" id="sc-imp-cancel" hidden>${t('import.cancel')}</button>
        </div>
        <progress id="sc-imp-progress" max="1" value="0" style="width: 100%; margin-top: 8px;" hidden></progress>
      </div>

      <div class="sc-overlay-group" id="sc-imp-results" hidden>
        <div class="sc-overlay-hint" id="sc-imp-counts"></div>
        <div class="sc-overlay-toggle">
          <span class="sc-overlay-toggle-label">${t('import.only_issues')}</span>
          <label class="sc-overlay-switch">
            <input type="checkbox" id="sc-imp-issues">
            <span class="sc-overlay-switch-slider"></span>
          </label>
        </div>
        <ul id="sc-imp-list" style="list-style: none; margin: 8px 0; padding: 0; max-height: 46vh; overflow: auto;"></ul>
        <span class="sc-overlay-label">${t('import.sharing')}</span>
        <select class="sc-overlay-select" id="sc-imp-sharing">
          <option value="private">${t('import.private')}</option>
          <option value="public">${t('import.public')}</option>
        </select>
        <button class="sc-overlay-btn sc-overlay-btn-primary sc-overlay-btn-full" id="sc-imp-create" style="margin-top: 10px;">${t('import.create')}</button>
        <div style="display: flex; gap: 8px; margin-top: 8px;">
          <button class="sc-overlay-btn sc-overlay-btn-secondary" id="sc-imp-bookmarks" style="flex: 1">${t('import.bookmarks')}</button>
          <button class="sc-overlay-btn sc-overlay-btn-secondary" id="sc-imp-copy" style="flex: 1">${t('import.copy_missing')}</button>
        </div>
      </div>
    </div>
  `;
}

export function getImportOverlayScript(): string {
  const _tr = JSON.stringify(getScriptTranslations([
    'import.loading', 'import.loaded', 'import.limited', 'import.matching', 'import.counts', 'import.skip',
    'import.preview', 'import.creating', 'import.created', 'import.need_auth', 'import.saved_bookmarks', 'import.copied',
    'import.nothing_selected', 'import.needs_window', 'import.window_opened', 'import.collecting', 'import.error',
    'import.status_matched', 'import.status_uncertain', 'import.status_missing', 'import.open_track',
    'import.connect', 'import.connected', 'import.signin_window', 'import.account_opened', 'import.reading', 'import.no_tracks', 'import.google_rejected',
  ]));
  return `
    (function() {
      var panel = document.querySelector('[data-overlay="import"]');
      if (!panel || panel.dataset.initialized) return;
      panel.dataset.initialized = 'true';
      var _tr = ${_tr};
      function _t(k, p) { var s = _tr[k] || k; if (p) { for (var pk in p) s = s.split('{' + pk + '}').join(p[pk]); } return s; }
      var api = window.sixteenCloud;
      if (!api) return;
      var esc = window.__scEscapeHtml;
      var $ = function(id) { return panel.querySelector('#' + id); };
      var input = $('sc-imp-input'), status = $('sc-imp-status'), loaded = $('sc-imp-loaded'), results = $('sc-imp-results');
      var picker = $('sc-imp-playlist'), nameInput = $('sc-imp-name'), summary = $('sc-imp-summary');
      var matchBtn = $('sc-imp-match'), cancelBtn = $('sc-imp-cancel'), progress = $('sc-imp-progress');
      var list = $('sc-imp-list'), counts = $('sc-imp-counts'), issues = $('sc-imp-issues');
      var windowBox = $('sc-imp-window');
      var current = { service: '', playlists: [], index: 0, matches: [] };
      var SERVICES = { spotify: 'Spotify', apple: 'Apple Music', youtube: 'YouTube', deezer: 'Deezer', yandex: 'Yandex Music', vk: 'VK',
        bandcamp: 'Bandcamp', zvuk: 'Zvuk', web: 'web', text: 'text', file: 'file' };

      function clock(ms) { if (!ms) return ''; var s = Math.round(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
      function line(t) { return (t.artist ? t.artist + ' - ' : '') + t.title; }
      function setStatus(text) { status.textContent = text || ''; }
      function busy(on) { ['sc-imp-load', 'sc-imp-file', 'sc-imp-from-window'].forEach(function(id) { $(id).disabled = on; }); }

      function showLoaded(result) {
        if (!result || result.error) {
          var needsWindow = result && result.code === 'needs-window';
          windowBox.hidden = !needsWindow && !(result && result.code === 'no-tracks');
          setStatus(needsWindow ? _t('import.needs_window') : result && result.code === 'no-tracks' ? _t('import.no_tracks') : _t('import.error', { error: result ? result.error : '?' }));
          return;
        }
        if (result.canceled) return;
        current = { service: result.service, playlists: result.playlists, index: 0, matches: [] };
        picker.hidden = result.playlists.length < 2;
        picker.innerHTML = result.playlists.map(function(p, i) { return '<option value="' + i + '">' + esc(p.name || ('#' + (i + 1))) + ' (' + p.tracks.length + ')</option>'; }).join('');
        selectPlaylist(0);
        setStatus(result.limited ? _t('import.limited') : '');
        loaded.hidden = false;
        results.hidden = true;
      }

      function selectPlaylist(i) {
        current.index = i;
        var p = current.playlists[i];
        nameInput.value = p.name || '';
        summary.textContent = _t('import.loaded', { count: String(p.tracks.length), source: SERVICES[current.service] || current.service });
        results.hidden = true;
      }
      picker.addEventListener('change', function() { selectPlaylist(Number(picker.value)); });

      $('sc-imp-load').addEventListener('click', function() {
        var value = input.value.trim();
        if (!value) return;
        busy(true); windowBox.hidden = true; setStatus(_t('import.loading'));
        api.importLoad(value).then(showLoaded).catch(function(e) { setStatus(_t('import.error', { error: String(e && e.message || e) })); })
          .finally(function() { busy(false); });
      });
      $('sc-imp-file').addEventListener('click', function() {
        busy(true); setStatus(_t('import.loading'));
        api.importFile().then(function(r) { if (r && r.canceled) setStatus(''); else showLoaded(r); })
          .catch(function(e) { setStatus(_t('import.error', { error: String(e && e.message || e) })); }).finally(function() { busy(false); });
      });
      $('sc-imp-open-window').addEventListener('click', function() {
        api.importOpenWindow(input.value.trim()).then(function(ok) { if (ok) setStatus(_t('import.window_opened')); });
      });
      $('sc-imp-from-window').addEventListener('click', function() {
        busy(true); setStatus(_t('import.collecting'));
        api.importFromWindow().then(showLoaded).catch(function(e) { setStatus(_t('import.error', { error: String(e && e.message || e) })); })
          .finally(function() { busy(false); });
      });

      // Accounts
      var accountCards = panel.querySelectorAll('.sc-imp-service');
      function refreshAccounts() {
        api.importAccounts().then(function(list) {
          (list || []).forEach(function(account) {
            var card = panel.querySelector('.sc-imp-service[data-service="' + account.id + '"]');
            if (!card) return;
            card.classList.toggle('connected', account.connected === true);
            card.querySelector('.sc-imp-service-state').textContent = account.connected === true ? _t('import.connected')
              : account.connected === false ? _t('import.connect') : _t('import.signin_window');
            card.querySelector('.sc-imp-service-actions').hidden = account.connected === false;
          });
        }).catch(function() {});
      }
      accountCards.forEach(function(card) {
        card.addEventListener('click', function(event) {
          var button = event.target.closest('button[data-action]');
          if (!button) return;
          var id = card.dataset.service, action = button.dataset.action;
          if (action === 'logout') { api.importAccountLogout(id).then(refreshAccounts); return; }
          var target = action === 'main' ? (card.classList.contains('connected') ? 'likes' : 'login') : action;
          if (target !== 'login') setStatus(_t('import.loading'));
          api.importAccountOpen(id, target).then(function(result) {
            if (result && (result.playlists || result.error)) { showLoaded(result); return; }
            if (result && result.signedIn) { setStatus(_t('import.connected')); refreshAccounts(); return; }
            windowBox.hidden = false;
            setStatus(target === 'login' ? _t('import.window_opened') : _t('import.account_opened'));
          });
        });
      });
      api.onImportAccountsChanged(refreshAccounts);
      api.onImportReading(function(found) { setStatus(_t('import.reading', { count: String(found) })); });
      api.onImportNotice(function(key) { if (key === 'google_rejected') setStatus(_t('import.google_rejected')); });
      refreshAccounts();

      var offProgress = api.onImportProgress(function(p) { progress.max = p.total || 1; progress.value = p.done; setStatus(_t('import.matching', { done: String(p.done), total: String(p.total) })); });
      void offProgress;

      matchBtn.addEventListener('click', function() {
        var p = current.playlists[current.index];
        if (!p) return;
        matchBtn.disabled = true; cancelBtn.hidden = false; progress.hidden = false; progress.value = 0;
        setStatus(_t('import.matching', { done: '0', total: String(p.tracks.length) }));
        api.importMatch(p.tracks).then(function(r) {
          if (!r || r.cancelled) { setStatus(''); return; }
          current.matches = r.matches;
          renderMatches();
          results.hidden = false;
          setStatus('');
        }).catch(function(e) { setStatus(_t('import.error', { error: String(e && e.message || e) })); })
          .finally(function() { matchBtn.disabled = false; cancelBtn.hidden = true; progress.hidden = true; });
      });
      cancelBtn.addEventListener('click', function() { api.importCancel(); });

      function choice(i) { var sel = list.querySelector('select[data-i="' + i + '"]'); return sel ? sel.value : (current.matches[i].status === 'missing' ? '' : '0'); }
      function chosen() {
        return current.matches.map(function(m, i) { var v = choice(i); return v === '' ? null : m.candidates[Number(v)]; }).filter(Boolean);
      }
      function updateCounts() {
        var c = { matched: 0, uncertain: 0, missing: 0 };
        current.matches.forEach(function(m) { c[m.status]++; });
        counts.textContent = _t('import.counts', { matched: String(c.matched), uncertain: String(c.uncertain), missing: String(c.missing), selected: String(chosen().length) });
      }
      function renderMatches() {
        var only = issues.checked;
        list.innerHTML = current.matches.map(function(m, i) {
          if (only && m.status === 'matched') return '';
          var color = m.status === 'matched' ? 'green' : m.status === 'uncertain' ? 'yellow' : 'red';
          var options = m.candidates.map(function(c, j) {
            return '<option value="' + j + '"' + (j === 0 && m.status !== 'missing' ? ' selected' : '') + '>' +
              esc(c.title + ' · ' + c.artist + (c.durationMs ? ' (' + clock(c.durationMs) + ')' : '') + (c.preview ? ' · ' + _t('import.preview') : '') + ' · ' + Math.round(c.score * 100) + '%') + '</option>';
          }).join('') + '<option value=""' + (m.status === 'missing' ? ' selected' : '') + '>' + esc(_t('import.skip')) + '</option>';
          return '<li style="padding: 6px 0; border-bottom: 1px solid var(--sc-border, rgba(127,127,127,.2));">' +
            '<div style="display: flex; gap: 6px; align-items: center;"><span class="sc-overlay-status-dot ' + color + '" title="' + esc(_t('import.status_' + m.status)) + '"></span>' +
            '<span style="flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="' + esc(line(m.source)) + '">' + esc(line(m.source)) +
            (m.source.durationMs ? ' <span style="opacity: .6">' + clock(m.source.durationMs) + '</span>' : '') + '</span>' +
            '<button type="button" class="sc-overlay-btn-icon" data-open="' + i + '" title="' + esc(_t('import.open_track')) + '" aria-label="' + esc(_t('import.open_track')) + '" data-sc-icon="open"></button></div>' +
            '<select class="sc-overlay-select" data-i="' + i + '" style="margin-top: 4px; width: 100%;">' + options + '</select></li>';
        }).join('');
        if (window.__scIconify) window.__scIconify(list);
        updateCounts();
      }
      issues.addEventListener('change', renderMatches);
      list.addEventListener('change', updateCounts);
      list.addEventListener('click', function(e) {
        var btn = e.target.closest('[data-open]');
        if (!btn) return;
        var i = Number(btn.dataset.open), v = choice(i), c = v === '' ? null : current.matches[i].candidates[Number(v)];
        if (c && window.__scNavigate) window.__scNavigate(c.url);
      });

      $('sc-imp-create').addEventListener('click', function() {
        var picked = chosen();
        if (!picked.length) { setStatus(_t('import.nothing_selected')); return; }
        var btn = $('sc-imp-create');
        btn.disabled = true; setStatus(_t('import.creating'));
        api.importCreate(nameInput.value.trim() || 'Imported playlist', picked.map(function(c) { return c.id; }), $('sc-imp-sharing').value).then(function(r) {
          if (r && r.urls) setStatus(_t('import.created', { count: String(r.urls.length) }));
          else setStatus(r && r.code === 'auth' ? _t('import.need_auth') : _t('import.error', { error: r ? r.error : '?' }));
        }).catch(function(e) { setStatus(_t('import.error', { error: String(e && e.message || e) })); }).finally(function() { btn.disabled = false; });
      });
      $('sc-imp-bookmarks').addEventListener('click', function() {
        var picked = chosen();
        if (!picked.length) { setStatus(_t('import.nothing_selected')); return; }
        var folder = (nameInput.value.trim() || 'Import').slice(0, 60);
        var added = window.__scBookmarksAdd ? window.__scBookmarksAdd(picked.map(function(c) {
          return { name: c.artist ? c.artist + ' - ' + c.title : c.title, url: c.url, type: 'track', folder: folder, artwork: c.artwork || '' };
        })) : 0;
        setStatus(_t('import.saved_bookmarks', { count: String(added), folder: folder }));
      });
      $('sc-imp-copy').addEventListener('click', function() {
        var missing = current.matches.filter(function(m, i) { return choice(i) === ''; }).map(function(m) { return line(m.source); });
        navigator.clipboard.writeText(missing.join('\\n')).then(function() { setStatus(_t('import.copied', { count: String(missing.length) })); });
      });
    })();
  `;
}
