// Messaggi Bisesi Gianluca — logica della chat in tempo reale.
//
// Rubrica separata (regola di Gianluca 25/12/2026): esistono in Messaggi
// solo i profili «msg-utenti». Struttura dati Firestore (prefisso «msg-»):
// - msg-utenti/<uid>: profilo { nome, username, email, emailLower, info,
//   foto (dataURL o ""), bloccati: [uid], creatoIl, ultimoAccesso, online }
// - msg-nomiutente/<username>: { uid } — reclamo del nome utente univoco
// - msg-richieste/<daUid>_<aUid>: { daUid, aUid, daNome, daUsername, daFoto,
//   stato: in-attesa|accettata|rifiutata, tsMs }
// - msg-conversazioni/<uidA>_<uidB> (uid in ordine alfabetico):
//   { partecipanti: [uidA, uidB], effimeriModo: mai|lettura|24ore,
//     ultimoMessaggio: { tipo, testo, mittente, tsMs } | null,
//     nonLetti: { <uid>: n }, creataIl, aggiornatoIl }
// - msg-conversazioni/<id>/msg-messaggi/<idMsg>: { mittente, tipo:
//   testo|foto|audio, testo, dati (dataURL per foto/audio), durataSec,
//   tsMs, creatoIl, lettoDa: [uid], ricevutoDa: [uid],
//   effimero: mai|lettura|24ore, scadeIl: ms | null }
import { initializeApp, getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc, updateDoc, addDoc, deleteDoc,
  query, where, orderBy, onSnapshot, serverTimestamp, increment,
  arrayUnion, arrayRemove, writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// === FUNZIONI PURE (testabili) ===
function normalizzaNomeUtente(testo) {
  return (testo || "").trim().toLowerCase().replace(/^@+/, "");
}
function validaNomeUtente(u) {
  if (!u) return "Scrivi un nome utente.";
  if (u.length < 3 || u.length > 20) return "Il nome utente deve avere da 3 a 20 caratteri.";
  if (!/^[a-z0-9._]+$/.test(u)) return "Usa solo lettere minuscole, numeri, punto e trattino basso.";
  if (!/^[a-z0-9]/.test(u)) return "Il nome utente deve iniziare con una lettera o un numero.";
  if (/[._]$/.test(u) || u.includes("..") || u.includes("__")) return "Niente punti o trattini doppi e niente punto alla fine.";
  return "";
}
// Scadenza di un messaggio effimero: ritorna il timestamp (ms) in cui il
// messaggio va cancellato per tutti, oppure null se non scade (ancora).
function scadenzaEffimeri(modo, tsInvio, tsLettura) {
  if (modo === "24ore") return tsInvio + 24 * 60 * 60 * 1000;
  if (modo === "lettura") return tsLettura ? tsLettura + 5000 : null;
  return null;
}
// Quanti messaggi di una lista non sono stati letti da me.
function contaNonLetti(messaggi, mioUid) {
  let n = 0;
  for (const m of messaggi || []) {
    if (m.mittente !== mioUid && !(m.lettoDa || []).includes(mioUid)) n++;
  }
  return n;
}
function idConversazione(uidA, uidB) {
  return [uidA, uidB].sort().join("_");
}
function idRichiesta(daUid, aUid) {
  return daUid + "_" + aUid;
}
function anteprimaMessaggio(msg) {
  if (!msg) return "";
  if (msg.tipo === "foto") return "📷 Foto";
  if (msg.tipo === "audio") return "🎤 Messaggio vocale";
  return (msg.testo || "").slice(0, 80);
}
// === FINE FUNZIONI PURE ===

const cfg = window.FIREBASE_CONFIG || {};
if (!cfg.apiKey || cfg.apiKey === "DA_INSERIRE") {
  // Configurazione mancante: il blocco di gate.js ha già avvisato l'utente.
} else {

let app;
try { app = initializeApp(cfg); } catch (e) { app = getApp(); }
const auth = getAuth(app);
const db = getFirestore(app);

const $ = (id) => document.getElementById(id);
const areaEl = $("area-messaggi");

let avviato = false;
let io = null;              // mio profilo msg-utenti (con uid)
let mioUid = "";
let profiliCache = {};      // uid -> profilo
let conversazioni = {};     // convId -> dati conversazione
let primaFotoConv = true;   // prima snapshot conversazioni (per le notifiche)
let ultimoVistoConv = {};   // convId -> tsMs dell'ultimo messaggio già noto
let chatAperta = null;      // { convId, altroUid }
let altroProfilo = null;    // profilo dell'interlocutore della chat aperta
let messaggiCorrenti = [];  // messaggi della chat aperta
let stopConv = null, stopRichiesteIn = null, stopRichiesteOut = null,
    stopMioProfilo = null, stopMessaggi = null, stopAltroProfilo = null;

function iniziali(nome) {
  return (nome || "?").trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
}

function riempiAvatar(el, profilo) {
  if (!el) return;
  el.innerHTML = "";
  if (profilo && profilo.foto) {
    const im = document.createElement("img");
    im.src = profilo.foto;
    im.alt = "";
    el.appendChild(im);
  } else {
    el.textContent = iniziali(profilo ? profilo.nome : "?");
  }
}

function formatOra(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return d.getHours().toString().padStart(2, "0") + ":" + d.getMinutes().toString().padStart(2, "0");
}

function formatQuando(ts) {
  if (!ts) return "";
  const ora = new Date();
  const d = new Date(ts);
  const stessoGiorno = d.toDateString() === ora.toDateString();
  const ieri = new Date(ora.getTime() - 86400000).toDateString() === d.toDateString();
  if (stessoGiorno) return formatOra(ts);
  if (ieri) return "Ieri";
  return d.toLocaleDateString("it-IT", { day: "2-digit", month: "2-digit", year: "2-digit" });
}

function formatUltimoAccesso(p) {
  if (!p) return "";
  const adesso = Date.now();
  if (p.online && p.ultimoAccesso && adesso - p.ultimoAccesso < 90000) return "online";
  if (p.ultimoAccesso) {
    const d = new Date(p.ultimoAccesso);
    if (d.toDateString() === new Date(adesso).toDateString()) return "ultimo accesso oggi alle " + formatOra(p.ultimoAccesso);
    if (d.toDateString() === new Date(adesso - 86400000).toDateString()) return "ultimo accesso ieri alle " + formatOra(p.ultimoAccesso);
    return "ultimo accesso il " + d.toLocaleDateString("it-IT");
  }
  return "";
}

function msgBox(id, testo, ok) {
  const el = $(id);
  if (!el) return;
  el.textContent = testo;
  el.className = "auth-msg " + (ok ? "ok" : "errore");
  if (id === "chat-msg") el.classList.add("chat-msg");
  el.style.display = "block";
  if (ok) setTimeout(() => { el.style.display = "none"; }, 5000);
}

async function profiloDi(uid, forza) {
  if (!forza && profiliCache[uid]) return profiliCache[uid];
  try {
    const snap = await getDoc(doc(db, "msg-utenti", uid));
    if (snap.exists()) {
      profiliCache[uid] = Object.assign({ uid: uid }, snap.data());
      return profiliCache[uid];
    }
  } catch (e) {}
  return null;
}

// ---------- Avvio ----------
async function avvia(user, profilo) {
  if (avviato || !user || !profilo) return;
  avviato = true;
  mioUid = user.uid;
  io = profilo;
  profiliCache[mioUid] = profilo;

  riempiAvatar($("mio-avatar"), io);
  $("mio-nome").textContent = io.nome || "";
  $("mio-username").textContent = "@" + (io.username || "");

  battitoPresenza();
  setInterval(battitoPresenza, 25000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") battitoPresenza();
  });
  window.addEventListener("beforeunload", () => {
    updateDoc(doc(db, "msg-utenti", mioUid), { online: false, ultimoAccesso: Date.now() }).catch(() => {});
  });

  // Il mio profilo: aggiornamenti in diretta (blocchi compresi).
  stopMioProfilo = onSnapshot(doc(db, "msg-utenti", mioUid), (snap) => {
    if (!snap.exists()) return;
    io = Object.assign({ uid: mioUid }, snap.data());
    profiliCache[mioUid] = io;
    riempiAvatar($("mio-avatar"), io);
    $("mio-nome").textContent = io.nome || "";
    $("mio-username").textContent = "@" + (io.username || "");
    disegnaBloccati();
    disegnaConversazioni();
    aggiornaComposer();
  });

  ascoltaConversazioni();
  ascoltaRichieste();
  collegaComandi();
  aggiornaPulsanteNotifiche();
  setInterval(() => { if (chatAperta) pulisciEffimeri(); }, 20000);
}

function battitoPresenza() {
  if (!mioUid) return;
  updateDoc(doc(db, "msg-utenti", mioUid), { online: true, ultimoAccesso: Date.now() }).catch(() => {});
}

// Gate (gate.js) sblocca l'area e annuncia l'accesso con profilo verificato.
document.addEventListener("msg-accesso", (ev) => {
  if (ev.detail) avvia(ev.detail.user, ev.detail.profilo);
});
if (window.MSG_ACCESSO) avvia(window.MSG_ACCESSO.user, window.MSG_ACCESSO.profilo);
// Rete di sicurezza: se la sessione è già attiva, prova ad avviare da solo.
onAuthStateChanged(auth, async (user) => {
  if (avviato || !user || !user.emailVerified) return;
  const p = await profiloDi(user.uid, true);
  if (p) avvia(user, p);
});

// ---------- Conversazioni: elenco ----------
function ascoltaConversazioni() {
  const q = query(collection(db, "msg-conversazioni"), where("partecipanti", "array-contains", mioUid));
  stopConv = onSnapshot(q, async (snap) => {
    const nuovi = {};
    snap.forEach((d) => { nuovi[d.id] = Object.assign({ id: d.id }, d.data()); });
    // Notifiche per i messaggi appena arrivati (non alla prima lettura).
    if (!primaFotoConv) {
      for (const id of Object.keys(nuovi)) {
        const um = nuovi[id].ultimoMessaggio;
        if (um && um.mittente !== mioUid && um.tsMs && ultimoVistoConv[id] !== um.tsMs) {
          const altroUid = (nuovi[id].partecipanti || []).find((x) => x !== mioUid);
          const p = await profiloDi(altroUid);
          notificaNuovoMessaggio(p, um, id);
        }
      }
    }
    conversazioni = nuovi;
    ultimoVistoConv = {};
    for (const id of Object.keys(nuovi)) {
      if (nuovi[id].ultimoMessaggio) ultimoVistoConv[id] = nuovi[id].ultimoMessaggio.tsMs;
    }
    primaFotoConv = false;
    disegnaConversazioni();
    aggiornaTitolo();
    if (chatAperta && conversazioni[chatAperta.convId]) {
      const sel = $("select-effimeri");
      if (sel && document.activeElement !== sel) sel.value = conversazioni[chatAperta.convId].effimeriModo || "mai";
    }
  });
}

function totaleNonLetti() {
  let n = 0;
  for (const id of Object.keys(conversazioni)) {
    n += (conversazioni[id].nonLetti || {})[mioUid] || 0;
  }
  return n;
}

function aggiornaTitolo() {
  const n = totaleNonLetti();
  document.title = (n > 0 ? "(" + n + ") " : "") + "Messaggi Bisesi Gianluca — Chat gratuita uno a uno in tempo reale";
}

function notificaNuovoMessaggio(profilo, um, convId) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  if (chatAperta && chatAperta.convId === convId && document.visibilityState === "visible") return;
  try {
    const noti = new Notification((profilo ? profilo.nome : "Nuovo messaggio") + " — Messaggi", {
      body: anteprimaMessaggio(um),
      icon: "icon-192.png",
      tag: "msg-" + convId
    });
    noti.onclick = () => { window.focus(); noti.close(); };
  } catch (e) {}
}

