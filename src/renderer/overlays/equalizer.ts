import { t, getScriptTranslations } from '../../shared/i18n';
import { audioFxParams } from '../../shared/audio-fx';

const EQ_PLOT = { left: 42, right: 340, top: 12, bottom: 92, minHz: 32, maxHz: 16000, samples: 128 };

export function getEqualizerOverlayHTML(): string {
  const freqs = ['32', '64', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];
  const sliders = freqs.map(function(f, i) {
    return `
      <div class="sc-eq-band">
        <input type="range" min="-12" max="12" value="0" orient="vertical" class="sc-eq-slider" data-band="${i}" aria-label="${f} Hz">
        <span class="sc-eq-freq">${f}</span>
      </div>`;
  }).join('');

  const { left, right, top, bottom, minHz, maxHz } = EQ_PLOT;
  const middle = (top + bottom) / 2;
  const ticks = [32, 125, 500, 2000, 8000, 16000].map((hz) => {
    const x = left + (right - left) * Math.log(hz / minHz) / Math.log(maxHz / minHz);
    const label = hz >= 1000 ? `${hz / 1000}k` : hz;
    return { grid: `<path class="sc-eq-grid" d="M${x} ${top}V${bottom}"/>`,
      label: `<span class="sc-eq-axis sc-eq-axis-x" style="left:${(x / 360 * 100).toFixed(2)}%">${label}</span>` };
  });
  // The plot stretches to the panel width; labels live in HTML so they keep their size.
  const yLabel = (id: string, y: number, text: string) =>
    `<span class="sc-eq-axis sc-eq-axis-y"${id ? ` id="${id}"` : ''} style="top:${(y / 116 * 100).toFixed(2)}%">${text}</span>`;

  return `
    <div class="sc-overlay-header">
      <h2>${t('eq.title')}</h2>
    </div>
    <div class="sc-overlay-body">
      <div class="sc-overlay-toggle">
        <span class="sc-overlay-toggle-label">${t('eq.enable')}</span>
        <label class="sc-overlay-switch">
          <input type="checkbox" id="sc-eq-enabled">
          <span class="sc-overlay-switch-slider"></span>
        </label>
      </div>

      <div id="sc-eq-status" style="font-size: 12px; color: var(--sc-text-subtle); margin-top: 4px; margin-bottom: 8px;">
        ${t('eq.audio_hint')}
      </div>

      <div class="sc-overlay-group" style="margin-top: 12px;">
        <span class="sc-overlay-label">${t('eq.preset')}</span>
        <select class="sc-overlay-select" id="sc-eq-preset">
          <option value="flat">${t('eq.flat')}</option>
          <option value="bass">${t('eq.bass')}</option>
          <option value="treble">${t('eq.treble')}</option>
          <option value="vocal">${t('eq.vocal')}</option>
          <option value="rock">${t('eq.rock')}</option>
          <option value="electronic">${t('eq.electronic')}</option>
        </select>
        <div class="sc-eq-save-row">
          <input type="text" class="sc-overlay-input" id="sc-eq-custom-name" placeholder="${t('eq.preset_name')}">
          <button class="sc-overlay-btn sc-overlay-btn-secondary" id="sc-eq-save-custom">${t('eq.save')}</button>
        </div>
        <div id="sc-eq-custom-presets"></div>
      </div>

      <div class="sc-overlay-group" style="margin-top: 16px;">
        <span class="sc-overlay-label">${t('eq.bands')}</span>
        <div class="sc-eq-plot" role="img" aria-label="${t('eq.response')}">
          <svg class="sc-eq-response" viewBox="0 0 360 116" preserveAspectRatio="none" aria-hidden="true">
            ${ticks.map(tick => tick.grid).join('')}
            <path class="sc-eq-grid" d="M${left} ${top}H${right}M${left} ${bottom}H${right}"/>
            <path class="sc-eq-zero" d="M${left} ${middle}H${right}"/>
            <path id="sc-eq-curve" class="sc-eq-curve sc-eq-bypassed" d="M${left} ${middle}H${right}"/>
          </svg>
          ${yLabel('sc-eq-max', top, '+12')}${yLabel('', middle, '0 dB')}${yLabel('sc-eq-min', bottom, '−12')}
          ${ticks.map(tick => tick.label).join('')}
        </div>
        <div class="sc-eq-bands" id="sc-eq-bands">
          ${sliders}
        </div>
      </div>


      <div class="sc-overlay-group sc-fx-group" style="margin-top: 12px;">
        <span class="sc-overlay-label">${t('fx.title')}</span>
        <div class="sc-fx-row">
          <span class="sc-fx-name">${t('fx.preamp')}</span>
          <input type="range" min="-12" max="12" step="0.5" value="0" id="sc-fx-preamp" style="flex:1;accent-color:var(--sc-accent);">
          <span id="sc-fx-preamp-val" class="sc-fx-val">0.0 dB</span>
        </div>
        <div class="sc-fx-row">
          <span class="sc-fx-name">${t('fx.mode')}</span>
          <select class="sc-overlay-select" id="sc-fx-mode" style="flex:1;">
            <option value="off">${t('fx.mode_off')}</option>
            <option value="limiter">${t('fx.mode_limiter')}</option>
            <option value="normalize">${t('fx.mode_normalize')}</option>
          </select>
        </div>
        <div id="sc-fx-status" style="font-size:12px;color:var(--sc-text-subtle);margin-top:2px;"></div>
      </div>
    </div>
  `;
}

