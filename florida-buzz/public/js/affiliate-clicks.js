/* Partner click measurement is separate from network commission attribution. */
(function () {
  'use strict';
  function track(event) {
    if ((event.type === 'click' && event.button !== 0) || (event.type === 'auxclick' && event.button !== 1)) return;
    var anchor = event.target && event.target.closest && event.target.closest('a[data-affiliate-partner]');
    if (!anchor || typeof window.gtag !== 'function') return;
    // Do not send search strings, emails, booking details, or full affiliate URLs.
    var path = window.location.pathname;
    var content = path.indexOf('/article/') === 0 ? path.slice('/article/'.length) : path;
    try {
      window.gtag('event', 'affiliate_click', {
        partner: anchor.dataset.affiliatePartner,
        placement: anchor.dataset.affiliatePlacement,
        destination: anchor.dataset.affiliateDestination,
        content_id: content.slice(0, 100),
        transport_type: 'beacon'
      });
    } catch (_) { /* Navigation must work even if analytics is unavailable. */ }
  }
  document.addEventListener('click', track);
  document.addEventListener('auxclick', track);
}());