async function disegnaConversazioni() {
  const box = $("elenco-conversazioni");
  if (!box) return;
  const bloccati = (io && io.bloccati) || [];
  const lista = Object.values(conversazioni)
    .filter((c) => {
      const altro = (c.partecipanti || []).find((x) => x !== mioUid);
      return altro && !bloccati.includes(altro);
    })
    .sort((a, b) => (b.aggiornatoIl || 0) - (a.aggiornatoIl || 0));
  $("conversazioni-vuote").style.display = lista.length ? "none" : "block";
  box.innerHTML = "";
  for (const c of lista) {
    const altroUid = c.partecipanti.find((x) => x !== mioUid);
    const p = await profiloDi(altroUid);
    const riga = document.createElement("div");
    riga.className = "voce-conv" + (chatAperta && chatAperta.convId === c.id ? " attiva" : "");
    const av = document.createElement("span");
    av.className = "avatar";
    riempiAvatar(av, p);
    const testi = document.createElement("div");
    testi.className = "vc-testi";
    const nome = document.createElement("div");
    nome.className = "vc-nome";
    nome.textContent = p ? p.nome : "Utente Messaggi";
    const ant = document.createElement("div");
    ant.className = "vc-anteprima";
    const um = c.ultimoMessaggio;
    ant.textContent = um ? ((um.mittente === mioUid ? "Tu: " : "") + anteprimaMessaggio(um)) : "Conversazione aperta: scrivetevi!";
    testi.appendChild(nome);
    testi.appendChild(ant);
    riga.appendChild(av);
    riga.appendChild(testi);
    const destra = document.createElement("div");
    destra.style.textAlign = "right";
    const ora = document.createElement("div");
    ora.className = "vc-ora";
    ora.textContent = um ? formatQuando(um.tsMs) : "";
    destra.appendChild(ora);
    const nl = (c.nonLetti || {})[mioUid] || 0;
    if (nl > 0 && !(chatAperta && chatAperta.convId === c.id)) {
      const b = document.createElement("span");
      b.className = "badge-nonletti";
      b.textContent = nl;
      destra.appendChild(b);
    }
    riga.appendChild(destra);
    riga.addEventListener("click", () => apriChat(c.id, altroUid));
    box.appendChild(riga);
  }
}

