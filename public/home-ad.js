// 廣告只在正式網址的 /guide 載入，訪客捲到版位附近才要一次。
(() => {
  const place = document.querySelector('.home-ad');
  // 頁內錨點（#about）沒關係，帶查詢參數就不放。
  if (!place || location.href.split('#')[0] !== place.dataset.at || !location.hostname.endsWith('.britad.com') || !('IntersectionObserver' in window)) return;
  const unit = place.querySelector('ins'), { nonce } = document.currentScript;
  const eligible = () => place.isConnected && unit.clientWidth >= 300;
  place.hidden = false;
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting || !eligible()) return;
    observer.disconnect();
    const loader = document.createElement('script');
    loader.async = true;
    loader.crossOrigin = 'anonymous';
    if (nonce) loader.nonce = nonce;
    loader.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + unit.dataset.adClient;
    loader.onerror = () => { place.hidden = true; };
    loader.onload = () => {
      if (!eligible()) { place.hidden = true; return; }
      (window.adsbygoogle ||= []).push({});
    };
    document.head.append(loader);
  }, { rootMargin: '120px 0px' });
  observer.observe(unit);
})();
