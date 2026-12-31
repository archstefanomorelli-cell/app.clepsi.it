// Il "postino" di Clepsi sul telefono (service worker).
//
// 1. Tiene una copia di Clepsi sul telefono, così si apre in fretta anche con
//    poca rete: i file con il nome "impronta" (programma, caratteri, icone,
//    suoni) non cambiano mai e si leggono dalla copia; la pagina si apre dalla
//    copia e intanto si scarica quella nuova, per la volta successiva.
//    I dati (database, funzioni del server) passano sempre dalla rete.
//    La copia non deve mai bloccare l'app: se non risponde entro ATTESA_COPIA
//    (su iPhone a volte resta appesa) si va in rete. Senza questo limite la
//    pagina restava bianca e nemmeno «aggiorna» la riapriva.
// 2. Riceve le notifiche mandate dal server anche ad app chiusa e, quando si
//    toccano, apre la schermata giusta. I testi arrivano già pronti dal server.
//    Su iPhone l'app può aprirsi sulla pagina iniziale lo stesso: per questo
//    lascia anche un appunto, che l'app legge (src/notifiche/apertura.ts).
//    E se l'app era aperta dietro l'iPhone non dice nemmeno del tocco: per
//    questo si segna ogni notifica mostrata, e l'app guarda se c'è ancora.

// v2: si riparte da una copia nuova, nel caso quella vecchia fosse rovinata.
const VERSIONE = 'clepsi-v2';
const FILE = `${VERSIONE}-file`;
const PAGINE = `${VERSIONE}-pagine`;
const ATTESA_COPIA = 1500;
// Gli stessi nomi sono in src/notifiche/apertura.ts.
const COPIA_APERTURA = 'clepsi-apertura';
const CHIAVE_APERTURA = '/apertura-da-notifica';
const CHIAVE_ARRIVATA = '/notifica-arrivata/';

// La risposta della copia, o niente se non c'è, se c'è un errore o se tarda più di ATTESA_COPIA.
function dallaCopia(nome, richiesta) {
  const copia = caches
    .open(nome)
    .then((cache) => cache.match(richiesta))
    .catch(() => undefined);
  const scaduta = new Promise((risolvi) => setTimeout(() => risolvi(undefined), ATTESA_COPIA));
  return Promise.race([copia, scaduta]);
}

// Tiene una copia della risposta, senza far aspettare nessuno.
function salvaCopia(nome, richiesta, risposta) {
  return caches
    .open(nome)
    .then((cache) => cache.put(richiesta, risposta))
    .catch(() => undefined);
}

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (evento) => {
  evento.waitUntil(
    caches
      .keys()
      .then((nomi) => Promise.all(nomi.filter((n) => !n.startsWith(VERSIONE) && n !== COPIA_APERTURA).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

// File che non cambiano mai: il loro nome contiene un'impronta del contenuto.
function fileFisso(url) {
  return url.pathname.startsWith('/_expo/static/') || url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icone/');
}

self.addEventListener('fetch', (evento) => {
  const richiesta = evento.request;
  if (richiesta.method !== 'GET') return;
  const url = new URL(richiesta.url);
  if (url.origin !== self.location.origin) return; // database e server: sempre dalla rete

  if (fileFisso(url)) {
    // Dalla copia; se non c'è, dalla rete (e se ne tiene copia).
    evento.respondWith(
      dallaCopia(FILE, richiesta).then(
        (copia) =>
          copia ||
          fetch(richiesta).then((risposta) => {
            if (risposta.ok) evento.waitUntil(salvaCopia(FILE, richiesta, risposta.clone()));
            return risposta;
          }),
      ),
    );
    return;
  }

  if (richiesta.mode === 'navigate') {
    // Tutte le schermate sono la stessa pagina: si apre dalla copia e intanto
    // si aggiorna. La prima volta (o senza copia) si aspetta la rete.
    const dallaRete = fetch(richiesta);
    dallaRete.catch(() => undefined); // se si usa la copia, un errore di rete non conta
    // La copia si rinnova sempre dalla pagina principale, qualunque schermata
    // si apra: su app.clepsi.it le altre (per esempio quella aperta da una
    // notifica) arrivano come "pagina non trovata" e non si potrebbero salvare.
    const nuovaCopia = fetch(new Request('/', { cache: 'no-cache' }))
      .then((risposta) => (risposta.ok ? salvaCopia(PAGINE, '/', risposta) : undefined))
      .catch(() => undefined);
    evento.waitUntil(nuovaCopia);
    evento.respondWith(dallaCopia(PAGINE, '/').then((copia) => copia || dallaRete));
  }
});

self.addEventListener('push', (evento) => {
  let dati = {};
  try {
    dati = evento.data ? evento.data.json() : {};
  } catch {
    dati = { body: evento.data ? evento.data.text() : '' };
  }
  const url = dati.url || '/';
  // Senza un'etichetta sua (la notifica di prova) ne prende una che non si ripete.
  const etichetta = dati.tag || `${url}-${Date.now()}`;
  // Su iPhone ogni notifica ricevuta va mostrata: niente notifiche silenziose.
  evento.waitUntil(
    self.registration
      .showNotification(dati.title || 'Clepsi', {
        body: dati.body || '',
        icon: '/icone/icona-192.png',
        badge: '/icone/icona-192.png',
        tag: etichetta,
        data: { url },
      })
      // Dopo averla mostrata: prima, all'app sembrerebbe già toccata.
      .then(() =>
        salvaCopia(COPIA_APERTURA, CHIAVE_ARRIVATA + encodeURIComponent(etichetta), new Response(JSON.stringify({ url, etichetta, quando: Date.now() }))),
      ),
  );
});

// L'appunto per l'app: la schermata da aprire e quando è stata toccata la notifica.
function lasciaAppunto(url) {
  return salvaCopia(COPIA_APERTURA, CHIAVE_APERTURA, new Response(JSON.stringify({ url, quando: Date.now() })));
}

self.addEventListener('notificationclick', (evento) => {
  evento.notification.close();
  const indirizzo = new URL((evento.notification.data && evento.notification.data.url) || '/', self.location.origin);
  // Senza aspettarlo: l'apertura della finestra deve partire subito dal tocco.
  const appunto = lasciaAppunto(indirizzo.pathname + indirizzo.search);
  evento.waitUntil(appunto);
  evento.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((finestre) => {
      for (const finestra of finestre) {
        if ('focus' in finestra) {
          // Se la finestra non si lascia spostare, ci pensa l'app con l'appunto.
          if ('navigate' in finestra) finestra.navigate(indirizzo.href).catch(() => undefined);
          const avviso = appunto.then(() => finestra.postMessage({ clepsi: 'notifica-toccata' }));
          return Promise.all([finestra.focus(), avviso]);
        }
      }
      return self.clients.openWindow(indirizzo.href);
    }),
  );
});