// ---------- Richieste di connessione ----------
function ascoltaRichieste() {
  const qIn = query(collection(db, "msg-richieste"), where("aUid", "==", mioUid));
  stopRichiesteIn = onSnapshot(qIn, (snap) => {
    const bloccati = (io && io.bloccati) || [];
    const inAttesa = [];
    snap.forEach((d) => {
      const r = Object.assign({ id: d.id }, d.data());
      if (r.stato === "in-attesa" && !bloccati.includes(r.daUid)) inAttesa.push(r);
    });
    inAttesa.sort((a, b) => (b.tsMs || 0) - (a.tsMs || 0));
    disegnaRichieste(inAttesa);
  });
  const qOut = query(collection(db, "msg-richieste"), where("daUid", "==", mioUid));
  stopRichiesteOut = onSnapshot(qOut, (snap) => {
    const inAttesa = [];
    snap.forEach((d) => {
      const r = Object.assign({ id: d.id }, d.data());
      if (r.stato === "in-attesa") inAttesa.push(r);
    });
    inAttesa.sort((a, b) => (b.tsMs || 0) - (a.tsMs || 0));
    disegnaRichiesteUscita(inAttesa);
  });
}

function disegnaRichieste(lista) {
  const sezione = $("sezione-richieste");
  const box = $("elenco-richieste");
  const badge = $("richieste-badge");
  if (!sezione || !box) return;
  if (lista.length) {
    sezione.style.display = "block";
    badge.style.display = "inline-flex";
    badge.textContent = lista.length;
  } else if (!$("elenco-richieste-uscita").children.length) {
    sezione.style.display = "none";
  } else {
    badge.style.display = "none";
  }
  if (!lista.length) badge.style.display = "none";
  box.innerHTML = "";
  for (const r of lista) {
    const riga = document.createElement("div");
    riga.className = "riga-richiesta";
    const av = document.createElement("span");
    av.className = "avatar";
    riempiAvatar(av, { nome: r.daNome, foto: r.daFoto });
    const testi = document.createElement("div");
    testi.className = "rr-testi";
    const nome = document.createElement("div");
    nome.className = "rr-nome";
    nome.textContent = r.daNome || "Utente Messaggi";
    const sub = document.createElement("div");
    sub.className = "rr-sub";
    sub.textContent = "@" + (r.daUsername || "") + " vuole collegarsi con te";
    testi.appendChild(nome);
    testi.appendChild(sub);
    const bOk = document.createElement("button");
    bOk.type = "button";
    bOk.className = "pulsante";
    bOk.textContent = "Accetta";
    bOk.addEventListener("click", () => accettaRichiesta(r));
    const bNo = document.createElement("button");
    bNo.type = "button";
    bNo.className = "pulsante pulsante-secondario";
    bNo.textContent = "Rifiuta";
    bNo.addEventListener("click", () => rifiutaRichiesta(r));
    riga.appendChild(av);
    riga.appendChild(testi);
    riga.appendChild(bOk);
    riga.appendChild(bNo);
    box.appendChild(riga);
  }
}

