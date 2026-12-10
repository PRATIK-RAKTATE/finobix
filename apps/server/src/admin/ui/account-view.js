const origin = window.location.origin;
const status = document.getElementById('status');

if (window.parent === window || window.credentialless !== true) {
  status.textContent = 'Open this account from the admin panel in Chrome or Edge.';
} else {
  const receive = (event) => {
    if (event.origin !== origin || event.source !== window.parent || event.data?.type !== 'finobix-account-session') return;
    if (!/^fbx_[A-Za-z0-9_-]{43}$/.test(event.data.accessToken)) return;
    try {
      localStorage.setItem('finobix_access_token', event.data.accessToken);
      window.removeEventListener('message', receive);
      window.parent.postMessage({ type: 'finobix-account-opened' }, origin);
      window.location.replace('/');
    } catch {
      status.textContent = 'Browser storage is unavailable for this account view.';
    }
  };
  window.addEventListener('message', receive);
  window.parent.postMessage({ type: 'finobix-account-ready' }, origin);
}
