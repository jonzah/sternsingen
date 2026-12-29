// =========================================================================
// KONFIGURATION – Hier nach Schritt 2 der Anleitung deine Werte eintragen!
// =========================================================================
window.APP_CONFIG = {
  // Aus Supabase: Project Settings -> API (oder Data API)
  SUPABASE_URL: 'https://wtreadbzvwivwgpzstfw.supabase.co/rest/v1/',
  SUPABASE_ANON_KEY: 'sb_publishable_rd-5L0vPTNtWS8QeHVExwQ_W5Y1Kugi',

  // Karten-Design (kostenlos, ohne API-Key, auf OpenStreetMap-Basis)
  MAP_STYLE_PRIMARY: 'https://tiles.openfreemap.org/styles/bright',
  // Automatisches Fallback, falls der Haupt-Kartenserver kurz nicht erreichbar ist
  MAP_FALLBACK_TILES: [
    'https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png'
  ],

  // Gerlingen Start-Ansicht (wird automatisch auf Gebiete 1-20 eingepasst)
  DEFAULT_CENTER: [9.062, 48.798],
  DEFAULT_ZOOM: 13.5,

  // Ab diesem Zoom werden einzelne Häuser farbig und antippbar
  BUILDING_MIN_ZOOM: 15.2,

  // Sync- und GPS-Intervalle (schont Akku & mobile Daten)
  SYNC_INTERVAL_MS: 10000,         // Alle 10 s aktualisieren (nur wenn App sichtbar)
  GPS_MIN_INTERVAL_MS: 15000,      // Max. alle 15 s einen neuen GPS-Ping senden
  GPS_HEARTBEAT_MS: 25000,         // Auch im Stehen alle 25 s Lebenszeichen senden
  GPS_MIN_DISTANCE_M: 12,          // Oder nach 12 m Bewegung (frühestens nach 10 s)
  LOCATION_MAX_AGE_MIN: 10,        // Nach 10 Min ohne Ping automatisch ausblenden

  // Vordefinierte Gruppen (ohne Klarnamen!)
  GROUPS: [
    { name: 'Gruppe Stern',  color: '#eab308' },
    { name: 'Gruppe Engel',  color: '#2563eb' },
    { name: 'Gruppe Komet',  color: '#dc2626' },
    { name: 'Gruppe Krone',  color: '#7c3aed' },
    { name: 'Gruppe König',  color: '#059669' },
    { name: 'Gruppe Licht',  color: '#ea580c' },
    { name: 'Gruppe Kerze',  color: '#0891b2' },
    { name: 'Gruppe Bote',   color: '#db2777' },
    { name: 'Gruppe Frieden',color: '#4f46e5' },
    { name: 'Gruppe Hirte',  color: '#65a30d' }
  ],

  // Ersatzfarben für selbst eingegebene Gruppennamen
  EXTRA_COLORS: [
    '#e11d48', '#0284c7', '#16a34a', '#9333ea',
    '#d97706', '#0d9488', '#475569', '#c026d3'
  ],

  // Such-Grenzen für Adresssuche bei Sonderstandorten (Gerlingen Umgebung)
  SEARCH_BBOX: '9.02,48.775,9.10,48.82'
};
