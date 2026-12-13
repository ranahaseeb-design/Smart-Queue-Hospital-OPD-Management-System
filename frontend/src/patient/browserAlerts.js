// Browser notifications for patients (FR-11). Every queue notification already arrives live over
// the socket ("notification" event); when the patient has allowed it, it is also shown as a
// system notification, so "It's your turn" is seen even when the tab is in the background.
// Uses the browser's own Notification API: no extra service or package.

export function alertsSupported() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

/** 'granted' | 'denied' | 'default' | 'unsupported' */
export function alertsPermission() {
  return alertsSupported() ? window.Notification.permission : 'unsupported';
}

/** Ask the browser for permission (must be called from a click). Returns the new permission. */
export async function enableAlerts() {
  if (!alertsSupported()) return 'unsupported';
  try {
    return await window.Notification.requestPermission();
  } catch {
    return window.Notification.permission;
  }
}

/** Show one notification when permission was given; quietly does nothing otherwise. */
export function showAlert(message) {
  if (alertsPermission() !== 'granted' || !message) return;
  try {
    // eslint-disable-next-line no-new
    new window.Notification('Smart OPD', { body: String(message), icon: '/logo.png', tag: 'smart-opd' });
  } catch {
    /* some mobile browsers only allow notifications from a service worker */
  }
}