async function disegnaRichiesteUscita(lista) {
  const sezione = $("sezione-richieste");
  const box = $("elenco-richieste-uscita");
  if (!sezione || !box) return;
  if (lista.length) sezione.style.display = "block";
  box.innerHTML = "";
  for (const r of lista) {
    const p = await profiloDi(r.aUid);
    const riga = document.createElement("div");
    riga.className = "riga-richiesta";
    const av = document.createElement("span");
    av.className = "avatar";
    riempiAvatar(av, p);
    const testi = document.createElement("div");
    testi.className = "rr-testi";
    const nome = document.createElement("div");
    nome.className = "rr-nome";
    nome.textContent = p ? p.nome : "Utente Messaggi";
    const sub = document.createElement("div");
    sub.className = "rr-sub";
    sub.textContent = "Richiesta inviata, in attesa di risposta";
    testi.appendChild(nome);
    testi.appendChild(sub);
    const bAnnulla = document.createElement("button");
    bAnnulla.type = "button";
    bAnnulla.className = "pulsante pulsante-secondario";
    bAnnulla.textContent = "Annulla";
    bAnnulla.addEventListener("click", async () => {
      try { await deleteDoc(doc(db, "msg-richieste", r.id)); } catch (e) {}
    });
    riga.appendChild(av);
    riga.appendChild(testi);
    riga.appendChild(bAnnulla);
    box.appendChild(riga);
  }
}

async function accettaRichiesta(r) {
  try {
    const convId = idConversazione(mioUid, r.daUid);
    const rif = doc(db, "msg-conversazioni", convId);
    const esistente = await getDoc(rif);
    if (!esistente.exists()) {
      await setDoc(rif, {
        partecipanti: [mioUid, r.daUid].sort(),
        effimeriModo: "mai",
        ultimoMessaggio: null,
        nonLetti: { [mioUid]: 0, [r.daUid]: 0 },
        creataIl: Date.now(),
        aggiornatoIl: Date.now()
      });
    }
    await updateDoc(doc(db, "msg-richieste", r.id), { stato: "accettata" });
    // Se esisteva anche una mia richiesta verso di lui, si chiude da sola.
    try { await deleteDoc(doc(db, "msg-richieste", idRichiesta(mioUid, r.daUid))); } catch (e) {}
    apriChat(convId, r.daUid);
  } catch (e) {
    msgBox("aggiungi-msg", "Non sono riuscito ad accettare la richiesta: riprova tra poco.", false);
  }
}

async function rifiutaRichiesta(r) {
  try {
    await updateDoc(doc(db, "msg-richieste", r.id), { stato: "rifiutata" });
  } catch (e) {}
}

// ---------- Contatti bloccati ----------
async function disegnaBloccati() {
  const sezione = $("sezione-bloccati");
  const box = $("elenco-bloccati");
  if (!sezione || !box || !io) return;
  const bloccati = io.bloccati || [];
  sezione.style.display = bloccati.length ? "block" : "none";
  box.innerHTML = "";
  for (const uid of bloccati) {
    const p = await profiloDi(uid);
    const riga = document.createElement("div");
    riga.className = "riga-bloccato";
    const av = document.createElement("span");
    av.className = "avatar";
    riempiAvatar(av, p);
    const testi = document.createElement("div");
    testi.className = "rr-testi";
    const nome = document.createElement("div");
    nome.className = "rr-nome";
    nome.textContent = p ? p.nome : "Utente Messaggi";
    const sub = document.createElement("div");
    sub.className = "rr-sub";
    sub.textContent = p ? "@" + p.username : "";
    testi.appendChild(nome);
    testi.appendChild(sub);
    const b = document.createElement("button");
    b.type = "button";
    b.className = "pulsante pulsante-secondario";
    b.textContent = "Sblocca";
    b.addEventListener("click", () => sbloccaContatto(uid));
    riga.appendChild(av);
    riga.appendChild(testi);
    riga.appendChild(b);
    box.appendChild(riga);
  }
}

