// HK Bus Live — Leaflet Map Controller (LandsD Official Map, Satellite, CARTO Auto, Direction Arrows)

import { Prefs } from './db.js';
import { escapeHtml } from './utils.js';

const TILE_URLS = {
  LANDSD_BASE: 'https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/basemap/WGS84/{z}/{x}/{y}.png',
  LANDSD_IMAGERY: 'https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/imagery/WGS84/{z}/{x}/{y}.png',
  LANDSD_LABEL_TC: 'https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/label/hk/tc/WGS84/{z}/{x}/{y}.png',
  LANDSD_LABEL_EN: 'https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/label/hk/en/WGS84/{z}/{x}/{y}.png',
  CARTO_LIGHT: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png',
  CARTO_DARK: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
};

function isSystemDark() {
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export class BusMapController {
  constructor(containerEl, { lang = 'TC', onPinClick, onLocateClick } = {}) {
    this.container = containerEl;
    this.lang = lang;
    this.onPinClick = onPinClick || (() => {});
    this.onLocateClick = onLocateClick || null;
    this.style = Prefs.getMapStyle();
    this.lastBounds = null;
    this.routeSegments = [];
    this.routeArrowColor = '#FFFFFF';
    this.baseLayer = null;
    this.labelLayer = null;
    this.markersLayer = null;
    this.polylineLayer = null;
    this.userMarker = null;
    this.arrowCanvas = null;
    this._layerMenuOpen = false;

    this._initMap();
    this._initControls();
    this._applyBaseLayers();

    this._darkMq = window.matchMedia('(prefers-color-scheme: dark)');
    this._onSchemeChange = () => {
      if (this.style === 'CARTO_AUTO') this._applyBaseLayers();
    };
    this._darkMq.addEventListener?.('change', this._onSchemeChange);
  }

  _initMap() {
    const L = window.L;
    this.container.innerHTML = '';
    const mapDiv = document.createElement('div');
    mapDiv.className = 'leaflet-host';
    this.container.appendChild(mapDiv);

    this.map = L.map(mapDiv, {
      center: [22.3193, 114.1694],
      zoom: 13,
      minZoom: 10,
      maxZoom: 19,
      zoomControl: false,
      attributionControl: false,
    });

    this.polylineLayer = L.layerGroup().addTo(this.map);
    this.markersLayer = L.layerGroup().addTo(this.map);

    // Custom overlay canvas for crisp screen-space route direction arrows (~56 px spacing)
    this.arrowCanvas = document.createElement('canvas');
    this.arrowCanvas.className = 'route-arrows-canvas';
    this.map.getPanes().overlayPane.appendChild(this.arrowCanvas);
    this.map.on('move zoom zoomend resize moveend', () => this._drawArrows());
  }

  _initControls() {
    // Top-right layer button + menu
    const topRight = document.createElement('div');
    topRight.className = 'map-ctrl-top-right';
    topRight.innerHTML = `
      <button type="button" class="map-fab" data-action="layers" aria-label="Map layers">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polygon points="12 2 2 7 12 12 22 7 12 2"></polygon>
          <polyline points="2 17 12 22 22 17"></polyline>
          <polyline points="2 12 12 17 22 12"></polyline>
        </svg>
      </button>
      <div class="map-layer-menu hidden" data-role="layer-menu"></div>
    `;
    this.container.appendChild(topRight);

    // Bottom-right recenter / locate buttons
    const botRight = document.createElement('div');
    botRight.className = 'map-ctrl-bottom-right';
    botRight.innerHTML = `
      <button type="button" class="map-fab" data-action="fit" aria-label="Fit bounds">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="3"></circle>
          <path d="M3 9V5a2 2 0 0 1 2-2h4M21 9V5a2 2 0 0 0-2-2h-4M3 15v4a2 2 0 0 0 2 2h4M21 15v4a2 2 0 0 1-2 2h-4"></path>
        </svg>
      </button>
      ${
        this.onLocateClick
          ? `<button type="button" class="map-fab" data-action="locate" aria-label="Locate me">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="4"></circle>
                <path d="M12 2v3M12 19v3M2 12h3M19 12h3"></path>
              </svg>
            </button>`
          : ''
      }
    `;
    this.container.appendChild(botRight);

    // Attribution badge
    this.attrEl = document.createElement('div');
    this.attrEl.className = 'map-attribution';
    this.container.appendChild(this.attrEl);

    // Loading capsule for road geometry
    this.loadingEl = document.createElement('div');
    this.loadingEl.className = 'map-loading-pill hidden';
    this.container.appendChild(this.loadingEl);

    this.layerMenuEl = topRight.querySelector('[data-role="layer-menu"]');
    topRight.querySelector('[data-action="layers"]').addEventListener('click', (e) => {
      e.stopPropagation();
      this._layerMenuOpen = !this._layerMenuOpen;
      this._renderLayerMenu();
    });
    botRight.querySelector('[data-action="fit"]').addEventListener('click', (e) => {
      e.stopPropagation();
      this.fitToBounds();
    });
    botRight.querySelector('[data-action="locate"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onLocateClick?.();
    });
    this.map.on('click', () => {
      if (this._layerMenuOpen) {
        this._layerMenuOpen = false;
        this._renderLayerMenu();
      }
    });
  }

  _renderLayerMenu() {
    if (!this._layerMenuOpen) {
      this.layerMenuEl.classList.add('hidden');
      return;
    }
    const items = [
      { id: 'LANDSD_MAP', tc: '地政總署地圖', en: 'Lands Dept Map' },
      { id: 'LANDSD_SATELLITE', tc: '地政總署衛星圖', en: 'Satellite Imagery' },
      { id: 'CARTO_AUTO', tc: 'CARTO 淺／深色', en: 'CARTO Auto' },
    ];
    this.layerMenuEl.innerHTML = items
      .map(
        (it) => `
        <button type="button" class="map-layer-opt ${this.style === it.id ? 'active' : ''}" data-style="${it.id}">
          <span>${this.lang === 'TC' ? it.tc : it.en}</span>
          <span>${this.style === it.id ? '✓' : ''}</span>
        </button>`
      )
      .join('');
    this.layerMenuEl.classList.remove('hidden');
    this.layerMenuEl.querySelectorAll('[data-style]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.style = btn.getAttribute('data-style');
        Prefs.setMapStyle(this.style);
        this._layerMenuOpen = false;
        this._renderLayerMenu();
        this._applyBaseLayers();
      });
    });
  }

  _applyBaseLayers() {
    const L = window.L;
    if (this.baseLayer) {
      this.map.removeLayer(this.baseLayer);
      this.baseLayer = null;
    }
    if (this.labelLayer) {
      this.map.removeLayer(this.labelLayer);
      this.labelLayer = null;
    }

    if (this.style === 'LANDSD_MAP' || this.style === 'LANDSD_SATELLITE') {
      const baseUrl = this.style === 'LANDSD_SATELLITE' ? TILE_URLS.LANDSD_IMAGERY : TILE_URLS.LANDSD_BASE;
      this.baseLayer = L.tileLayer(baseUrl, { minZoom: 10, maxZoom: 19, crossOrigin: true }).addTo(this.map);
      const labelUrl = this.lang === 'TC' ? TILE_URLS.LANDSD_LABEL_TC : TILE_URLS.LANDSD_LABEL_EN;
      this.labelLayer = L.tileLayer(labelUrl, { minZoom: 10, maxZoom: 19, crossOrigin: true }).addTo(this.map);
      this.attrEl.textContent = this.lang === 'TC' ? '地圖來自地政總署' : 'Map from Lands Department';
    } else {
      const url = isSystemDark() ? TILE_URLS.CARTO_DARK : TILE_URLS.CARTO_LIGHT;
      this.baseLayer = L.tileLayer(url, { minZoom: 10, maxZoom: 19, subdomains: 'abc', crossOrigin: true }).addTo(this.map);
      this.attrEl.textContent = '© OpenStreetMap · CARTO';
    }
    this.baseLayer.bringToBack();
    this.labelLayer?.bringToFront();
  }

  setLanguage(lang) {
    if (this.lang === lang) return;
    this.lang = lang;
    this._applyBaseLayers();
    if (this._layerMenuOpen) this._renderLayerMenu();
  }

  setLoadingLine(loading) {
    if (!loading) {
      this.loadingEl.classList.add('hidden');
      return;
    }
    this.loadingEl.textContent = this.lang === 'TC' ? '正在繪製真實馬路路線...' : 'Loading road route...';
    this.loadingEl.classList.remove('hidden');
  }

  update({
    pins = [],
    drawPolyline = false,
    routeLineColor = '#DA251D',
    routeArrowColor = '#FFFFFF',
    routeSegments = [],
    userLocation = null,
    focusLatLon = null,
    autoFit = false,
  }) {
    const L = window.L;
    this.polylineLayer.clearLayers();
    this.markersLayer.clearLayers();
    this.routeArrowColor = routeArrowColor;

    let activeSegs = [];
    if (drawPolyline) {
      const stopCoords = pins.map((p) => [p.lat, p.lon]);
      activeSegs = routeSegments.length > 0 ? routeSegments : stopCoords.length >= 2 ? [stopCoords] : [];
      const isPreview = routeSegments.length === 0;
      const haloColor = isSystemDark() ? 'rgba(10,14,20,0.85)' : 'rgba(255,255,255,0.92)';
      for (const seg of activeSegs) {
        if (seg.length < 2) continue;
        L.polyline(seg, {
          color: haloColor,
          weight: isPreview ? 7 : 9,
          opacity: isPreview ? 0.5 : 0.9,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false,
        }).addTo(this.polylineLayer);
        L.polyline(seg, {
          color: routeLineColor,
          weight: isPreview ? 4 : 5.5,
          opacity: isPreview ? 0.55 : 0.96,
          dashArray: isPreview ? '8 8' : null,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false,
        }).addTo(this.polylineLayer);
      }
    }
    this.routeSegments = activeSegs;

    const boundsPts = [];
    for (const pin of pins) {
      boundsPts.push([pin.lat, pin.lon]);
      const sz = pin.isHighlighted ? 20 : 14;
      const borderW = pin.isHighlighted ? 3 : 2;
      const icon = L.divIcon({
        className: 'bus-stop-marker-wrap',
        iconSize: [sz, sz],
        iconAnchor: [sz / 2, sz / 2],
        html: `<div class="bus-stop-marker" style="width:${sz}px;height:${sz}px;background:${pin.color};border:${borderW}px solid #ffffff;"></div>`,
      });
      const marker = L.marker([pin.lat, pin.lon], { icon }).addTo(this.markersLayer);
      marker.bindTooltip(`<strong>${escapeHtml(pin.title)}</strong><br>${escapeHtml(pin.snippet)}`, {
        direction: 'top',
        offset: [0, -8],
      });
      marker.on('click', () => this.onPinClick(pin));
    }

    if (this.userMarker) {
      this.map.removeLayer(this.userMarker);
      this.userMarker = null;
    }
    if (userLocation) {
      boundsPts.push(userLocation);
      const uIcon = L.divIcon({
        className: 'user-loc-wrap',
        iconSize: [20, 20],
        iconAnchor: [10, 10],
        html: '<div class="user-loc-dot"></div>',
      });
      this.userMarker = L.marker(userLocation, { icon: uIcon, interactive: false }).addTo(this.map);
    }

    if (boundsPts.length > 0) {
      this.lastBounds = L.latLngBounds(boundsPts);
    }
    if (focusLatLon) {
      this.map.setView(focusLatLon, Math.max(this.map.getZoom(), 16), { animate: true });
    } else if (autoFit && this.lastBounds) {
      this.fitToBounds();
    }

    this._drawArrows();
  }

  fitToBounds() {
    if (!this.lastBounds) return;
    if (this.lastBounds.getNorthEast().equals(this.lastBounds.getSouthWest())) {
      this.map.setView(this.lastBounds.getCenter(), 16, { animate: true });
    } else {
      this.map.fitBounds(this.lastBounds, { padding: [46, 46], maxZoom: 16 });
    }
  }

  _drawArrows() {
    if (!this.arrowCanvas || !this.map) return;
    const size = this.map.getSize();
    const dpr = window.devicePixelRatio || 1;
    const panePos = this.map.containerPointToLayerPoint([0, 0]);
    window.L.DomUtil.setPosition(this.arrowCanvas, panePos);

    if (this.arrowCanvas.width !== Math.round(size.x * dpr) || this.arrowCanvas.height !== Math.round(size.y * dpr)) {
      this.arrowCanvas.width = Math.round(size.x * dpr);
      this.arrowCanvas.height = Math.round(size.y * dpr);
      this.arrowCanvas.style.width = `${size.x}px`;
      this.arrowCanvas.style.height = `${size.y}px`;
    }

    const ctx = this.arrowCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.x, size.y);

    if (!this.routeSegments.length) return;

    const spacing = 56;
    const halfLen = 4.5;
    const halfSpread = 3.8;
    const pad = 24;

    ctx.strokeStyle = this.routeArrowColor;
    ctx.lineWidth = 2.0;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.beginPath();
    for (const seg of this.routeSegments) {
      if (seg.length < 2) continue;
      let distSince = spacing * 0.45;
      let prev = this.map.latLngToContainerPoint(seg[0]);
      for (let i = 1; i < seg.length; i++) {
        const curr = this.map.latLngToContainerPoint(seg[i]);
        const dx = curr.x - prev.x;
        const dy = curr.y - prev.y;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 0.5) continue;

        let traveled = 0;
        while (distSince + (segLen - traveled) >= spacing) {
          const step = spacing - distSince;
          traveled += step;
          const t = traveled / segLen;
          const ax = prev.x + dx * t;
          const ay = prev.y + dy * t;
          if (ax >= -pad && ax <= size.x + pad && ay >= -pad && ay <= size.y + pad) {
            const ux = dx / segLen;
            const uy = dy / segLen;
            const px = -uy;
            const py = ux;
            ctx.moveTo(ax - ux * halfLen + px * halfSpread, ay - uy * halfLen + py * halfSpread);
            ctx.lineTo(ax + ux * halfLen, ay + uy * halfLen);
            ctx.lineTo(ax - ux * halfLen - px * halfSpread, ay - uy * halfLen - py * halfSpread);
          }
          distSince = 0;
        }
        distSince += segLen - traveled;
        prev = curr;
      }
    }
    ctx.stroke();
  }

  invalidateSize() {
    setTimeout(() => {
      this.map?.invalidateSize();
      this._drawArrows();
    }, 60);
  }

  destroy() {
    this._darkMq?.removeEventListener?.('change', this._onSchemeChange);
    if (this.map) {
      this.map.remove();
      this.map = null;
    }
  }
}
