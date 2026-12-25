// Blocco di Messaggi per chi non ha completato l'accesso.
// Regola di Gianluca (25/12/2026): Messaggi ha le SUE registrazioni separate.
// L'app si sblocca SOLO se: utente loggato E email verificata (link di
// Firebase oppure codice OTP via email: il segno OTP sta su Firestore
// «utenti»/<uid>) E profilo Messaggi esistente (documento «msg-utenti»/<uid>
// creato dalla pagina account). Chi ha solo l'account degli altri siti,
// senza profilo Messaggi, qui NON entra e non compare in nessuna rubrica.
import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const area = document.getElementById("area-messaggi");
const blocco = document.getElementById("blocco-registrazione");
const bloccoExtra = document.getElementById("blocco-extra");

async function emailVerificata(user, db) {
  if (!user) return false;
  if (user.emailVerified) return true;
  if (db) {
    try {
      const snap = await getDoc(doc(db, "utenti", user.uid));
      if (snap.exists() && snap.data().otpVerificato === true) return true;
    } catch (e) { /* Firestore non raggiungibile: resta solo la verifica via link */ }
  }
  return false;
}

async function profiloMessaggi(user, db) {
  if (!user || !db) return null;
  try {
    const snap = await getDoc(doc(db, "msg-utenti", user.uid));
    if (snap.exists()) return Object.assign({ uid: user.uid }, snap.data());
  } catch (e) { /* profilo non leggibile: l'app resta bloccata */ }
  return null;
}

function mostraBlocco(extra) {
  if (area) area.style.display = "none";
  if (blocco) blocco.style.display = "block";
  if (bloccoExtra) {
    bloccoExtra.textContent = extra || "";
    bloccoExtra.style.display = extra ? "block" : "none";
  }
  window.MSG_ABILITATO = false;
}

function mostraArea(user, profilo) {
  if (blocco) blocco.style.display = "none";
  if (area) area.style.display = "block";
  window.MSG_ABILITATO = true;
  window.MSG_ACCESSO = { user: user, profilo: profilo };
  document.dispatchEvent(new CustomEvent("msg-accesso", { detail: window.MSG_ACCESSO }));
}

const cfg = window.FIREBASE_CONFIG || {};
if (!cfg.apiKey || cfg.apiKey === "DA_INSERIRE") {
  mostraBlocco("La registrazione è in fase di attivazione: riprova più tardi, oppure contattaci via email.");
} else {
  const app = getApps().length ? getApp() : initializeApp(cfg);
  const auth = getAuth(app);
  const db = getFirestore(app);
  // Finché Firebase non risponde, l'app resta nascosta e bloccata.
  mostraBlocco("");
  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      mostraBlocco("");
      return;
    }
    if (!(await emailVerificata(user, db))) {
      mostraBlocco("Hai già un account, ma la tua email non è ancora verificata: apri «Il mio account» e completa la verifica (link via email o codice OTP) per entrare in Messaggi.");
      return;
    }
    const profilo = await profiloMessaggi(user, db);
    if (!profilo) {
      mostraBlocco("Il tuo account è verificato, ma non hai ancora un profilo Messaggi: Messaggi ha la sua rubrica separata. Apri «Il mio account» e crea il tuo profilo con nome utente e foto: ci vogliono pochi secondi.");
      return;
    }
    mostraArea(user, profilo);
  });
}
