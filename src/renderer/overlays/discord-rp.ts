import { t, getScriptTranslations } from '../../shared/i18n';

export function getDiscordRpOverlayHTML(): string {
  return `
    <div class="sc-overlay-header">
      <h2>${t('discord.title')}</h2>
    </div>
    <div class="sc-overlay-body">
      <div class="sc-overlay-status" id="sc-discord-status">
        <span class="sc-overlay-status-dot gray" id="sc-discord-status-dot"></span>
        <span class="sc-overlay-status-text" id="sc-discord-status-text" style="flex: 1;">${t('discord.not_connected')}</span>
        <button class="sc-overlay-btn sc-overlay-btn-secondary" id="sc-discord-reconnect" type="button" style="display: none; width: auto; padding: 4px 10px; font-size: var(--sc-fs-12); flex-shrink: 0;">${t('discord.reconnect')}</button>
      </div>

      <div class="sc-overlay-toggle">
        <span class="sc-overlay-toggle-label">${t('discord.enable')}</span>
        <label class="sc-overlay-switch">
          <input type="checkbox" id="sc-discord-toggle" checked>
          <span class="sc-overlay-switch-slider"></span>
        </label>
      </div>
      <div class="sc-overlay-hint">${t('discord.browser_hint')}</div>

      <div class="sc-overlay-toggle">
        <span class="sc-overlay-toggle-label">${t('discord.display_paused')}</span>
        <label class="sc-overlay-switch">
          <input type="checkbox" id="sc-discord-paused">
          <span class="sc-overlay-switch-slider"></span>
        </label>
      </div>

      <div class="sc-overlay-section">
        <div class="sc-overlay-section-title">${t('discord.display_options')}</div>
      </div>

      <div class="sc-overlay-toggle">
        <span class="sc-overlay-toggle-label">${t('discord.show_artist')}</span>
        <label class="sc-overlay-switch">
          <input type="checkbox" id="sc-discord-show-artist" checked>
          <span class="sc-overlay-switch-slider"></span>
        </label>
      </div>

      <div class="sc-overlay-toggle">
        <span class="sc-overlay-toggle-label">${t('discord.show_time')}</span>
        <label class="sc-overlay-switch">
          <input type="checkbox" id="sc-discord-show-time" checked>
          <span class="sc-overlay-switch-slider"></span>
        </label>
      </div>

      <div class="sc-overlay-toggle">
        <span class="sc-overlay-toggle-label">${t('discord.small_icon')}</span>
        <label class="sc-overlay-switch">
          <input type="checkbox" id="sc-discord-small-icon" checked>
          <span class="sc-overlay-switch-slider"></span>
        </label>
      </div>

      <div class="sc-overlay-toggle">
        <span class="sc-overlay-toggle-label">${t('discord.display_buttons')}</span>
        <label class="sc-overlay-switch">
          <input type="checkbox" id="sc-discord-buttons" checked>
          <span class="sc-overlay-switch-slider"></span>
        </label>
      </div>
      <div class="sc-overlay-hint">${t('discord.buttons_hint')}</div>

      <div class="sc-overlay-toggle">
        <span class="sc-overlay-toggle-label">${t('discord.artist_app_name')}</span>
        <label class="sc-overlay-switch">
          <input type="checkbox" id="sc-discord-artist-name">
          <span class="sc-overlay-switch-slider"></span>
        </label>
      </div>
      <div class="sc-overlay-hint">${t('discord.artist_hint')}</div>

      <div class="sc-overlay-section">
        <div class="sc-overlay-section-title">${t('discord.preview')}</div>
      </div>

      <div class="sc-overlay-toggle">
        <span class="sc-overlay-toggle-label">${t('discord.enable_preview')}</span>
        <label class="sc-overlay-switch">
          <input type="checkbox" id="sc-discord-enable-preview" checked>
          <span class="sc-overlay-switch-slider"></span>
        </label>
      </div>

      <div id="sc-discord-preview-wrap" style="margin-top: 12px;">
        <div style="background: var(--sc-bg); border-radius: 10px; padding: 12px 14px; border: 1px solid var(--sc-border);">
          <div id="sc-discord-preview-app" style="font-weight: 600; color: var(--sc-text); font-size: 12px; margin-bottom: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${t('discord.listening_to').replace('{name}', 'SixteenCloud')}</div>
          <div style="display: flex; gap: 12px; align-items: center;">
            <div style="position: relative; flex-shrink: 0;">
              <div id="sc-discord-preview-art" style="width: 72px; height: 72px; background: var(--sc-surface-raised); border-radius: 8px;"></div>
              <div id="sc-discord-preview-small-icon" style="position: absolute; bottom: -4px; right: -4px; width: 26px; height: 26px; background: var(--sc-bg) url(data:image/png;base64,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) center/68% no-repeat; border-radius: 50%; border: 3px solid var(--sc-bg); display: flex;"></div>
            </div>
            <div style="flex: 1; min-width: 0;">
              <div style="font-weight: 700; color: var(--sc-text); font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" id="sc-discord-preview-title">${t('discord.no_track')}</div>
              <div style="color: var(--sc-text-muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 1px;" id="sc-discord-preview-artist"></div>
              <div style="color: var(--sc-text-muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 1px;" id="sc-discord-preview-source">SixteenCloud</div>
              <div id="sc-discord-preview-time-row" style="display: none; align-items: center; gap: 8px; margin-top: 6px; font-size: 11px; color: var(--sc-text-muted); font-variant-numeric: tabular-nums;">
                <span id="sc-discord-preview-cur">0:00</span>
                <div style="flex: 1; height: 3px; border-radius: 2px; background: var(--sc-border-strong); overflow: hidden;">
                  <div id="sc-discord-preview-bar" style="height: 100%; width: 0%; background: var(--sc-text); border-radius: 2px;"></div>
                </div>
                <span id="sc-discord-preview-dur">0:00</span>
              </div>
            </div>
          </div>
          <div id="sc-discord-preview-btn" style="margin-top: 10px;">
            <div style="display: inline-block; padding: 6px 16px; background: var(--sc-surface-raised); border-radius: 4px; font-size: 12px; color: var(--sc-text); cursor: default;">${t('discord.listen_on_sc')}</div>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function getDiscordRpOverlayScript(): string {
  const _tr = JSON.stringify(getScriptTranslations([
    'discord.connected', 'discord.connecting', 'discord.not_connected', 'discord.no_track', 'discord.listening_to',
  ]));
  return `
    (function() {
      const panel = document.querySelector('[data-overlay="discord-rp"]');
      if (!panel || panel.dataset.initialized) return;
      panel.dataset.initialized = 'true';

      var _tr = ${_tr};
      function _t(k) { return _tr[k] || k; }

      const api = window.sixteenCloud;
      if (!api) return;

      const toggle = panel.querySelector('#sc-discord-toggle');
      const paused = panel.querySelector('#sc-discord-paused');
      const showArtist = panel.querySelector('#sc-discord-show-artist');
      const showTime = panel.querySelector('#sc-discord-show-time');
      const smallIcon = panel.querySelector('#sc-discord-small-icon');
      const buttons = panel.querySelector('#sc-discord-buttons');
      const artistName = panel.querySelector('#sc-discord-artist-name');
      const enablePreview = panel.querySelector('#sc-discord-enable-preview');
      const statusDot = panel.querySelector('#sc-discord-status-dot');
      const statusText = panel.querySelector('#sc-discord-status-text');
      const reconnectBtn = panel.querySelector('#sc-discord-reconnect');
      const previewTitle = panel.querySelector('#sc-discord-preview-title');
      const previewArtist = panel.querySelector('#sc-discord-preview-artist');
      const previewTimeRow = panel.querySelector('#sc-discord-preview-time-row');
      const previewCur = panel.querySelector('#sc-discord-preview-cur');
      const previewDur = panel.querySelector('#sc-discord-preview-dur');
      const previewBar = panel.querySelector('#sc-discord-preview-bar');
      const previewArt = panel.querySelector('#sc-discord-preview-art');
      const previewApp = panel.querySelector('#sc-discord-preview-app');
      const previewSmallIcon = panel.querySelector('#sc-discord-preview-small-icon');
      const previewBtn = panel.querySelector('#sc-discord-preview-btn');
      const previewWrap = panel.querySelector('#sc-discord-preview-wrap');
      let lastState = null;

      // Load saved preferences
      api.storeGet('discordRp').then(function(state) {
        if (!state) return;
        toggle.checked = state.enabled !== false;
        paused.checked = state.displayWhenPaused || false;
        showArtist.checked = state.showArtist !== false;
        showTime.checked = state.showTime !== false;
        smallIcon.checked = state.displaySmallIcon !== false;
        buttons.checked = state.displayButtons !== false;
        artistName.checked = state.useArtistName || false;
        enablePreview.checked = state.enablePreview !== false;
        previewSmallIcon.style.display = smallIcon.checked ? 'flex' : 'none';
        previewBtn.style.display = buttons.checked ? 'block' : 'none';
        updatePreviewVisibility();
        if (lastState) renderState(lastState);
      });

      function save(key, val) { api.storeSet('discordRp.' + key, val); }

      toggle.addEventListener('change', function() {
        api.discordToggle(toggle.checked);
      });
      if (reconnectBtn) {
        reconnectBtn.addEventListener('click', function() {
          api.discordReconnect();
        });
      }
      paused.addEventListener('change', function() { save('displayWhenPaused', paused.checked); });
      showArtist.addEventListener('change', function() {
        save('showArtist', showArtist.checked);
        if (lastState) renderState(lastState);
      });
      showTime.addEventListener('change', function() {
        save('showTime', showTime.checked);
        if (lastState) renderState(lastState);
      });
      smallIcon.addEventListener('change', function() {
        save('displaySmallIcon', smallIcon.checked);
        previewSmallIcon.style.display = smallIcon.checked ? 'flex' : 'none';
      });
      buttons.addEventListener('change', function() {
        save('displayButtons', buttons.checked);
        previewBtn.style.display = buttons.checked ? 'block' : 'none';
      });
      artistName.addEventListener('change', function() {
        save('useArtistName', artistName.checked);
        if (lastState) renderState(lastState);
      });
      enablePreview.addEventListener('change', function() {
        save('enablePreview', enablePreview.checked);
        updatePreviewVisibility();
      });

      function updatePreviewVisibility() {
        previewWrap.style.display = enablePreview.checked ? 'block' : 'none';
      }

      function renderState(state) {
        if (!state) return;
        lastState = state;
        if (!state.enabled) {
          statusDot.className = 'sc-overlay-status-dot gray';
          statusText.textContent = _t('discord.not_connected');
          if (reconnectBtn) reconnectBtn.style.display = 'none';
        } else if (state.connected) {
          statusDot.className = 'sc-overlay-status-dot green';
          statusText.textContent = _t('discord.connected');
          if (reconnectBtn) reconnectBtn.style.display = 'none';
        } else if (state.connecting) {
          statusDot.className = 'sc-overlay-status-dot yellow';
          statusText.textContent = _t('discord.connecting');
          if (reconnectBtn) reconnectBtn.style.display = 'none';
        } else {
          statusDot.className = 'sc-overlay-status-dot red';
          statusText.textContent = state.error || _t('discord.not_connected');
          if (reconnectBtn) reconnectBtn.style.display = 'inline-flex';
        }

        if (state.track) {
          var useArtist = artistName.checked && !!state.track.artist;
          var headerName = useArtist ? state.track.artist : 'SixteenCloud';
          previewApp.textContent = _t('discord.listening_to').replace('{name}', headerName);
          previewTitle.textContent = state.track.title || 'Unknown';
          var artistLine = useArtist
            ? state.track.artist
            : (showArtist.checked && state.track.artist ? ('by ' + state.track.artist) : '');
          previewArtist.textContent = artistLine;
          previewArtist.style.display = artistLine ? 'block' : 'none';
          if (showTime.checked && state.track.duration > 0 && state.track.currentTime !== undefined) {
            var cur = Math.max(0, Math.min(state.track.duration, state.track.currentTime));
            previewCur.textContent = formatTime(cur);
            previewDur.textContent = formatTime(state.track.duration);
            previewBar.style.width = Math.round((cur / state.track.duration) * 100) + '%';
            previewTimeRow.style.display = 'flex';
          } else {
            previewTimeRow.style.display = 'none';
          }
          if (state.track.artworkUrl) {
            previewArt.style.backgroundImage = 'url(' + state.track.artworkUrl + ')';
            previewArt.style.backgroundSize = 'cover';
            previewArt.style.borderRadius = '8px';
          }
        }
      }

      api.onDiscordState(renderState);
      if (api.discordGetState) {
        api.discordGetState().then(renderState);
      }

      function formatTime(s) {
        var m = Math.floor(s / 60);
        var sec = Math.floor(s % 60);
        return m + ':' + (sec < 10 ? '0' : '') + sec;
      }

    })();
  `;
}