export function getEqualizerOverlayScript(): string {
  const _tr = JSON.stringify(getScriptTranslations([
    'eq.active', 'eq.waiting', 'fx.status_on', 'fx.status_wait', 'fx.status_off',
  ]));
  return `
    (function() {
      var panel = document.querySelector('[data-overlay="equalizer"]');
      if (!panel || panel.dataset.initialized) return;
      panel.dataset.initialized = 'true';

      var _tr = ${_tr};
      function _t(k) { return _tr[k] || k; }

      var api = window.sixteenCloud;
      if (!api) return;

      // ---- Preamp + limiter on the master bus (preload/audio-hook.ts) ----
      ${audioFxParams.toString()}
      var fxPreamp = panel.querySelector('#sc-fx-preamp');
      var fxPreampVal = panel.querySelector('#sc-fx-preamp-val');
      var fxMode = panel.querySelector('#sc-fx-mode');
      var fxStatus = panel.querySelector('#sc-fx-status');
      var fxState = { preamp: 0, mode: 'off' };
      var fxSaveTimer = null;
      var style = document.createElement('style');
      style.textContent = '.sc-fx-row{display:flex;align-items:center;gap:10px;margin-bottom:8px}' +
        '.sc-fx-name{font-size:12px;color:var(--sc-text-muted);min-width:72px}' +
        '.sc-fx-val{font-size:12px;color:var(--sc-text-muted);min-width:52px;text-align:right;font-variant-numeric:tabular-nums}' +
        '.sc-fx-row .sc-custom-dropdown{flex:1}';
      document.head.appendChild(style);

      function fxApply() {
        if (window.__scAudioFx) window.__scAudioFx.set(audioFxParams(fxState));
        var db = Number(fxState.preamp) || 0;
        fxPreampVal.textContent = (db > 0 ? '+' : '') + db.toFixed(1) + ' dB';
        fxStatusRender();
      }
      function fxStatusRender() {
        var off = fxState.mode === 'off' && !fxState.preamp;
        var st = window.__scAudioFx ? window.__scAudioFx.status() : { buses: 0, reduction: 0 };
        if (off) fxStatus.textContent = _t('fx.status_off');
        else if (!st.buses) fxStatus.textContent = _t('fx.status_wait');
        else fxStatus.textContent = _t('fx.status_on').replace('{db}', Math.abs(st.reduction).toFixed(1));
      }
      function fxSave() {
        if (fxSaveTimer) clearTimeout(fxSaveTimer);
        var value = { preamp: Number(fxState.preamp) || 0, mode: fxState.mode };
        fxSaveTimer = setTimeout(function() { fxSaveTimer = null; api.storeSet('audioFx', value).catch(function() {}); }, 200);
      }
      api.storeGet('audioFx').then(function(v) {
        if (v && typeof v === 'object') {
          fxState.preamp = Math.max(-12, Math.min(12, Number(v.preamp) || 0));
          fxState.mode = v.mode === 'limiter' || v.mode === 'normalize' ? v.mode : 'off';
        }
        fxPreamp.value = String(fxState.preamp);
        fxMode.value = fxState.mode;
        fxApply();
      }).catch(function() { fxApply(); });
      fxPreamp.addEventListener('input', function() {
        fxState.preamp = Math.max(-12, Math.min(12, Number(fxPreamp.value) || 0));
        fxApply();
        fxSave();
      });
      fxMode.addEventListener('change', function() {
        fxState.mode = fxMode.value === 'limiter' || fxMode.value === 'normalize' ? fxMode.value : 'off';
        fxApply();
        fxSave();
      });
      // Live gain-reduction readout while the panel is on screen.
      window.__scEvery(function() {
        var c = document.getElementById('sc-overlay-container');
        if (panel.classList.contains('active') && c && c.classList.contains('open')) fxStatusRender();
      }, 1000);

      var plot = ${JSON.stringify(EQ_PLOT)};
      var frequencies = Float32Array.from({ length: plot.samples }, function(_, i) {
        return plot.minHz * Math.pow(plot.maxHz / plot.minHz, i / (plot.samples - 1));
      });
      var PRESETS = {
        flat: [0,0,0,0,0,0,0,0,0,0],
        bass: [6,5,4,2,1,0,0,0,0,0],
        treble: [0,0,0,0,0,1,2,4,5,6],
        vocal: [-2,-1,0,2,4,4,3,1,0,-1],
        rock: [4,3,1,0,-1,0,2,3,4,4],
        electronic: [4,3,1,0,-1,-1,0,2,4,5]
      };

      var enabledToggle = panel.querySelector('#sc-eq-enabled');
      var presetSelect = panel.querySelector('#sc-eq-preset');
      var sliders = panel.querySelectorAll('.sc-eq-slider');
      var saveBtn = panel.querySelector('#sc-eq-save-custom');
      var customName = panel.querySelector('#sc-eq-custom-name');
      var customContainer = panel.querySelector('#sc-eq-custom-presets');
      var statusEl = panel.querySelector('#sc-eq-status');
      var curve = panel.querySelector('#sc-eq-curve');
      var maxLabel = panel.querySelector('#sc-eq-max');
      var minLabel = panel.querySelector('#sc-eq-min');

      var customPresets = {};

      // The bands are applied inside the audio hook's master bus (audio-hook.ts),
      // which every SoundCloud track chain flows through. Nothing here touches
      // SoundCloud's own nodes.
      var FLAT = [0,0,0,0,0,0,0,0,0,0];
      function fx() { return window.__scAudioFx; }
      function renderCurve(bands) {
        curve.classList.toggle('sc-eq-bypassed', !enabledToggle.checked);
        if (!fx() || !fx().eqResponse) return;
        var response = fx().eqResponse(bands, frequencies);
        var peak = Math.max(...Array.from(response, Math.abs));
        var limit = Math.max(12, Math.ceil(peak / 6) * 6);
        var path = Array.from(response, function(db, i) {
          var x = plot.left + (plot.right - plot.left) * i / (response.length - 1);
          var y = plot.top + (plot.bottom - plot.top) * (1 - db / limit) / 2;
          return (i ? 'L' : 'M') + x.toFixed(2) + ' ' + y.toFixed(2);
        }).join(' ');
        maxLabel.textContent = '+' + limit;
        minLabel.textContent = '−' + limit;
        curve.setAttribute('d', path);
      }
      function applyBands(bands) {
        if (fx() && fx().setEq) fx().setEq(enabledToggle.checked ? bands : FLAT);
        renderCurve(bands);
        renderStatus();
      }
      function renderStatus() {
        if (!enabledToggle.checked) { statusEl.textContent = ''; return; }
        var live = fx() && fx().status ? fx().status().buses > 0 : false;
        statusEl.textContent = live ? _t('eq.active') : _t('eq.waiting');
        statusEl.style.color = live ? 'var(--sc-success)' : 'var(--sc-warning)';
      }
      // Until something plays there is no bus; flip the status when it appears.
      window.__scEvery(function() { if (enabledToggle.checked) renderStatus(); }, 2000);

      function updateSliders(bands) {
        sliders.forEach(function(s, i) { s.value = bands[i] || 0; });
      }

      function getBands() {
        var bands = [];
        sliders.forEach(function(s) { bands.push(parseInt(s.value)); });
        return bands;
      }

      var saveTimer = null;
      function saveState() {
        if (saveTimer) clearTimeout(saveTimer);
        var state = {
          enabled: enabledToggle.checked,
          preset: presetSelect.value,
          bands: getBands(),
          customPresets: customPresets
        };
        saveTimer = setTimeout(function() {
          api.storeSet('equalizer', state);
          saveTimer = null;
        }, 150);
      }

      function renderCustomPresets() {
        var html = '';
        for (var name in customPresets) {
          html += '<div style="display:flex;align-items:center;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--sc-border)">' +
            '<span style="color:var(--sc-text);font-size:13px;cursor:pointer" class="sc-eq-custom-apply" data-name="' + window.__scEscapeHtml(name) + '">' + window.__scEscapeHtml(name) + '</span>' +
            '<button class="sc-overlay-btn-icon sc-eq-custom-del" data-name="' + window.__scEscapeHtml(name) + '" style="font-size:14px" data-sc-icon="x" aria-label="Remove"></button></div>';
        }
        customContainer.innerHTML = html;

        customContainer.querySelectorAll('.sc-eq-custom-apply').forEach(function(el) {
          el.addEventListener('click', function() {
            var n = el.getAttribute('data-name');
            if (customPresets[n]) { updateSliders(customPresets[n]); applyBands(getBands()); presetSelect.value = 'flat'; saveState(); }
          });
        });
        customContainer.querySelectorAll('.sc-eq-custom-del').forEach(function(el) {
          el.addEventListener('click', function() {
            delete customPresets[el.getAttribute('data-name')];
            renderCustomPresets();
            saveState();
          });
        });
      }

      // Load state
      api.storeGet('equalizer').then(function(state) {
        if (!state) return;
        enabledToggle.checked = !!state.enabled;
        presetSelect.value = state.preset || 'flat';
        customPresets = state.customPresets || {};
        if (state.bands && state.bands.length === 10) updateSliders(state.bands);
        renderCustomPresets();
        applyBands(getBands());
        paintEnabled();
      });

      // Bands stay editable while the equalizer is off, but must not look live.
      function paintEnabled() { panel.classList.toggle('sc-eq-off', !enabledToggle.checked); }
      paintEnabled();

      enabledToggle.addEventListener('change', function() {
        paintEnabled();
        if (window.__scStatusSet) window.__scStatusSet('eq', enabledToggle.checked);
        applyBands(getBands());
        saveState();
      });

      presetSelect.addEventListener('change', function() {
        var preset = PRESETS[presetSelect.value] || PRESETS.flat;
        updateSliders(preset);
        applyBands(preset);
        saveState();
      });

      sliders.forEach(function(s) {
        s.addEventListener('input', function() {
          applyBands(getBands());
          saveState();
        });
      });

      saveBtn.addEventListener('click', function() {
        var name = customName.value.trim();
        if (!name) return;
        customPresets[name] = getBands();
        customName.value = '';
        renderCustomPresets();
        saveState();
      });
    })();
  `;
}
