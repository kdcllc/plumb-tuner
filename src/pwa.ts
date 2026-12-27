/** Offline use, updates and the browser's install dialog. */

export interface PwaCallbacks {
  /** A new version waits. `apply` switches to it and reloads the page. */
  onUpdate: (apply: () => void) => void;
  /** `install` opens the browser's install dialog; null when there is none to open. */
  onInstallable: (install: (() => void) | null) => void;
}

/** Chromium only, so not in TypeScript's own types. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
}

export function setupPwa({ onUpdate, onInstallable }: PwaCallbacks): void {
  offerInstall(onInstallable);
  if (import.meta.env.PROD) void registerWorker(onUpdate);
}

function offerInstall(onInstallable: PwaCallbacks['onInstallable']): void {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    onInstallable(() => {
      // The dialog opens once per event. If it is turned down, the browser may send another.
      onInstallable(null);
      (event as InstallPromptEvent).prompt().catch(() => {});
    });
  });
  window.addEventListener('appinstalled', () => onInstallable(null));
}

async function registerWorker(onUpdate: PwaCallbacks['onUpdate']): Promise<void> {
  let container: ServiceWorkerContainer;
  let registration: ServiceWorkerRegistration;
  try {
    container = navigator.serviceWorker;
    registration = await container.register('./sw.js');
  } catch {
    return; // No worker here (old browser, private window). The app still works online.
  }

  let applying = false;
  let reloaded = false;
  const reload = () => {
    if (!reloaded) location.reload();
    reloaded = true;
  };
  // Also fires on the first visit and when another tab updates: neither may reload this page.
  container.addEventListener('controllerchange', () => {
    if (applying) reload();
  });

  const apply = () => {
    applying = true;
    // Nothing waits any more when another tab has already switched to the new version.
    if (registration.waiting) registration.waiting.postMessage('take-over');
    else reload();
  };
  const offerWaiting = () => {
    // Without an active worker this is the first visit, not an update.
    if (registration.waiting && registration.active) onUpdate(apply);
  };
  const watch = (worker: ServiceWorker | null) => {
    if (!worker) return;
    // Set, not added: the same worker can come past twice.
    worker.onstatechange = () => {
      if (worker.state === 'installed') offerWaiting();
    };
  };

  offerWaiting();
  watch(registration.installing); // The browser may have found it before this code ran.
  registration.addEventListener('updatefound', () => watch(registration.installing));
}