async function sbloccaContatto(uid) {
  try {
    await updateDoc(doc(db, "msg-utenti", mioUid), { bloccati: arrayRemove(uid) });
    msgBox("aggiungi-msg", "Contatto sbloccato: potrà di nuovo inviarti richieste.", true);
  } catch (e) {
    msgBox("aggiungi-msg", "Non sono riuscito a sbloccare il contatto: riprova tra poco.", false);
  }
}

async function bloccaContatto(uid) {
  try {
    await updateDoc(doc(db, "msg-utenti", mioUid), { bloccati: arrayUnion(uid) });
    // Le richieste in sospeso tra i due si chiudono.
    for (const id of [idRichiesta(mioUid, uid), idRichiesta(uid, mioUid)]) {
      try {
        const snap = await getDoc(doc(db, "msg-richieste", id));
        if (snap.exists() && snap.data().stato === "in-attesa") {
          await updateDoc(doc(db, "msg-richieste", id), { stato: "rifiutata" });
        }
      } catch (e) {}
    }
    if (chatAperta && chatAperta.altroUid === uid) tornaElenco();
  } catch (e) {
    msgBox("chat-msg", "Non sono riuscito a bloccare il contatto: riprova tra poco.", false);
  }
}

// ---------- Chat aperta ----------
function tornaElenco() {
  document.body.classList.remove("chat-aperta");
}

async function apriChat(convId, altroUid) {
  chatAperta = { convId: convId, altroUid: altroUid };
  document.body.classList.add("chat-aperta");
  $("chat-vuota").style.display = "none";
  const contenuto = $("chat-contenuto");
  contenuto.style.display = "flex";
  if (stopMessaggi) { stopMessaggi(); stopMessaggi = null; }
  if (stopAltroProfilo) { stopAltroProfilo(); stopAltroProfilo = null; }

  altroProfilo = await profiloDi(altroUid, true);
  disegnaTestataChat();

  // Profilo dell'altro in diretta: presenza e blocchi verso di me.
  stopAltroProfilo = onSnapshot(doc(db, "msg-utenti", altroUid), (snap) => {
    if (snap.exists()) {
      altroProfilo = Object.assign({ uid: altroUid }, snap.data());
      profiliCache[altroUid] = altroProfilo;
      disegnaTestataChat();
      aggiornaComposer();
    }
  });

  const conv = conversazioni[convId];
  if (conv) $("select-effimeri").value = conv.effimeriModo || "mai";

  const q = query(collection(db, "msg-conversazioni", convId, "msg-messaggi"), orderBy("tsMs", "asc"));
  stopMessaggi = onSnapshot(q, (snap) => {
    messaggiCorrenti = [];
    snap.forEach((d) => messaggiCorrenti.push(Object.assign({ id: d.id }, d.data())));
    segnaRicevutiLetti();
    pulisciEffimeri();
    disegnaMessaggi();
  });

  // Azzeramento dei miei non letti in questa conversazione.
  try {
    await updateDoc(doc(db, "msg-conversazioni", convId), { ["nonLetti." + mioUid]: 0 });
  } catch (e) {}
  disegnaConversazioni();
}

function disegnaTestataChat() {
  if (!altroProfilo) return;
  riempiAvatar($("chat-avatar"), altroProfilo);
  $("chat-nome").textContent = altroProfilo.nome + " (@" + altroProfilo.username + ")";
  const pres = $("chat-presenza");
  const testo = formatUltimoAccesso(altroProfilo);
  pres.textContent = testo;
  pres.className = "ch-presenza" + (testo === "online" ? " online" : "");
}

function ioHoBloccatoAltro() {
  return chatAperta && ((io && io.bloccati) || []).includes(chatAperta.altroUid);
}
function altroHaBloccatoMe() {
  return altroProfilo && (altroProfilo.bloccati || []).includes(mioUid);
}

function aggiornaComposer() {
  if (!chatAperta) return;
  const nota = $("bloccato-nota");
  const composer = $("composer");
  if (ioHoBloccatoAltro()) {
    nota.textContent = "Hai bloccato questo contatto: sbloccalo dalla sezione «Contatti bloccati» per tornare a scrivere.";
    nota.style.display = "block";
    composer.style.display = "none";
  } else if (altroHaBloccatoMe()) {
    nota.textContent = "Non puoi inviare messaggi a questo contatto.";
    nota.style.display = "block";
    composer.style.display = "none";
  } else {
    nota.style.display = "none";
    composer.style.display = "flex";
  }
}

// Segna come ricevuti e letti i messaggi dell'altro nella chat aperta.
async function segnaRicevutiLetti() {
  if (!chatAperta) return;
  const batch = writeBatch(db);
  let ops = 0;
  for (const m of messaggiCorrenti) {
    if (m.mittente === mioUid) continue;
    const campi = {};
    if (!(m.ricevutoDa || []).includes(mioUid)) campi.ricevutoDa = arrayUnion(mioUid);
    if (!(m.lettoDa || []).includes(mioUid) && document.visibilityState === "visible") campi.lettoDa = arrayUnion(mioUid);
    if (Object.keys(campi).length) {
      batch.update(doc(db, "msg-conversazioni", chatAperta.convId, "msg-messaggi", m.id), campi);
      ops++;
    }
  }
  if (ops) { try { await batch.commit(); } catch (e) {} }
}

