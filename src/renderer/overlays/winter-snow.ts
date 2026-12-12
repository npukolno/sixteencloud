import { getLanguage, t } from '../../shared/i18n';
import { WINTER_SEASON_END } from '../../shared/winter-season';

export function getWinterSnowHTML(): string {
  const date = new Date(WINTER_SEASON_END).toLocaleDateString(getLanguage(), { dateStyle: 'long' });
  return `
      <div class="sc-overlay-toggle" id="sc-set-winter-snow-row" hidden>
        <div>
          <label class="sc-overlay-toggle-label" for="sc-set-winter-snow">${t('settings.winter_snow')}</label>
          <div class="sc-overlay-hint" id="sc-set-winter-snow-hint">${t('settings.winter_snow_desc', { date })}</div>
        </div>
        <label class="sc-overlay-switch">
          <input type="checkbox" id="sc-set-winter-snow" aria-describedby="sc-set-winter-snow-hint">
          <span class="sc-overlay-switch-slider"></span>
        </label>
      </div>
  `;
}

export function getWinterSnowScript(): string {
  return `
    (function() {
      const endsAt = ${WINTER_SEASON_END};
      const row = document.getElementById('sc-set-winter-snow-row');
      if (!row || Date.now() >= endsAt) return;
      document.documentElement.classList.add('sc-winter-season');
      const toggle = document.getElementById('sc-set-winter-snow');
      let layer;
      let enabled = false;
      let expiryTimer;

      function update() {
        const remaining = endsAt - Date.now();
        if (remaining <= 0) {
          row.hidden = true;
          document.documentElement.classList.remove('sc-winter-season');
          clearTimeout(expiryTimer);
          document.removeEventListener('visibilitychange', update);
        }
        if (!enabled || remaining <= 0 || document.hidden) {
          layer?.remove();
          layer = undefined;
          return;
        }
        if (layer?.isConnected) return;
        layer = document.createElement('div');
        layer.id = 'sc-winter-snow';
        layer.setAttribute('aria-hidden', 'true');
        for (let i = 0; i < 20; i++) {
          const flake = document.createElement('span');
          const duration = 13 + Math.random() * 12;
          flake.style.left = ((i + Math.random()) * 5) + '%';
          flake.style.opacity = 0.28 + Math.random() * 0.34;
          flake.style.setProperty('--sc-snow-size', (2 + Math.random() * 2) + 'px');
          flake.style.setProperty('--sc-snow-drift', (Math.random() * 100 - 50) + 'px');
          flake.style.animationDuration = duration + 's';
          flake.style.animationDelay = (-Math.random() * duration) + 's';
          layer.appendChild(flake);
        }
        document.body.appendChild(layer);
      }

      function scheduleExpiry() {
        update();
        const remaining = endsAt - Date.now();
        // The season may be longer than the largest browser timeout (~24 days).
        if (remaining > 0) expiryTimer = setTimeout(scheduleExpiry, Math.min(remaining, 2147483647));
      }

      document.addEventListener('visibilitychange', update);
      scheduleExpiry();
      return function(on) {
        enabled = on;
        toggle.checked = on;
        row.hidden = Date.now() >= endsAt;
        update();
      };
    })()
  `;
}
