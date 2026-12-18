// Konfigurasi endpoint backend CoratCoret.
// Saat deploy ke Netlify, ubah BACKEND_URL ke URL Render/Railway kamu,
// atau atur window.CORATCORET_BACKEND_URL sebelum config.js dimuat.
(function initConfig(global) {
  const isLocalHost =
    global.location.hostname === 'localhost' ||
    global.location.hostname === '127.0.0.1' ||
    global.location.hostname === '';

  const defaultUrl = isLocalHost
    ? 'http://localhost:3001'
    : 'https://coratcoret-backend.onrender.com';

  global.CORATCORET_CONFIG = {
    BACKEND_URL: global.CORATCORET_BACKEND_URL || defaultUrl,
    RTC_ICE_SERVERS: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' }
    ]
  };
})(window);