// Cancellazione reale dei messaggi effimeri scaduti (lato client).
async function pulisciEffimeri() {
  if (!chatAperta) return;
  const adesso = Date.now();
  for (const m of messaggiCorrenti) {
    const rif = doc(db, "msg-conversazioni", chatAperta.convId, "msg-messaggi", m.id);
    // «Dopo la lettura»: appena il destinatario ha letto, parte il conto (5 secondi).
    if (m.effimero === "lettura" && !m.scadeIl) {
      const destinatario = m.mittente === mioUid ? chatAperta.altroUid : mioUid;
      if ((m.lettoDa || []).includes(destinatario)) {
        const scade = scadenzaEffimeri("lettura", m.tsMs, adesso);
        updateDoc(rif, { scadeIl: scade }).catch(() => {});
        m.scadeIl = scade;
      }
    }
    if (m.scadeIl && m.scadeIl <= adesso) {
      deleteDoc(rif).catch(() => {});
    }
  }
}

function disegnaMessaggi() {
  const box = $("chat-messaggi");
  if (!box || !chatAperta) return;
  const conv = conversazioni[chatAperta.convId];
  const modo = (conv && conv.effimeriModo) || "mai";
  box.innerHTML = "";
  if (modo !== "mai") {
    const avv = document.createElement("div");
    avv.className = "avviso-effimero";
    avv.textContent = modo === "lettura"
      ? "⏳ Messaggi effimeri attivi: spariscono per tutti pochi secondi dopo la lettura. Attenzione: uno screenshot è sempre possibile."
      : "⏳ Messaggi effimeri attivi: spariscono per tutti 24 ore dopo l'invio. Attenzione: uno screenshot è sempre possibile.";
    box.appendChild(avv);
  }
  const adesso = Date.now();
  let giornoPrecedente = "";
  for (const m of messaggiCorrenti) {
    if (m.scadeIl && m.scadeIl <= adesso) continue; // in cancellazione
    const giorno = new Date(m.tsMs).toDateString();
    if (giorno !== giornoPrecedente) {
      giornoPrecedente = giorno;
      const sep = document.createElement("div");
      sep.className = "separatore-giorno";
      sep.textContent = formatQuando(m.tsMs) === formatOra(m.tsMs) ? "Oggi" : new Date(m.tsMs).toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" });
      box.appendChild(sep);
    }
    const bolla = document.createElement("div");
    bolla.className = "bolla " + (m.mittente === mioUid ? "mia" : "sua");
    if (m.tipo === "foto" && m.dati) {
      const im = document.createElement("img");
      im.className = "foto-msg";
      im.src = m.dati;
      im.alt = "Foto inviata in chat";
      bolla.appendChild(im);
    } else if (m.tipo === "audio" && m.dati) {
      const au = document.createElement("audio");
      au.controls = true;
      au.src = m.dati;
      bolla.appendChild(au);
    } else {
      const t = document.createElement("div");
      t.className = "testo";
      t.textContent = m.testo || "";
      bolla.appendChild(t);
    }
    const meta = document.createElement("div");
    meta.className = "meta";
    let metaTesto = formatOra(m.tsMs);
    if (m.effimero === "lettura") metaTesto += " · effimero (dopo la lettura)";
    if (m.effimero === "24ore") metaTesto += " · effimero (24 ore)";
    meta.textContent = metaTesto;
    if (m.mittente === mioUid) {
      const sp = document.createElement("span");
      const letto = (m.lettoDa || []).includes(chatAperta.altroUid);
      const ricevuto = (m.ricevutoDa || []).includes(chatAperta.altroUid);
      sp.className = "spunte" + (letto ? " letto" : "");
      sp.textContent = letto || ricevuto ? "✓✓" : "✓";
      sp.title = letto ? "Letto" : (ricevuto ? "Consegnato" : "Inviato");
      meta.appendChild(sp);
    }
    bolla.appendChild(meta);
    box.appendChild(bolla);
  }
  box.scrollTop = box.scrollHeight;
}

// ---------- Invio messaggi ----------
function puoScrivere() {
  if (!chatAperta) return false;
  if (ioHoBloccatoAltro()) { msgBox("chat-msg", "Hai bloccato questo contatto: sbloccalo per scrivere.", false); return false; }
  if (altroHaBloccatoMe()) { msgBox("chat-msg", "Non puoi inviare messaggi a questo contatto.", false); return false; }
  return true;
}

async function inviaMessaggio(tipo, testo, dati, durataSec) {
  if (!puoScrivere()) return false;
  const conv = conversazioni[chatAperta.convId];
  const modo = (conv && conv.effimeriModo) || "mai";
  const adesso = Date.now();
  const msg = {
    mittente: mioUid,
    tipo: tipo,
    testo: testo || "",
    dati: dati || "",
    durataSec: durataSec || 0,
    tsMs: adesso,
    creatoIl: serverTimestamp(),
    lettoDa: [mioUid],
    ricevutoDa: [mioUid],
    effimero: modo,
    scadeIl: scadenzaEffimeri(modo, adesso, null)
  };
  try {
    await addDoc(collection(db, "msg-conversazioni", chatAperta.convId, "msg-messaggi"), msg);
    await updateDoc(doc(db, "msg-conversazioni", chatAperta.convId), {
      ultimoMessaggio: { tipo: tipo, testo: tipo === "testo" ? (testo || "") : anteprimaMessaggio(msg), mittente: mioUid, tsMs: adesso },
      aggiornatoIl: adesso,
      ["nonLetti." + chatAperta.altroUid]: increment(1)
    });
    return true;
  } catch (e) {
    msgBox("chat-msg", "Invio non riuscito (" + ((e && e.code) || "errore") + "): riprova tra poco.", false);
    return false;
  }
}

async function inviaTesto() {
  const input = $("input-testo");
  const testo = input.value.trim();
  if (!testo) return;
  if (await inviaMessaggio("testo", testo, "", 0)) {
    input.value = "";
    input.style.height = "auto";
  }
}

// Comprime un'immagine lato client: lato massimo e JPEG, finché sta sotto il tetto.
function comprimiImmagine(file, latoMax, tettoByte) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      let scala = Math.min(1, latoMax / Math.max(img.width, img.height));
      let qualita = 0.82;
      let risultato = "";
      for (let giro = 0; giro < 8; giro++) {
        const w = Math.max(1, Math.round(img.width * scala));
        const h = Math.max(1, Math.round(img.height * scala));
        const cv = document.createElement("canvas");
        cv.width = w; cv.height = h;
        cv.getContext("2d").drawImage(img, 0, 0, w, h);
        risultato = cv.toDataURL("image/jpeg", qualita);
        const byte = Math.round((risultato.length - risultato.indexOf(",") - 1) * 3 / 4);
        if (byte <= tettoByte) break;
        if (qualita > 0.45) qualita -= 0.12; else scala *= 0.8;
      }
      resolve(risultato);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("immagine non leggibile")); };
    img.src = url;
  });
}

// ---------- Registrazione messaggi vocali ----------
let registratore = null;
let pezziAudio = [];
let timerReg = null;
let inizioReg = 0;
let annullaReg = false;

async function iniziaRegistrazione() {
  if (!puoScrivere()) return;
  if (!navigator.mediaDevices || !window.MediaRecorder) {
    msgBox("chat-msg", "Questo browser non supporta la registrazione vocale: prova con Chrome o Safari aggiornati.", false);
    return;
  }
  try {
    const flusso = await navigator.mediaDevices.getUserMedia({ audio: true });
    pezziAudio = [];
    annullaReg = false;
    registratore = new MediaRecorder(flusso, { audioBitsPerSecond: 32000 });
    registratore.addEventListener("dataavailable", (ev) => { if (ev.data && ev.data.size) pezziAudio.push(ev.data); });
    registratore.addEventListener("stop", () => {
      flusso.getTracks().forEach((t) => t.stop());
      clearInterval(timerReg);
      $("barra-registrazione").style.display = "none";
      if (annullaReg) return;
      const durata = Math.round((Date.now() - inizioReg) / 1000);
      const blob = new Blob(pezziAudio, { type: registratore.mimeType || "audio/webm" });
      const lettore = new FileReader();
      lettore.onload = async () => {
        const dati = lettore.result;
        if (typeof dati === "string" && dati.length > 950000) {
          msgBox("chat-msg", "Il messaggio vocale è troppo pesante per essere inviato: prova a registrarne uno più corto.", false);
          return;
        }
        await inviaMessaggio("audio", "", dati, durata);
      };
      lettore.readAsDataURL(blob);
    });
    inizioReg = Date.now();
    registratore.start(250);
    $("barra-registrazione").style.display = "flex";
    $("tempo-registrazione").textContent = "0:00";
    timerReg = setInterval(() => {
      const sec = Math.floor((Date.now() - inizioReg) / 1000);
      $("tempo-registrazione").textContent = Math.floor(sec / 60) + ":" + (sec % 60).toString().padStart(2, "0");
      if (sec >= 120 && registratore && registratore.state === "recording") registratore.stop();
    }, 500);
  } catch (e) {
    msgBox("chat-msg", "Non riesco ad accedere al microfono: controlla i permessi del browser e riprova.", false);
  }
}

function fermaRegistrazione(annulla) {
  annullaReg = annulla;
  if (registratore && registratore.state === "recording") registratore.stop();
}

// ---------- Aggiungi contatto ----------
async function aggiungiContatto() {
  const input = $("input-aggiungi");
  const valore = input.value.trim();
  if (!valore) { msgBox("aggiungi-msg", "Digita il nome utente o l'email registrata della persona che vuoi aggiungere.", false); return; }
  const btn = $("btn-aggiungi");
  btn.disabled = true;
  try {
    let target = null;
    if (valore.includes("@")) {
      const q = query(collection(db, "msg-utenti"), where("emailLower", "==", valore.toLowerCase()));
      const snap = await getDocs(q);
      snap.forEach((d) => { target = Object.assign({ uid: d.id }, d.data()); });
    } else {
      const username = normalizzaNomeUtente(valore);
      const errU = validaNomeUtente(username);
      if (errU) { msgBox("aggiungi-msg", errU, false); return; }
      const rifNome = await getDoc(doc(db, "msg-nomiutente", username));
      if (rifNome.exists()) target = await profiloDi(rifNome.data().uid, true);
    }
    if (!target) {
      msgBox("aggiungi-msg", "Nessun profilo Messaggi trovato con questo nome utente o questa email: controlla che siano scritti in modo esatto e che la persona si sia iscritta a Messaggi.", false);
      return;
    }
    if (target.uid === mioUid) {
      msgBox("aggiungi-msg", "Questo è il tuo profilo: aggiungi un'altra persona!", false);
      return;
    }
    if (((io && io.bloccati) || []).includes(target.uid)) {
      msgBox("aggiungi-msg", "Hai bloccato questo contatto: sbloccalo dalla sezione «Contatti bloccati» prima di inviargli una richiesta.", false);
      return;
    }
    if ((target.bloccati || []).includes(mioUid)) {
      msgBox("aggiungi-msg", "Non è possibile inviare la richiesta a questo utente.", false);
      return;
    }
    const convId = idConversazione(mioUid, target.uid);
    if (conversazioni[convId]) {
      msgBox("aggiungi-msg", "Siete già collegati: apro la vostra conversazione.", true);
      apriChat(convId, target.uid);
      return;
    }
    const miaRichiesta = await getDoc(doc(db, "msg-richieste", idRichiesta(mioUid, target.uid)));
    if (miaRichiesta.exists() && miaRichiesta.data().stato === "in-attesa") {
      msgBox("aggiungi-msg", "Hai già inviato una richiesta a " + target.nome + ": è in attesa della sua risposta.", false);
      return;
    }
    const suaRichiesta = await getDoc(doc(db, "msg-richieste", idRichiesta(target.uid, mioUid)));
    if (suaRichiesta.exists() && suaRichiesta.data().stato === "in-attesa") {
      msgBox("aggiungi-msg", target.nome + " ti ha già mandato una richiesta: accettala dalla sezione «Richieste» qui sotto.", true);
      return;
    }
    await setDoc(doc(db, "msg-richieste", idRichiesta(mioUid, target.uid)), {
      daUid: mioUid,
      aUid: target.uid,
      daNome: io.nome || "",
      daUsername: io.username || "",
      daFoto: io.foto || "",
      stato: "in-attesa",
      tsMs: Date.now()
    });
    input.value = "";
    msgBox("aggiungi-msg", "Richiesta inviata a " + target.nome + " (@" + target.username + "): potrete scrivervi appena la accetta.", true);
  } catch (e) {
    msgBox("aggiungi-msg", "Qualcosa non ha funzionato (" + ((e && e.code) || "errore") + "): riprova tra poco.", false);
  } finally {
    btn.disabled = false;
  }
}

// ---------- Notifiche ----------
function aggiornaPulsanteNotifiche() {
  const btn = $("btn-notifiche");
  if (!btn) return;
  if (!("Notification" in window)) { btn.style.display = "none"; return; }
  if (Notification.permission === "granted") { btn.style.display = "none"; return; }
  btn.style.display = "inline-block";
}

// ---------- Comandi dell'interfaccia ----------
function collegaComandi() {
  $("btn-aggiungi").addEventListener("click", aggiungiContatto);
  $("input-aggiungi").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") { ev.preventDefault(); aggiungiContatto(); }
  });
  $("btn-indietro").addEventListener("click", tornaElenco);
  $("btn-invia").addEventListener("click", inviaTesto);
  const inputTesto = $("input-testo");
  inputTesto.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); inviaTesto(); }
  });
  inputTesto.addEventListener("input", () => {
    inputTesto.style.height = "auto";
    inputTesto.style.height = Math.min(110, inputTesto.scrollHeight) + "px";
  });
  $("btn-foto").addEventListener("click", () => $("input-foto").click());
  $("input-foto").addEventListener("change", async (ev) => {
    const f = ev.target.files && ev.target.files[0];
    ev.target.value = "";
    if (!f) return;
    if (!/^image\//.test(f.type)) { msgBox("chat-msg", "Scegli un file immagine da inviare.", false); return; }
    try {
      const dati = await comprimiImmagine(f, 1280, 700 * 1024);
      await inviaMessaggio("foto", "", dati, 0);
    } catch (e) {
      msgBox("chat-msg", "Non riesco a preparare questa foto: provane un'altra.", false);
    }
  });
  $("btn-mic").addEventListener("click", iniziaRegistrazione);
  $("btn-invia-audio").addEventListener("click", () => fermaRegistrazione(false));
  $("btn-annulla-audio").addEventListener("click", () => fermaRegistrazione(true));
  $("select-effimeri").addEventListener("change", async (ev) => {
    if (!chatAperta) return;
    try {
      await updateDoc(doc(db, "msg-conversazioni", chatAperta.convId), { effimeriModo: ev.target.value });
      msgBox("chat-msg", ev.target.value === "mai"
        ? "Messaggi effimeri disattivati: i nuovi messaggi resteranno nella chat."
        : "Messaggi effimeri attivi: i nuovi messaggi spariranno per tutti " + (ev.target.value === "lettura" ? "pochi secondi dopo la lettura." : "24 ore dopo l'invio."), true);
    } catch (e) {
      msgBox("chat-msg", "Non sono riuscito a cambiare l'impostazione degli effimeri.", false);
    }
  });
  $("btn-blocca-chat").addEventListener("click", async () => {
    if (!chatAperta || !altroProfilo) return;
    if (window.confirm("Vuoi bloccare " + altroProfilo.nome + "? Non potrà più inviarti richieste né messaggi e la conversazione si chiuderà. Potrai sbloccarlo dalla sezione «Contatti bloccati».")) {
      await bloccaContatto(chatAperta.altroUid);
    }
  });
  const btnNot = $("btn-notifiche");
  if (btnNot) btnNot.addEventListener("click", async () => {
    if (!("Notification" in window)) return;
    try {
      await Notification.requestPermission();
      aggiornaPulsanteNotifiche();
    } catch (e) {}
  });
}

} // fine blocco configurazione Firebase
